// ---- tasks_remind.js: логика workflow «tasks-remind» (E12R-2) ------------------------
// Контракт: reports/E12_REMIND/specs/CONTRACT.md (C5–C7, §Письмо). Решения владельца:
// отправка и адресная книга — на стороне n8n; приложение отдаёт JSON по API (Bearer).
// SMTP: mail.hostland.ru:465 (SSL), отправитель ticket@domenforjob.ru; пароль — только
// в n8n credential «ticket-smtp» у владельца, здесь секретов нет.
//
// Сборщик встраивает чистые функции и соответствующие точки входа в Code-узлы.
// Сборка в n8n/tasks-remind.json — scripts/n8n_deploy.py (build). Юнит- и интеграционные
// проверки — scripts/test_remind_n8n.js (сьют remindn8n).
const APP_LINK = 'https://scapp.domenforjob.ru/';
const MAIL_FROM = 'ticket@domenforjob.ru';

// Тема письма (CONTRACT §Письмо): «Напоминание: {task.title}».
function buildSubject(task) {
  const title = task && typeof task.title === 'string' && task.title !== '' ? task.title : '(без названия)';
  return 'Напоминание: ' + title;
}

// Дата из API — локальная +05 без зоны: не преобразовывать через часовой пояс n8n.
function parseWhen(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/.exec(value);
  if (!m) return null;
  const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
  const hour = m[4] === undefined ? null : Number(m[4]);
  const minute = m[5] === undefined ? null : Number(m[5]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day
      || (hour !== null && (hour > 23 || minute > 59))) return null;
  return { date: m[3] + '.' + m[2] + '.' + m[1], time: hour === null ? null : m[4] + ':' + m[5] };
}

function fmtWhen(task) {
  const t = task && typeof task === 'object' ? task : {};
  const rawStart = t.start_at ? String(t.start_at) : '';
  const rawEnd = t.end_at ? String(t.end_at) : '';
  const start = parseWhen(rawStart);
  const end = parseWhen(rawEnd);
  if (!rawStart) return rawEnd ? (end ? end.date + (end.time ? ', ' + end.time : '') : rawEnd) : '—';
  if (!rawEnd) return start ? start.date + (start.time ? ', ' + start.time : '') : rawStart;
  if (!start || !end) {
    const left = start ? start.date + (start.time ? ', ' + start.time : '') : rawStart;
    const right = end ? end.date + (end.time ? ', ' + end.time : '') : rawEnd;
    return left + ' – ' + right;
  }
  const left = start.date + (start.time ? ', ' + start.time : '');
  const right = start.date === end.date && start.time && end.time
    ? end.time : end.date + (end.time ? ', ' + end.time : '');
  return left + ' – ' + right;
}

function priorityText(priority) {
  return priority === 1 ? 'Высокий' : priority === 2 ? 'Обычный' : priority === 3 ? 'Низкий' : '';
}

function checklistLines(checklist) {
  if (!Array.isArray(checklist) || checklist.length === 0) return '';
  const rows = checklist.filter(x => x && typeof x === 'object');
  if (rows.length === 0) return '';
  const done = rows.filter(x => x.done === true).length;
  return ['Чек-лист (выполнено ' + done + ' из ' + rows.length + '):', ...rows.map(x => '    ' + (x.done === true ? '☑' : '☐') + ' ' + (typeof x.text === 'string' ? x.text : ''))].join('\n');
}

// Тело письма (CONTRACT §Письмо): название, описание, срок, приоритет, чек-лист.
function buildBody(task, fullName) {
  const t = task && typeof task === 'object' ? task : {};
  const title = typeof t.title === 'string' && t.title !== '' ? t.title : '(без названия)';
  const description = typeof t.description === 'string' ? t.description.trim() : '';
  const priority = priorityText(t.priority);
  const checklist = checklistLines(t.checklist);
  const fields = ['Название: ' + title];
  if (description) fields.push('Описание: ' + description);
  fields.push('Срок: ' + fmtWhen(t));
  if (priority) fields.push('Приоритет: ' + priority);
  if (checklist) fields.push(checklist);
  return [
    'Здравствуйте, ' + fullName + '!',
    '',
    'Напоминание по задаче.',
    '',
    ...fields,
    '',
    'Открыть в приложении: ' + APP_LINK,
    '',
    '—',
    'Автоматическое напоминание service-center-app (отправитель: ' + MAIL_FROM + ').',
  ].join('\n');
}

