<?php

declare(strict_types=1);

/**
 * tasks_reminders.php — напоминания по задачам (E12R-1, schema v16).
 *
 * Контракт: reports/E12_REMIND/specs/CONTRACT.md (binding).
 *
 * C1  GET  ?task_id=        — список напоминаний задачи (любая роль, auth)
 * C2  POST                  — создать (admin)
 * C3  PUT  ?id=             — правка (admin, version обязателен)
 * C4  DELETE ?id=           — снятие (admin, status→cancelled)
 * C5  GET  ?due=1&limit=    — просроченные (Bearer TASKS_REMIND_TOKEN)
 * C6  POST ?action=sent     — отметка «отправлено» (Bearer)
 * C7  POST ?action=failed   — отметка «не доставлено» (Bearer)
 *
 * Аудит: task.reminder_create / _update / _cancel / _sent / _failed.
 */

require_once __DIR__ . '/helpers.php';
require_once __DIR__ . '/db.php';
require_once __DIR__ . '/cron_expr.php';

handleOptions();

$db  = Database::getInstance();
$pdo = $db->getPDO();
$db->migrate();

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
$action = $_GET['action'] ?? null;
$isDue  = !empty($_GET['due']);

// -------------------------------------------------------------------------
// Маршрутизация: сервисные vs пользовательские эндпоинты
// -------------------------------------------------------------------------
$isServiceEndpoint = $isDue || $action === 'sent' || $action === 'failed';

if ($isServiceEndpoint) {
    // --- Bearer-авторизация (по образцу api/vacation_import.php:43–63) ---
    $envToken = getenv('TASKS_REMIND_TOKEN');
    $envToken = is_string($envToken) && $envToken !== '' ? $envToken : '';

    if ($envToken === '') {
        sendJson(['error' => 'disabled'], 403);
    }

    $authHeader = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
    $providedToken = '';
    if (preg_match('/^Bearer\s+(.+)$/i', $authHeader, $m)) {
        $providedToken = trim($m[1]);
    }

    if ($providedToken === '' || !hash_equals($envToken, $providedToken)) {
        sendJson(['error' => 'unauthorized'], 401);
    }

    // C5: GET ?due=1
    if ($isDue && $method === 'GET') {
        $limit = isset($_GET['limit']) ? min((int) $_GET['limit'], 500) : 100;
        if ($limit < 1) { $limit = 100; }

        $nowLocal = trem_local_now();
        $stmt = $pdo->prepare(
            "SELECT r.id, r.task_id, r.rule, r.next_at, r.attempts
             FROM task_reminders r
             WHERE r.status = 'active' AND r.next_at <= :now
             ORDER BY r.next_at
             LIMIT :lim"
        );
        $stmt->bindValue(':now', $nowLocal, PDO::PARAM_STR);
        $stmt->bindValue(':lim', $limit, PDO::PARAM_INT);
        $stmt->execute();
        $rows = $stmt->fetchAll(PDO::FETCH_ASSOC);

        $out = [];
        foreach ($rows as $r) {
            $task = trem_task_summary($pdo, $r['task_id']);
            $assignees = trem_task_assignees($pdo, $r['task_id']);
            $out[] = [
                'id'        => $r['id'],
                'task_id'   => $r['task_id'],
                'rule'      => $r['rule'],
                'next_at'   => $r['next_at'],
                'attempts'  => (int) $r['attempts'],
                'task'      => $task,
                'assignees' => $assignees,
            ];
        }
        sendJson(['success' => true, 'due' => $out]);
    }

    // C6: POST ?action=sent
    if ($action === 'sent' && $method === 'POST') {
        $body = getJsonBody();
        $remId = $body['id'] ?? null;
        if (!is_string($remId) || $remId === '') {
            sendJson(['error' => 'invalid_id'], 400);
        }
        $rem = trem_get($pdo, $remId);
        if ($rem === null) {
            sendJson(['error' => 'reminder_not_found'], 404);
        }
        if ($rem['status'] !== 'active') {
            sendJson(['error' => 'not_active'], 409);
        }
        $nowLocal = trem_local_now();
        $ts = now();
        if ($rem['rule'] === null) {
            // Разовое → done.
            $upd = $pdo->prepare(
                "UPDATE task_reminders SET status = 'done', attempts = 0, last_sent_at = :ls, last_error = NULL,
                 updated_at = :ts, version = version + 1 WHERE id = :id"
            );
            $upd->execute([':ls' => $ts, ':ts' => $ts, ':id' => $remId]);
        } else {
            // Повторяющееся → next_at = cron_next(rule, now).
            $nextAt = cron_next($rem['rule'], $nowLocal);
            $upd = $pdo->prepare(
                "UPDATE task_reminders SET next_at = :na, attempts = 0, last_sent_at = :ls, last_error = NULL,
                 updated_at = :ts, version = version + 1 WHERE id = :id"
            );
            $upd->execute([':na' => $nextAt, ':ls' => $ts, ':ts' => $ts, ':id' => $remId]);
        }
        audit($pdo, 'task.reminder_sent', 'n8n', 'service', 'task', $rem['task_id'], ['reminder_id' => $remId]);
        sendJson(['success' => true, 'reminder' => trem_format(trem_get($pdo, $remId))]);
    }

    // C7: POST ?action=failed
    if ($action === 'failed' && $method === 'POST') {
        $body = getJsonBody();
        $remId = $body['id'] ?? null;
        if (!is_string($remId) || $remId === '') {
            sendJson(['error' => 'invalid_id'], 400);
        }
        $rem = trem_get($pdo, $remId);
        if ($rem === null) {
            sendJson(['error' => 'reminder_not_found'], 404);
        }
        if ($rem['status'] !== 'active') {
            sendJson(['error' => 'not_active'], 409);
        }
        $nowLocal = trem_local_now();
        $ts = now();
        $attempts = (int) $rem['attempts'] + 1;
        $lastError = isset($body['error']) && is_string($body['error']) ? $body['error'] : null;
        // next_at = now + 15 минут.
        $nextAt = (new DateTimeImmutable($nowLocal))->modify('+15 minutes')->format('Y-m-d\TH:i');
        $newStatus = $attempts >= 5 ? 'error' : 'active';
        $upd = $pdo->prepare(
            "UPDATE task_reminders SET status = :st, attempts = :att, last_error = :le, next_at = :na,
             last_sent_at = NULL, updated_at = :ts, version = version + 1 WHERE id = :id"
        );
        $upd->execute([':st' => $newStatus, ':att' => $attempts, ':le' => $lastError, ':na' => $nextAt, ':ts' => $ts, ':id' => $remId]);
        audit($pdo, 'task.reminder_failed', 'n8n', 'service', 'task', $rem['task_id'], ['reminder_id' => $remId, 'error' => $lastError, 'attempts' => $attempts]);
        sendJson(['success' => true, 'reminder' => trem_format(trem_get($pdo, $remId))]);
    }

    sendJson(['error' => 'invalid_action'], 400);
}

