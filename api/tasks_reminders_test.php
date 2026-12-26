<?php

declare(strict_types=1);

// Служебный CLI-скрипт — под веб-SAPI отвечаем 404 и ничего не исполняем.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

/**
 * tasks_reminders_test.php — сьют `tasksrem` (E12R-1): напоминания по задачам.
 *
 * Покрытие (CONTRACT — reports/E12_REMIND/specs/CONTRACT.md):
 *  - схема v16: миграция v6→v16 и v15→v16 на копии dev-БД (данные целы, повтор — no-op),
 *    свежая БД из schema.sql, идентичность DDL schema.sql ↔ инкрементальной ветки db.php;
 *  - cron-парсер api/cron_expr.php: эталонная таблица срабатываний (списки, диапазоны, шаги,
 *    dom/dow-OR, 29 февраля, границы года), недостижимые и невалидные правила;
 *  - эндпоинты C1–C7 api/tasks_reminders.php: роли (admin/supervisor/viewer/anon/Bearer),
 *    валидации, VERSION_CONFLICT, пересчёт next_at, разовое→done, повтор→сдвиг next_at,
 *    failed: attempts/next_at+15 мин/error после 5, disabled при пустом env-токене,
 *    в due нет телефонов и watcher-ов;
 *  - интеграция api/tasks.php: reminders[] в карточке и списке, close/архив → cancelled,
 *    reopen не воскрешает, cancelled не отдаётся.
 *
 * Изоляция: data/app.db копируется во временный файл (env SC_APP_DB), HTTP-часть — временный
 * `php -S` на копии; data/app.db не изменяется (sha1 до/после). Формат вывода — как у smoke:
 * «=== RESULTS: N passed, M failed ... ===» и «DB intact: YES».
 */

$root = realpath(__DIR__ . '/..');
if ($root === false) {
    fwrite(STDERR, "Cannot resolve project root\n");
    exit(1);
}
$realDb = $root . '/data/app.db';
$realDbHashBefore = is_file($realDb) ? sha1_file($realDb) : '';

$tmpDir = sys_get_temp_dir();
$tmpDb = tempnam($tmpDir, 'sc_trem_db_');
if ($tmpDb === false || !copy($realDb, $tmpDb)) {
    fwrite(STDERR, "Cannot create temp DB copy\n");
    exit(1);
}
putenv('SC_APP_DB=' . $tmpDb);
$_ENV['SC_APP_DB'] = $tmpDb;

require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/db.php';
// cron_expr.php появляется в ходе E12R-1; до реализации сьют обязан падать проверками, а не фаталом.
$hasCron = is_file(__DIR__ . '/cron_expr.php');
if ($hasCron) {
    require_once __DIR__ . '/cron_expr.php';
}

const REMIND_TOKEN = 'e12r1-test-token-9f8e7d6c5b4a';

$passed = 0;
$failed = 0;
$testNo = 0;

function out(string $s): void { echo $s, PHP_EOL; }
function ok(bool $cond, string $msg = 'assert failed'): void { if (!$cond) { throw new RuntimeException($msg); } }
function eq(mixed $actual, mixed $expected, string $what = 'value'): void
{
    if ($actual !== $expected) {
        throw new RuntimeException($what . ': expected ' . json_encode($expected, JSON_UNESCAPED_UNICODE)
            . ', got ' . json_encode($actual, JSON_UNESCAPED_UNICODE));
    }
}

$run = function (string $label, callable $fn) use (&$testNo, &$passed, &$failed): void {
    $testNo++;
    try {
        $extra = $fn();
        $passed++;
        out(sprintf('[%d] %s: PASS%s', $testNo, $label, $extra ? ' — ' . $extra : ''));
    } catch (Throwable $e) {
        $failed++;
        out(sprintf('[%d] %s: FAIL — %s', $testNo, $label, $e->getMessage()));
    }
};