// Адресная книга n8n (Data Table employee_email: колонки employee_id, email) → Map.
// Строки без id/email и мусор пропускаются; при дубликате побеждает первая непустая строка.
function addressMap(rows) {
  const map = new Map();
  for (const r of rows || []) {
    if (!r || typeof r !== 'object') continue;
    const id = typeof r.employee_id === 'string' ? r.employee_id.trim() : '';
    const email = typeof r.email === 'string' ? r.email.trim() : '';
    if (id !== '' && email !== '' && !map.has(id)) map.set(id, email);
  }
  return map;
}

function buildLetter(rem, a, email) {
  const task = rem.task || {};
  const fullName = typeof a.full_name === 'string' && a.full_name !== '' ? a.full_name : a.employee_id;
  return {
    reminder_id: rem.id,
    task_id: typeof rem.task_id === 'string' ? rem.task_id : (typeof task.id === 'string' ? task.id : null),
    employee_id: a.employee_id,
    full_name: fullName,
    email,
    subject: buildSubject(task),
    text: buildBody(task, fullName),
  };
}

// Совместимый экспорт E12R-2. Сам workflow планирует через planReminder.
function prepareLetters(due, rows) {
  const map = addressMap(rows);
  const out = [];
  for (const rem of due || []) {
    if (!rem || typeof rem !== 'object' || typeof rem.id !== 'string' || rem.id === '') continue;
    for (const a of Array.isArray(rem.assignees) ? rem.assignees : []) {
      if (!a || typeof a.employee_id !== 'string' || a.employee_id === '') continue;
      out.push(buildLetter(rem, a, map.get(a.employee_id) || null));
    }
  }
  return out;
}

// Тела ответов приложению (CONTRACT C6/C7).
function sentBody(reminderId) {
  return { id: reminderId };
}
function failedBody(reminderId, error) {
  return { id: reminderId, error: String(error) };
}
function noAddressError(employeeId) {
  return 'no_address:' + employeeId;
}
// Ошибка SMTP-узла (error-item n8n: {error: строка|{message}}) → текст для C7 failed.
function smtpErrorText(err) {
  let msg = 'unknown';
  if (typeof err === 'string' && err !== '') msg = err;
  else if (err && typeof err === 'object' && typeof err.message === 'string' && err.message !== '') msg = err.message;
  return 'smtp: ' + msg;
}

const MINUTE_MS = 60_000;
const WALL_OFFSET_MS = 5 * 60 * MINUTE_MS;

function wall05(ms, length = 16) {
  return new Date(ms + WALL_OFFSET_MS).toISOString().slice(0, length);
}

function parseWall05(wall) {
  if (typeof wall !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(wall)) return NaN;
  const ms = Date.parse(wall + '+05:00');
  // Date.parse normalizes some impossible calendar dates (e.g. February 30).
  return Number.isFinite(ms) && wall05(ms, wall.length) === wall ? ms : NaN;
}

function parseStateTimestamp(value) {
  if (typeof value?.getTime === 'function') return value.getTime();
  if (typeof value !== 'string') return NaN;
  // n8n stores SQLite timestamps in UTC even when the raw value has no zone.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(value)) {
    value = value.replace(' ', 'T') + 'Z';
  }
  return Date.parse(value);
}

function isLaterStateId(id, previousId) {
  const a = String(id ?? '');
  const b = String(previousId ?? '');
  const x = a.trim() ? Number(a) : NaN;
  const y = b.trim() ? Number(b) : NaN;
  return Number.isFinite(x) && Number.isFinite(y) ? x > y : a > b;
}