// -------------------------------------------------------------------------
// Пользовательские эндпоинты (C1–C4): сессионная авторизация
// -------------------------------------------------------------------------
require_once __DIR__ . '/auth.php';

$user = current_user();
if ($user === null) {
    sendJson(['error' => 'unauthorized'], 401);
}
$role = user_role($user);
$username = (string) ($user['username'] ?? 'unknown');

// C1: GET ?task_id=
if ($method === 'GET' && isset($_GET['task_id'])) {
    $taskId = (string) $_GET['task_id'];
    $task = trem_task_row($pdo, $taskId);
    if ($task === null) {
        sendJson(['error' => 'task_not_found'], 404);
    }
    sendJson(['success' => true, 'reminders' => trem_list_for_task($pdo, $taskId)]);
}

// C2–C4: только admin.
if ($role !== 'admin') {
    sendJson(['error' => 'forbidden'], 403);
}

// C2: POST (создание)
if ($method === 'POST' && !isset($_GET['id'])) {
    $body = getJsonBody();
    $taskId = $body['task_id'] ?? null;
    if (!is_string($taskId) || $taskId === '') {
        sendJson(['error' => 'invalid_task'], 400);
    }
    $task = trem_task_row($pdo, $taskId);
    if ($task === null) {
        sendJson(['error' => 'task_not_found'], 404);
    }
    if ($task['status'] === 'closed' || (int) $task['archived'] === 1) {
        sendJson(['error' => 'task_closed'], 409);
    }

    $fireAt = $body['fire_at'] ?? null;
    if (!trem_valid_datetime($fireAt)) {
        sendJson(['error' => 'invalid_fire_at'], 400);
    }

    $rule = array_key_exists('rule', $body) ? $body['rule'] : null;
    if ($rule !== null) {
        if (!is_string($rule)) {
            sendJson(['error' => 'invalid_rule'], 400);
        }
        trem_validate_rule($rule);
    }

    // Вычисляем next_at.
    $nowLocal = trem_local_now();
    $nextAt = trem_compute_next_at($fireAt, $rule, $nowLocal);

    $id = genId('rem_');
    $ts = now();
    $stmt = $pdo->prepare(
        "INSERT INTO task_reminders (id, task_id, fire_at, rule, next_at, status, attempts, created_by, created_at, updated_at, version)
         VALUES (:id, :tid, :fa, :ru, :na, 'active', 0, :cb, :ts, :ts, 1)"
    );
    $stmt->execute([
        ':id'  => $id,
        ':tid' => $taskId,
        ':fa'  => $fireAt,
        ':ru'  => $rule,
        ':na'  => $nextAt,
        ':cb'  => $username,
        ':ts'  => $ts,
    ]);
    audit($pdo, 'task.reminder_create', $username, $role, 'task', $taskId, ['reminder_id' => $id, 'fire_at' => $fireAt, 'rule' => $rule]);
    sendJson(['success' => true, 'reminder' => trem_format(trem_get($pdo, $id))], 201);
}

