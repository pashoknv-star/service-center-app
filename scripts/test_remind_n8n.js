#!/usr/bin/env node
/* remindn8n: pure logic, generated graph, and offline workflow cycles (C5–C7). */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const ROOT = path.resolve(__dirname, '..');
const CODE = path.join(ROOT, 'n8n/code/tasks_remind.js');
const EXPORT = path.join(ROOT, 'n8n/tasks-remind.json');
const code = fs.readFileSync(CODE, 'utf8');
const mod = { exports: {} };
new Function('module', code)(mod);
const R = mod.exports;
let pass = 0;
let fail = 0;
function check(label, test) {
  try {
    if (!test()) throw new Error('assertion failed');
    console.log(`ok ${++pass + fail} — ${label}`);
  } catch (e) {
    console.log(`FAIL ${pass + ++fail} — ${label}: ${e.message}`);
  }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const throws = (fn, re) => { try { fn(); return false; } catch (e) { return re.test(e.message); } };
const task = { id: 't_fixture', title: 'Тестовая задача', description: '  Проверить документы\nПодписать акт  ', start_at: '2026-12-24T10:00', end_at: '2026-12-24T18:00', priority: 2, checklist: [{ text: 'Проверить', done: true }, { text: 'Отправить', done: false }] };
const a = { employee_id: 'a', full_name: 'Тестовый А' };
const b = { employee_id: 'b' };
const c = { employee_id: 'c' };
const reminder = { id: 'rem_fixture', task_id: task.id, next_at: '2026-12-24T10:00', attempts: 0, rule: null, task, assignees: [a,b] };
const addresses = [a,b,c].map(x => ({ employee_id: x.employee_id, email: `${x.employee_id}@example.test` }));
const book = R.addressMap(addresses);
const now = Date.UTC(2026, 11, 24, 5);
const minute = 60_000;
const key = `${reminder.id}|${reminder.next_at}`;
const stateColumns = ['key', 'reminder_id', 'ok', 'err', 'att', 'retry_from', 'retry_to'];
const stamp = '2026-12-24T01:02:03.000Z';
const stateFields = { key, reminder_id: reminder.id, ok: 'a', err: 'no_address:b', att: '0', retry_from: '2026-12-24T10:10', retry_to: '2026-12-24T10:20' };
const state = { ...stateFields, id: 1, createdAt: stamp, updatedAt: stamp };
const retried = { ...reminder, attempts: 1, next_at: '2026-12-24T10:15' };
const outcome = (employee_id, error = '') => ({ employee_id, error });
const plan = (r = reminder, rows = [], addr = book) => R.planReminder(r, addr, rows);

check('тема по контракту', () => R.buildSubject(task) === 'Напоминание: Тестовая задача');
check('тема без названия', () => R.buildSubject({}) === 'Напоминание: (без названия)');
check('письмо: блок полей, человекочитаемый срок и чек-лист', () => {
  const body = R.buildBody(task, a.full_name);
  return body.includes('Напоминание по задаче.\n\nНазвание: Тестовая задача')
    && body.includes('Описание: Проверить документы\nПодписать акт')
    && body.includes('Срок: 24.12.2026, 10:00 – 18:00')
    && body.includes('Приоритет: Обычный')
    && body.includes('Чек-лист (выполнено 1 из 2):\n    ☑ Проверить\n    ☐ Отправить')
    && body.includes(a.full_name) && body.includes(R.APP_LINK) && body.includes(R.MAIL_FROM)
    && !body.includes('2026-12-24T');
});
check('срок: дата без времени, без end_at и разные даты', () =>
  R.fmtWhen({ start_at: '2026-12-24' }) === '24.12.2026'
  && R.fmtWhen({ start_at: '2026-12-24T10:00' }) === '24.12.2026, 10:00'
  && R.fmtWhen({ start_at: '2026-12-24T10:00', end_at: '2026-12-26T18:00' }) === '24.12.2026, 10:00 – 26.12.2026, 18:00');
check('старый API и пустые поля: строки описания/приоритета/чек-листа опущены', () => {
  const body = R.buildBody({ title: 'Старая задача', start_at: '2026-12-24T10:00' }, 'Тест');
  return body.includes('Срок: 24.12.2026, 10:00') && !body.includes('Описание:')
    && !body.includes('Приоритет:') && !body.includes('Чек-лист (') && !body.includes('2026-12-24T');
});
check('срок: непарсибельные значения показываются как есть', () =>
  R.fmtWhen({ start_at: 'strangeTvalue' }) === 'strangeTvalue'
  && R.fmtWhen({ start_at: '2026-12-24T10:00', end_at: 'brokenTend' }) === '24.12.2026, 10:00 – brokenTend');
check('приоритет: известные подписи и пропуск неизвестного', () =>
  [1, 2, 3, 0, null].map(x => R.priorityText(x)).join('|') === 'Высокий|Обычный|Низкий||');
check('чек-лист без массива или с пустым списком опускается', () =>
  R.checklistLines(null) === '' && R.checklistLines([]) === ''
  && !R.buildBody({ title: 'Без чек-листа', start_at: '2026-12-24' }, 'Тест').includes('Чек-лист ('));
check('адресная книга: trim, первый адрес, пропуск мусора', () => eq([...R.addressMap([
  null, 'junk', { employee_id: ' a ', email: ' x@example.test ' }, ...addresses, {},
])], [['a', 'x@example.test'], ...[...book].slice(1)]));
check('SMTP: строка / объект / запасной текст', () => eq(['rejected', { message: 'rejected' }, null].map(R.smtpErrorText),
  ['smtp: rejected', 'smtp: rejected', 'smtp: unknown']));
check('тела C6/C7', () => eq(R.sentBody('r'), { id: 'r' }) && eq(R.failedBody('r', 'x'), { id: 'r', error: 'x' }));
check('совместимый экспорт prepareLetters: письмо с адресом и план с email=null', () =>
  eq(R.prepareLetters([reminder], addresses.slice(0,1)).map(l => [l.task_id, l.employee_id, l.email]),
    [[task.id, 'a', 'a@example.test'], [task.id, 'b', null]]));
check('prepareLetters: мусорные записи не порождают письма', () =>
  eq(R.prepareLetters([null, {}, { id: 'r', assignees: [null, {}, { employee_id: '' }] }], addresses), []));
check('парсинг +05 без TZ сервера, включая смену даты', () => R.parseWall05(reminder.next_at) === now
  && R.parseWall05('2026-12-25T00:01') === Date.UTC(2026, 11, 24, 19, 1));
check('парсинг: отвергает несуществующую дату и явный offset', () => ['2026-02-30T10:00', '2026-12-24T10:00Z', ''].every(x => Number.isNaN(R.parseWall05(x))));
check('resolveFiring: новая серия', () => eq(R.resolveFiring(reminder, []), { key, ok: [] }));
check('resolveFiring: точный ключ после потери ack', () => eq(R.resolveFiring(reminder, [state]), { key, ok: ['a'] }));
check('resolveFiring: потеря ack в цикле-продолжении — точный ключ текущего срабатывания (без retry window)', () => {
  const saved = { ...state, key: `${retried.id}|${retried.next_at}`, att: '1', retry_from: '', retry_to: '' };
  return eq(R.resolveFiring(retried, [saved]), { key: saved.key, ok: ['a'] })
    && eq(R.resolveFiring({ ...retried, next_at: state.retry_to }, [saved]).ok, []);
});
check('resolveFiring: продолжение по окну, включая обе границы; ключ серии — текущее срабатывание', () => [state.retry_from,retried.next_at,state.retry_to]
  .every(next_at => eq(R.resolveFiring({ ...retried, next_at }, [state]), { key: `${retried.id}|${next_at}`, ok: ['a'] })));
check('resolveFiring: C3 вне окна с сохранённым attempts начинает новую серию', () => {
  const edited = { ...retried, next_at: '2026-12-24T10:21' };
  return eq(R.resolveFiring(edited, [state]), { key: `${edited.id}|${edited.next_at}`, ok: [] });
});
check('resolveFiring: in-window при том же attempts не retry', () => R.resolveFiring({ ...retried, attempts: 2 }, [state]).ok.length === 0);
check('resolveFiring: последняя валидная строка, мусор и чужие id игнорируются', () => eq(R.resolveFiring(reminder, [
  state, null, 'junk', {}, { ...state, reminder_id: 'other', updatedAt: '2026-12-24T03:02:03.000Z' },
  { ...state, ok: 'b,b,, c ', updatedAt: '2026-12-24T02:02:03.000Z' },
]), { key, ok: ['b','c'] }));
check('resolveFiring: не использует старую совпавшую строку вместо свежей серии', () => R.resolveFiring(reminder, [state,
  { ...state, key: `${reminder.id}|${retried.next_at}`, updatedAt: '2026-12-24T02:02:03.000Z' },
]).ok.length === 0);
check('resolveFiring: при равной updatedAt побеждает больший числовой id', () => {
  const older = { ...state, id: 9, ok: 'b' };
  const newer = { ...state, id: '10' };
  return [[older, newer], [newer, older]].every(rows => eq(R.resolveFiring(reminder, rows).ok, ['a']));
});
check('resolveFiring: при равной updatedAt нечисловые id сравниваются как строки', () => {
  const older = { ...state, id: 'row-a', ok: 'b' };
  const newer = { ...state, id: 'row-z' };
  return [[older, newer], [newer, older]].every(rows => eq(R.resolveFiring(reminder, rows).ok, ['a']));
});
check('resolveFiring: без updatedAt читается createdAt', () =>
  eq(R.resolveFiring(reminder, [{ ...stateFields, id: 1, createdAt: stamp }]).ok, ['a']));
check('resolveFiring: непарсимое updatedAt заменяется createdAt при сравнении', () =>
  eq(R.resolveFiring(reminder, [state, { ...state, ok: 'b', updatedAt: 'garbage', createdAt: '2026-12-24T01:02:04.000Z' }]).ok, ['b']));
check('resolveFiring: строка с двумя непарсимыми датами пропускается', () =>
  eq(R.resolveFiring(reminder, [{ ...state, updatedAt: 'garbage', createdAt: 'invalid' }]), { key, ok: [] }));
check('resolveFiring: строка SQLite без offset сравнивается как UTC', () =>
  eq(R.resolveFiring(reminder, [state, { ...state, id: 2, ok: 'b', updatedAt: '2026-12-24 01:02:02.999' }]).ok, ['a'])
  && eq(R.resolveFiring(reminder, [state, { ...state, id: 1, ok: 'b', updatedAt: '2026-12-24 01:02:04' }]).ok, ['b']));
check('resolveFiring: нормализованный Date сохраняет миллисекунды', () =>
  eq(R.resolveFiring(reminder, [state, { ...state, ok: 'b', updatedAt: new Date('2026-12-24T01:02:03.001Z') }]).ok, ['b']));
check('plan: сырые assignees → уникальные непустые id, письмо только с адресом', () => {
  const p = plan({ ...reminder, assignees: [a, { employee_id: ' a ' }, null, { employee_id: ' ' }, b] }, [], R.addressMap(addresses.slice(0,1)));
  return eq(p.expected, ['a','b']) && eq(p.letters.map(l => l.employee_id), ['a']) && eq(p.failures, ['no_address:b']);
});
check('plan: повтор пропускает доставленного и использует fallback для имени', () => {
  const p = plan(retried, [state]);
  return eq(p.letters.map(l => [l.employee_id, l.full_name, l.email]), [['b','b','b@example.test']]);
});
check('summarize: два успеха → один sent', () => {
  const s = R.summarizeReminder(plan(), [outcome('a'), outcome('b')]);
  return s.action === 'sent' && s.error === '' && eq(s.ok, ['a','b']);
});
check('summarize: no_address + два одинаковых SMTP + успешный ранее → один полный failed', () => {
  const p = plan({ ...retried, assignees: [a,b,c,{ employee_id: 'd' }] }, [state]);
  const s = R.summarizeReminder(p, [outcome('b', 'smtp: refused'), outcome('c', 'smtp: refused')]);
  return s.action === 'failed' && s.error === 'no_address:d; smtp: refused' && eq(s.ok, ['a']);
});
check('summarize: нет получателей → no_recipients', () => R.summarizeReminder(plan({ ...reminder, assignees: [] }), []).error === 'no_recipients');
check('summarize: повтор C6 без писем', () => R.summarizeReminder(plan(reminder, [{ ...state, ok: 'a,b' }]), []).action === 'sent');
check('summarize: пропажа/дублирование SMTP-результата не даёт ложный C6', () =>
  [[outcome('b')], [outcome('a'), outcome('a'), outcome('b')]].every(xs => throws(() => R.summarizeReminder(plan(), xs), /SMTP/)));
check('stateRow: C7 окно +10/+20 мин, wall +05, att до C7, все поля string', () => {
  const s = R.summarizeReminder(plan(reminder, [], R.addressMap(addresses.slice(0,1))), [outcome('a')]);
  return eq(R.stateRow(s, now), stateFields);
});
check('stateRow: C6 очищает ошибку и окно', () => {
  const row = R.stateRow(R.summarizeReminder(plan(), [outcome('a'), outcome('b')]), now + 1000);
  return eq(Object.keys(row), stateColumns) && row.key === key && row.ok === 'a,b'
    && row.err === '' && row.retry_from === '' && row.retry_to === '';
});
check('ackCheck: success проходит, 409 not_active пропускается', () =>
  R.ackCheck({ statusCode: 200, body: { success: true } }) === true
  && R.ackCheck({ statusCode: 409, body: { error: 'not_active' } }) === false);
check('ackCheck: 401, 403, 404, невалидный JSON и обрыв — красное выполнение', () => [
  [{ statusCode: 401, body: { error: 'unauthorized' } }, /401.*unauthorized/],
  [{ statusCode: 403, body: { error: 'disabled' } }, /403.*disabled/],
  [{ statusCode: 404, body: { error: 'reminder_not_found' } }, /404/],
  [{ statusCode: 200, body: 'unexpected' }, /invalid/], [{ error: 'socket hang up' }, /transport/],
].every(([res, re]) => throws(() => R.ackCheck(res), re)));

const raw = fs.readFileSync(EXPORT, 'utf8');
const wf = JSON.parse(raw);
const nodes = new Map(wf.nodes.map(n => [n.name, n]));
const edges = (name) => (wf.connections[name]?.main || []).flat().map(x => x.node);
const http = wf.nodes.filter(n => n.type.endsWith('.httpRequest'));
const smtp = nodes.get('Send Email');
check('граф содержит обязательные узлы', () => ['Get Due','Address Book','Delivery State','Plan','Explode Letters','Send Email',
  'Summarize','Save State','Mark Sent','Mark Failed','Check Ack'].every(n => nodes.has(n)));
check('настройки: v1, успешные выполнения не сохраняются', () => wf.settings.executionOrder === 'v1' && wf.settings.saveDataSuccessExecution === 'none');
check('Schedule: каждые 5 минут', () => eq(nodes.get('Every 5 minutes').parameters.rule.interval, [{ field: 'minutes', minutesInterval: 5 }]));
check('C5: due=1&limit=100, C6/C7 по одному узлу', () => http.length === 3 && eq(nodes.get('Get Due').parameters.queryParameters.parameters,
  [{ name: 'due', value: '1' }, { name: 'limit', value: '100' }]));
check('HTTP: literal URL, без $env', () => !raw.includes('$env') && http.every(n => n.parameters.url === 'https://scapp.domenforjob.ru/api/tasks_reminders.php'));
check('HTTP: имя credential, без id/секрета', () => http.every(n => eq(n.credentials, { httpHeaderAuth: { name: 'tasks-remind-token' } })));
check('C6/C7: HTTP 4.2, neverError/fullResponse в двух вложенных response', () => ['Mark Sent','Mark Failed'].every(name => {
  const n = nodes.get(name);
  return n.typeVersion === 4.2 && n.parameters.options.response.response.neverError && n.parameters.options.response.response.fullResponse;
}));
check('SMTP: credential без id, текст, continueErrorOutput, без атрибуции', () => eq(smtp.credentials, { smtp: { name: 'ticket-smtp' } })
  && smtp.parameters.fromEmail === R.MAIL_FROM && smtp.parameters.emailFormat === 'text' && smtp.onError === 'continueErrorOutput'
  && smtp.parameters.options.appendAttribution === false);
const missingLocator = name => ({ __rl: true, mode: 'list', value: `MISSING:${name}`, cachedResultName: name });
check('две Data Table get all с placeholder ID, включая пустую таблицу', () => [['Address Book','employee_email'], ['Delivery State','reminder_delivery']].every(([name,value]) => {
  const n = nodes.get(name);
  return n.typeVersion === 1 && n.alwaysOutputData && n.parameters.resource === 'row' && n.parameters.returnAll
    && n.parameters.operation === 'get' && eq(n.parameters.dataTableId, missingLocator(value));
}));
check('Delivery State: ровно одно чтение на цикл', () => nodes.get('Delivery State').executeOnce === true);
check('экспорт не содержит пользовательской колонки updated_at', () => !raw.includes('updated_at'));
check('Save State: upsert по reminder_id, mapping ровно семи пользовательских колонок', () => {
  const p = nodes.get('Save State').parameters;
  return p.operation === 'upsert' && p.matchType === 'allConditions'
    && eq(p.dataTableId, missingLocator('reminder_delivery'))
    && eq(p.filters.conditions, [{ keyName: 'reminder_id', condition: 'eq', keyValue: '={{ $json.reminder_id }}' }])
    && eq(p.columns.value, Object.fromEntries(stateColumns.map(c => [c, `={{ $json.${c} }}`])));
});
check('Save State: ошибка upsert останавливает выполнение', () => {
  const n = nodes.get('Save State');
  return (!n.onError || n.onError === 'stopWorkflow') && !n.continueOnFail && !n.alwaysOutputData;
});
function reachable(from, goal, forbid, seen = new Set()) {
  if (from === forbid || seen.has(from)) return false;
  if (from === goal) return true;
  seen.add(from);
  return edges(from).some(n => reachable(n, goal, forbid, seen));
}
for (const target of ['Mark Sent','Mark Failed']) {
  check(`${target}: доступен из SMTP только через Summarize → Save State`, () => reachable('Send Email', target)
    && !reachable('Send Email', target, 'Summarize') && !reachable('Plan', target, 'Save State') && reachable(target, 'Check Ack'));
}
check('экспорт не содержит значений credentials', () => !/password|secret|api_key/i.test(raw));
function inBuildFixture(fn) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'remind-build-'));
  try {
    fs.cpSync(path.join(ROOT, 'n8n/code'), path.join(cwd, 'n8n/code'), { recursive: true });
    fs.mkdirSync(path.join(cwd, 'scripts'));
    fs.copyFileSync(path.join(ROOT, 'scripts/n8n_deploy.py'), path.join(cwd, 'scripts/n8n_deploy.py'));
    const env = { ...process.env, SCAPP_N8N_STATE: path.join(cwd, 'state.json') };
    delete env.SCAPP_BASE_URL;
    return fn(cwd, env);
  } finally {
    fs.rmSync(cwd, { force: true, recursive: true });
  }
}
check('build дважды воспроизводит все JSON байт-в-байт без локальных ID', () => inBuildFixture((cwd, env) => {
  const files = ['tasks-remind','tasks-validate','tasks-recheck'].map(n => `n8n/${n}.json`);
  const before = files.map(f => fs.readFileSync(path.join(ROOT, f)));
  for (let i = 0; i < 2; i++) {
    execFileSync('python3', ['scripts/n8n_deploy.py','build'], { cwd, env });
    if (!files.every((f, j) => before[j].equals(fs.readFileSync(path.join(cwd, f))))) return false;
  }
  return true;
}));
check('build пишет плейсхолдеры даже при ID в state; сборка для deploy связывает три узла с ID', () => inBuildFixture((cwd, env) => {
  const ids = { employee_email_table_id: 'fixtureBookId', reminder_delivery_table_id: 'fixtureDeliveryId' };
  fs.writeFileSync(env.SCAPP_N8N_STATE, JSON.stringify(ids));
  execFileSync('python3', ['scripts/n8n_deploy.py','build'], { cwd, env });
  const built = JSON.parse(fs.readFileSync(path.join(cwd, 'n8n/tasks-remind.json')));
  const placeholders = new Map(built.nodes.filter(n => n.type.endsWith('.dataTable')).map(n => [n.name, n.parameters.dataTableId.value]));
  const bound = execFileSync('python3', ['-B', '-c', `
import json, os, runpy
x = runpy.run_path('scripts/n8n_deploy.py')
wf = x['build_remind_workflow'](x['WORKFLOWS'][2], None, json.load(open(os.environ['SCAPP_N8N_STATE'])))
print(json.dumps({n['name']: n['parameters']['dataTableId'] for n in wf['nodes'] if n['type'].endswith('.dataTable')}))
`], { cwd, env, encoding: 'utf8' });
  const tables = new Map(Object.entries(JSON.parse(bound)));
  return placeholders.size === 3 && [...placeholders.values()].every(v => v.startsWith('MISSING:'))
    && [['Address Book','employee_email','fixtureBookId'], ['Delivery State','reminder_delivery','fixtureDeliveryId'],
      ['Save State','reminder_delivery','fixtureDeliveryId']]
      .every(([node, table, value]) => eq(tables.get(node), { ...missingLocator(table), value }));
}));
check('deploy отказывает при отсутствующем или MISSING ID до вызова API', () => inBuildFixture((cwd, env) => {
  execFileSync('python3', ['-B', '-c', `
import json, os, runpy, unittest.mock as m
x = runpy.run_path('scripts/n8n_deploy.py')
f = x['deploy']
with open(os.environ['SCAPP_N8N_STATE'], 'w') as state:
    json.dump({'employee_email_table_id': 'MISSING:employee_email'}, state)
with m.patch.dict(f.__globals__, {'api': m.Mock(side_effect=AssertionError('unexpected network'))}):
    try:
        f(['tasks-remind'])
    except SystemExit as err:
        assert 'MISSING:employee_email' in str(err) and 'MISSING:reminder_delivery' in str(err)
    else:
        raise AssertionError('deploy did not reject missing table IDs')
`], { cwd, env, stdio: 'pipe' });
  return true;
}));
check('build override и credentials fallback без сети и без чтения личного state', () => inBuildFixture((cwd, env) => {
  fs.writeFileSync(env.SCAPP_N8N_STATE, JSON.stringify({ remind_token_cred_id: 'id-a', remind_smtp_cred_id: 'id-b' }));
  execFileSync('python3', ['-B', '-c', `
import runpy, unittest.mock as m
x = runpy.run_path('scripts/n8n_deploy.py')
f = x['find_credential_ids']; opts = f.__globals__
with m.patch.dict(opts, {'api': lambda *args: (405, {})}):
    assert f() == {('tasks-remind-token', 'httpHeaderAuth'): 'id-a', ('ticket-smtp', 'smtp'): 'id-b'}
    wf = x['build_remind_workflow'](x['WORKFLOWS'][2], {'httpHeaderAuth': 'id-a', 'smtp': 'id-b'})
    nodes = {n['name']: n for n in wf['nodes']}
    assert nodes['Send Email']['credentials']['smtp']['id'] == 'id-b'
    for name in ('Get Due', 'Mark Sent', 'Mark Failed'):
        assert nodes[name]['parameters']['url'] == 'https://override.example.test/api/tasks_reminders.php'
        assert nodes[name]['credentials']['httpHeaderAuth']['id'] == 'id-a'
with m.patch.dict(opts, {'api': lambda *args: (200, {'data': [{'name': 'tasks-remind-token', 'type': 'httpHeaderAuth', 'id': 'api-id'}]})}):
    assert f() == {('tasks-remind-token', 'httpHeaderAuth'): 'api-id'}
`], { cwd, env: { ...env, SCAPP_BASE_URL: 'https://override.example.test/' }, stdio: 'pipe' });
  return true;
}));

