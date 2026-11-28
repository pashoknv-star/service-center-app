<?php

declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

/**
 * n8n_remind_live.php — сквозная проверка РЕАЛЬНОЙ связки «напоминания по задачам» (E12R-2):
 * приложение (C5–C7, api/tasks_reminders.php) + реальный n8n workflow «tasks-remind».
 *
 * ВНЕ gate (verify_all.sh): нужны выданные креды и сеть. Значения секретов не печатаются.
 *
 * Конфигурация (окружение; TASKS_REMIND_TOKEN также читается из ~/.config/service-center-app/dev.env):
 *   TASKS_REMIND_TOKEN  — Bearer-токен C5–C7 (обязателен);
 *   SCAPP_BASE_URL      — базовый URL приложения (default https://scapp.domenforjob.ru);
 *   N8N_API_KEY         — необязателен: если задан, проверяется наличие и активность workflow;
 *   N8N_BASE_URL        — default https://n8n.domenforjob.ru;
 *   REMIND_LIVE_WRITE=1 — полный сценарий с записью (создать задачу+напоминание «сейчас»,
 *                         дождаться цикла n8n ≤ REMIND_LIVE_WAIT сек, default 420, убрать за собой);
 *   SCAPP_ADMIN_USER / SCAPP_ADMIN_PASSWORD — учётка admin для сценария записи (без них — только C5).
 *
 * Сценарии:
 *   L1  GET ?due=1 без Bearer        → 401 (C5 auth);
 *   L2  GET ?due=1 с Bearer          → 200, {success, due:[...]} ;
 *   L3  (N8N_API_KEY) workflow «tasks-remind» существует в n8n; активность печатается (ожидается
 *       active=true на проде после активации владельцем);
 *   L4  (WRITE) admin: задача + разовое напоминание next_at=сейчас → ждём цикл n8n →
 *       статус done (письмо ушло) или active с attempts>0 (failed → см. last_error) → cleanup;
 *   L5  (WRITE) ручная проверка: письмо «Напоминание: …» в ящике получателя (печатается инструкция).
 *
 * Exit 0 — все выполненные сценарии PASS; 1 — есть FAIL; 2 — не настроено (нет токена).
 */

$base = rtrim((string) (getenv('SCAPP_BASE_URL') ?: 'https://scapp.domenforjob.ru'), '/');
$n8nBase = rtrim((string) (getenv('N8N_BASE_URL') ?: 'https://n8n.domenforjob.ru'), '/');
$token = trim((string) getenv('TASKS_REMIND_TOKEN'));
if ($token === '') {
    $devEnv = (getenv('HOME') ?: '') . '/.config/service-center-app/dev.env';
    if (is_file($devEnv)) {
        foreach (file($devEnv, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
            if ($line[0] !== '#' && strpos($line, '=') !== false) {
                [$k, $v] = explode('=', $line, 2);
                if ($k === 'TASKS_REMIND_TOKEN') {
                    $token = trim($v);
                }
            }
        }
    }
}
if ($token === '') {
    fwrite(STDERR, "не настроено: нет TASKS_REMIND_TOKEN (окружение или ~/.config/service-center-app/dev.env)\n");
    exit(2);
}
$n8nKey = trim((string) getenv('N8N_API_KEY'));
$write = getenv('REMIND_LIVE_WRITE') === '1';
$waitSec = (int) (getenv('REMIND_LIVE_WAIT') ?: 420);

$fails = 0;
$step = function (string $label, bool $ok, string $detail) use (&$fails): void {
    echo ($ok ? 'PASS ' : 'FAIL ') . $label . ' — ' . $detail . PHP_EOL;
    if (!$ok) {
        $fails++;
    }
};

function req(string $m, string $url, array $o = []): array
{
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30, CURLOPT_CUSTOMREQUEST => $m]);
    $headers = [];
    if (!empty($o['bearer'])) {
        $headers[] = 'Authorization: Bearer ' . $o['bearer'];
    }
    if (!empty($o['n8n'])) {
        $headers[] = 'X-N8N-API-KEY: ' . $o['n8n'];
    }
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
    $st = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
    curl_close($ch);
    return ['status' => $st, 'json' => json_decode((string) $raw, true)];
}

$R = $base . '/api/tasks_reminders.php';

// L1: без Bearer → 401
$r = req('GET', $R . '?due=1');
$step('L1 C5 без Bearer → 401', $r['status'] === 401, 'HTTP ' . $r['status']);