// C3: PUT ?id=
if ($method === 'PUT' && isset($_GET['id'])) {
    $remId = (string) $_GET['id'];
    $rem = trem_get($pdo, $remId);
    if ($rem === null || $rem['status'] === 'cancelled') {
        sendJson(['error' => 'reminder_not_found'], 404);
    }
    $body = getJsonBody();
    $ver = $body['version'] ?? null;
    if ($ver === null) {
        sendJson(['error' => 'version_required'], 400);
    }
    if ((int) $ver !== (int) $rem['version']) {
        sendJson(['error' => 'VERSION_CONFLICT'], 409);
    }

    // Проверяем задачу.
    $task = trem_task_row($pdo, $rem['task_id']);
    if ($task !== null && ($task['status'] === 'closed' || (int) $task['archived'] === 1)) {
        sendJson(['error' => 'task_closed'], 409);
    }

    $changed = false;
    $newFireAt = $rem['fire_at'];
    $newRule = $rem['rule'];
    if (array_key_exists('fire_at', $body)) {
        if (!trem_valid_datetime($body['fire_at'])) {
            sendJson(['error' => 'invalid_fire_at'], 400);
        }
        if ($body['fire_at'] !== $rem['fire_at']) {
            $newFireAt = $body['fire_at'];
            $changed = true;
        }
    }
    if (array_key_exists('rule', $body)) {
        $ruleVal = $body['rule'];
        if ($ruleVal !== null) {
            if (!is_string($ruleVal)) {
                sendJson(['error' => 'invalid_rule'], 400);
            }
            trem_validate_rule($ruleVal);
        }
        if ($ruleVal !== $rem['rule']) {
            $newRule = $ruleVal;
            $changed = true;
        }
    }

    if (!$changed) {
        sendJson(['success' => true, 'unchanged' => true, 'reminder' => trem_format($rem)]);
    }

    $nowLocal = trem_local_now();
    $nextAt = trem_compute_next_at($newFireAt, $newRule, $nowLocal);
    $ts = now();

    $upd = $pdo->prepare(
        "UPDATE task_reminders SET fire_at = :fa, rule = :ru, next_at = :na,
         updated_at = :ts, version = version + 1 WHERE id = :id AND version = :v"
    );
    $upd->execute([':fa' => $newFireAt, ':ru' => $newRule, ':na' => $nextAt, ':ts' => $ts, ':id' => $remId, ':v' => (int) $rem['version']]);
    if ($upd->rowCount() !== 1) {
        sendJson(['error' => 'VERSION_CONFLICT'], 409);
    }
    audit($pdo, 'task.reminder_update', $username, $role, 'task', $rem['task_id'], [
        'reminder_id' => $remId, 'fire_at' => $newFireAt, 'rule' => $newRule,
    ]);
    sendJson(['success' => true, 'reminder' => trem_format(trem_get($pdo, $remId))]);
}

// C4: DELETE ?id=
if ($method === 'DELETE' && isset($_GET['id'])) {
    $remId = (string) $_GET['id'];
    $rem = trem_get($pdo, $remId);
    if ($rem === null || $rem['status'] === 'cancelled') {
        sendJson(['error' => 'reminder_not_found'], 404);
    }
    $ts = now();
    $pdo->prepare("UPDATE task_reminders SET status = 'cancelled', updated_at = :ts, version = version + 1 WHERE id = :id")
        ->execute([':ts' => $ts, ':id' => $remId]);
    audit($pdo, 'task.reminder_cancel', $username, $role, 'task', $rem['task_id'], ['reminder_id' => $remId]);
    sendJson(['success' => true]);
}

sendJson(['error' => 'invalid_action'], 400);

// =========================================================================
// Вспомогательные функции
// =========================================================================

/** Текущее локальное время +05, 'Y-m-d\TH:i' (минутная гранулярность, как tasks.start_at). */
function trem_local_now(): string
{
    return (new DateTimeImmutable('now', new DateTimeZone('UTC')))
        ->setTimezone(new DateTimeZone('+05:00'))->format('Y-m-d\TH:i');
}

/** Валидация datetime строки 'YYYY-MM-DDTHH:MM'. */
function trem_valid_datetime(mixed $v): bool
{
    if (!is_string($v)) { return false; }
    $dt = DateTimeImmutable::createFromFormat('!Y-m-d\TH:i', $v);
    return $dt !== false && $dt->format('Y-m-d\TH:i') === $v;
}

