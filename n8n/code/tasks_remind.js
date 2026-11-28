// ---- tasks_remind.js: логика workflow «tasks-remind» (E12R-2) ------------------------
// Контракт: reports/E12_REMIND/specs/CONTRACT.md (C5–C7, §Письмо). Решения владельца:
// отправка и адресная книга — на стороне n8n; приложение отдаёт JSON по API (Bearer).
// SMTP: mail.hostland.ru:465 (SSL), отправитель ticket@domenforjob.ru; пароль — только
// в n8n credential «ticket-smtp» у владельца, здесь секретов нет.
//
// Файл — jsCode Code-узла «Prepare Letters» (runOnceForAllItems): чистые функции +
// точка входа внизу (использует $input/$ и top-level return, как принято в Code-узлах).
// Сборка в n8n/tasks-remind.json — scripts/n8n_deploy.py (build). Юнит- и интеграционные
// проверки — scripts/test_remind_n8n.js (сьют remindn8n).
const APP_LINK = 'https://scapp.domenforjob.ru/';
const MAIL_FROM = 'ticket@domenforjob.ru';

// Тема письма (CONTRACT §Письмо): «Напоминание: {task.title}».
function buildSubject(task) {
  const title = task && typeof task.title === 'string' && task.title !== '' ? task.title : '(без названия)';
  return 'Напоминание: ' + title;
}

// Тело письма (CONTRACT §Письмо): название, срок start_at–end_at, ФИО получателя, ссылка.
function buildBody(task, fullName) {
  const t = task && typeof task === 'object' ? task : {};
  const title = typeof t.title === 'string' && t.title !== '' ? t.title : '(без названия)';
  const start = t.start_at ? String(t.start_at) : '—';
  const end = t.end_at ? String(t.end_at) : '—';
  return [
    'Здравствуйте, ' + fullName + '!',
    '',
    'Напоминание по задаче: ' + title,
    'Срок: ' + start + ' — ' + end,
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

// Выдача C5 (?due=1) + адресная книга → письма: одно письмо = один исполнитель.
// Нет адреса → email = null (ниже по workflow это ветка C7 failed no_address).
function prepareLetters(due, rows) {
  const map = addressMap(rows);
  const out = [];
  for (const rem of due || []) {
    if (!rem || typeof rem !== 'object' || typeof rem.id !== 'string' || rem.id === '') continue;
    const task = rem.task && typeof rem.task === 'object' ? rem.task : {};
    const assignees = Array.isArray(rem.assignees) ? rem.assignees : [];
    for (const a of assignees) {
      if (!a || typeof a.employee_id !== 'string' || a.employee_id === '') continue;
      const fullName = typeof a.full_name === 'string' && a.full_name !== '' ? a.full_name : a.employee_id;
      out.push({
        reminder_id: rem.id,
        task_id: typeof rem.task_id === 'string' ? rem.task_id : (typeof task.id === 'string' ? task.id : null),
        employee_id: a.employee_id,
        full_name: fullName,
        email: map.get(a.employee_id) || null,
        subject: buildSubject(task),
        text: buildBody(task, fullName),
      });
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

// ==== точка входа Code-узла «Prepare Letters» (n8n, runOnceForAllItems) ====
// Вход: items узла «Address Book» (строки Data Table); выдача C5 — из узла «Get Due».
// Выход: по item на письмо; пустой due → [] (workflow завершается без веток).
if (typeof $input !== 'undefined' && typeof $ !== 'undefined') {
  const dueResp = $('Get Due').first().json;
  const rows = $input.all().map((i) => i.json);
  const due = dueResp && Array.isArray(dueResp.due) ? dueResp.due : [];
  return prepareLetters(due, rows).map((l) => ({ json: l }));
}

// ==== экспорт для scripts/test_remind_n8n.js (node) ====
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    APP_LINK, MAIL_FROM,
    buildSubject, buildBody, addressMap, prepareLetters,
    sentBody, failedBody, noAddressError, smtpErrorText,
  };
}