// Offline services emulate only the contract; the runner executes the exported Code
// bodies, branches, expressions and edge wiring, not another copy of delivery logic.
const wall = ms => new Date(ms + 5 * 60 * minute).toISOString().slice(0,16);
class App {
  constructor(list = [reminder]) {
    this.clock = now;
    this.nextDeliveryId = 1;
    this.records = list.map(r => ({ ...r, status: 'active' }));
    this.addresses = addresses.slice();
    this.delivery = [];
    this.calls = [];
    this.sendError = () => '';
  }
  due(query) {
    if (!eq(query, { due: '1', limit: '100' })) throw new Error('invalid C5 query');
    this.calls.push(['C5']);
    return { success: true, due: this.records.filter(r => r.status === 'active' && r.next_at <= wall(this.clock)).slice(0,100) };
  }
  save(id, row) {
    this.calls.push(['save', id]);
    if (!eq(Object.keys(row).sort(), [...stateColumns].sort()) || Object.values(row).some(v => typeof v !== 'string')) {
      throw new Error('reminder_delivery expects eight user string columns');
    }
    const matches = this.delivery.filter(r => r.reminder_id === id);
    const updatedAt = new Date(this.clock).toISOString();
    if (matches.length === 0) {
      const saved = { ...row, id: this.nextDeliveryId++, createdAt: updatedAt, updatedAt };
      this.delivery.push(saved);
      return [saved];
    }
    for (const match of matches) Object.assign(match, row, { updatedAt });
    return matches;
  }
  ack(action, body) {
    if (action !== 'sent' && action !== 'failed') throw new Error('invalid C6/C7 action');
    if (!eq(Object.keys(body), action === 'sent' ? ['id'] : ['id','error'])) throw new Error('invalid C6/C7 body');
    this.calls.push([action, body.id, body.error]);
    if (!this.delivery.some(r => r.reminder_id === body.id)) throw new Error('C6/C7 before Save State');
    if (this.ackOverride) return this.ackOverride;
    const r = this.records.find(x => x.id === body.id);
    if (!r) return { statusCode: 404, body: { error: 'reminder_not_found' } };
    if (r.status !== 'active') return { statusCode: 409, body: { error: 'not_active' } };
    if (action === 'sent') {
      r.attempts = 0;
      if (r.rule) r.next_at = wall(this.clock + 24 * 60 * minute); // fixture rule: daily at 10:00, clock at 10:00
      else r.status = 'done';
    } else {
      r.attempts++;
      r.next_at = wall(this.clock + 15 * minute);
      r.last_error = body.error;
      if (r.attempts >= 5) r.status = 'error';
    }
    return { statusCode: 200, body: { success: true } };
  }
}
const item = json => ({ json });
const expr = (s, $json) => new Function('$json', 'return (' + s.slice(3,-2) + ')')($json);
function runCycle(app, skipPairOnError = false) {
  // DAG: evaluate each reachable node once. Merge append models n8n v1's empty input
  // handling; acknowledgements use fullResponse and network errors are regular items.
  const outputs = new Map();
  const incoming = new Map(wf.nodes.map(n => [n.name, []]));
  for (const [source, conn] of Object.entries(wf.connections)) conn.main.forEach((group, port) => {
    for (const edge of group) incoming.get(edge.node).push({ source, port, index: edge.index });
  });
  function run(name) {
    if (outputs.has(name)) return outputs.get(name);
    const n = nodes.get(name);
    const p = n.parameters;
    const qs = () => Object.fromEntries(p.queryParameters.parameters.map(x => [x.name, x.value]));
    const type = n.type.split('.').pop();
    const input = incoming.get(name).slice().sort((a,b) => a.index - b.index).flatMap(e => run(e.source)[e.port] || []);
    let out = [[]];
    if (type === 'scheduleTrigger') out = [[item({})]];
    else if (input.length) {
      if (type === 'httpRequest') out = [name === 'Get Due' ? [item(app.due(qs()))]
        : input.map(i => item(app.ack(qs().action, JSON.parse(expr(p.jsonBody, i.json)))))];
      else if (type === 'dataTable') {
        if (p.operation === 'get') {
          const rows = p.dataTableId.cachedResultName === 'employee_email'
            ? app.addresses.map((row, index) => ({ ...row, id: index + 1, createdAt: stamp, updatedAt: stamp }))
            : app.delivery;
          out = [(n.executeOnce ? input.slice(0,1) : input).flatMap(() => rows.map(item))];
        } else {
          out = [input.flatMap(i => app.save(expr(p.filters.conditions[0].keyValue, i.json),
            Object.fromEntries(Object.entries(p.columns.value).map(([k,v]) => [k, expr(v, i.json)]))).map(item))];
        }
      } else if (type === 'code') {
        const $ = id => ({ all: () => outputs.get(id)[0], first: () => outputs.get(id)[0][0] });
        const runCode = new Function('$input', '$', 'Date', p.jsCode);
        class Clock extends Date { static now() { return app.clock; } }
        out = [runCode({ all: () => input }, $, Clock)];
      } else if (type === 'emailSend') {
        out = [[],[]];
        input.forEach(({ json }, i) => {
          app.calls.push(['SMTP', json.reminder_id, json.employee_id, expr(p.toEmail, json)]);
          const error = app.sendError(json);
          // Emulate the Send Email node's SMTP info + pairedItem, and core error routing.
          out[error ? 1 : 0].push({ json: error ? { ...json, error } : { messageId: 'mock' },
            ...(error && skipPairOnError ? {} : { pairedItem: { item: i } }) });
        });
      } else if (type === 'if') {
        const cond = p.conditions.conditions[0];
        out = [[],[]];
        for (const i of input) out[expr(cond.leftValue, i.json) ? 0 : 1].push(i);
      } else if (type === 'merge' && p.mode === 'append') out = [input];
      else throw new Error(`unsupported mock node: ${name}`);
      if (n.alwaysOutputData && !out[0].length) out[0] = [item({})];
    }
    outputs.set(name, out);
    return out;
  }
  return run('Check Ack')[0];
}
const log = (app) => app.calls.splice(0).map(x => x[0] === 'SMTP' ? `SMTP:${x[2]}` : x[0]);
check('a: только недоставленному после появления адреса; один C7 на каждый цикл', () => {
  const app = new App(); app.addresses = addresses.slice(0,1);
  runCycle(app); if (!eq(log(app), ['C5','SMTP:a','save','failed'])) return false;
  for (let i = 2; i <= 3; i++) {
    app.clock += 15 * minute; runCycle(app);
    if (!eq(log(app), ['C5','save','failed']) || app.records[0].attempts !== i) return false;
  }
  app.addresses = addresses; app.clock += 15 * minute; runCycle(app);
  return eq(log(app), ['C5','SMTP:b','save','sent']) && app.records[0].status === 'done';
});
check('b: пятый SMTP-сбой → error, шестого C7 нет', () => {
  const app = new App(); app.sendError = l => l.employee_id === 'b' ? 'rejected' : '';
  for (let i = 0; i < 5; i++) {
    runCycle(app);
    const expect = i === 0 ? ['C5','SMTP:a','SMTP:b','save','failed'] : ['C5','SMTP:b','save','failed'];
    if (!eq(log(app), expect) || app.records[0].attempts !== i + 1) return false;
    app.clock += 15 * minute;
  }
  runCycle(app);
  return app.records[0].status === 'error' && app.records[0].last_error === 'smtp: rejected' && eq(log(app), ['C5']);
});
check('c: два SMTP-успеха → ровно один C6 после сохранения', () => {
  const app = new App(); runCycle(app);
  return eq(log(app), ['C5','SMTP:a','SMTP:b','save','sent']) && app.delivery[0].ok === 'a,b';
});
check('d: recurring на следующую дату шлёт обоим заново', () => {
  const app = new App([{ ...reminder, rule: '0 10 * * *' }]); runCycle(app); log(app);
  app.clock += 24 * 60 * minute; runCycle(app);
  return eq(log(app), ['C5','SMTP:a','SMTP:b','save','sent']) && app.delivery.length === 1 && app.delivery[0].key !== key;
});
check('e: потеря C6 с исходным next_at → повтор C6 без SMTP', () => {
  const app = new App(); app.ackOverride = { error: 'socket hang up' };
  if (!throws(() => runCycle(app), /transport/) || !eq(log(app), ['C5','SMTP:a','SMTP:b','save','sent'])) return false;
  delete app.ackOverride; app.clock += 5 * minute; runCycle(app);
  return eq(log(app), ['C5','save','sent']) && app.records[0].status === 'done';
});
check('f: 409 not_active тихо пропускается; 401 виден', () => {
  const app = new App(); app.ackOverride = { statusCode: 409, body: { error: 'not_active' } };
  if (runCycle(app).length !== 0 || !eq(log(app), ['C5','SMTP:a','SMTP:b','save','sent'])) return false;
  app.ackOverride = { statusCode: 401, body: { error: 'unauthorized' } };
  return throws(() => runCycle(app), /401.*unauthorized/) && eq(log(app), ['C5','save','sent']);
});
check('g: C6 не применён после C7 → повтор C6 без писем', () => {
  const app = new App(); app.addresses = addresses.slice(0,1);
  runCycle(app); if (!eq(log(app), ['C5','SMTP:a','save','failed'])) return false;
  app.clock += 15 * minute; app.addresses = addresses;
  app.ackOverride = { error: 'socket hang up' };
  if (!throws(() => runCycle(app), /transport/) || !eq(log(app), ['C5','SMTP:b','save','sent'])) return false;
  delete app.ackOverride; app.clock += 5 * minute; runCycle(app);
  return eq(log(app), ['C5','save','sent']) && app.records[0].status === 'done';
});
check('h: C7 не применён после C7 → письмо только недоставленному, один C7', () => {
  const app = new App(); app.sendError = l => l.employee_id === 'b' ? 'rejected' : '';
  runCycle(app); if (!eq(log(app), ['C5','SMTP:a','SMTP:b','save','failed'])) return false;
  app.clock += 15 * minute; app.ackOverride = { error: 'socket hang up' };
  if (!throws(() => runCycle(app), /transport/) || !eq(log(app), ['C5','SMTP:b','save','failed'])) return false;
  delete app.ackOverride; app.clock += 5 * minute; runCycle(app);
  return eq(log(app), ['C5','SMTP:b','save','failed']) && app.records[0].attempts === 2;
});
check('i: C7 применён, ответ потерян → advance без повтора доставленному', () => {
  const app = new App(); app.addresses = addresses.slice(0,1);
  const ack = app.ack.bind(app);
  app.ack = (action, body) => { ack(action, body); return { error: 'socket hang up' }; };
  if (!throws(() => runCycle(app), /transport/) || !eq(log(app), ['C5','SMTP:a','save','failed'])
    || app.records[0].attempts !== 1) return false;
  app.ack = ack; app.clock += 15 * minute; app.addresses = addresses;
  const d2 = app.records[0].next_at;
  runCycle(app);
  return eq(log(app), ['C5','SMTP:b','save','sent']) && app.delivery[0].key === `${reminder.id}|${d2}` && app.delivery[0].att === '1';
});
check('смешанный цикл: a (нет получателей), b (SMTP fail), c (два успеха) → один итог на id', () => {
  const app = new App([{ ...reminder, id: 'r0', assignees: [] }, { ...reminder, id: 'r1', assignees: [c] }, { ...reminder, id: 'r2' }]);
  app.sendError = l => l.employee_id === 'c' ? 'rejected' : '';
  runCycle(app, true);
  const writes = app.calls.filter(e => e[0] === 'save');
  const acks = app.calls.filter(e => e[0] === 'sent' || e[0] === 'failed').sort((a,b) => a[1].localeCompare(b[1]));
  return writes.length === 3 && eq(acks, [['failed','r0','no_recipients'], ['failed','r1','smtp: rejected'], ['sent','r2',undefined]]);
});
check('пустая адресная книга и таблица: без SMTP, C7 со всеми отсутствующими адресами', () => {
  const app = new App(); app.addresses = [];
  runCycle(app);
  return eq(app.calls, [['C5'],['save',reminder.id],['failed',reminder.id,'no_address:a; no_address:b']]);
});
check('дубликаты строк upsert не порождают повторный C6', () => {
  const app = new App(); app.delivery = [{ ...state }, { ...state, id: 2 }];
  runCycle(app);
  return eq(log(app), ['C5','SMTP:b','save','sent']);
});
check('C7 не применён на первом цикле: то же next_at, ранее доставленному не повторяем', () => {
  const app = new App(); app.addresses = addresses.slice(0,1);
  app.ackOverride = { statusCode: 503, body: { error: 'unavailable' } };
  if (!throws(() => runCycle(app), /503/) || !eq(log(app), ['C5','SMTP:a','save','failed'])) return false;
  delete app.ackOverride; app.clock += 5 * minute; runCycle(app);
  return eq(log(app), ['C5','save','failed']) && app.records[0].attempts === 1;
});
check('C5 не выдаёт повтор до next_at', () => {
  const app = new App(); app.addresses = [];
  runCycle(app); log(app); app.clock += 10 * minute; runCycle(app);
  return app.records[0].attempts === 1 && eq(log(app), ['C5']);
});
check('C3 с тем же attempts вне окна: письма снова всем', () => {
  const app = new App(); app.addresses = addresses.slice(0,1);
  runCycle(app); log(app);
  app.records[0].next_at = wall(app.clock + 25 * minute);
  app.clock += 25 * minute; app.addresses = addresses;
  runCycle(app);
  return eq(log(app), ['C5','SMTP:a','SMTP:b','save','sent']);
});
check('оба ack-вызова сделаны до красного Check Ack на смешанном батче', () => {
  const app = new App([reminder, { ...reminder, id: 'r-no-recipients', assignees: [] }]);
  app.ackOverride = { statusCode: 403, body: { error: 'disabled' } };
  return throws(() => runCycle(app), /403.*disabled/) && eq(log(app), ['C5','SMTP:a','SMTP:b','save','save','sent','failed']);
});

console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