/** Валидация cron-правила: бросает sendJson(400) при ошибке. */
function trem_validate_rule(string $rule): void
{
    try {
        // Проверяем парсер И достижимость (cron_next бросит исключение для 0 0 31 2 *).
        cron_next($rule, '2026-01-01T00:00');
    } catch (CronInvalidRuleException $e) {
        sendJson(['error' => 'invalid_rule'], 400);
    }
}

/** Вычисление next_at: rule ? cron_next(rule, now) : fire_at; повтор с fire_at в будущем: next_at = fire_at. */
function trem_compute_next_at(string $fireAt, ?string $rule, string $nowLocal): string
{
    if ($rule === null) {
        // Разовое: next_at = fire_at всегда (даже в прошлом — заберётся ближайшим циклом).
        return $fireAt;
    }
    // Повторяющееся: если fire_at в будущем (строго после now) → fire_at; иначе cron_next(rule, now).
    if ($fireAt > $nowLocal) {
        return $fireAt;
    }
    return cron_next($rule, $nowLocal);
}

/** Получить напоминание по id (raw row). */
function trem_get(PDO $pdo, string $id): ?array
{
    $stmt = $pdo->prepare("SELECT * FROM task_reminders WHERE id = :id");
    $stmt->execute([':id' => $id]);
    $r = $stmt->fetch(PDO::FETCH_ASSOC);
    return $r ?: null;
}

/** Формат для API-ответа. */
function trem_format(?array $row): ?array
{
    if ($row === null) { return null; }
    return [
        'id'           => $row['id'],
        'task_id'      => $row['task_id'],
        'fire_at'      => $row['fire_at'],
        'rule'         => $row['rule'],
        'next_at'      => $row['next_at'],
        'status'       => $row['status'],
        'attempts'     => (int) $row['attempts'],
        'last_sent_at' => $row['last_sent_at'],
        'last_error'   => $row['last_error'],
        'created_by'   => $row['created_by'],
        'created_at'   => $row['created_at'],
        'updated_at'   => $row['updated_at'],
        'version'      => (int) $row['version'],
    ];
}

/** Список напоминаний задачи для API (без cancelled, по next_at). */
function trem_list_for_task(PDO $pdo, string $taskId): array
{
    $stmt = $pdo->prepare(
        "SELECT * FROM task_reminders WHERE task_id = :tid AND status != 'cancelled' ORDER BY next_at"
    );
    $stmt->execute([':tid' => $taskId]);
    return array_map('trem_format', $stmt->fetchAll(PDO::FETCH_ASSOC));
}

/** Строка задачи (для проверки существования и статуса). */
function trem_task_row(PDO $pdo, string $taskId): ?array
{
    $stmt = $pdo->prepare("SELECT id, status, archived FROM tasks WHERE id = :id");
    $stmt->execute([':id' => $taskId]);
    $r = $stmt->fetch(PDO::FETCH_ASSOC);
    return $r ?: null;
}

/** Краткие данные задачи для C5 due. */
function trem_task_summary(PDO $pdo, string $taskId): array
{
    $stmt = $pdo->prepare("SELECT id, title, description, start_at, end_at, priority, status FROM tasks WHERE id = :id");
    $stmt->execute([':id' => $taskId]);
    $r = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!$r) {
        return ['id' => $taskId, 'title' => '', 'description' => '', 'start_at' => '', 'end_at' => null, 'priority' => null, 'status' => '', 'checklist' => []];
    }
    $stmt = $pdo->prepare('SELECT text, done FROM task_checklist WHERE task_id = :id ORDER BY sort_order, id');
    $stmt->execute([':id' => $taskId]);
    $checklist = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $checklist[] = ['text' => $row['text'], 'done' => (bool) $row['done']];
    }
    return [
        'id' => $r['id'],
        'title' => $r['title'],
        'description' => $r['description'] ?? '',
        'start_at' => $r['start_at'],
        'end_at' => $r['end_at'],
        'priority' => (int) $r['priority'],
        'status' => $r['status'],
        'checklist' => $checklist,
    ];
}

/** Исполнители задачи (только assignee, без watcher) для C5 due: employee_id + full_name. */
function trem_task_assignees(PDO $pdo, string $taskId): array
{
    $stmt = $pdo->prepare(
        "SELECT ta.employee_id,
                COALESCE(NULLIF(ta.full_name_snapshot, ''), e.full_name) AS full_name
         FROM task_assignees ta
         LEFT JOIN employees e ON e.id = ta.employee_id
         WHERE ta.task_id = :tid AND ta.role = 'assignee'"
    );
    $stmt->execute([':tid' => $taskId]);
    $out = [];
    foreach ($stmt->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[] = ['employee_id' => $r['employee_id'], 'full_name' => $r['full_name']];
    }
    return $out;
}