function latestStateById(rows) {
  const latest = new Map();
  for (const row of rows) {
    if (!row || typeof row.reminder_id !== 'string' || !row.reminder_id
      || typeof row.key !== 'string' || !row.key.startsWith(row.reminder_id + '|')
      || !Number.isFinite(parseWall05(row.key.slice(row.reminder_id.length + 1)))
      || typeof row.ok !== 'string' || typeof row.att !== 'string' || !/^\d+$/.test(row.att)) continue;
    let updated = parseStateTimestamp(row.updatedAt);
    if (!Number.isFinite(updated)) updated = parseStateTimestamp(row.createdAt);
    if (!Number.isFinite(updated)) continue;
    const prev = latest.get(row.reminder_id);
    // Data Table id breaks ties between rows with the same timestamp.
    if (!prev || updated > prev.updated || (updated === prev.updated && isLaterStateId(row.id, prev.row.id))) {
      latest.set(row.reminder_id, { row, updated });
    }
  }
  return latest;
}

function resolveFiring(rem, rows) {
  const latest = rows instanceof Map ? rows : latestStateById(rows);
  const row = latest.get(rem.id)?.row;
  const key = `${rem.id}|${rem.next_at}`;
  if (row) {
    // exact: the previous cycle saw this same firing (its C6/C7 did not apply, or the first cycle repeated);
    // advance: the previous cycle's C7 applied (attempts+1, next_at inside the window saved before it).
    const exact = row.key === key;
    const next = parseWall05(rem.next_at);
    const from = parseWall05(row.retry_from);
    const to = parseWall05(row.retry_to);
    const advance = Number(row.att) + 1 === rem.attempts && next >= from && next <= to;
    if (exact || advance) {
      return { key, ok: [...new Set(row.ok.split(',').map(id => id.trim()).filter(Boolean))] };
    }
  }
  return { key, ok: [] };
}

function planReminder(rem, addresses, rows) {
  const { key, ok } = resolveFiring(rem, rows);
  const expected = new Set();
  const delivered = new Set(ok);
  const letters = [];
  const failures = [];
  for (const a of Array.isArray(rem.assignees) ? rem.assignees : []) {
    const id = typeof a?.employee_id === 'string' ? a.employee_id.trim() : '';
    if (!id || expected.has(id)) continue;
    expected.add(id);
    if (delivered.has(id)) continue;
    const email = addresses.get(id);
    if (email) letters.push(buildLetter(rem, { ...a, employee_id: id }, email));
    else failures.push(noAddressError(id));
  }
  if (expected.size === 0) failures.push('no_recipients');
  return { reminder_id: rem.id, key, attempts: rem.attempts, ok, expected: [...expected], letters, failures };
}

function summarizeReminder(plan, outcomes) {
  const pending = new Set(plan.letters.map(l => l.employee_id));
  const ok = new Set(plan.ok);
  const failures = new Set(plan.failures);
  for (const { employee_id, error } of outcomes) {
    if (!pending.delete(employee_id)) throw new Error(`Unexpected or duplicate SMTP result for ${plan.reminder_id}`);
    if (error) failures.add(error);
    else ok.add(employee_id);
  }
  if (pending.size) throw new Error(`Missing SMTP result for ${plan.reminder_id}`);
  const error = [...failures].join('; ');
  return { reminder_id: plan.reminder_id, key: plan.key, attempts: plan.attempts,
    ok: [...ok], action: failures.size ? 'failed' : 'sent', error };
}

function stateRow(summary, now) {
  const failed = summary.action === 'failed';
  return {
    key: summary.key, reminder_id: summary.reminder_id,
    ok: summary.ok.join(','), err: summary.error, att: String(summary.attempts),
    retry_from: failed ? wall05(now + 10 * MINUTE_MS) : '',
    retry_to: failed ? wall05(now + 20 * MINUTE_MS) : '',
  };
}