// L2: с Bearer → 200 due[]
$r = req('GET', $R . '?due=1&limit=5', ['bearer' => $token]);
$ok = $r['status'] === 200 && is_array($r['json']) && ($r['json']['success'] ?? false) === true && isset($r['json']['due']) && is_array($r['json']['due']);
$step('L2 C5 с Bearer → 200 {success, due[]}', $ok, 'HTTP ' . $r['status'] . ', due=' . (isset($r['json']['due']) ? count($r['json']['due']) : '?'));

// L3: workflow в n8n (опционально)
if ($n8nKey !== '') {
    $r = req('GET', $n8nBase . '/api/v1/workflows?limit=250', ['n8n' => $n8nKey]);
    $wf = null;
    foreach (($r['json']['data'] ?? []) as $w) {
        if (($w['name'] ?? '') === 'tasks-remind') {
            $wf = $w;
        }
    }
    $step('L3 workflow «tasks-remind» в n8n', $wf !== null, $wf === null ? 'не найден' : 'id=' . $wf['id'] . ', active=' . var_export($wf['active'] ?? null, true) . ' (для прогона нужен active=true — активация владельцем после настройки credentials)');
}

// L4/L5: полный сценарий с записью
if ($write) {
    $user = (string) getenv('SCAPP_ADMIN_USER');
    $pass = (string) getenv('SCAPP_ADMIN_PASSWORD');
    if ($user === '' || $pass === '') {
        $step('L4 сценарий записи', false, 'нужны SCAPP_ADMIN_USER/SCAPP_ADMIN_PASSWORD');
    } else {
        $cookie = sys_get_temp_dir() . '/remind_live_cj_' . getmypid();
        $lg = req('POST', $base . '/api/login.php', ['cookie' => $cookie, 'body' => ['username' => $user, 'password' => $pass]]);
        $step('L4 login admin', $lg['status'] === 200, 'HTTP ' . $lg['status']);
        $T = $base . '/api/tasks.php';
        $now = date('Y-m-d\TH:i');
        $taskId = null;
        $remId = null;
        try {
            $r = req('POST', $T, ['cookie' => $cookie, 'body' => ['title' => 'remind-live ' . $now, 'start_at' => $now, 'end_at' => $now]]);
            $taskId = $r['json']['task']['id'] ?? null;
            $step('L4 задача создана', $r['status'] === 201 && is_string($taskId), 'HTTP ' . $r['status']);
            if (is_string($taskId)) {
                $r = req('POST', $R, ['cookie' => $cookie, 'body' => ['task_id' => $taskId, 'fire_at' => $now]]);
                $remId = $r['json']['reminder']['id'] ?? null;
                $step('L4 разовое напоминание создано (fire_at=сейчас)', in_array($r['status'], [200, 201], true) && is_string($remId), 'HTTP ' . $r['status']);
            }
            if (is_string($remId)) {
                echo 'ждём цикл n8n (schedule 5 мин) до ' . $waitSec . ' с…' . PHP_EOL;
                $st = 'active';
                $t0 = time();
                while (time() - $t0 < $waitSec) {
                    sleep(15);
                    $g = req('GET', $R . '?task_id=' . urlencode($taskId), ['cookie' => $cookie]);
                    foreach (($g['json']['reminders'] ?? []) as $rem) {
                        if (($rem['id'] ?? '') === $remId) {
                            $st = (string) $rem['status'];
                            if ($st === 'active' && (int) ($rem['attempts'] ?? 0) > 0) {
                                $st = 'active(attempts=' . $rem['attempts'] . ', last_error=' . ($rem['last_error'] ?? '?') . ')';
                            }
                        }
                    }
                    if ($st !== 'active') {
                        break;
                    }
                }
                $step('L4 цикл n8n: напоминание обработано', strpos($st, 'done') === 0 || strpos($st, 'active(attempts=') === 0, 'status=' . $st . ' (done = письмо отправлено, C6; attempts>0 = C7 failed, см. last_error)');
                echo 'L5 ручная проверка: в ящике получателя (адресная книга n8n employee_email) должно быть письмо' . PHP_EOL;
                echo '    «Напоминание: remind-live ' . $now . '» от ticket@domenforjob.ru.' . PHP_EOL;
            }
        } finally {
            // cleanup: отменить напоминание и архивировать задачу (мягко, след в audit_log)
            if (is_string($remId)) {
                req('DELETE', $R . '?id=' . urlencode($remId), ['cookie' => $cookie]);
            }
            if (is_string($taskId)) {
                req('DELETE', $T . '?id=' . urlencode($taskId), ['cookie' => $cookie]);
            }
            @unlink($cookie);
        }
    }
}

echo $fails === 0 ? 'REMIND LIVE: ALL PASSED' . PHP_EOL : "REMIND LIVE: $fails FAILED" . PHP_EOL;
exit($fails === 0 ? 0 : 1);