/** Снимок таблиц (md5 по строкам) для проверки «существующие данные не тронуты». */
function snapshotTables(PDO $pdo, array $skip = []): array
{
    $snap = [];
    $tables = $pdo->query("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        ->fetchAll(PDO::FETCH_COLUMN);
    foreach ($tables as $t) {
        if (in_array($t, $skip, true)) {
            continue;
        }
        $rows = $pdo->query('SELECT * FROM "' . $t . '" ORDER BY rowid')->fetchAll(PDO::FETCH_ASSOC);
        $snap[$t] = [count($rows), md5((string) json_encode($rows))];
    }
    return $snap;
}

function tcols(PDO $pdo, string $table): array
{
    return $pdo->query('PRAGMA table_info(' . $table . ')')->fetchAll(PDO::FETCH_COLUMN, 1);
}

/** Нормализация SQL из sqlite_master: без комментариев и лишних пробелов, нижний регистр. */
function normSql(string $s): string
{
    $s = preg_replace('/--[^\n]*/u', '', $s) ?? $s;
    $s = preg_replace('/\s+/u', ' ', $s) ?? $s;
    $s = preg_replace('/\s*([(),])\s*/u', '$1', $s) ?? $s;
    return mb_strtolower(trim($s));
}

/** DDL объектов task_reminders (таблица + индексы): имя → нормализованный SQL. */
function reminderObjects(PDO $pdo): array
{
    $rows = $pdo->query("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'task_reminders' AND sql IS NOT NULL ORDER BY type, name")
        ->fetchAll(PDO::FETCH_ASSOC);
    $m = [];
    foreach ($rows as $r) {
        $m[$r['type'] . ':' . $r['name']] = normSql((string) $r['sql']);
    }
    return $m;
}

/** «Сейчас» в +05, 'Y-m-d\TH:i' (как tasks_local_now, но с минутной точностью). */
function trem_now(): string
{
    return (new DateTimeImmutable('now', new DateTimeZone('UTC')))
        ->setTimezone(new DateTimeZone('+05:00'))->format('Y-m-d\TH:i');
}

// ----------------------------------------------------------------------------
// CLI-часть: миграция схемы v16 (на копии БД)
// ----------------------------------------------------------------------------
$db = Database::getInstance();
$pdo = $db->getPDO();
$pdo->exec('PRAGMA busy_timeout = 5000');
$verBefore = $db->getSchemaVersion();
$snapBefore = snapshotTables($pdo, ['audit_log', 'meta']);

out('=== TASKSREM TEST START ===');

$REM_COLS = ['id', 'task_id', 'fire_at', 'rule', 'next_at', 'status', 'attempts',
    'last_sent_at', 'last_error', 'created_by', 'created_at', 'updated_at', 'version'];

$run('M1 миграция копии dev-БД → v16: task_reminders + 2 индекса, CHECK/ FK/дефолты; данные целы; повтор — no-op', function () use ($db, $pdo, $verBefore, $snapBefore, $REM_COLS) {
    ok($verBefore < 16, 'ожидалась исходная схема < 16, а не ' . $verBefore);
    $db->migrate();
    eq($db->getSchemaVersion(), 16, 'schema_version');
    eq(tcols($pdo, 'task_reminders'), $REM_COLS, 'task_reminders cols');
    $idx = $pdo->query("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='task_reminders' AND name LIKE 'idx_%' ORDER BY name")
        ->fetchAll(PDO::FETCH_COLUMN);
    eq($idx, ['idx_task_reminders_due', 'idx_task_reminders_task'], 'индексы');
    // Дефолты и CHECK status.
    $pdo->exec("INSERT INTO tasks (id, title, start_at) VALUES ('m1_t', 'M1', '2031-01-01')");
    $pdo->exec("INSERT INTO task_reminders (id, task_id, fire_at, next_at) VALUES ('m1_r', 'm1_t', '2031-01-01T09:00', '2031-01-01T09:00')");
    $r = $pdo->query("SELECT status, attempts, version FROM task_reminders WHERE id = 'm1_r'")->fetch(PDO::FETCH_ASSOC);
    eq([$r['status'], (int) $r['attempts'], (int) $r['version']], ['active', 0, 1], 'дефолты');
    $threw = false;
    try {
        $pdo->exec("INSERT INTO task_reminders (id, task_id, fire_at, next_at, status) VALUES ('m1_bad', 'm1_t', '2031-01-01T09:00', '2031-01-01T09:00', 'weird')");
    } catch (Throwable $e) {
        $threw = true;
    }
    ok($threw, 'CHECK status не сработал');
    // FK CASCADE по tasks.
    $pdo->exec("DELETE FROM tasks WHERE id = 'm1_t'");
    eq((int) $pdo->query("SELECT COUNT(*) FROM task_reminders WHERE task_id = 'm1_t'")->fetchColumn(), 0, 'CASCADE по tasks');
    // Данные целы.
    $snapAfter = snapshotTables($pdo, ['audit_log', 'meta', 'tasks', 'task_assignees', 'task_checklist',
        'task_occurrences', 'task_attachments', 'task_links', 'task_reminders', 'groups']);
    foreach ($snapBefore as $t => $s) {
        if (isset($snapAfter[$t])) {
            eq($snapAfter[$t], $s, 'таблица ' . $t);
        }
    }
    // Повтор — no-op.
    $snap = snapshotTables($pdo, ['audit_log', 'meta']);
    $db->migrate();
    eq($db->getSchemaVersion(), 16, 'повторная миграция');
    eq(snapshotTables($pdo, ['audit_log', 'meta']), $snap, 'повторный migrate не меняет данные');
    eq($pdo->query('PRAGMA integrity_check')->fetchColumn(), 'ok', 'integrity_check');
    return 'v' . $verBefore . '→v16';
});

// Миграция — в ОТДЕЛЬНОМ процессе (как на проде: новый процесс php открывает БД и вызывает migrate()).
$migScript = tempnam($tmpDir, 'sc_trem_mig_');
file_put_contents($migScript, '<?php require ' . var_export(__DIR__ . '/db.php', true) . ';'
    . '$d = Database::getInstance(); $mode = $argv[1] ?? "";'
    . 'if ($mode === "again15") { $d->getPDO()->exec("UPDATE meta SET value = \'15\' WHERE key = \'schema_version\'"); }'
    . 'echo $d->getSchemaVersion(), ">"; $d->migrate(); echo $d->getSchemaVersion();');
$migrate = function (string $file, string $mode) use ($migScript): string {
    return trim((string) shell_exec('SC_APP_DB=' . escapeshellarg($file) . ' php ' . escapeshellarg($migScript) . ' ' . $mode . ' 2>/dev/null'));
};
$rmDb = static function (string $f): void { @unlink($f); @unlink($f . '-wal'); @unlink($f . '-shm'); };
$openDb = static function (string $f): PDO {
    $p = new PDO('sqlite:' . $f, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
    $p->exec('PRAGMA foreign_keys = ON');
    return $p;
};

$run('M2 миграция v15 → v16 на копии с задачами: таблица создана, данные прежние, повтор и «ложная 15» безопасны', function () use ($tmpDir, $realDb, $migrate, $rmDb, $openDb, $REM_COLS) {
    // ВАЖНО: основную копию ($tmpDb) не копируем и не открываем второй раз — закрытие любого дескриптора
    // файла в процессе снимает POSIX-блокировки открытого WAL-соединения (split-brain с php -S).
    $f = tempnam($tmpDir, 'sc_trem_v15_');
    ok($f !== false && copy($realDb, $f), 'копия');
    try {
        eq($migrate($f, 'prep'), '6>16', 'подготовка: копия dev-БД v6 → v16');
        $p = $openDb($f);
        $p->exec('PRAGMA journal_mode = DELETE');
        $p->exec("INSERT INTO employees (id, full_name, location, sort_order) VALUES ('m2_e', 'Миграц Е', 'QA', 0)");
        $p->exec("INSERT INTO tasks (id, title, start_at, version) VALUES ('m2_t1', 'Задача с напоминанием', '2031-03-02', 4)");
        $p->exec("INSERT INTO task_assignees (task_id, employee_id, role, full_name_snapshot) VALUES ('m2_t1', 'm2_e', 'assignee', 'Миграц Е')");
        // Состояние «v15»: таблицы task_reminders нет, версия 15.
        $p->exec('DROP TABLE task_reminders');
        $p->exec("UPDATE meta SET value = '15' WHERE key = 'schema_version'");
        ok(!in_array('task_reminders', $p->query("SELECT name FROM sqlite_master WHERE type='table'")->fetchAll(PDO::FETCH_COLUMN), true), 'подготовка: таблицы нет');
        $tasksBefore = $p->query('SELECT * FROM tasks ORDER BY id')->fetchAll();
        $snapBefore = snapshotTables($p, ['audit_log', 'meta']);
        unset($p);

        eq($migrate($f, 'first'), '15>16', 'первая миграция 15→16 (вывод процесса)');
        $q = $openDb($f);
        eq(tcols($q, 'task_reminders'), $REM_COLS, 'task_reminders создана');
        eq($q->query('SELECT * FROM tasks ORDER BY id')->fetchAll(), $tasksBefore, 'задачи не изменились');
        eq(snapshotTables($q, ['audit_log', 'meta', 'task_reminders']), $snapBefore, 'прочие таблицы без изменений');
        eq($q->query("SELECT value FROM meta WHERE key = 'schema_version'")->fetchColumn(), '16', 'meta.schema_version');
        eq($q->query('PRAGMA integrity_check')->fetchColumn(), 'ok', 'integrity_check');
        $snap16 = snapshotTables($q, ['audit_log', 'meta']);
        unset($q);
        eq($migrate($f, 'again'), '16>16', 'повтор на v16');
        eq($migrate($f, 'again15'), '15>16', '«ложная 15» при уже существующей таблице — без ошибок и потерь');
        $q = $openDb($f);
        eq(snapshotTables($q, ['audit_log', 'meta']), $snap16, 'повторы ничего не ломают');
        unset($q);
    } finally {
        $rmDb($f);
    }
    return 'v15→v16, данные равны, повтор — no-op';
});

$run('M3 свежая БД из schema.sql: task_reminders + индексы; DDL идентичен инкрементальной ветке db.php', function () use ($tmpDir, $migrate, $rmDb, $openDb, $pdo) {
    $f = tempnam($tmpDir, 'sc_trem_fresh_');
    ok($f !== false, 'файл');
    try {
        eq($migrate($f, 'fresh'), '0>16', 'свежая БД');
        $q = $openDb($f);
        $fresh = reminderObjects($q);
        ok(isset($fresh['table:task_reminders']), 'таблица создана из schema.sql');
        ok(isset($fresh['index:idx_task_reminders_due']), 'индекс due');
        ok(isset($fresh['index:idx_task_reminders_task']), 'индекс task');
        unset($q);
        $migrated = reminderObjects($pdo);   // основная копия — мигрирована инкрементальной веткой (M1)
        eq($fresh, $migrated, 'DDL schema.sql ≡ DDL applyIncrementalMigrations');
    } finally {
        $rmDb($f);
    }
    return count(reminderObjects($pdo)) . ' объекта совпали';
});

// ----------------------------------------------------------------------------
// CLI-часть: cron-парсер (эталонная таблица)
// ----------------------------------------------------------------------------
// [rule, after, expected] — ближайшее срабатывание СТРОГО после after; даты сверены по календарю
// (2026-11-28 — суббота; 2028 и 2032 — високосные).
$CRON_CASES = [
    ['* * * * *', '2026-11-28T10:00', '2026-11-28T10:01', 'каждая минута'],
    ['* * * * *', '2026-11-28T23:59', '2026-11-29T00:00', 'переход через сутки'],
    ['0 9 * * *', '2026-11-28T08:00', '2026-11-28T09:00', 'сегодня, позже'],
    ['0 9 * * *', '2026-11-28T09:00', '2026-11-29T09:00', 'строго после: равное время — завтра'],
    ['0 9 * * *', '2026-11-28T10:00', '2026-11-29T09:00', 'завтра'],
    ['*/15 * * * *', '2026-11-28T10:07', '2026-11-28T10:15', 'шаг минут'],
    ['*/15 * * * *', '2026-11-28T10:44', '2026-11-28T10:45', 'шаг минут, граница'],
    ['*/15 * * * *', '2026-11-28T10:45', '2026-11-28T11:00', 'шаг минут, следующий час'],
    ['0 0 1 * *', '2026-11-28T10:00', '2026-12-01T00:00', 'первое число'],
    ['0 0 1 1 *', '2026-11-28T10:00', '2027-01-01T00:00', 'граница года'],
    ['0 0 * * *', '2026-12-31T23:59', '2027-01-01T00:00', 'Новый год'],
    ['59 23 31 12 *', '2026-06-01T00:00', '2026-12-31T23:59', 'последняя минута года'],
    ['0 9 * * 1-5', '2026-11-27T10:00', '2026-11-30T09:00', 'будни: пт → пн'],
    ['0 9 * * 1-5', '2026-11-30T08:00', '2026-11-30T09:00', 'будни: пн утром'],
    ['0 9 * * 1-5', '2026-11-30T09:00', '2026-12-01T09:00', 'будни: пн после срабатывания'],
    ['0 9 * * 0', '2026-11-28T10:00', '2026-11-29T09:00', 'воскресенье (0)'],
    ['0 9 * * 7', '2026-11-28T10:00', '2026-11-29T09:00', 'воскресенье (7 = 0)'],
    ['0 9 * * 6', '2026-11-28T10:00', '2026-12-05T09:00', 'суббота: сегодняшняя уже прошла'],
    ['15 10 * * 6', '2026-11-28T10:15', '2026-12-05T10:15', 'строго после: равное время — неделя'],
    ['0 9 * * 2', '2026-11-28T10:00', '2026-12-01T09:00', 'вторник'],
    ['0 9 29 2 *', '2026-11-28T10:00', '2028-02-29T09:00', '29 февраля (високосный 2028)'],
    ['0 9 29 2 *', '2029-01-01T00:00', '2032-02-29T09:00', '29 февраля через 3 года (предел 4 года)'],
    ['0 0 29 2 *', '2027-03-01T00:00', '2028-02-29T00:00', '29 февраля после невисокосного'],
    ['0 9 31 * *', '2026-11-28T10:00', '2026-12-31T09:00', '31-е: ноября нет 31 → декабрь'],
    ['0 9 31 * *', '2026-12-31T09:00', '2027-01-31T09:00', '31-е: следующий месяц с 31'],
    ['0 9 15 * 1', '2026-11-28T10:00', '2026-11-30T09:00', 'dom/dow OR: понедельник раньше 15-го'],
    ['0 9 15 * 1', '2026-12-14T10:00', '2026-12-15T09:00', 'dom/dow OR: 15-е раньше понедельника'],
    ['0 9 15 * 1', '2026-12-15T09:00', '2026-12-21T09:00', 'dom/dow OR: после 15-го — понедельник'],
    ['0 9 1 * 1', '2026-11-30T10:00', '2026-12-01T09:00', 'dom/dow OR: 1-е раньше понедельника'],
    ['0 9 * 2 1', '2027-02-01T10:00', '2027-02-08T09:00', 'dow при месяце: пн 1 февраля прошёл'],
    ['30 8 1,15 * *', '2026-11-28T10:00', '2026-12-01T08:30', 'список dom'],
    ['30 8 1,15 * *', '2026-12-01T08:30', '2026-12-15T08:30', 'список dom: следующий'],
    ['0 9 1 1,7 *', '2026-11-28T10:00', '2027-01-01T09:00', 'список месяцев'],
    ['0 9-18/3 * * *', '2026-11-28T10:00', '2026-11-28T12:00', 'диапазон+шаг часов (9,12,15,18)'],
    ['0 9-18/3 * * *', '2026-11-28T18:00', '2026-11-29T09:00', 'диапазон+шаг часов: следующие сутки'],
    ['5,35 8-18/2 * * 1-5', '2026-11-28T10:00', '2026-11-30T08:05', 'список минут + диапазон часов + будни'],
    ['*/30 */2 * * *', '2026-11-28T10:15', '2026-11-28T10:30', 'шаги минут и часов'],
    ['*/30 */2 * * *', '2026-11-28T10:45', '2026-11-28T12:00', 'шаги минут и часов: следующий чётный час'],
    ['10-20/5 * * * *', '2026-11-28T10:12', '2026-11-28T10:15', 'диапазон минут с шагом'],
    ['45 23 * * *', '2026-11-28T23:45', '2026-11-29T23:45', 'строго после: равное время — завтра (23:45)'],
    ['0 12 * * *', '2026-11-28T12:00', '2026-11-29T12:00', 'строго после: полдень'],
];
foreach ($CRON_CASES as $i => [$rule, $after, $expected, $label]) {
    $run(sprintf('C%02d cron: «%s» после %s → %s (%s)', $i + 1, $rule, $after, $expected, $label), function () use ($hasCron, $rule, $after, $expected) {
        ok($hasCron, 'api/cron_expr.php ещё не создан');
        eq(cron_next($rule, $after), $expected, 'cron_next');
        return $expected;
    });
}

$CRON_BAD = [
    ['0 0 31 2 *', '31 февраля недостижимо'],
    ['0 9 31 4 *', '31 апреля недостижимо'],
    ['0 9 * *', '4 поля'],
    ['0 9 * * * *', '6 полей'],
    ['60 * * * *', 'минута 60'],
    ['* 24 * * *', 'час 24'],
    ['* * 0 * *', 'dom 0'],
    ['* * * 13 *', 'месяц 13'],
    ['* * * * 8', 'dow 8'],
    ['*/0 * * * *', 'шаг 0'],
    ['5-1 * * * *', 'обратный диапазон'],
    ['a b c d e', 'не числа'],
    ['', 'пустое правило'],
    ['@daily', 'макросы не поддерживаются'],
    ['-5 * * * *', 'отрицательное число'],
];
foreach ($CRON_BAD as $i => [$rule, $label]) {
    $run(sprintf('X%02d cron invalid: «%s» (%s) → invalid_rule', $i + 1, $rule === '' ? '(пусто)' : $rule, $label), function () use ($hasCron, $rule) {
        ok($hasCron, 'api/cron_expr.php ещё не создан');
        $threw = false;
        try {
            cron_next($rule, '2026-11-28T10:00');
        } catch (Throwable $e) {
            $threw = true;
        }
        ok($threw, 'ожидалось исключение invalid_rule');
        return 'исключение';
    });
}

// ----------------------------------------------------------------------------
// HTTP-часть: временный php -S на копии БД (сервисный токен — из env процесса сервера)
// ----------------------------------------------------------------------------
$host = '127.0.0.1';
$pickPort = function () use ($host): int {
    for ($attempt = 0; $attempt < 10; $attempt++) {
        $cand = 19600 + random_int(0, 300);
        $fp = @fsockopen($host, $cand, $errno, $errstr, 0.2);
        if ($fp) { fclose($fp); continue; }
        return $cand;
    }
    fwrite(STDERR, "No free port\n");
    exit(1);
};
$port = $pickPort();
$port2 = $pickPort();
$base = "http://{$host}:{$port}";
$base2 = "http://{$host}:{$port2}";   // сервер БЕЗ TASKS_REMIND_TOKEN (проверка disabled)
$serverLog = tempnam($tmpDir, 'sc_trem_srv_');
$serverLog2 = tempnam($tmpDir, 'sc_trem_srv2_');
$cookies = ['admin' => tempnam($tmpDir, 'sc_tr_a_'), 'sup' => tempnam($tmpDir, 'sc_tr_s_'), 'view' => tempnam($tmpDir, 'sc_tr_v_')];
$env = getenv();
$env['SC_APP_DB'] = $tmpDb;
$env['TASKS_REMIND_TOKEN'] = REMIND_TOKEN;
$proc = proc_open(
    sprintf('exec php -S %s:%d -t %s > %s 2>&1', $host, $port, escapeshellarg($root), escapeshellarg($serverLog)),
    [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
    $pipes,
    $root,
    $env
);
$env2 = $env;
unset($env2['TASKS_REMIND_TOKEN']);
$proc2 = proc_open(
    sprintf('exec php -S %s:%d -t %s > %s 2>&1', $host, $port2, escapeshellarg($root), escapeshellarg($serverLog2)),
    [0 => ['pipe', 'r'], 1 => ['pipe', 'w'], 2 => ['pipe', 'w']],
    $pipes2,
    $root,
    $env2
);
if (!is_resource($proc) || !is_resource($proc2)) {
    fwrite(STDERR, "Failed to start php -S\n");
    exit(1);
}
foreach (array_merge($pipes, $pipes2) as $p) { fclose($p); }

function req(string $method, string $url, array $o = []): array
{
    $ch = curl_init($url);
    $headers = $o['headers'] ?? [];
    curl_setopt_array($ch, [
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_TIMEOUT => 30,
        CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_FOLLOWLOCATION => false,
    ]);
    if (!empty($o['cookie'])) {
        curl_setopt($ch, CURLOPT_COOKIEJAR, $o['cookie']);
        curl_setopt($ch, CURLOPT_COOKIEFILE, $o['cookie']);
    }
    if (array_key_exists('body', $o)) {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($o['body'], JSON_UNESCAPED_UNICODE));
    }
    if ($headers) {
        curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    }
    $raw = curl_exec($ch);
    if ($raw === false) {
        $e = curl_error($ch);
        curl_close($ch);
        throw new RuntimeException('curl: ' . $e);
    }
    $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return ['status' => $status, 'raw' => (string) $raw, 'json' => json_decode((string) $raw, true)];
}

$ready = false;
for ($i = 0; $i < 50; $i++) {
    usleep(200000);
    $fp = @fsockopen($host, $port, $errno, $errstr, 0.2);
    $fp2 = @fsockopen($host, $port2, $errno2, $errstr2, 0.2);
    if ($fp && $fp2) { fclose($fp); fclose($fp2); $ready = true; break; }
    if ($fp) { fclose($fp); }
    if ($fp2) { fclose($fp2); }
}
if (!$ready) {
    proc_terminate($proc);
    proc_terminate($proc2);
    fwrite(STDERR, "Server did not start\n");
    exit(1);
}

$R = $base . '/api/tasks_reminders.php';
$T = $base . '/api/tasks.php';
$BEARER = ['Authorization: Bearer ' . REMIND_TOKEN];
$login = function (string $who, string $user) use ($base, $cookies): void {
    $r = req('POST', $base . '/api/login.php', ['cookie' => $cookies[$who], 'body' => ['username' => $user, 'password' => 'changeme']]);
    if ($r['status'] !== 200) {
        throw new RuntimeException("login $user failed: " . $r['status']);
    }
};
// Сессионные вызовы reminders API.
$A = fn(string $m, string $q = '', ?array $body = null) => req($m, $R . $q, ['cookie' => $cookies['admin']] + ($body !== null ? ['body' => $body] : []));
$S = fn(string $m, string $q = '', ?array $body = null) => req($m, $R . $q, ['cookie' => $cookies['sup']] + ($body !== null ? ['body' => $body] : []));
$V = fn(string $m, string $q = '', ?array $body = null) => req($m, $R . $q, ['cookie' => $cookies['view']] + ($body !== null ? ['body' => $body] : []));
$N = fn(string $m, string $q = '', ?array $body = null) => req($m, $R . $q, $body !== null ? ['body' => $body] : []);
// Сервисные вызовы (Bearer).
$B = fn(string $m, string $q = '', ?array $body = null) => req($m, $R . $q, ['headers' => $BEARER] + ($body !== null ? ['body' => $body] : []));
// tasks.php (admin-сессия) — для интеграции.
$TA = fn(string $m, string $q = '', ?array $body = null) => req($m, $T . $q, ['cookie' => $cookies['admin']] + ($body !== null ? ['body' => $body] : []));

$remRow = fn(string $id): ?array => ($r = $pdo->query("SELECT * FROM task_reminders WHERE id = '$id'")->fetch(PDO::FETCH_ASSOC)) ? $r : null;
$auditLast = function (string $action, string $taskId) use ($pdo): ?array {
    $st = $pdo->prepare("SELECT actor, role, entity_type, entity_id, details FROM audit_log WHERE action = :a AND entity_id = :e ORDER BY id DESC LIMIT 1");
    $st->execute([':a' => $action, ':e' => $taskId]);
    $r = $st->fetch(PDO::FETCH_ASSOC);
    return $r ?: null;
};

$PHONE = '+7 900 000-00-00';
$PHOTO = 'images/tt_rem_secret.jpg';
foreach ([['tt_ra', 'Напоминов Альфа'], ['tt_rb', 'Напоминов Браво'], ['tt_rc', 'Напоминов Чарли']] as [$eid, $nm]) {
    $pdo->prepare('INSERT INTO employees (id, full_name, location, phone, photo_url, sort_order) VALUES (:i, :n, \'QA\', :p, :ph, 0)')
        ->execute([':i' => $eid, ':n' => $nm, ':p' => $PHONE, ':ph' => $PHOTO]);
}

$mkTask = function (array $over = []) use ($TA): array {
    $body = $over + ['title' => 'TR-' . bin2hex(random_bytes(3)), 'start_at' => '2031-03-03', 'end_at' => '2031-03-04', 'assignees' => ['tt_ra']];
    $r = $TA('POST', '', $body);
    if ($r['status'] !== 201) {
        throw new RuntimeException('mkTask failed: ' . $r['status'] . ' ' . substr($r['raw'], 0, 200));
    }
    return $r['json']['task'];
};
$mkRem = function (string $taskId, array $over = []) use ($A): array {
    $body = $over + ['task_id' => $taskId, 'fire_at' => '2031-03-03T09:00'];
    $r = $A('POST', '', $body);
    if ($r['status'] !== 201) {
        throw new RuntimeException('mkRem failed: ' . $r['status'] . ' ' . substr($r['raw'], 0, 300));
    }
    return $r['json']['reminder'];
};

try {
    $login('admin', 'admin');
    $login('sup', 'supervisor_zone0');
    $login('view', 'viewer_test');

    // --- RBAC -----------------------------------------------------------------
    $run('H1 RBAC anon: C1–C7 без сессии и без Bearer → 401', function () use ($N, $mkTask) {
        $t = $mkTask();
        $cases = [
            ['GET', '?task_id=' . $t['id'], null],
            ['POST', '', ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00']],
            ['PUT', '?id=rem_x', ['version' => 1, 'fire_at' => '2031-03-03T10:00']],
            ['DELETE', '?id=rem_x', null],
            ['GET', '?due=1', null],
            ['POST', '?action=sent', ['id' => 'rem_x']],
            ['POST', '?action=failed', ['id' => 'rem_x']],
        ];
        foreach ($cases as [$m, $q, $b]) {
            $r = $N($m, $q, $b);
            eq($r['status'], 401, "anon $m $q");
        }
        return count($cases) . ' запросов → 401';
    });

    $run('H2 RBAC supervisor/viewer: C1 чтение → 200, C2–C4 запись → 403', function () use ($S, $V, $mkTask, $mkRem) {
        $t = $mkTask();
        $rem = $mkRem($t['id']);
        foreach (['sup' => $S, 'view' => $V] as $role => $call) {
            $r = $call('GET', '?task_id=' . $t['id']);
            eq($r['status'], 200, "$role C1");
            ok(is_array($r['json']['reminders'] ?? null), "$role C1 shape");
            eq($call('POST', '', ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00'])['status'], 403, "$role C2");
            eq($call('PUT', '?id=' . $rem['id'], ['version' => 1, 'fire_at' => '2031-03-04T09:00'])['status'], 403, "$role C3");
            eq($call('DELETE', '?id=' . $rem['id'])['status'], 403, "$role C4");
        }
        return 'чтение 200, запись 403';
    });

    $run('H3 Bearer-границы: Bearer на C1/C2 → 401; сессия на C5–C7 → 401; неверный Bearer → 401', function () use ($A, $B, $N, $mkTask, $mkRem, $BEARER) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        // Bearer без сессии на пользовательские эндпоинты.
        $r = req('GET', $GLOBALS['R'] . '?task_id=' . $t['id'], ['headers' => $BEARER]);
        eq($r['status'], 401, 'Bearer на C1');
        $r = req('POST', $GLOBALS['R'], ['headers' => $BEARER, 'body' => ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00']]);
        eq($r['status'], 401, 'Bearer на C2');
        // Сессия admin без Bearer на сервисные.
        foreach ([['GET', '?due=1', null], ['POST', '?action=sent', ['id' => $rem['id']]], ['POST', '?action=failed', ['id' => $rem['id']]]] as [$m, $q, $b]) {
            $r = $A($m, $q, $b);
            eq($r['status'], 401, "сессия на $m $q");
        }
        // Неверный токен.
        $r = req('GET', $GLOBALS['R'] . '?due=1', ['headers' => ['Authorization: Bearer wrong-token']]);
        eq($r['status'], 401, 'неверный Bearer');
        eq($r['json']['error'] ?? null, 'unauthorized', 'код ошибки');
        return 'границы соблюдены';
    });

    $run('H4 disabled: сервер без TASKS_REMIND_TOKEN → C5–C7 отвечают 403 disabled (даже с Bearer)', function () use ($base2, $BEARER) {
        foreach ([['GET', '?due=1', null], ['POST', '?action=sent', ['id' => 'rem_x']], ['POST', '?action=failed', ['id' => 'rem_x']]] as [$m, $q, $b]) {
            $r = req($m, $base2 . '/api/tasks_reminders.php' . $q, ['headers' => $BEARER] + ($b !== null ? ['body' => $b] : []));
            eq($r['status'], 403, "disabled $m $q");
            eq($r['json']['error'] ?? null, 'disabled', 'код ошибки');
        }
        // Пользовательские эндпоинты при этом работают (по сессии) — проверяется остальными тестами на основном сервере.
        return 'C5–C7 → 403 disabled';
    });

    // --- C2: создание -----------------------------------------------------------
    $run('H5 C2 admin: разовое напоминание → 201, version=1, next_at=fire_at, аудит task.reminder_create', function () use ($A, $mkTask, $auditLast) {
        $t = $mkTask();
        $r = $A('POST', '', ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00']);
        eq($r['status'], 201, 'status ' . $r['raw']);
        $rem = $r['json']['reminder'];
        ok(str_starts_with($rem['id'], 'rem_'), 'id rem_');
        eq([$rem['task_id'], $rem['fire_at'], $rem['rule'], $rem['next_at'], $rem['status'], $rem['attempts'], $rem['version']],
            [$t['id'], '2031-03-03T09:00', null, '2031-03-03T09:00', 'active', 0, 1], 'поля');
        eq($rem['created_by'], 'admin', 'created_by');
        $a = $auditLast('task.reminder_create', $t['id']);
        ok($a !== null, 'аудит записан');
        eq([$a['actor'], $a['role'], $a['entity_type']], ['admin', 'admin', 'task'], 'аудит actor/role/entity');
        $d = json_decode((string) $a['details'], true);
        eq($d['reminder_id'] ?? null, $rem['id'], 'аудит details.reminder_id');
        return $rem['id'];
    });

    $run('H6 C2: повторяющееся — next_at = fire_at, если fire_at в будущем (fire_at — первое срабатывание)', function () use ($A, $mkTask, $mkRem) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2031-03-03T09:00', 'rule' => '0 9 * * *']);
        eq([$rem['rule'], $rem['next_at'], $rem['status']], ['0 9 * * *', '2031-03-03T09:00', 'active'], 'next_at = fire_at (будущее)');
        return $rem['id'];
    });

    $run('H7 C2: повторяющееся с fire_at в прошлом → next_at = cron_next(rule, now)', function () use ($A, $mkTask, $hasCron) {
        ok($hasCron, 'нет cron_expr.php');
        $t = $mkTask();
        $t0 = trem_now();
        $r = $A('POST', '', ['task_id' => $t['id'], 'fire_at' => '2020-01-01T09:00', 'rule' => '0 9 * * *']);
        $t1 = trem_now();
        eq($r['status'], 201, 'status');
        $next = $r['json']['reminder']['next_at'];
        $exp = array_unique([cron_next('0 9 * * *', $t0), cron_next('0 9 * * *', $t1)]);
        ok(in_array($next, $exp, true), "next_at $next не из " . json_encode($exp));
        ok($next > $t0, 'next_at в будущем');
        return $next;
    });

    $run('H8 C2 валидации: invalid_task / invalid_fire_at / invalid_rule / task_not_found / task_closed — без записи в БД', function () use ($A, $mkTask, $pdo, $TA) {
        $t = $mkTask();
        $n0 = (int) $pdo->query('SELECT COUNT(*) FROM task_reminders')->fetchColumn();
        $cases = [
            ['invalid_task', 400, ['fire_at' => '2031-03-03T09:00']],
            ['invalid_task', 400, ['task_id' => '', 'fire_at' => '2031-03-03T09:00']],
            ['task_not_found', 404, ['task_id' => 'task_nope', 'fire_at' => '2031-03-03T09:00']],
            ['invalid_fire_at', 400, ['task_id' => $t['id'], 'fire_at' => '28.11.2026 09:00']],
            ['invalid_fire_at', 400, ['task_id' => $t['id'], 'fire_at' => '2031-03-03']],
            ['invalid_fire_at', 400, ['task_id' => $t['id'], 'fire_at' => '2031-03-03T25:00']],
            ['invalid_fire_at', 400, ['task_id' => $t['id'], 'fire_at' => '2031-13-03T09:00']],
            ['invalid_fire_at', 400, ['task_id' => $t['id'], 'fire_at' => 123]],
            ['invalid_rule', 400, ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00', 'rule' => '0 9 * *']],
            ['invalid_rule', 400, ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00', 'rule' => '0 0 31 2 *']],
            ['invalid_rule', 400, ['task_id' => $t['id'], 'fire_at' => '2031-03-03T09:00', 'rule' => 'каждый день']],
        ];
        foreach ($cases as [$code, $http, $body]) {
            $r = $A('POST', '', $body);
            eq([$r['status'], $r['json']['error'] ?? null], [$http, $code], json_encode($body, JSON_UNESCAPED_UNICODE));
        }
        // task_closed: закрытая и архивная задачи.
        $closed = $mkTask();
        $TA('POST', '?id=' . $closed['id'] . '&action=close', []);
        $r = $A('POST', '', ['task_id' => $closed['id'], 'fire_at' => '2031-03-03T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'task_closed'], 'closed');
        $arch = $mkTask();
        $TA('DELETE', '?id=' . $arch['id'], []);
        $r = $A('POST', '', ['task_id' => $arch['id'], 'fire_at' => '2031-03-03T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'task_closed'], 'archived');
        eq((int) $pdo->query('SELECT COUNT(*) FROM task_reminders')->fetchColumn(), $n0, 'БД без новых записей');
        return count($cases) + 2 . ' отказов';
    });

    // --- C1: чтение -------------------------------------------------------------
    $run('H9 C1: список напоминаний задачи по next_at; cancelled не отдаётся; task_not_found → 404', function () use ($A, $N, $mkTask, $mkRem, $pdo) {
        $t = $mkTask();
        $r1 = $mkRem($t['id'], ['fire_at' => '2031-03-05T09:00']);
        $r2 = $mkRem($t['id'], ['fire_at' => '2031-03-03T09:00']);
        $r3 = $mkRem($t['id'], ['fire_at' => '2031-03-04T09:00']);
        $A('DELETE', '?id=' . $r3['id']);
        $r = $A('GET', '?task_id=' . $t['id']);
        eq($r['status'], 200, 'status');
        eq(array_column($r['json']['reminders'], 'id'), [$r2['id'], $r1['id']], 'по next_at, cancelled скрыт');
        $r = $A('GET', '?task_id=task_nope');
        eq([$r['status'], $r['json']['error'] ?? null], [404, 'task_not_found'], 'task_not_found');
        $r = $N('GET', '?task_id=' . $t['id']);
        eq($r['status'], 401, 'anon → 401');
        return 'ok';
    });

    // --- C3: правка -------------------------------------------------------------
    $run('H10 C3: version обязателен; 409 VERSION_CONFLICT; пересчёт next_at при смене fire_at/rule', function () use ($A, $mkTask, $mkRem, $hasCron) {
        ok($hasCron, 'нет cron_expr.php');
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2031-03-03T09:00', 'rule' => '0 9 * * *']);
        $r = $A('PUT', '?id=' . $rem['id'], ['fire_at' => '2031-03-04T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [400, 'version_required'], 'без version');
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 99, 'fire_at' => '2031-03-04T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'VERSION_CONFLICT'], 'конфликт версий');
        // Смена fire_at (будущее) → next_at = fire_at, version+1.
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 1, 'fire_at' => '2031-03-04T10:00']);
        eq($r['status'], 200, 'PUT fire_at');
        eq([$r['json']['reminder']['fire_at'], $r['json']['reminder']['next_at'], $r['json']['reminder']['version']],
            ['2031-03-04T10:00', '2031-03-04T10:00', 2], 'пересчёт по fire_at');
        // Смена rule с fire_at в прошлом → next_at = cron_next(rule, now).
        $t0 = trem_now();
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 2, 'fire_at' => '2020-01-01T09:00', 'rule' => '0 9 * * *']);
        $t1 = trem_now();
        eq($r['status'], 200, 'PUT rule');
        $next = $r['json']['reminder']['next_at'];
        $exp = array_unique([cron_next('0 9 * * *', $t0), cron_next('0 9 * * *', $t1)]);
        ok(in_array($next, $exp, true), "next_at $next не из " . json_encode($exp));
        // rule → null: разовое, next_at = fire_at.
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 3, 'rule' => null]);
        eq([$r['json']['reminder']['rule'], $r['json']['reminder']['next_at']], [null, '2020-01-01T09:00'], 'разовое: next_at = fire_at (прошлое)');
        // Ничего не изменилось → unchanged, версия прежняя.
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 4]);
        eq([$r['status'], $r['json']['unchanged'] ?? false, $r['json']['reminder']['version']], [200, true, 4], 'unchanged');
        $r = $A('PUT', '?id=rem_nope', ['version' => 1, 'fire_at' => '2031-03-04T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [404, 'reminder_not_found'], '404');
        return 'ok';
    });

    $run('H11 C3: правка напоминания закрытой задачи → 409 task_closed', function () use ($A, $mkTask, $mkRem, $pdo, $TA) {
        $t = $mkTask();
        $rem = $mkRem($t['id']);
        $TA('POST', '?id=' . $t['id'] . '&action=close', []);
        // close перевёл напоминание в cancelled (проверяется в H14) — для чистоты кейса вернём active напрямую.
        $pdo->exec("UPDATE task_reminders SET status = 'active' WHERE id = '" . $rem['id'] . "'");
        $r = $A('PUT', '?id=' . $rem['id'], ['version' => 1, 'fire_at' => '2031-03-04T09:00']);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'task_closed'], 'task_closed');
        return 'ok';
    });

    // --- C4: снятие -------------------------------------------------------------
    $run('H12 C4: DELETE → status cancelled, аудит task.reminder_cancel; повторный DELETE → 404', function () use ($A, $mkTask, $mkRem, $remRow, $auditLast) {
        $t = $mkTask();
        $rem = $mkRem($t['id']);
        $r = $A('DELETE', '?id=' . $rem['id']);
        eq($r['status'], 200, 'DELETE');
        eq($remRow($rem['id'])['status'], 'cancelled', 'status в БД');
        $a = $auditLast('task.reminder_cancel', $t['id']);
        ok($a !== null, 'аудит');
        eq(json_decode((string) $a['details'], true)['reminder_id'] ?? null, $rem['id'], 'details.reminder_id');
        $r = $A('DELETE', '?id=' . $rem['id']);
        eq([$r['status'], $r['json']['error'] ?? null], [404, 'reminder_not_found'], 'повтор → 404');
        return 'ok';
    });

    // --- C5: due ----------------------------------------------------------------
    $run('H13 C5 due: состав выдачи (задача + исполнители), без watcher-ов и телефонов, порядок и limit', function () use ($A, $B, $mkTask, $mkRem, $pdo, $PHONE, $PHOTO) {
        $t = $mkTask(['watchers' => ['tt_rb']]);
        $due1 = $mkRem($t['id'], ['fire_at' => '2020-01-02T09:00']);
        $due2 = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $future = $mkRem($t['id'], ['fire_at' => '2031-03-03T09:00']);
        $cancelled = $mkRem($t['id'], ['fire_at' => '2020-01-01T08:00']);
        $A('DELETE', '?id=' . $cancelled['id']);
        $r = $B('GET', '?due=1&limit=500');
        eq($r['status'], 200, 'status');
        $due = array_values(array_filter($r['json']['due'], fn($d) => $d['task_id'] === $t['id']));
        eq(array_column($due, 'id'), [$due2['id'], $due1['id']], 'только просроченные active, по next_at');
        $item = $due[0];
        eq(array_keys($item['task']), ['id', 'title', 'description', 'start_at', 'end_at', 'priority', 'status', 'checklist'], 'task keys');
        eq($item['task']['id'], $t['id'], 'task id');
        eq(array_column($item['assignees'], 'employee_id'), ['tt_ra'], 'только assignee (watcher не включён)');
        eq(array_keys($item['assignees'][0]), ['employee_id', 'full_name'], 'assignee keys — без телефонов');
        eq($item['assignees'][0]['full_name'], 'Напоминов Альфа', 'full_name (снимок)');
        ok(strpos($r['raw'], $PHONE) === false && strpos($r['raw'], $PHOTO) === false, 'нет телефона/фото в выдаче');
        // limit.
        $r = $B('GET', '?due=1&limit=1');
        eq(count($r['json']['due']), 1, 'limit=1');
        // limit=1 возвращает самое раннее из ВСЕХ задач (не только текущей); проверяем, что вернулось ровно 1 и next_at ≤ due2.
        ok($r['json']['due'][0]['next_at'] <= $due2['next_at'], 'limit берёт самое раннее или такое же');
        return 'ok';
    });

    $run('H13a C5 due: описание, приоритет, чек-лист по sort_order и bool done', function () use ($B, $mkTask, $mkRem, $pdo) {
        $t = $mkTask(['description' => 'Первая строка', 'priority' => 1]);
        $pdo->prepare('UPDATE tasks SET description = ? WHERE id = ?')->execute(["  Первая строка\nВторая строка  ", $t['id']]);
        $pdo->prepare('INSERT INTO task_checklist (task_id, text, done, sort_order) VALUES (?, ?, ?, ?)')->execute([$t['id'], 'Второй пункт', 1, 20]);
        $pdo->prepare('INSERT INTO task_checklist (task_id, text, done, sort_order) VALUES (?, ?, ?, ?)')->execute([$t['id'], 'Первый пункт', 0, 10]);
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $r = $B('GET', '?due=1&limit=500');
        $item = array_values(array_filter($r['json']['due'], fn($d) => $d['id'] === $rem['id']))[0] ?? null;
        ok($item !== null, 'напоминание в выдаче');
        eq($item['task']['description'], "  Первая строка\nВторая строка  ", 'description без обработки');
        eq($item['task']['priority'], 1, 'priority integer');
        eq($item['task']['checklist'], [['text' => 'Первый пункт', 'done' => false], ['text' => 'Второй пункт', 'done' => true]], 'чек-лист по sort_order, done bool');
        return 'ok';
    });

    $run('H13b C5 due: значения по умолчанию и пустой чек-лист', function () use ($B, $mkTask, $mkRem) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $r = $B('GET', '?due=1&limit=500');
        $item = array_values(array_filter($r['json']['due'], fn($d) => $d['id'] === $rem['id']))[0] ?? null;
        ok($item !== null, 'напоминание в выдаче');
        eq($item['task']['description'], '', 'пустое описание');
        eq($item['task']['priority'], 2, 'default priority');
        eq($item['task']['checklist'], [], 'пустой чек-лист');
        return 'ok';
    });

    $run('H14 C5 due: full_name — снимок из task_assignees, при пустом — актуальное ФИО из employees', function () use ($B, $mkTask, $mkRem, $pdo) {
        $t = $mkTask(['assignees' => ['tt_rc']]);
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        // Снимок приоритетнее актуального ФИО.
        $pdo->exec("UPDATE task_assignees SET full_name_snapshot = 'Снимок Особый' WHERE task_id = '" . $t['id'] . "'");
        $r = $B('GET', '?due=1&limit=500');
        $item = array_values(array_filter($r['json']['due'], fn($d) => $d['id'] === $rem['id']))[0] ?? null;
        ok($item !== null, 'в выдаче');
        eq($item['assignees'][0]['full_name'], 'Снимок Особый', 'снимок приоритетнее');
        // Пустой снимок → актуальное ФИО.
        $pdo->exec("UPDATE task_assignees SET full_name_snapshot = NULL WHERE task_id = '" . $t['id'] . "'");
        $r = $B('GET', '?due=1&limit=500');
        $item = array_values(array_filter($r['json']['due'], fn($d) => $d['id'] === $rem['id']))[0] ?? null;
        eq($item['assignees'][0]['full_name'] ?? null, 'Напоминов Чарли', 'фолбэк на employees.full_name');
        return 'ok';
    });

    // --- C6: sent ---------------------------------------------------------------
    $run('H15 C6 sent: разовое → done (last_sent_at, attempts=0), аудит actor n8n/service; повторный sent → 409 not_active', function () use ($B, $mkTask, $mkRem, $remRow, $auditLast) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $r = $B('POST', '?action=sent', ['id' => $rem['id']]);
        eq($r['status'], 200, 'sent');
        $row = $remRow($rem['id']);
        eq([$row['status'], (int) $row['attempts']], ['done', 0], 'разовое → done');
        ok(is_string($row['last_sent_at']) && $row['last_sent_at'] !== '', 'last_sent_at');
        eq($row['last_error'], null, 'last_error пуст');
        $a = $auditLast('task.reminder_sent', $t['id']);
        ok($a !== null, 'аудит');
        eq([$a['actor'], $a['role'], $a['entity_type'], $a['entity_id']], ['n8n', 'service', 'task', $t['id']], 'аудит n8n/service');
        eq(json_decode((string) $a['details'], true)['reminder_id'] ?? null, $rem['id'], 'details.reminder_id');
        $r = $B('POST', '?action=sent', ['id' => $rem['id']]);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'not_active'], 'повтор → 409');
        $r = $B('POST', '?action=sent', ['id' => 'rem_nope']);
        eq([$r['status'], $r['json']['error'] ?? null], [404, 'reminder_not_found'], '404');
        return 'ok';
    });

    $run('H16 C6 sent: повторяющееся → next_at = cron_next(rule, now), attempts=0, status active; из due исчезает', function () use ($B, $mkTask, $mkRem, $remRow, $pdo, $hasCron) {
        ok($hasCron, 'нет cron_expr.php');
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00', 'rule' => '* * * * *']);
        // next_at в прошлом (fire_at в прошлом при создании дал cron_next(now) — будущее; форсируем просрочку).
        $pdo->exec("UPDATE task_reminders SET next_at = '2020-01-01T09:00' WHERE id = '" . $rem['id'] . "'");
        $due = $B('GET', '?due=1&limit=500')['json']['due'];
        ok(count(array_filter($due, fn($d) => $d['id'] === $rem['id'])) === 1, 'в due до sent');
        $t0 = trem_now();
        $r = $B('POST', '?action=sent', ['id' => $rem['id']]);
        $t1 = trem_now();
        eq($r['status'], 200, 'sent');
        $row = $remRow($rem['id']);
        eq([$row['status'], (int) $row['attempts']], ['active', 0], 'повтор остаётся active');
        $exp = array_unique([cron_next('* * * * *', $t0), cron_next('* * * * *', $t1)]);
        ok(in_array($row['next_at'], $exp, true), "next_at {$row['next_at']} не из " . json_encode($exp));
        $due = $B('GET', '?due=1&limit=500')['json']['due'];
        eq(count(array_filter($due, fn($d) => $d['id'] === $rem['id'])), 0, 'из due исчезло');
        return $row['next_at'];
    });

    // --- C7: failed -------------------------------------------------------------
    $run('H17 C7 failed: attempts+1, last_error, next_at = now+15 мин; после 5 подряд → status error; аудит n8n', function () use ($B, $mkTask, $mkRem, $remRow, $auditLast) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $t0 = trem_now();
        $r = $B('POST', '?action=failed', ['id' => $rem['id'], 'error' => 'smtp_down']);
        $t1 = trem_now();
        eq($r['status'], 200, 'failed');
        $row = $remRow($rem['id']);
        eq([(int) $row['attempts'], $row['last_error'], $row['status']], [1, 'smtp_down', 'active'], 'attempts/error/status');
        $lo = (new DateTimeImmutable($t0))->modify('+14 minutes')->format('Y-m-d\TH:i');
        $hi = (new DateTimeImmutable($t1))->modify('+16 minutes')->format('Y-m-d\TH:i');
        ok($row['next_at'] >= $lo && $row['next_at'] <= $hi, "next_at {$row['next_at']} в [$lo, $hi]");
        $a = $auditLast('task.reminder_failed', $t['id']);
        ok($a !== null, 'аудит');
        eq([$a['actor'], $a['role']], ['n8n', 'service'], 'аудит n8n/service');
        // Доводим до 5 подряд → error.
        for ($i = 2; $i <= 5; $i++) {
            $r = $B('POST', '?action=failed', ['id' => $rem['id'], 'error' => 'smtp_down_' . $i]);
            eq($r['status'], 200, "failed #$i");
        }
        $row = $remRow($rem['id']);
        eq([(int) $row['attempts'], $row['status'], $row['last_error']], [5, 'error', 'smtp_down_5'], 'после 5 → error');
        // error не попадает в due.
        $due = $B('GET', '?due=1&limit=500')['json']['due'];
        eq(count(array_filter($due, fn($d) => $d['id'] === $rem['id'])), 0, 'error не в due');
        // failed по done → 409 not_active.
        $rem2 = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $B('POST', '?action=sent', ['id' => $rem2['id']]);
        $r = $B('POST', '?action=failed', ['id' => $rem2['id']]);
        eq([$r['status'], $r['json']['error'] ?? null], [409, 'not_active'], 'failed по done → 409');
        return 'ok';
    });

    // --- Интеграция tasks.php -----------------------------------------------------
    $run('H18 tasks.php: reminders[] в карточке и списке (active/error/done, без cancelled), пустой массив по умолчанию', function () use ($A, $TA, $mkTask, $mkRem) {
        $t = $mkTask();
        $t0 = $mkTask();
        $r1 = $mkRem($t['id'], ['fire_at' => '2031-03-05T09:00']);
        $r2 = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);   // просроченное — для done
        $r3 = $mkRem($t['id'], ['fire_at' => '2031-03-04T09:00']);   // будет cancelled
        // done через сервисный sent — здесь через БД не трогаем статус, используем C6 нельзя (нет bearer в $A) — PUT не меняет status.
        // Проще: cancelled и active проверяем здесь, done — в H19.
        $A('DELETE', '?id=' . $r3['id']);
        $card = $TA('GET', '?id=' . $t['id'])['json']['task'];
        ok(array_key_exists('reminders', $card), 'поле reminders в карточке');
        eq(array_column($card['reminders'], 'id'), [$r2['id'], $r1['id']], 'active по next_at, cancelled скрыт');
        $card0 = $TA('GET', '?id=' . $t0['id'])['json']['task'];
        eq($card0['reminders'], [], 'пустой массив');
        $list = $TA('GET', '?from=2031-03-01&to=2031-03-31')['json']['tasks'];
        $row = array_values(array_filter($list, fn($x) => $x['id'] === $t['id']))[0] ?? null;
        ok($row !== null && array_key_exists('reminders', $row), 'поле reminders в списке');
        eq(array_column($row['reminders'], 'id'), [$r2['id'], $r1['id']], 'список: те же напоминания');
        $row0 = array_values(array_filter($list, fn($x) => $x['id'] === $t0['id']))[0] ?? null;
        eq($row0['reminders'] ?? null, [], 'список: пустой массив');
        return 'ok';
    });

    $run('H19 tasks.php: close → active/error напоминания cancelled (done остаётся), reopen НЕ воскрешает', function () use ($A, $B, $TA, $mkTask, $mkRem, $remRow) {
        $t = $mkTask();
        $rActive = $mkRem($t['id'], ['fire_at' => '2031-03-05T09:00']);
        $rErr = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        for ($i = 0; $i < 5; $i++) {   // → status error
            $B('POST', '?action=failed', ['id' => $rErr['id'], 'error' => 'x']);
        }
        $rDone = $mkRem($t['id'], ['fire_at' => '2020-01-01T09:00']);
        $B('POST', '?action=sent', ['id' => $rDone['id']]);
        eq($remRow($rErr['id'])['status'], 'error', 'подготовка: error');
        eq($remRow($rDone['id'])['status'], 'done', 'подготовка: done');
        $r = $TA('POST', '?id=' . $t['id'] . '&action=close', []);
        eq($r['status'], 200, 'close');
        eq($remRow($rActive['id'])['status'], 'cancelled', 'active → cancelled');
        eq($remRow($rErr['id'])['status'], 'cancelled', 'error → cancelled');
        eq($remRow($rDone['id'])['status'], 'done', 'done остаётся done');
        $card = $TA('GET', '?id=' . $t['id'])['json']['task'];
        eq(array_column($card['reminders'], 'id'), [$rDone['id']], 'в карточке только done');
        // reopen не воскрешает.
        $r = $TA('POST', '?id=' . $t['id'] . '&action=reopen', []);
        eq($r['status'], 200, 'reopen');
        eq($remRow($rActive['id'])['status'], 'cancelled', 'reopen: cancelled не воскрес');
        eq($remRow($rErr['id'])['status'], 'cancelled', 'reopen: error-cancelled не воскрес');
        return 'ok';
    });

    $run('H20 tasks.php: DELETE (архив) → напоминания cancelled; cancelled нигде не отдаётся', function () use ($A, $TA, $mkTask, $mkRem, $remRow) {
        $t = $mkTask();
        $rem = $mkRem($t['id'], ['fire_at' => '2031-03-05T09:00']);
        $r = $TA('DELETE', '?id=' . $t['id'], []);
        eq($r['status'], 200, 'архив');
        eq($remRow($rem['id'])['status'], 'cancelled', 'архив → cancelled');
        $card = $TA('GET', '?id=' . $t['id'])['json']['task'];
        eq($card['reminders'], [], 'cancelled не отдаётся в карточке');
        $r = $A('GET', '?task_id=' . $t['id']);
        eq($r['json']['reminders'], [], 'cancelled не отдаётся в C1');
        return 'ok';
    });

    $run('H21 регрессия tasks.php: прежние поля задачи и коды ошибок не изменились (набор ключей + 1)', function () use ($TA, $mkTask) {
        $t = $mkTask();
        $old = ['id', 'title', 'description', 'start_at', 'end_at', 'priority', 'label', 'labels', 'status', 'check_state', 'version',
            'created_by', 'created_at', 'updated_at', 'closed_at', 'archived', 'assignees', 'orphan', 'watchers', 'checklist',
            'first_day', 'last_day', 'days', 'conflict', 'conflict_days', 'notes', 'occurrences', 'next_at', 'attachments',
            'links_text', 'links', 'links_n'];
        $keys = array_keys($t);
        foreach ($old as $k) {
            ok(in_array($k, $keys, true), 'поле осталось: ' . $k);
        }
        eq(array_values(array_diff($keys, $old)), ['reminders'], 'новое поле — только reminders');
        // Прежние коды ошибок на месте.
        $r = $TA('POST', '', ['title' => '', 'start_at' => '2031-03-03', 'assignees' => ['tt_ra']]);
        eq([$r['status'], $r['json']['error'] ?? null], [400, 'title_required'], 'title_required');
        $r = $TA('GET', '?id=task_nope');
        eq([$r['status'], $r['json']['error'] ?? null], [404, 'not_found'], 'not_found');
        return count($old) . ' прежних полей + reminders';
    });
} finally {
    proc_terminate($proc);
    proc_terminate($proc2);
    foreach ($cookies as $c) { @unlink($c); }
    @unlink($serverLog);
    @unlink($serverLog2);
    @unlink($migScript);
}

// Явно закрываем соединение и удаляем копию БД.
unset($pdo, $db);
@unlink($tmpDb);
@unlink($tmpDb . '-wal');
@unlink($tmpDb . '-shm');

$realDbHashAfter = is_file($realDb) ? sha1_file($realDb) : '';
$dbIntact = ($realDbHashBefore === $realDbHashAfter);

out('=== RESULTS: ' . $passed . ' passed, ' . $failed . ' failed out of ' . ($passed + $failed) . ' ===');
out('DB intact: ' . ($dbIntact ? 'YES' : 'NO'));
exit(($failed === 0 && $dbIntact) ? 0 : 1);