function ackCheck(response) {
  const { statusCode, body } = response;
  if (!Number.isInteger(statusCode)) throw new Error('Reminder ack: transport error');
  if (statusCode >= 200 && statusCode < 300 && body?.success === true) return true;
  if (statusCode === 409 && body?.error === 'not_active') return false;
  // Only include application error codes, never entire bodies, headers or transport details.
  const code = typeof body?.error === 'string' && /^[a-z_]{1,64}$/.test(body.error) ? body.error : 'invalid_response';
  throw new Error(`Reminder ack: HTTP ${statusCode} ${code}`);
}

function tagSmtp(items, originals, failed) {
  return items.map(({ json, pairedItem }) => {
    // Success only carries SMTP info. The core also copies input JSON to the error output.
    const source = originals[pairedItem?.item]?.json ?? (failed ? json : null);
    if (!source?.reminder_id || !source?.employee_id) throw new Error('Cannot link SMTP result to letter');
    return { json: { kind: 'smtp', reminder_id: source.reminder_id, employee_id: source.employee_id,
      error: failed ? smtpErrorText(json.error) : '' } };
  });
}

function summarizeBatch(items, now) {
  const groups = new Map();
  for (const { json } of items) {
    if (!groups.has(json.reminder_id)) groups.set(json.reminder_id, { outcomes: [] });
    const group = groups.get(json.reminder_id);
    if (json.kind === 'plan' && !group.plan) group.plan = json;
    else if (json.kind === 'smtp') group.outcomes.push(json);
    else throw new Error('Unexpected item in reminder summary');
  }
  return Array.from(groups.values(), ({ plan, outcomes }) => {
    if (!plan) throw new Error('Missing plan for SMTP result');
    return { json: stateRow(summarizeReminder(plan, outcomes), now) };
  });
}

// ==== module exports ====
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    APP_LINK, MAIL_FROM,
    buildSubject, buildBody, fmtWhen, priorityText, checklistLines, addressMap, prepareLetters,
    sentBody, failedBody, noAddressError, smtpErrorText,
    parseWall05, resolveFiring, planReminder, summarizeReminder, stateRow, ackCheck,
  };
  return;
}

// ==== node: Plan ====
const response = $('Get Due').first().json;
if (response?.success !== true || !Array.isArray(response.due)) throw new Error('Invalid C5 response');
const addresses = addressMap($('Address Book').all().map(i => i.json));
const latest = latestStateById($input.all().map(i => i.json));
const seen = new Set();
return response.due.map(rem => {
  if (typeof rem?.id !== 'string' || !rem.id || seen.has(rem.id) || !Number.isFinite(parseWall05(rem.next_at))
    || !Number.isInteger(rem.attempts) || rem.attempts < 0) throw new Error('Invalid or duplicate reminder in C5');
  seen.add(rem.id);
  return { json: { kind: 'plan', ...planReminder(rem, addresses, latest) } };
});

// ==== node: Explode Letters ====
return $input.all().flatMap(({ json }, index) => json.letters.map(letter => ({ json: letter, pairedItem: { item: index } })));

// ==== node: Tag Sent ====
return tagSmtp($input.all(), $('Explode Letters').all(), false);

// ==== node: Tag Failed ====
return tagSmtp($input.all(), $('Explode Letters').all(), true);

// ==== node: Summarize ====
return summarizeBatch($input.all(), Date.now());

// ==== node: Saved Results ====
// Duplicate legacy rows may produce multiple outputs from one upsert. Route once per reminder id.
const saved = new Set();
return $input.all().filter(({ json }) => {
  if (typeof json.reminder_id !== 'string' || !json.reminder_id || typeof json.err !== 'string') {
    throw new Error('Invalid saved reminder delivery row');
  }
  if (saved.has(json.reminder_id)) return false;
  saved.add(json.reminder_id);
  return true;
});

// ==== node: Check Ack ====
return $input.all().filter(({ json }) => ackCheck(json));
