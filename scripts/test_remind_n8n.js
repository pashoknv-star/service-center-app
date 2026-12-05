#!/usr/bin/env node
/* test_remind_n8n.js — сьют remindn8n (E12R-2): логика workflow «tasks-remind».
 *
 * Без внешних зависимостей. Части:
 *  1. Юнит-проверки n8n/code/tasks_remind.js (маппинг адресов, no_address, шаблон письма,
 *     sent/failed тела по CONTRACT.md C5–C7, SMTP-ошибка → failed, точка входа Code-узла).
 *  2. Статические проверки собранного n8n/tasks-remind.json (узлы, env SCAPP_BASE_URL,
 *     credentials по имени без id/секретов, связи веток) + воспроизводимость build.
 *  3. Интеграция: mock-приложение (HTTP-сервер этого же скрипта, свободный порт) отдаёт
 *     due-список и принимает sent/failed; прогон логики доказывает цепочку
 *     due → map → (send|no_address) → sent/failed и последовательность вызовов.
 *
 * Выход: строки "ok N — ..." / "FAIL N — ...", итог "RESULT: P passed, F failed". Exit 0 при F=0.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CODE_FILE = path.join(ROOT, 'n8n', 'code', 'tasks_remind.js');
const WF_FILE = path.join(ROOT, 'n8n', 'tasks-remind.json');

let passed = 0;
let failed = 0;
let seq = 0;
function check(label, cond, detail) {
  seq += 1;
  if (cond) {
    passed += 1;
    console.log(`ok ${seq} — ${label}`);
  } else {
    failed += 1;
    console.log(`FAIL ${seq} — ${label}${detail ? ' :: ' + detail : ''}`);
  }
}

// ---- загрузка n8n/code/tasks_remind.js -------------------------------------------------
// Файл — это jsCode Code-узла n8n: чистые функции + точка входа (использует $input/$ и
// top-level return, как принято в Code-узлах). Грузим через new Function: в режиме
// модуля ($input не передан) entry пропускается и выставляется module.exports;
// в режиме entry передаём поддельные $input/$ и получаем возврат Code-узла.
const code = fs.existsSync(CODE_FILE) ? fs.readFileSync(CODE_FILE, 'utf8') : null;

function loadModule() {
  const module = { exports: {} };
  const fn = new Function('module', 'exports', '$input', '$', code);
  fn(module, module.exports, undefined, undefined);
  return module.exports;
}

function runEntry(dueResp, rows) {
  const $input = {
    all: () => rows.map((r) => ({ json: r })),
    first: () => ({ json: rows.length ? rows[0] : {} }),
  };
  const $ = (name) => ({ first: () => ({ json: name === 'Get Due' ? dueResp : {} }) });
  const fn = new Function('$input', '$', 'module', code);
  return fn($input, $, undefined);
}

const TASK1 = { id: 'task_1', title: 'Проверить генератор', start_at: '2026-11-28T09:00', end_at: '2026-11-28T18:00', status: 'open' };
const TASK2 = { id: 'task_2', title: 'Закупка запчастей', start_at: '2026-11-29T10:00', end_at: '2026-11-30T12:00', status: 'open' };
const DUE = [
  { id: 'rem_1', task_id: 'task_1', rule: null, next_at: '2026-11-28T09:00', attempts: 0, task: TASK1,
    assignees: [{ employee_id: 'emp_1', full_name: 'Иванов Иван' }, { employee_id: 'emp_2', full_name: 'Петров Пётр' }] },
  { id: 'rem_2', task_id: 'task_2', rule: '0 9 * * 1-5', next_at: '2026-11-28T09:00', attempts: 1, task: TASK2,
    assignees: [{ employee_id: 'emp_3', full_name: 'Сидорова Анна' }] },
];
const ROWS = [
  { employee_id: 'emp_1', email: 'ivanov@example.com' },
  { employee_id: 'emp_3', email: 'sidorova@example.com' },
  // emp_2 — без адреса (сценарий no_address)
];

async function main() {
  // === 1. Юнит-проверки tasks_remind.js ===
  check('n8n/code/tasks_remind.js существует', code !== null, CODE_FILE);
  if (code === null) {
    console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
    process.exit(1);
  }
  let R = null;
  try {
    R = loadModule();
  } catch (e) {
    check('tasks_remind.js загружается как модуль', false, e.message);
  }
  if (R) {
    check('tasks_remind.js загружается как модуль', true);
    const fns = ['buildSubject', 'buildBody', 'addressMap', 'prepareLetters', 'sentBody', 'failedBody', 'noAddressError', 'smtpErrorText'];
    check('экспортированы все функции (' + fns.join(', ') + ')', fns.every((f) => typeof R[f] === 'function'),
      fns.filter((f) => typeof R[f] !== 'function').join(','));

    // --- шаблон письма (CONTRACT.md §Письмо) ---
    check('тема: «Напоминание: <title>»', R.buildSubject(TASK1) === 'Напоминание: Проверить генератор', R.buildSubject(TASK1));
    check('тема без названия → «(без названия)»', R.buildSubject({}) === 'Напоминание: (без названия)', R.buildSubject({}));
    const body = R.buildBody(TASK1, 'Иванов Иван');
    check('тело содержит название задачи', body.includes('Проверить генератор'));
    check('тело содержит срок start_at — end_at', body.includes('2026-11-28T09:00') && body.includes('2026-11-28T18:00'));
    check('тело содержит ФИО получателя', body.includes('Иванов Иван'));
    check('тело содержит ссылку https://scapp.domenforjob.ru/', body.includes('https://scapp.domenforjob.ru/'));
    check('тело упоминает отправителя ticket@domenforjob.ru', body.includes('ticket@domenforjob.ru'));

    // --- адресная книга ---
    const map = R.addressMap([
      { employee_id: ' emp_1 ', email: ' a@b.c ' },
      { employee_id: 'emp_1', email: 'second@b.c' },
      { employee_id: '', email: 'no-id@b.c' },
      { employee_id: 'emp_9', email: '' },
      null,
      'junk',
    ]);
    check('addressMap: маппинг employee_id → email', map.get('emp_1') === 'a@b.c');
    check('addressMap: trim полей', map.get('emp_1') === 'a@b.c');
    check('addressMap: дубликат — первый непустой wins', map.get('emp_1') !== 'second@b.c');
    check('addressMap: строки без id/email/мусор пропущены', !map.has('') && !map.has('emp_9') && map.size === 1);

    // --- prepareLetters ---
    const letters = R.prepareLetters(DUE, ROWS);
    check('prepareLetters: одно письмо = один исполнитель (2+1=3)', letters.length === 3, 'letters=' + letters.length);
    const L = Object.fromEntries(letters.map((l) => [l.reminder_id + ':' + l.employee_id, l]));
    const l11 = L['rem_1:emp_1'];
    check('письмо: поля reminder_id/task_id/employee_id/full_name/email/subject/text',
      !!l11 && l11.reminder_id === 'rem_1' && l11.task_id === 'task_1' && l11.employee_id === 'emp_1'
        && l11.full_name === 'Иванов Иван' && typeof l11.subject === 'string' && typeof l11.text === 'string');
    check('письмо: адрес найден в книге', !!l11 && l11.email === 'ivanov@example.com', l11 && l11.email);
    const l12 = L['rem_1:emp_2'];
    check('письмо: нет адреса → email=null (письмо всё равно собрано)', !!l12 && l12.email === null);
    check('письмо: тема по контракту', !!l11 && l11.subject === 'Напоминание: Проверить генератор');
    check('prepareLetters: битые напоминания/исполнители пропускаются',
      R.prepareLetters([null, { id: 5 }, { id: 'rem_x', task: {}, assignees: [{ full_name: 'X' }, null] }], ROWS).length === 0);
    check('prepareLetters: пустой due → пусто', R.prepareLetters([], ROWS).length === 0 && R.prepareLetters(null, null).length === 0);

    // --- тела sent/failed (CONTRACT C6/C7) ---
    const sb = R.sentBody('rem_1');
    check('sentBody: ровно {id}', JSON.stringify(sb) === JSON.stringify({ id: 'rem_1' }), JSON.stringify(sb));
    const fb = R.failedBody('rem_1', 'no_address:emp_2');
    check('failedBody: {id, error}', fb.id === 'rem_1' && fb.error === 'no_address:emp_2' && Object.keys(fb).length === 2);
    check('noAddressError: no_address:<employee_id>', R.noAddressError('emp_2') === 'no_address:emp_2');
    check('smtpErrorText: строка', R.smtpErrorText('connect ETIMEDOUT') === 'smtp: connect ETIMEDOUT');
    check('smtpErrorText: объект с message', R.smtpErrorText({ message: '535 auth failed' }) === 'smtp: 535 auth failed');
    check('smtpErrorText: пусто → smtp: unknown', R.smtpErrorText(null) === 'smtp: unknown' && R.smtpErrorText('') === 'smtp: unknown');

    // --- точка входа Code-узла «Prepare Letters» ---
    const items = runEntry({ success: true, due: DUE }, ROWS);
    check('entry: вернул массив items {json}', Array.isArray(items) && items.length === 3 && items.every((i) => i && typeof i.json === 'object'));
    check('entry: json совпадает с prepareLetters', JSON.stringify(items.map((i) => i.json)) === JSON.stringify(R.prepareLetters(DUE, ROWS)));
    check('entry: пустой due → []', Array.isArray(runEntry({ success: true, due: [] }, ROWS)) && runEntry({ success: true, due: [] }, ROWS).length === 0);
    check('entry: ответ без due → []', runEntry({ success: true }, ROWS).length === 0);
  }

  // === 2. Статические проверки n8n/tasks-remind.json ===
  let wf = null;
  try {
    wf = JSON.parse(fs.readFileSync(WF_FILE, 'utf8'));
  } catch (e) {
    check('n8n/tasks-remind.json существует и валиден', false, e.message);
  }
  if (wf) {
    check('n8n/tasks-remind.json существует и валиден', true);
    const nodes = wf.nodes || [];
    const byName = Object.fromEntries(nodes.map((n) => [n.name, n]));
    const trig = nodes.find((n) => n.type === 'n8n-nodes-base.scheduleTrigger');
    check('Schedule Trigger каждые 5 минут',
      !!trig && (((trig.parameters || {}).rule || {}).interval || []).some((i) => i.field === 'minutes' && i.minutesInterval === 5));
    const httpNodes = nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest');
    check('HTTP-узлов 4 (due + sent + failed×2)', httpNodes.length === 4, 'http=' + httpNodes.length);
    check('все HTTP-узлы берут базовый URL из $env.SCAPP_BASE_URL',
      httpNodes.length === 4 && httpNodes.every((n) => String((n.parameters || {}).url || '').includes('$env.SCAPP_BASE_URL')));
    check('нет хардкода базового URL в параметрах url',
      httpNodes.every((n) => !String((n.parameters || {}).url || '').includes('scapp.domenforjob.ru')));
    const getDue = byName['Get Due'];
    check('GET due=1&limit=100', !!getDue && JSON.stringify((getDue.parameters || {}).queryParameters || {}).includes('"due"')
      && JSON.stringify(getDue.parameters.queryParameters).includes('"1"'));
    check('Bearer — credential httpHeaderAuth «tasks-remind-token» без id (секрета в JSON нет)',
      httpNodes.every((n) => ((n.credentials || {}).httpHeaderAuth || {}).name === 'tasks-remind-token'
        && (n.credentials.httpHeaderAuth.id === undefined)));
    const tbl = nodes.find((n) => n.type === 'n8n-nodes-base.dataTable');
    check('Data Table «employee_email» ссылкой по имени, без данных',
      !!tbl && (((tbl.parameters || {}).dataTableId || {}).value === 'employee_email')
        && (tbl.parameters.dataTableId.mode === 'name') && (tbl.parameters.operation === 'get'));
    const send = nodes.find((n) => n.type === 'n8n-nodes-base.emailSend');
    check('Send Email: from ticket@domenforjob.ru, text-формат', !!send && send.parameters.fromEmail === 'ticket@domenforjob.ru'
      && send.parameters.emailFormat === 'text');
    check('Send Email: credential smtp «ticket-smtp» без id', !!send && ((send.credentials || {}).smtp || {}).name === 'ticket-smtp'
      && send.credentials.smtp.id === undefined);
    check('Send Email: ошибка SMTP → error-выход (continueErrorOutput)', !!send && send.onError === 'continueErrorOutput');
    check('Send Email: без атрибуции n8n', !!send && ((send.parameters.options || {}).appendAttribution === false));
    const codeNode = nodes.find((n) => n.type === 'n8n-nodes-base.code');
    check('Code-узел содержит логику tasks_remind.js', !!codeNode && String(codeNode.parameters.jsCode || '').includes('prepareLetters'));
    const con = wf.connections || {};
    const sendConn = ((con['Send Email'] || {}).main) || [];
    check('связи: Send Email успех → Mark Sent', !!sendConn[0] && sendConn[0].some((c) => c.node === 'Mark Sent'));
    check('связи: Send Email ошибка → Mark Failed (SMTP)', !!sendConn[1] && sendConn[1].some((c) => c.node === 'Mark Failed (SMTP)'));
    const ifConn = ((con['Has Address'] || {}).main) || [];
    check('связи: нет адреса → Mark Failed (no address)', !!ifConn[1] && ifConn[1].some((c) => c.node === 'Mark Failed (no address)'));
    const raw = fs.readFileSync(WF_FILE, 'utf8');
    check('grep password|secret|api_key пуст', !/password|secret|api_key/i.test(raw),
      (raw.match(/password|secret|api_key/i) || [''])[0]);
    const noAddr = byName['Mark Failed (no address)'];
    check('тело no_address по контракту (no_address:<employee_id>)',
      !!noAddr && String(noAddr.parameters.jsonBody || '').includes('no_address:'));
  }

  // build воспроизводим: пересборка не меняет закоммиченный JSON
  try {
    execFileSync('python3', ['scripts/n8n_deploy.py', 'build'], { cwd: ROOT, stdio: 'pipe' });
    const diff = execFileSync('git', ['status', '--porcelain', '--', 'n8n/'], { cwd: ROOT }).toString().trim();
    check('python3 scripts/n8n_deploy.py build воспроизводит n8n/*.json (дерево чистое)', diff === '', diff);
  } catch (e) {
    check('python3 scripts/n8n_deploy.py build воспроизводит n8n/*.json (дерево чистое)', false, String(e.message).slice(0, 200));
  }

  // === 3. Интеграция: mock-приложение (C5–C7) ===
  const TOKEN = 'remind-test-token';
  const calls = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://mock');
    const json = (st, obj) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET' && u.pathname === '/api/tasks_reminders.php' && u.searchParams.get('due') === '1') {
      if (req.headers.authorization !== 'Bearer ' + TOKEN) return json(401, { error: 'unauthorized' });
      calls.push({ kind: 'due', auth: req.headers.authorization || null, limit: u.searchParams.get('limit') });
      return json(200, { success: true, due: DUE });
    }
    if (req.method === 'POST' && u.pathname === '/api/tasks_reminders.php') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        let body = null;
        try { body = JSON.parse(raw); } catch (e) { /* оставим null */ }
        const action = u.searchParams.get('action');
        calls.push({ kind: action, auth: req.headers.authorization || null, body });
        if (req.headers.authorization !== 'Bearer ' + TOKEN) return json(401, { error: 'unauthorized' });
        if (action === 'sent') return json(200, { success: true, reminder: { id: body && body.id, status: 'done' } });
        if (action === 'failed') return json(200, { success: true, reminder: { id: body && body.id, status: 'active' } });
        return json(400, { error: 'unknown_action' });
      });
      return;
    }
    json(404, { error: 'not_found' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port;

  // C5: Bearer обязателен
  const anon = await fetch(base + '/api/tasks_reminders.php?due=1').then((r) => r.status);
  check('mock C5: без Bearer → 401', anon === 401, 'HTTP ' + anon);

  // Прогон логики workflow против mock-приложения (та же семантика, что у узлов n8n,
  // функции — из реального tasks_remind.js; SMTP подменён: emp_3 → ошибка 535).
  const post = (action, body) => fetch(base + '/api/tasks_reminders.php?action=' + action, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
    body: JSON.stringify(body),
  }).then((r) => r.json());
  const smtpSend = async (letter) => {
    if (letter.employee_id === 'emp_3') throw new Error('535 authentication failed');
    return { messageId: 'mock-' + letter.reminder_id };
  };
  const dueResp = await fetch(base + '/api/tasks_reminders.php?due=1&limit=100', { headers: { Authorization: 'Bearer ' + TOKEN } }).then((r) => r.json());
  check('mock C5: due-список получен', dueResp.success === true && Array.isArray(dueResp.due) && dueResp.due.length === 2);
  const letters = R.prepareLetters(dueResp.due, ROWS);
  for (const l of letters) {
    if (!l.email) {
      await post('failed', R.failedBody(l.reminder_id, R.noAddressError(l.employee_id)));
      continue;
    }
    try {
      await smtpSend(l);
      await post('sent', R.sentBody(l.reminder_id));
    } catch (e) {
      await post('failed', R.failedBody(l.reminder_id, R.smtpErrorText(e)));
    }
  }
  server.close();

  const seqKinds = calls.map((c) => c.kind).join(',');
  check('последовательность вызовов: due → sent → failed → failed', seqKinds === 'due,sent,failed,failed', seqKinds);
  const dueCall = calls[0];
  check('due: Bearer-токен передан, limit=100', dueCall.auth === 'Bearer ' + TOKEN && dueCall.limit === '100');
  const sent = calls.find((c) => c.kind === 'sent');
  check('C6 sent: тело ровно {id:"rem_1"}', !!sent && JSON.stringify(sent.body) === JSON.stringify({ id: 'rem_1' }),
    sent && JSON.stringify(sent.body));
  const failedCalls = calls.filter((c) => c.kind === 'failed');
  const noAddr = failedCalls.find((c) => c.body && c.body.error === 'no_address:emp_2');
  check('C7 failed no_address: {id:"rem_1", error:"no_address:emp_2"}',
    !!noAddr && noAddr.body.id === 'rem_1' && Object.keys(noAddr.body).length === 2, noAddr && JSON.stringify(noAddr.body));
  const smtpFail = failedCalls.find((c) => c.body && String(c.body.error).startsWith('smtp:'));
  check('C7 failed SMTP: {id:"rem_2", error:"smtp: 535 authentication failed"}',
    !!smtpFail && smtpFail.body.id === 'rem_2' && smtpFail.body.error === 'smtp: 535 authentication failed',
    smtpFail && JSON.stringify(smtpFail.body));
  check('все sent/failed ушли с Bearer', calls.filter((c) => c.kind !== 'due').every((c) => c.auth === 'Bearer ' + TOKEN));
  check('каждому исполнителю — своя запись (3 письма → 3 отметки)', letters.length === 3 && calls.length === 4);

  console.log(`\nRESULT: ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((e) => {
  console.log('FAIL исключение: ' + (e && e.stack ? e.stack.split('\n')[0] : e));
  console.log(`\nRESULT: ${passed} passed, ${failed + 1} failed`);
  process.exit(1);
});
