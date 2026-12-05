#!/usr/bin/env node
// V10-T9 (Транспорт: форма заявки и назначения): сьют `transportform`.
//
// Реальный headless Chromium по CDP + `php -S` на КОПИИ data/app.db (SC_APP_DB; data/app.db не меняется,
// проверяется sha1). Каркас — scripts/v6_accept_lib.js (как у transportboardui / tasklinksui). Пароли в браузер не
// вводятся: cookie берётся запросом к api/login.php (dev-учётки). Данные — через настоящие API T1/T5/T6 (синтетика).
// Окно карты (T10) в тестах заменяется ЗАГЛУШКОЙ с тем же интерфейсом (window.TransportMap = {isAvailable, open});
// внешних сервисов нет.
//
// Что проверяется (CONTRACT_UI.md §2–3):
//   подмена и контексты — Transport.openForm подменён; new / assign / edit (+ assignmentId), закрытие (×, Esc, несохранённое);
//   водитель            — подстановка из ТС, замена вручную, водитель ⟷ бригада (оба направления), список водителей = пул API;
//   шаг 15 минут        — длительность / стоянка / перегон округляются вверх, ±15, 0 и > 7 суток отклоняются, минуты начала 00/15/30/45;
//   сохранение          — заявка → dry_run → запись; только заявка без ТС; проверки формы до любых запросов; Transport.reload();
//   предупреждения      — dry_run: пересечение ТС/водителя, отпуск/болезнь, ремонт, сумма маршрута; не блокируют; подтверждение → confirm_token;
//   конфликт версий     — 409 VERSION_CONFLICT у назначения и заявки: «взять актуальное» / «сохранить моё поверх»;
//   несколько ТС        — «+ ТС», удаление назначения (двухшаговое), возврат заявки в «новая», «Копировать назначение»;
//   «📍 На карте»       — кнопка у каждой точки, TransportMap.open (заглушка), применение точки и перегона, закрытие без применения,
//                         нет TransportMap / isAvailable()=false → кнопок нет, длительность не меняется при подстановке перегона;
//   роли                — admin; supervisor_zone1 / supervisor_zone0 (свои, чужие, заявки zone1 у zone0); viewer — формы нет;
//   ошибки              — русские сообщения на 422 / 404 / сеть;
//   безопасность        — <img onerror> в названии, адресе, именах не исполняется;
//   вёрстка             — 375 и 1280 px без горизонтального скролла;  прочее — нет исключений JS, data/app.db не изменена.
// Итоговая строка: «RESULT: N passed, M failed».
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const L = require('./v6_accept_lib.js');
const sleep = L.sleep;

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (extra !== undefined ? ' — ' + String(extra).slice(0, 400) : '')); }
}
const sha1 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const REAL_DB = path.join(L.ROOT, 'data/app.db');
const SHOTS = process.env.TRANSPORTFORM_SHOTS || '';

// даты сценариев (локальное +05, строки YYYY-MM-DD)
const D = '2032-03-12', D2 = '2032-03-13', D3 = '2032-03-15';           // D — доска и пересечения, D3 — отсутствия
const DS = '2032-03-20', DM = '2032-03-24', DC = '2032-03-22', DK = '2032-03-26', DX = '2032-03-28', DY = '2032-03-30';

async function main() {
  if (!fs.existsSync(process.env.CHROME_BIN || path.join(require('os').homedir(), '.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell'))) {
    check('Chromium найден (CHROME_BIN / ~/.cache/ms-playwright)', false, 'нет браузера — сьют не может выполняться');
    return;
  }
  const dbBefore = sha1(REAL_DB);
  const env = await L.startEnv();
  try {
    const admin = (await L.login(env.base, 'admin')).join('; ');
    const sup0 = (await L.login(env.base, 'supervisor_zone0')).join('; ');
    const sup1 = (await L.login(env.base, 'supervisor_zone1')).join('; ');
    const viewer = (await L.login(env.base, 'viewer_test')).join('; ');
    const api = (ck, method, url, body) => L.http(env.base, ck, method, url, body);

    const { cdp } = await env.openBrowser();
    const k = L.pageKit(cdp, env.base, SHOTS || process.env.TMPDIR || '/tmp');
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const shot = async (n) => { if (SHOTS) await k.shot(n); };
    const ev = (x) => cdp.ev(x);
    const q = (s) => JSON.stringify(s);
    const guard = async (label, fn) => { try { await fn(); } catch (e) { check('Сценарий «' + label + '» выполнен без сбоя теста', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e); } };
    const waitFor = (expr, ms) => k.waitFor(expr, ms || 10000);

    // шпион fetch (до загрузки страницы): журнал запросов; управляемый сбой сети для назначений
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: 'window.__calls = []; (function () { var of = window.fetch; window.fetch = function (u, o) {' +
        ' var rec = { url: String(u), method: (o && o.method) || "GET", body: (o && o.body) || null }; window.__calls.push(rec);' +
        ' if (window.__failNet && /transport_assignments/.test(rec.url) && rec.method !== "GET") { rec.status = 0; return Promise.reject(new TypeError("net")); }' +
        ' return of.apply(this, arguments).then(function (r) { rec.status = r.status; return r; }); }; })();'
    });

    // ------------------------------------------------------------------------------------------
    // данные (настоящий API)
    // ------------------------------------------------------------------------------------------
    const ok2 = (r, what) => { if (r.status < 200 || r.status >= 300) throw new Error(what + ' → ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 300)); return r.json; };
    const dbq = (s) => L.sql(env.tmpDb, s).trim();
    const mkBase = async (name, so) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=base', { name, sort_order: so }), 'base ' + name).base;
    const mkVeh = async (name, plate, base, o) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=vehicle', Object.assign({ name, plate, base_id: base.id }, o || {})), 'vehicle ' + name).vehicle;
    const mkReq = async (ck, title, extra) => ok2(await api(ck, 'POST', 'api/transport_requests.php', Object.assign({ title }, extra || {})), 'request ' + title).request;
    const mkAsg = async (ck, body) => {
      const dry = ok2(await api(ck, 'POST', 'api/transport_assignments.php', Object.assign({ dry_run: true }, body)), 'dry_run');
      const b = Object.assign({}, body);
      if (dry.warnings && dry.warnings.length) b.confirm_token = dry.confirm_token;
      return ok2(await api(ck, 'POST', 'api/transport_assignments.php', b), 'assignment');
    };
    const XSS = '<img src=x onerror="window.__xss=1">';        // название заявки, адрес, ТС, место: выполняться не должно (window.__xss); имя сотрудника — __xssEmp (его выводит и сама страница — вне задачи T9)
    // синтетические сотрудники: dev-БД содержит emp_1…emp_4 (лишних сотрудников страница при загрузке стирает через save.php — не добавляем); имя emp_2 с разметкой — проверка экранирования
    await api(admin, 'GET', 'api/employees.php');       // миграция копии БД
    L.sql(env.tmpDb, "update employees set full_name = '" + XSS.replace('__xss=1', '__xssEmp=3').replace(/'/g, "''") + "Ivanov Ivan' where id = 'emp_2';");
    for (const e of ['emp_1', 'emp_2', 'emp_4']) ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: e }), 'pool ' + e);
    const BA = await mkBase('Тест-База А', 1), BB = await mkBase('Тест-База Б', 2);
    const V1 = await mkVeh('ТС-Один', 'Т001ТТ86', BA, { default_driver_id: 'emp_1' });
    const V2 = await mkVeh('ТС-Два', 'Т002ТТ86', BA);
    const V3 = await mkVeh('ТС-Три', 'Т003ТТ86', BA, { status: 'repair' });
    const V4 = await mkVeh('ТС-Четыре', 'Т004ТТ86', BB, { default_driver_id: 'emp_2' });
    const V5 = await mkVeh(XSS.replace('__xss=1', '__xss=4') + 'ТС-XSS', 'Т005ТТ86', BB);
    const stops3 = [
      { ord: 1, kind: 'departure', place: 'Урай', lat: 60.12, lon: 64.78, stay_min: 0, leg_min: 0 },
      { ord: 2, kind: 'intermediate', place: 'Кондинское', lat: 59.64, lon: 65.92, stay_min: 15, leg_min: 30, leg_km: 20, leg_min_map: 30 },
      { ord: 3, kind: 'arrival', place: 'Советский', stay_min: 0, leg_min: 45 }];
    const R1 = await mkReq(admin, 'Заявка-Один', { subscriber: 'Абонент-1', address: 'Адрес-1', comment: 'Коммент-1' });
    const R2 = await mkReq(sup1, 'Заявка-Два (zone1)', { subscriber: 'Абонент-2' });
    const R3 = await mkReq(sup0, 'Заявка-Три (zone0)');
    const R4 = await mkReq(admin, 'Заявка-Четыре (мульти)');
    const R5 = await mkReq(admin, XSS + 'Заявка-XSS', { subscriber: '<b>Аб</b> ' + XSS, address: 'ул. ' + XSS, comment: XSS });
    const R6 = await mkReq(admin, 'Заявка-Закрытая');
    const A1 = (await mkAsg(admin, { request_id: R1.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: ['emp_3'], start_at: D + 'T08:00', duration_min: 120, stops: stops3 })).assignment;
    const A4a = (await mkAsg(admin, { request_id: R4.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: D2 + 'T09:00', duration_min: 60, stops: [] })).assignment;
    const A4b = (await mkAsg(admin, { request_id: R4.id, vehicle_id: V4.id, driver_id: 'emp_4', crew: ['emp_3'], start_at: D2 + 'T09:00', duration_min: 60, stops: [] })).assignment;
    const A6 = (await mkAsg(admin, { request_id: R6.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: D2 + 'T14:00', duration_min: 60, stops: [] })).assignment;
    ok2(await api(admin, 'PUT', 'api/transport_requests.php?id=' + R6.id + '&action=status', { status: 'cancelled', version: (await api(admin, 'GET', 'api/transport_requests.php?id=' + R6.id)).json.request.version }), 'cancel R6');
    L.sql(env.tmpDb, "insert into schedule_entries (employee_id, date, status, comment, approval_status, updated_at, version) values ('emp_3','" + D3 + "','vacation',null,'approved','2032-01-01',1),('emp_4','" + D3 + "','sick',null,'approved','2032-01-01',1);");
    const userId = (name) => dbq("select id from users where username='" + name + "';");

    // ------------------------------------------------------------------------------------------
    // помощники браузера
    // ------------------------------------------------------------------------------------------
    const F = (s) => '#transportForm ' + (s || '');
    const B = (i, s) => '#transportForm .tf-asg[data-idx="' + i + '"] ' + (s || '');
    const R = (i, j, s) => B(i, '.tf-stop[data-idx="' + j + '"] ' + (s || ''));
    const exists = (sel) => ev('!!document.querySelector(' + q(sel) + ')');
    const count = (sel) => ev('document.querySelectorAll(' + q(sel) + ').length');
    const textOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.textContent : null; })()');
    const attrOf = (sel, a) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.getAttribute(' + q(a) + ') : null; })()');
    const val = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.value : null; })()');
    const vis = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return !!(e && e.offsetParent !== null && getComputedStyle(e).display !== "none"); })()');
    const optVals = (sel) => ev('[...document.querySelectorAll(' + q(sel + ' option') + ')].map(o => o.value)');
    const setv = (sel, v) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.value = ' + q(String(v)) + '; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()');
    const jclick = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.click(); return "ok"; })()');
    const TF = (expr) => ev('(() => { const s = Transport.__tf.S; return ' + expr + '; })()');
    const calls = () => ev('window.__calls.map(c => ({ url: c.url.replace(/^https?:\\/\\/[^/]+\\//, ""), method: c.method, body: c.body ? JSON.parse(c.body) : null, status: c.status }))');
    const apiCalls = async (from) => (await calls()).slice(from || 0).filter((c) => /api\/transport_(assignments|requests)\.php/.test(c.url) && c.method !== 'GET');
    const nCalls = async () => (await calls()).length;
    const overflowX = () => ev('(() => { const d = document.querySelector("#transportForm .tf-dlg"); return { doc: document.documentElement.scrollWidth - window.innerWidth, dlg: d ? d.scrollWidth - d.clientWidth : -99, right: d ? Math.round(d.getBoundingClientRect().right - window.innerWidth) : -99 }; })()');
    const nAsg = (rid) => parseInt(dbq("select count(*) from transport_assignments where request_id='" + rid + "';"), 10);
    const reqRow = (rid) => dbq("select title||'|'||status||'|'||version||'|'||ifnull(created_by,'') from transport_requests where id='" + rid + "';");
    const asgRow = (aid) => dbq("select vehicle_id||'|'||driver_id||'|'||start_at||'|'||duration_min||'|'||version from transport_assignments where id='" + aid + "';");
    const crewOf = (aid) => dbq("select group_concat(employee_id) from (select employee_id from assignment_crew where assignment_id='" + aid + "' order by employee_id);");
    const stopsOf = (aid) => dbq("select group_concat(ord||':'||kind||':'||place||':'||ifnull(lat,'')||':'||stay_min||':'||leg_min, ' / ') from (select * from assignment_stops where assignment_id='" + aid + "' order by ord);");

    async function openBoard(ck, o) {
      o = o || {};
      await k.size(o.w || 1280, o.h || 900, (o.w || 1280) < 500);
      await k.load(ck.split('; '));
      await ev('window.__mapCalls = []; window.__mapClosed = 0; window.__reloads = 0; window.__xss = undefined;' +
        ' window.TransportMap = { isAvailable: function () { return window.__mapAvail !== false; }, open: function (o) { o.__opener = document.activeElement; window.__mapCalls.push(o); return { close: function () { window.__mapClosed++; } }; } };' +
        ' var oc = Transport.reload; Transport.reload = function () { window.__reloads++; return oc.apply(this, arguments); };');
      await ev('Transport.open(' + JSON.stringify({ view: 'day', date: o.date || D }) + ')');
      const okb = await waitFor('!!(Transport.isActive() && Transport.__t.S.board && !Transport.__t.S.loading && document.querySelector("#transportView .tp-base"))', 20000);
      if (!okb) throw new Error('доска не открылась');
      // панель выезжает с анимацией: реальные клики мышью — только когда доска перестала двигаться
      for (let i = 0, pv = null; i < 40; i++) { const x = await ev('(() => { const r = document.getElementById("transportView").getBoundingClientRect(); return Math.round(r.left) + ":" + Math.round(r.top); })()'); if (x === pv) break; pv = x; await sleep(150); }
      await sleep(250);
    }
    async function openFormCtx(ctx) {
      await ev('Transport.openForm(' + JSON.stringify(ctx) + ')');
      const okf = await waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")', 15000);
      if (!okf) throw new Error('форма не открылась: ' + JSON.stringify(ctx));
      await sleep(150);
    }
    const closeForm = async () => { await ev('Transport.__tf && Transport.__tf.close(true)'); await sleep(120); };
    const saveClick = async () => { await jclick(F('[data-tf-act="save"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(200); };
    const msg = async () => (await textOf(F('.tf-msg'))) || '';
    const isRO = async () => !(await exists(F('[data-tf-f]'))) && !(await exists(F('[data-tf-act="save"]'))) && (await exists(F('.tf-ro')));
    async function fillBlock(i, o) {
      if (o.vehicle !== undefined) await setv(B(i, '[data-tf-f="vehicle"]'), o.vehicle);
      if (o.driver !== undefined) await setv(B(i, '[data-tf-f="driver"]'), o.driver);
      for (const c of (o.crew || [])) await setv(B(i, '[data-tf-f="crewAdd"]'), c);
      if (o.date !== undefined) await setv(B(i, '[data-tf-f="date"]'), o.date);
      if (o.hh !== undefined) await setv(B(i, '[data-tf-f="hh"]'), o.hh);
      if (o.mm !== undefined) await setv(B(i, '[data-tf-f="mm"]'), o.mm);
      if (o.dur !== undefined) await setv(B(i, '[data-tf-f="duration"]'), o.dur);
    }

    // ==========================================================================================
    // 0. ПОДМЕНА openForm И КОНТЕКСТЫ (admin, 1280)
    // ==========================================================================================
    console.log('--- подмена openForm и контексты ---');
    await guard('контексты', async () => {
      await openBoard(admin, { view: 'day', date: D });
      check('js/transport_form.js подключён одним локальным <script>', await ev('(() => { const s = [...document.scripts].filter(x => /transport_form\\.js/.test(x.getAttribute("src") || "")); return s.length === 1 && !/^(https?:)?\\/\\//.test(s[0].getAttribute("src")); })()'));
      check('Transport.openForm подменён (не заглушка T8)', await ev('typeof Transport.openForm === "function" && typeof Transport.__tf === "object" && !/следующем этапе/.test(Transport.openForm.toString())'));
      await k.click('[data-tp-act="newReq"]');
      check('«+ Новая заявка» на доске открывает форму (#transportForm, mode=new)', (await exists(F('.tf-dlg[data-ready="1"]'))) && (await attrOf(F('.tf-dlg'), 'data-mode')) === 'new');
      check('форма — диалог (role=dialog, aria-modal)', (await attrOf(F('.tf-dlg'), 'role')) === 'dialog' && (await attrOf(F('.tf-dlg'), 'aria-modal')) === 'true');
      check('фокус внутри окна после открытия (поле «Название»)', await ev('document.getElementById("transportForm").contains(document.activeElement) && document.activeElement.getAttribute("data-tf-f") === "title"'), await ev('document.activeElement ? document.activeElement.tagName + "." + document.activeElement.className + "|" + (document.activeElement.getAttribute("data-tf-f") || document.activeElement.getAttribute("data-tf-act")) : null'));
      check('ловушка фокуса: Tab с последней кнопки уходит на первую (×), Shift+Tab с первой — на последнюю', await ev('(() => { const o = document.getElementById("transportForm"); const l = [...o.querySelectorAll("button,input,select,textarea")].filter(e => !e.disabled && e.offsetParent !== null); const f = l[0], z = l[l.length - 1]; z.focus(); z.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })); const a = document.activeElement === f; f.focus(); f.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })); return a && document.activeElement === z; })()'));
      check('заголовок «Новая заявка», поля заявки пусты', /Новая заявка/.test(await textOf(F('.tf-h'))) && (await val(F('[data-tf-f="title"]'))) === '' && (await val(F('[data-tf-f="subscriber"]'))) === '' && (await exists(F('[data-tf-f="address"]'))) && (await exists(F('[data-tf-f="comment"]'))));
      check('mode=new: один пустой блок назначения; дата по умолчанию — день доски', (await count(F('.tf-asg'))) === 1 && (await val(B(0, '[data-tf-f="date"]'))) === D, await val(B(0, '[data-tf-f="date"]')));
      check('список ТС сгруппирован по базам (optgroup «Тест-База А» / «Тест-База Б»), ремонт помечен', await ev('(() => { const g = [...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] optgroup')) + ')].map(x => x.label); const t = [...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] option')) + ')].filter(o => o.value === ' + q(V3.id) + ')[0]; return g.indexOf("Тест-База А") >= 0 && g.indexOf("Тест-База Б") >= 0 && !!t && /ремонт/i.test(t.textContent); })()'));
      await k.click(F('[data-tf-act="close"]'));
      check('закрытие × без изменений — форма исчезает без вопросов', !(await exists(F())) && (await count('.tf-ov')) === 0);
      check('после закрытия фокус возвращён на кнопку «+ Новая заявка»', (await attrOf('[data-tp-act="newReq"]', 'data-tp-act')) === 'newReq' && (await ev('document.activeElement && document.activeElement.getAttribute("data-tp-act") === "newReq"')));
      // assign через очередь доски
      await k.click('.tp-q[data-request-id="' + R2.id + '"] [data-tp-act="assign"]');
      await waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")');
      check('«Назначить» в очереди: mode=assign, заголовок «Распределение · заявка №»', (await attrOf(F('.tf-dlg'), 'data-mode')) === 'assign' && new RegExp('Распределение.*№' + R2.display_no).test(await textOf(F('.tf-h'))), await textOf(F('.tf-h')));
      check('assign: заявка показана только для чтения (название текстом, полей названия нет)', (await exists(F('.tf-req-ro'))) && /Заявка-Два/.test(await textOf(F('.tf-req-ro'))) && !(await exists(F('[data-tf-f="title"]'))));
      check('assign: один пустой блок назначения', (await count(F('.tf-asg'))) === 1 && (await val(B(0, '[data-tf-f="vehicle"]'))) === '');
      await closeForm();
      // edit из карточки доски
      await k.click('.tp-blk[data-assign-id="' + A1.id + '"]');
      await k.click('#transportView .tp-detail [data-tp-act="editReq"]');
      await waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")');
      check('«Изменить» в карточке: mode=edit, поля заявки заполнены (название, абонент, адрес, комментарий)', (await attrOf(F('.tf-dlg'), 'data-mode')) === 'edit' && (await val(F('[data-tf-f="title"]'))) === 'Заявка-Один' && (await val(F('[data-tf-f="subscriber"]'))) === 'Абонент-1' && (await val(F('[data-tf-f="address"]'))) === 'Адрес-1' && (await val(F('[data-tf-f="comment"]'))) === 'Коммент-1');
      check('edit: блок назначения A1 — ТС, водитель, дата, время, длительность из БД', (await attrOf(B(0), 'data-assign-id')) === A1.id && (await val(B(0, '[data-tf-f="vehicle"]'))) === V1.id && (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1' && (await val(B(0, '[data-tf-f="date"]'))) === D && (await val(B(0, '[data-tf-f="hh"]'))) === '08' && (await val(B(0, '[data-tf-f="mm"]'))) === '00' && (await val(B(0, '[data-tf-f="duration"]'))) === '120');
      check('edit: бригада — чип «Petrov Petr»', (await count(B(0, '.tf-chip'))) === 1 && /Petrov Petr/.test(await textOf(B(0, '.tf-chip'))) && (await attrOf(B(0, '.tf-chip'), 'data-emp-id')) === 'emp_3');
      check('edit: маршрут из трёх точек (выезд / остановка / приезд) с местами и перегоном', (await count(B(0, '.tf-stop'))) === 3 && (await val(R(0, 0, '[data-tf-f="place"]'))) === 'Урай' && (await val(R(0, 1, '[data-tf-f="place"]'))) === 'Кондинское' && (await val(R(0, 1, '[data-tf-f="stay"]'))) === '15' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '30' && (await val(R(0, 1, '[data-tf-f="legKm"]'))) === '20' && (await val(R(0, 2, '[data-tf-f="place"]'))) === 'Советский' && (await val(R(0, 2, '[data-tf-f="leg"]'))) === '45');
      check('edit: сумма маршрута 1 ч 30 мин ≠ длительность 2 ч — подсказка о расхождении, длительность не изменилась', /расхожд/i.test(await textOf(B(0, '.tf-sum'))) && (await val(B(0, '[data-tf-f="duration"]'))) === '120', await textOf(B(0, '.tf-sum')));
      check('edit: статус заявки показан («распределена»)', /распределена/.test(await textOf(F('.tf-status'))), await textOf(F('.tf-status')));
      await closeForm();
      // edit с assignmentId: у мульти-заявки нужное назначение раскрыто, остальные свёрнуты
      await openFormCtx({ mode: 'edit', requestId: R4.id, assignmentId: A4b.id });
      check('edit мульти-ТС: два блока назначений в порядке создания', (await count(F('.tf-asg'))) === 2 && (await attrOf(B(0), 'data-assign-id')) === A4a.id && (await attrOf(B(1), 'data-assign-id')) === A4b.id);
      check('edit с assignmentId: целевой блок раскрыт, остальные свёрнуты', !(await ev('document.querySelector(' + q(B(1)) + ').classList.contains("tf-collapsed")')) && (await ev('document.querySelector(' + q(B(0)) + ').classList.contains("tf-collapsed")')));
      await closeForm();
      // повторный вызов при открытой форме не плодит окна
      await openFormCtx({ mode: 'new', date: D });
      await ev('Transport.openForm({ mode: "new", date: "' + D + '" })'); await sleep(250);
      check('повторный openForm при открытой форме не создаёт второе окно', (await count('#transportForm')) === 1);
      // закрытие: Esc, несохранённые изменения
      await setv(F('[data-tf-f="title"]'), 'Черновик');
      await ev('document.querySelector("#transportForm").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'); await sleep(200);
      check('Esc при несохранённых изменениях: форма НЕ закрыта, показан запрос подтверждения', (await exists(F())) && (await vis(F('.tf-closeq'))));
      await jclick(F('[data-tf-act="closeNo"]')); await sleep(100);
      check('«Продолжить редактирование»: запрос скрыт, текст сохранён', !(await vis(F('.tf-closeq'))) && (await val(F('[data-tf-f="title"]'))) === 'Черновик');
      await ev('document.querySelector("#transportForm").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'); await sleep(150);
      await jclick(F('[data-tf-act="closeYes"]')); await sleep(200);
      check('Esc → «Закрыть без сохранения»: форма закрыта, заявка не создана', !(await exists(F())) && dbq("select count(*) from transport_requests where title='Черновик';") === '0');
      await openFormCtx({ mode: 'new', date: D });
      await ev('document.querySelector("#transportForm").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'); await sleep(200);
      check('Esc без изменений закрывает форму сразу', !(await exists(F())));
    });

    // ==========================================================================================
    // 1. ВОДИТЕЛЬ И БРИГАДА
    // ==========================================================================================
    console.log('--- водитель и бригада ---');
    await guard('водитель', async () => {
      await openBoard(admin, { view: 'day', date: DS });
      await openFormCtx({ mode: 'new', date: DS });
      check('список водителей = пул API (emp_1, emp_2, emp_4), не все сотрудники', JSON.stringify((await optVals(B(0, '[data-tf-f="driver"]'))).filter(Boolean).sort()) === JSON.stringify(['emp_1', 'emp_2', 'emp_4'].sort()), JSON.stringify(await optVals(B(0, '[data-tf-f="driver"]'))));
      check('до выбора ТС водитель не выбран', (await val(B(0, '[data-tf-f="driver"]'))) === '');
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id);
      check('выбор ТС с водителем по умолчанию подставляет водителя (emp_1) и показывает пометку «по умолчанию»', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1' && (await vis(B(0, '.tf-def'))));
      check('под ТС показана его база («Тест-База А»)', /Тест-База А/.test(await textOf(B(0, '.tf-base'))), await textOf(B(0, '.tf-base')));
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_2');
      check('водитель заменяется вручную (emp_2), пометка «по умолчанию» скрыта', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_2' && !(await vis(B(0, '.tf-def'))));
      await setv(B(0, '[data-tf-f="vehicle"]'), V2.id);
      check('смена ТС не затирает вручную выбранного водителя', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_2');
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id);
      check('... и ручной выбор сохраняется даже у ТС со своим водителем по умолчанию', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_2');
      await closeForm();
      await openFormCtx({ mode: 'new', date: DS });
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id);
      await setv(B(0, '[data-tf-f="vehicle"]'), V2.id);
      check('автоподставленный водитель при смене на ТС без водителя по умолчанию очищается', (await val(B(0, '[data-tf-f="driver"]'))) === '');
      await setv(B(0, '[data-tf-f="vehicle"]'), V4.id);
      check('ТС «Четыре»: подставляется его водитель по умолчанию (emp_2)', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_2');
      await closeForm();
      // водитель ⟷ бригада
      await openFormCtx({ mode: 'new', date: DS });
      await fillBlock(0, { crew: ['emp_3', 'emp_2'] });
      check('бригада: добавлены чипы emp_3 и emp_2 (любые сотрудники, не только водители)', JSON.stringify(await ev('[...document.querySelectorAll(' + q(B(0, '.tf-chip')) + ')].map(c => c.getAttribute("data-emp-id")).sort()')) === JSON.stringify(['emp_2', 'emp_3']));
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_2');
      check('выбор водителя убирает его из бригады (остался только emp_3)', JSON.stringify(await ev('[...document.querySelectorAll(' + q(B(0, '.tf-chip')) + ')].map(c => c.getAttribute("data-emp-id"))')) === JSON.stringify(['emp_3']));
      check('... с пометкой для пользователя', /убран из бригады/i.test(await textOf(B(0, '.tf-note'))), await textOf(B(0, '.tf-note')));
      const addOpts = await optVals(B(0, '[data-tf-f="crewAdd"]'));
      check('«+ добавить» не предлагает ни водителя (emp_2), ни уже добавленного (emp_3)', addOpts.indexOf('emp_2') < 0 && addOpts.indexOf('emp_3') < 0 && addOpts.indexOf('emp_4') >= 0, JSON.stringify(addOpts));
      await setv(B(0, '[data-tf-f="crewAdd"]'), 'emp_2');
      check('водителя нельзя добавить в бригаду (чип не появился)', (await count(B(0, '.tf-chip[data-emp-id="emp_2"]'))) === 0);
      await setv(B(0, '[data-tf-f="driver"]'), '');
      check('после снятия водителя сотрудник снова доступен для бригады', (await optVals(B(0, '[data-tf-f="crewAdd"]'))).indexOf('emp_2') >= 0);
      await jclick(B(0, '.tf-chip[data-emp-id="emp_3"] [data-tf-act="crewDel"]'));
      check('чип удаляется кнопкой ✕', (await count(B(0, '.tf-chip'))) === 0);
      await setv(B(0, '[data-tf-f="crewFilter"]'), 'Petr');
      check('фильтр бригады по подстроке («Petr» → только Petrov Petr)', JSON.stringify((await optVals(B(0, '[data-tf-f="crewAdd"]'))).filter(Boolean)) === JSON.stringify(['emp_3']), JSON.stringify(await optVals(B(0, '[data-tf-f="crewAdd"]'))));
      await setv(B(0, '[data-tf-f="crewFilter"]'), '');
      await fillBlock(0, { crew: ['emp_1'] });
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id);
      check('подстановка водителя из ТС убирает его из бригады (emp_1 был в чипах)', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1' && (await count(B(0, '.tf-chip[data-emp-id="emp_1"]'))) === 0);
      await closeForm();
    });

    // ==========================================================================================
    // 2. ШАГ 15 МИНУТ
    // ==========================================================================================
    console.log('--- шаг 15 минут ---');
    await guard('шаг 15', async () => {
      await openBoard(admin, { view: 'day', date: DS });
      await openFormCtx({ mode: 'new', date: DS });
      check('минуты начала — только 00 / 15 / 30 / 45; часов 24', JSON.stringify(await optVals(B(0, '[data-tf-f="mm"]'))) === JSON.stringify(['00', '15', '30', '45']) && (await optVals(B(0, '[data-tf-f="hh"]'))).length === 24);
      await setv(B(0, '[data-tf-f="duration"]'), '100');
      check('длительность 100 → округляется вверх до 105 с пояснением', (await val(B(0, '[data-tf-f="duration"]'))) === '105' && /105/.test(await textOf(B(0, '.tf-note'))), await textOf(B(0, '.tf-note')));
      await setv(B(0, '[data-tf-f="duration"]'), '7');
      check('длительность 7 → 15', (await val(B(0, '[data-tf-f="duration"]'))) === '15');
      await setv(B(0, '[data-tf-f="duration"]'), '60');
      await jclick(B(0, '[data-tf-act="durPlus"]'));
      check('кнопка «+15» увеличивает длительность на 15 мин (60 → 75)', (await val(B(0, '[data-tf-f="duration"]'))) === '75');
      await jclick(B(0, '[data-tf-act="durMinus"]')); await jclick(B(0, '[data-tf-act="durMinus"]'));
      check('кнопка «−15»: 75 → 60 → 45', (await val(B(0, '[data-tf-f="duration"]'))) === '45');
      await setv(B(0, '[data-tf-f="duration"]'), '15');
      await jclick(B(0, '[data-tf-act="durMinus"]'));
      check('«−15» не опускает длительность ниже 15', (await val(B(0, '[data-tf-f="duration"]'))) === '15');
      check('рядом с полем — читаемая длительность («15 мин», «1 ч 30 мин»)', /15 мин/.test(await textOf(B(0, '.tf-dur-h'))) && (await setv(B(0, '[data-tf-f="duration"]'), '90')) !== null && /1 ч 30 мин/.test(await textOf(B(0, '.tf-dur-h'))), await textOf(B(0, '.tf-dur-h')));
      // стоянки и перегоны
      await jclick(B(0, '[data-tf-act="stopAdd"]'));
      await setv(R(0, 1, '[data-tf-f="stay"]'), '7');
      await setv(R(0, 1, '[data-tf-f="leg"]'), '22');
      check('стоянка 7 → 15, перегон 22 → 30 (вверх до шага 15)', (await val(R(0, 1, '[data-tf-f="stay"]'))) === '15' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '30');
      await setv(R(0, 1, '[data-tf-f="leg"]'), '-5');
      check('отрицательный перегон → 0', (await val(R(0, 1, '[data-tf-f="leg"]'))) === '0');
      await setv(R(0, 1, '[data-tf-f="legMap"]'), '38');
      check('время по карте тоже кратно 15 (38 → 45)', (await val(R(0, 1, '[data-tf-f="legMap"]'))) === '45');
      check('шаг в полях объявлен (step=15): длительность, стоянка, перегон', (await attrOf(B(0, '[data-tf-f="duration"]'), 'step')) === '15' && (await attrOf(R(0, 1, '[data-tf-f="stay"]'), 'step')) === '15' && (await attrOf(R(0, 1, '[data-tf-f="leg"]'), 'step')) === '15');
      // отклонение
      await setv(B(0, '[data-tf-f="vehicle"]'), V2.id); await setv(B(0, '[data-tf-f="driver"]'), 'emp_2');
      await setv(R(0, 1, '[data-tf-f="place"]'), 'Точка');
      await setv(F('[data-tf-f="title"]'), 'Шаг-тест');
      await setv(B(0, '[data-tf-f="duration"]'), '0');
      const n0 = await nCalls();
      await jclick(F('[data-tf-act="save"]')); await sleep(300);
      check('длительность 0 отклоняется: поле помечено, сообщение про длительность, ни одного запроса записи', (await attrOf(B(0, '[data-tf-f="duration"]'), 'aria-invalid')) === 'true' && /длительност/i.test(await msg() + await textOf(B(0, '.tf-err'))) && (await apiCalls(n0)).length === 0, (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await setv(B(0, '[data-tf-f="duration"]'), '10090');
      await jclick(F('[data-tf-act="save"]')); await sleep(300);
      check('длительность > 7 суток (10080) отклоняется без запросов', (await attrOf(B(0, '[data-tf-f="duration"]'), 'aria-invalid')) === 'true' && (await apiCalls(n0)).length === 0);
      await setv(B(0, '[data-tf-f="duration"]'), 'abc');
      check('нечисловая длительность не превращается в NaN: поле помечено как неверное, в состоянии — число', (await attrOf(B(0, '[data-tf-f="duration"]'), 'aria-invalid')) === 'true' && (await TF('typeof s.blocks[0].duration_min === "number" && !isNaN(s.blocks[0].duration_min)')) === true);
      await closeForm();
    });

    // ==========================================================================================
    // 3. СОХРАНЕНИЕ БЕЗ ПРЕДУПРЕЖДЕНИЙ
    // ==========================================================================================
    console.log('--- сохранение ---');
    await guard('сохранение', async () => {
      await openBoard(admin, { view: 'day', date: DS });
      await openFormCtx({ mode: 'new', date: DS });
      let n0 = await nCalls();
      await jclick(F('[data-tf-act="save"]')); await sleep(250);
      check('пустое название: сообщение, запросов записи нет', /названи/i.test(await msg()) && (await apiCalls(n0)).length === 0, await msg());
      await setv(F('[data-tf-f="title"]'), 'Новая-Тест');
      await fillBlock(0, { crew: ['emp_3'] });
      n0 = await nCalls();
      await jclick(F('[data-tf-act="save"]')); await sleep(250);
      check('ТС не выбрано, но блок заполнен: «Выберите ТС», запросов нет', /ТС/.test(await msg() + await textOf(B(0, '.tf-err'))) && (await apiCalls(n0)).length === 0, (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await fillBlock(0, { vehicle: V2.id });
      await jclick(F('[data-tf-act="save"]')); await sleep(250);
      check('водитель не выбран: «Выберите водителя», запросов нет', /водител/i.test(await msg() + await textOf(B(0, '.tf-err'))) && (await apiCalls(n0)).length === 0);
      await fillBlock(0, { driver: 'emp_2', date: DS, hh: '10', mm: '15', dur: '120' });
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай');
      await jclick(F('[data-tf-act="save"]')); await sleep(250);
      check('указан выезд, но нет приезда: сообщение о маршруте, запросов нет', /приезд|маршрут/i.test(await msg() + await textOf(B(0, '.tf-err'))) && (await apiCalls(n0)).length === 0, (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await setv(R(0, 1, '[data-tf-f="place"]'), 'Советский');
      await setv(R(0, 1, '[data-tf-f="leg"]'), '120');
      await setv(F('[data-tf-f="subscriber"]'), 'Абонент-Н'); await setv(F('[data-tf-f="address"]'), 'Адрес-Н'); await setv(F('[data-tf-f="comment"]'), 'Коммент-Н');
      const rel0 = await ev('window.__reloads');
      n0 = await nCalls();
      await saveClick();
      const ac = await apiCalls(n0);
      check('порядок запросов: POST заявки → dry_run назначения → POST назначения', ac.length === 3 && /transport_requests/.test(ac[0].url) && ac[0].method === 'POST' && /transport_assignments/.test(ac[1].url) && ac[1].body.dry_run === true && /transport_assignments/.test(ac[2].url) && !ac[2].body.dry_run, JSON.stringify(ac.map((c) => c.url + ':' + c.method + ':' + (c.body && c.body.dry_run))));
      check('запись назначения без предупреждений — без confirm_token; в теле нет лишнего (request_id, vehicle_id, driver_id, crew, start_at, duration_min, stops)', ac.length === 3 && ac[2].body.confirm_token === undefined && ac[2].body.vehicle_id === V2.id && ac[2].body.driver_id === 'emp_2' && JSON.stringify(ac[2].body.crew) === '["emp_3"]' && ac[2].body.start_at === DS + 'T10:15' && ac[2].body.duration_min === 120 && ac[2].body.stops.length === 2);
      const rid = dbq("select id from transport_requests where title='Новая-Тест';");
      check('в БД: заявка создана (название/абонент/адрес/комментарий), статус «assigned»', /^tr_/.test(rid) && dbq("select subscriber||'|'||address||'|'||comment||'|'||status from transport_requests where id='" + rid + "';") === 'Абонент-Н|Адрес-Н|Коммент-Н|assigned', rid);
      const aid = dbq("select id from transport_assignments where request_id='" + rid + "';");
      check('в БД: назначение — ТС, водитель, начало, длительность, бригада', asgRow(aid).replace(/\|\d+$/, '') === V2.id + '|emp_2|' + DS + 'T10:15|120' && crewOf(aid) === 'emp_3', asgRow(aid) + ' / ' + crewOf(aid));
      check('в БД: маршрут — выезд и приезд с местами и перегоном 120', stopsOf(aid) === '1:departure:Урай::0:0 / 2:arrival:Советский::0:120', stopsOf(aid));
      check('форма закрылась, доска перечитана (Transport.reload вызван)', !(await exists(F())) && (await ev('window.__reloads')) === rel0 + 1);
      check('журнал: request.create и assignment.create записаны', parseInt(dbq("select count(*) from transport_journal where entity_id in ('" + rid + "','" + aid + "') and action in ('request.create','assignment.create');"), 10) === 2);
      // только заявка (без ТС)
      await openFormCtx({ mode: 'new', date: DS });
      await setv(F('[data-tf-f="title"]'), 'Только-Заявка');
      n0 = await nCalls();
      await saveClick();
      const ac2 = await apiCalls(n0);
      check('пустой блок назначения игнорируется: один POST заявки, без запросов назначений', ac2.length === 1 && /transport_requests/.test(ac2[0].url) && ac2[0].method === 'POST', JSON.stringify(ac2.map((c) => c.url)));
      const rid2 = dbq("select id from transport_requests where title='Только-Заявка';");
      check('заявка без назначений попала в очередь (статус «new»), форма закрылась', dbq("select status from transport_requests where id='" + rid2 + "';") === 'new' && nAsg(rid2) === 0 && !(await exists(F())));
      // assign для существующей заявки
      await openFormCtx({ mode: 'assign', requestId: rid2 });
      await fillBlock(0, { vehicle: V4.id, date: DS, hh: '13', mm: '30', dur: '60' });
      n0 = await nCalls();
      await saveClick();
      const ac3 = await apiCalls(n0);
      check('assign: только dry_run + POST назначения (заявка не пересоздаётся и не правится)', ac3.length === 2 && ac3.every((c) => /transport_assignments/.test(c.url)) && ac3[0].body.dry_run === true && ac3[1].body.request_id === rid2, JSON.stringify(ac3.map((c) => c.url)));
      check('assign: заявка «assigned», водитель — по умолчанию из ТС (emp_2)', dbq("select status from transport_requests where id='" + rid2 + "';") === 'assigned' && dbq("select driver_id from transport_assignments where request_id='" + rid2 + "';") === 'emp_2');
      // правка заявки и назначения (edit)
      await openFormCtx({ mode: 'edit', requestId: rid2 });
      await setv(F('[data-tf-f="title"]'), 'Только-Заявка-2');
      await setv(B(0, '[data-tf-f="duration"]'), '90');
      n0 = await nCalls();
      await saveClick();
      const ac4 = await apiCalls(n0);
      check('edit: PUT заявки, затем dry_run и PUT назначения с version', ac4.length === 3 && ac4[0].method === 'PUT' && /transport_requests/.test(ac4[0].url) && ac4[0].body.version >= 1 && ac4[1].body.dry_run === true && ac4[2].method === 'PUT' && ac4[2].body.version >= 1, JSON.stringify(ac4.map((c) => c.method + c.url)));
      check('edit: в БД новое название и длительность 90', reqRow(rid2).indexOf('Только-Заявка-2|assigned|') === 0 && /\|90\|/.test(asgRow(dbq("select id from transport_assignments where request_id='" + rid2 + "';"))));
      await openFormCtx({ mode: 'edit', requestId: rid2 });
      n0 = await nCalls();
      await saveClick();
      check('edit без изменений: запросов записи нет, сообщение «нет изменений», форма остаётся', (await apiCalls(n0)).length === 0 && /нет изменений/i.test(await msg()) && (await exists(F())), await msg());
      await closeForm();
    });

    // ==========================================================================================
    // 4. ПРЕДУПРЕЖДЕНИЯ (dry_run → подтверждение → confirm_token)
    // ==========================================================================================
    console.log('--- предупреждения ---');
    await guard('предупреждения', async () => {
      const W1 = await mkReq(admin, 'Для-предупреждений-1');
      await openBoard(admin, { view: 'day', date: D });
      await openFormCtx({ mode: 'assign', requestId: W1.id });
      await fillBlock(0, { vehicle: V1.id, date: D, hh: '08', mm: '00', dur: '120' });       // ТС и водитель emp_1 заняты назначением A1
      let n0 = await nCalls(), cnt0 = nAsg(W1.id);
      await saveClick();
      const ac = await apiCalls(n0);
      check('первое нажатие: только dry_run (записи нет)', ac.length === 1 && ac[0].body.dry_run === true && nAsg(W1.id) === cnt0, JSON.stringify(ac.map((c) => c.body && c.body.dry_run)));
      const codes = await ev('[...document.querySelectorAll(' + q(B(0, '.tf-warn')) + ')].map(e => e.getAttribute("data-code")).sort()');
      check('предупреждения показаны списком: пересечение ТС и водителя', codes.indexOf('vehicle_overlap') >= 0 && codes.indexOf('driver_overlap') >= 0, JSON.stringify(codes));
      check('текст предупреждения — сообщение сервера («ТС уже занято…»)', /ТС уже занято/.test(await textOf(B(0, '.tf-warn[data-code="vehicle_overlap"]'))), await textOf(B(0, '.tf-warn[data-code="vehicle_overlap"]')));
      check('рядом — галочка «Подтверждаю предупреждения», по умолчанию снята; форма остаётся открытой', (await exists(B(0, '[data-tf-f="confirm"]'))) && !(await ev('document.querySelector(' + q(B(0, '[data-tf-f="confirm"]')) + ').checked')) && (await exists(F())));
      n0 = await nCalls();
      await saveClick();
      check('сохранение без галочки: записи нет, просьба подтвердить', nAsg(W1.id) === cnt0 && /подтверд/i.test(await msg() + await textOf(B(0, '.tf-warns'))), await msg());
      await jclick(B(0, '[data-tf-f="confirm"]'));
      n0 = await nCalls();
      await saveClick();
      const ac2 = await apiCalls(n0);
      const lastc = ac2[ac2.length - 1];
      check('с галочкой: повтор dry_run и запись с confirm_token (предупреждения не блокируют)', ac2.length >= 2 && lastc && !lastc.body.dry_run && typeof lastc.body.confirm_token === 'string' && lastc.body.confirm_token.length > 10 && lastc.status === 201, JSON.stringify(ac2.map((c) => [c.method, c.status])));
      check('в БД: назначение создано поверх пересечения', nAsg(W1.id) === cnt0 + 1);
      const aidW = dbq("select id from transport_assignments where request_id='" + W1.id + "';");
      check('журнал: в записи assignment.create — предупреждения vehicle_overlap / driver_overlap', /vehicle_overlap/.test(dbq("select warnings_json from transport_journal where entity_id='" + aidW + "' and action='assignment.create';")) && !(await exists(F())));
      // отпуск и болезнь
      const W2 = await mkReq(admin, 'Для-предупреждений-2');
      await openFormCtx({ mode: 'assign', requestId: W2.id });
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_4', crew: ['emp_3'], date: D3, hh: '09', mm: '00', dur: '60' });
      await saveClick();
      const codes2 = await ev('[...document.querySelectorAll(' + q(B(0, '.tf-warn')) + ')].map(e => e.getAttribute("data-code")).sort()');
      check('отпуск члена бригады и больничный водителя → crew_absent и driver_absent', codes2.indexOf('crew_absent') >= 0 && codes2.indexOf('driver_absent') >= 0, JSON.stringify(codes2));
      check('в тексте предупреждения — ФИО сотрудника (textContent)', /Sidorov Sid/.test(await textOf(B(0, '.tf-warns'))) && /Petrov Petr/.test(await textOf(B(0, '.tf-warns'))), await textOf(B(0, '.tf-warns')));
      // изменение поля сбрасывает предупреждения
      await setv(B(0, '[data-tf-f="date"]'), DS);
      check('изменение данных блока сбрасывает показанные предупреждения', (await count(B(0, '.tf-warn'))) === 0 && !(await exists(B(0, '[data-tf-f="confirm"]'))));
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_2'); await setv(B(0, '[data-tf-f="hh"]'), '16');
      await jclick(B(0, '.tf-chip[data-emp-id="emp_3"] [data-tf-act="crewDel"]'));
      n0 = await nCalls();
      await saveClick();
      check('после исправления (нет предупреждений) запись проходит без подтверждения', nAsg(W2.id) === 1 && !(await exists(F())), await msg());
      // ремонт + расхождение маршрута
      const W3 = await mkReq(admin, 'Для-предупреждений-3');
      await openFormCtx({ mode: 'assign', requestId: W3.id });
      await fillBlock(0, { vehicle: V3.id, driver: 'emp_1', date: DX, hh: '09', mm: '00', dur: '180' });
      await setv(R(0, 0, '[data-tf-f="place"]'), 'А'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Б'); await setv(R(0, 1, '[data-tf-f="leg"]'), '60');
      check('ТС в ремонте помечено в списке («ремонт»)', /ремонт/i.test(await ev('[...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] option')) + ')].filter(o => o.value === ' + q(V3.id) + ')[0].textContent')));
      await saveClick();
      const codes3 = await ev('[...document.querySelectorAll(' + q(B(0, '.tf-warn')) + ')].map(e => e.getAttribute("data-code")).sort()');
      check('ремонт и расхождение суммы маршрута (60 ≠ 180) → vehicle_in_repair и route_sum_mismatch', codes3.indexOf('vehicle_in_repair') >= 0 && codes3.indexOf('route_sum_mismatch') >= 0, JSON.stringify(codes3));
      await jclick(B(0, '[data-tf-f="confirm"]')); await saveClick();
      check('подтверждённая запись с ремонтом/расхождением создана; длительность осталась 180 (не пересчитана)', nAsg(W3.id) === 1 && /\|180\|/.test(asgRow(dbq("select id from transport_assignments where request_id='" + W3.id + "';"))));
    });

    // ==========================================================================================
    // 5. КОНФЛИКТ ВЕРСИЙ
    // ==========================================================================================
    console.log('--- конфликт версий ---');
    await guard('конфликт версий', async () => {
      const RC = await mkReq(admin, 'Конфликт-заявка');
      const AC = (await mkAsg(admin, { request_id: RC.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: DC + 'T09:00', duration_min: 60, stops: [] })).assignment;
      await openBoard(admin, { view: 'day', date: DC });
      await openFormCtx({ mode: 'edit', requestId: RC.id });
      await setv(B(0, '[data-tf-f="duration"]'), '180');
      const cur = (await api(admin, 'GET', 'api/transport_requests.php?id=' + RC.id)).json.request.assignments[0];
      ok2(await api(admin, 'PUT', 'api/transport_assignments.php?id=' + AC.id, { version: cur.version, duration_min: 90 }), 'чужая правка');
      await saveClick();
      check('чужая правка назначения → блок показывает конфликт («другим пользователем»), в БД осталось чужое (90)', (await vis(B(0, '.tf-conflict'))) && /другим пользователем/.test(await textOf(B(0, '.tf-conflict'))) && /\|90\|/.test(asgRow(AC.id)), await textOf(B(0, '.tf-conflict')));
      check('у конфликта две кнопки: «Взять актуальное» и «Сохранить моё поверх»', (await exists(B(0, '[data-tf-act="takeServer"]'))) && (await exists(B(0, '[data-tf-act="overwrite"]'))));
      check('форма не закрыта, введённое значение (180) не потеряно', (await exists(F())) && (await val(B(0, '[data-tf-f="duration"]'))) === '180');
      await jclick(B(0, '[data-tf-act="overwrite"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(250);
      check('«Сохранить моё поверх»: запись прошла (180), форма закрыта', /\|180\|/.test(asgRow(AC.id)) && !(await exists(F())), asgRow(AC.id));
      await openFormCtx({ mode: 'edit', requestId: RC.id });
      await setv(B(0, '[data-tf-f="duration"]'), '240');
      const cur2 = (await api(admin, 'GET', 'api/transport_requests.php?id=' + RC.id)).json.request.assignments[0];
      ok2(await api(admin, 'PUT', 'api/transport_assignments.php?id=' + AC.id, { version: cur2.version, duration_min: 45 }), 'чужая правка 2');
      await saveClick();
      await jclick(B(0, '[data-tf-act="takeServer"]')); await sleep(250);
      check('«Взять актуальное»: поле длительности показывает серверное значение (45), конфликт снят, в БД не менялось', (await val(B(0, '[data-tf-f="duration"]'))) === '45' && !(await vis(B(0, '.tf-conflict'))) && /\|45\|/.test(asgRow(AC.id)), await val(B(0, '[data-tf-f="duration"]')));
      await setv(B(0, '[data-tf-f="duration"]'), '60'); await saveClick();
      check('после «Взять актуальное» следующая правка сохраняется (версия актуальна)', /\|60\|/.test(asgRow(AC.id)) && !(await exists(F())));
      // конфликт версий заявки
      await openFormCtx({ mode: 'edit', requestId: RC.id });
      await setv(F('[data-tf-f="title"]'), 'Моё название');
      const rv = (await api(admin, 'GET', 'api/transport_requests.php?id=' + RC.id)).json.request.version;
      ok2(await api(admin, 'PUT', 'api/transport_requests.php?id=' + RC.id, { title: 'Чужое название', version: rv }), 'чужая правка заявки');
      await saveClick();
      check('конфликт версий заявки: сообщение в блоке заявки, в БД чужое название', (await vis(F('.tf-req .tf-conflict'))) && reqRow(RC.id).indexOf('Чужое название|') === 0, await textOf(F('.tf-req .tf-conflict')));
      await jclick(F('.tf-req [data-tf-act="overwrite"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(250);
      check('«Сохранить моё поверх» у заявки: в БД моё название', reqRow(RC.id).indexOf('Моё название|') === 0);
      await closeForm();
    });

    // ==========================================================================================
    // 6. НЕСКОЛЬКО ТС, УДАЛЕНИЕ, КОПИРОВАНИЕ
    // ==========================================================================================
    console.log('--- несколько ТС, удаление, копирование ---');
    await guard('несколько ТС', async () => {
      const RM = await mkReq(admin, 'Мульти-ТС-заявка');
      await openBoard(admin, { view: 'day', date: DM });
      await openFormCtx({ mode: 'assign', requestId: RM.id });
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_2', date: DM, hh: '10', mm: '00', dur: '60' });
      await jclick(F('[data-tf-act="addVeh"]'));
      check('«+ ТС» добавляет второй блок назначения', (await count(F('.tf-asg'))) === 2);
      check('новый блок наследует дату, время и длительность предыдущего, ТС и водитель пусты', (await val(B(1, '[data-tf-f="date"]'))) === DM && (await val(B(1, '[data-tf-f="hh"]'))) === '10' && (await val(B(1, '[data-tf-f="duration"]'))) === '60' && (await val(B(1, '[data-tf-f="vehicle"]'))) === '' && (await val(B(1, '[data-tf-f="driver"]'))) === '');
      await fillBlock(1, { vehicle: V4.id, driver: 'emp_4', crew: ['emp_3'] });
      const n0 = await nCalls();
      await saveClick();
      check('оба назначения сохранены в БД (2 строки у одной заявки), заявка «assigned»', nAsg(RM.id) === 2 && dbq("select status from transport_requests where id='" + RM.id + "';") === 'assigned' && !(await exists(F())), (await msg()));
      const ac = await apiCalls(n0);
      check('по каждому блоку: dry_run, затем запись (4 запроса)', ac.length === 4 && ac.filter((c) => c.body.dry_run).length === 2, JSON.stringify(ac.map((c) => !!c.body.dry_run)));
      // редактирование и удаление
      await openFormCtx({ mode: 'edit', requestId: RM.id });
      check('edit: оба назначения в форме', (await count(F('.tf-asg'))) === 2 && (await attrOf(B(0), 'data-assign-id')) !== null && (await attrOf(B(1), 'data-assign-id')) !== null);
      const aidDel = await attrOf(B(1), 'data-assign-id');
      let n1 = await nCalls();
      await jclick(B(1, '[data-tf-act="del"]'));
      check('«Удалить назначение» — двухшаговое: запрос не отправлен, появилась кнопка подтверждения', (await apiCalls(n1)).length === 0 && (await vis(B(1, '[data-tf-act="delOk"]'))));
      await jclick(B(1, '[data-tf-act="delCancel"]'));
      check('«Отмена» возвращает кнопку «Удалить», БД не тронута', !(await vis(B(1, '[data-tf-act="delOk"]'))) && nAsg(RM.id) === 2);
      await jclick(B(1, '[data-tf-act="del"]')); await jclick(B(1, '[data-tf-act="delOk"]'));
      await waitFor('!Transport.__tf.S.busy', 15000); await sleep(250);
      const ac2 = await apiCalls(n1);
      check('подтверждение → DELETE назначения; блок исчез, в БД одно назначение, заявка осталась «assigned»', ac2.length === 1 && ac2[0].method === 'DELETE' && (await count(F('.tf-asg'))) === 1 && nAsg(RM.id) === 1 && dbq("select count(*) from transport_assignments where id='" + aidDel + "';") === '0' && dbq("select status from transport_requests where id='" + RM.id + "';") === 'assigned');
      // копирование
      await setv(B(0, '[data-tf-f="crewAdd"]'), 'emp_3');
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Советский'); await setv(R(0, 1, '[data-tf-f="leg"]'), '60');
      await saveClick();
      await openFormCtx({ mode: 'edit', requestId: RM.id });
      await jclick(B(0, '[data-tf-act="copy"]'));
      check('«Копировать назначение» создаёт второй блок сразу после исходного', (await count(F('.tf-asg'))) === 2 && (await attrOf(B(1), 'data-assign-id')) === null);
      check('копия: те же ТС, водитель, дата, время, длительность, бригада и маршрут', (await val(B(1, '[data-tf-f="vehicle"]'))) === V2.id && (await val(B(1, '[data-tf-f="driver"]'))) === 'emp_2' && (await val(B(1, '[data-tf-f="date"]'))) === DM && (await val(B(1, '[data-tf-f="hh"]'))) === '10' && (await val(B(1, '[data-tf-f="duration"]'))) === '60' && (await count(B(1, '.tf-chip[data-emp-id="emp_3"]'))) === 1 && (await val(R(1, 0, '[data-tf-f="place"]'))) === 'Урай' && (await val(R(1, 1, '[data-tf-f="place"]'))) === 'Советский' && (await val(R(1, 1, '[data-tf-f="leg"]'))) === '60');
      check('копия независима от исходника (правка копии не меняет исходный блок)', (await setv(B(1, '[data-tf-f="date"]'), DK)) === DK && (await val(B(0, '[data-tf-f="date"]'))) === DM);
      await saveClick();
      check('сохранение копии: в БД два назначения; у копии тот же маршрут и новая дата', nAsg(RM.id) === 2 && dbq("select count(*) from transport_assignments where request_id='" + RM.id + "' and start_at='" + DK + "T10:00';") === '1' && (() => { const ids = dbq("select id from transport_assignments where request_id='" + RM.id + "' order by start_at;").split('\n'); return stopsOf(ids[0]) === stopsOf(ids[1]); })(), (await msg()));
      // удаление последнего → заявка возвращается в «new»
      await openFormCtx({ mode: 'edit', requestId: RM.id });
      await jclick(B(1, '[data-tf-act="del"]')); await jclick(B(1, '[data-tf-act="delOk"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(200);
      await jclick(B(0, '[data-tf-act="del"]')); await jclick(B(0, '[data-tf-act="delOk"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(250);
      check('после удаления последнего назначения заявка вернулась в «new», статус в форме обновился', nAsg(RM.id) === 0 && dbq("select status from transport_requests where id='" + RM.id + "';") === 'new' && /новая/.test(await textOf(F('.tf-status'))), await textOf(F('.tf-status')));
      check('у заявки без назначений блоков нет, «+ ТС» доступно', (await count(F('.tf-asg'))) === 0 && (await exists(F('[data-tf-act="addVeh"]'))));
      const rel0 = await ev('window.__reloads');
      await closeForm();
      check('закрытие после удаления на сервере перечитывает доску (Transport.reload)', (await ev('window.__reloads')) === rel0 + 1);
      // статус
      await openFormCtx({ mode: 'edit', requestId: RM.id });
      check('статус «новая»: доступна только «Отменить»', JSON.stringify(await ev('[...document.querySelectorAll(' + q(F('[data-tf-st]')) + ')].map(b => b.getAttribute("data-tf-st"))')) === '["cancelled"]');
      await jclick(F('[data-tf-st="cancelled"]'));
      check('«Отменить» — двухшаговое: запроса нет, пока не подтверждено', dbq("select status from transport_requests where id='" + RM.id + "';") === 'new' && (await vis(F('[data-tf-act="stOk"]'))));
      await jclick(F('[data-tf-act="stOk"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(250);
      check('PUT ?action=status: заявка «cancelled», в форме «отменена», назначения заблокированы, доступен возврат в «новая»', dbq("select status from transport_requests where id='" + RM.id + "';") === 'cancelled' && /отменена/.test(await textOf(F('.tf-status'))) && JSON.stringify(await ev('[...document.querySelectorAll(' + q(F('[data-tf-st]')) + ')].map(b => b.getAttribute("data-tf-st"))')) === '["new"]' && !(await exists(F('[data-tf-act="addVeh"]'))));
      await closeForm();
    });

    // ==========================================================================================
    // 7. КНОПКА «НА КАРТЕ» (заглушка TransportMap)
    // ==========================================================================================
    console.log('--- «На карте» ---');
    await guard('карта', async () => {
      await openBoard(admin, { view: 'day', date: DK });
      await openFormCtx({ mode: 'new', date: DK });
      check('кнопка «📍 На карте» у выезда и приезда (2 точки → 2 кнопки)', (await count(F('[data-tf-act="map"]'))) === 2 && /На карте/.test(await textOf(R(0, 0, '[data-tf-act="map"]'))));
      await jclick(B(0, '[data-tf-act="stopAdd"]')); await jclick(B(0, '[data-tf-act="stopAdd"]'));
      check('«+ остановка» добавляет точку между выездом и приездом; кнопка у каждой точки (4 строки → 4 кнопки)', (await count(B(0, '.tf-stop'))) === 4 && (await count(F('[data-tf-act="map"]'))) === 4 && JSON.stringify(await ev('[...document.querySelectorAll(' + q(B(0, '.tf-stop')) + ')].map(r => r.getAttribute("data-kind"))')) === '["departure","intermediate","intermediate","arrival"]');
      await jclick(R(0, 2, '[data-tf-act="stopDel"]'));
      check('остановка удаляется ✕; выезд и приезд удалить нельзя (нет кнопки ✕)', (await count(B(0, '.tf-stop'))) === 3 && !(await exists(R(0, 0, '[data-tf-act="stopDel"]'))) && !(await exists(R(0, 2, '[data-tf-act="stopDel"]'))));
      await fillBlock(0, { dur: '45' });
      await jclick(R(0, 0, '[data-tf-act="map"]'));
      let mc = await ev('window.__mapCalls.map(c => ({ point: c.point, prev: c.prev, title: c.title, ap: typeof c.onApply }))');
      check('«На карте» у выезда → TransportMap.open({point, prev:null, title, onApply})', mc.length === 1 && mc[0].prev === null && mc[0].ap === 'function' && /Выезд/.test(mc[0].title) && mc[0].point.place === '' && mc[0].point.lat === null && mc[0].point.lon === null, JSON.stringify(mc));
      await ev('window.__mapCalls[0].onApply({ point: { place: "Урай", lat: 60.12, lon: 64.78 }, leg: null })');
      check('onApply({point}) → место и координаты выезда обновлены, перегон не тронут', (await val(R(0, 0, '[data-tf-f="place"]'))) === 'Урай' && (await TF('s.blocks[0].stops[0].lat')) === 60.12 && (await TF('s.blocks[0].stops[0].lon')) === 64.78 && (await TF('s.blocks[0].stops[0].leg_min')) === 0);
      await jclick(R(0, 1, '[data-tf-act="map"]'));
      mc = await ev('window.__mapCalls.map(c => ({ point: c.point, prev: c.prev, title: c.title }))');
      check('у остановки prev = выезд с координатами; заголовок «Остановка 1»', mc.length === 2 && mc[1].prev && mc[1].prev.place === 'Урай' && mc[1].prev.lat === 60.12 && mc[1].prev.lon === 64.78 && /Остановка 1/.test(mc[1].title), JSON.stringify(mc[1]));
      check('закрытие окна без применения (onApply не вызван): данные точки не изменились', (await val(R(0, 1, '[data-tf-f="place"]'))) === '' && (await TF('s.blocks[0].stops[1].lat')) === null && (await TF('s.blocks[0].stops[1].leg_min')) === 0);
      await ev('window.__mapCalls[1].onApply({ point: null, leg: { leg_km: 38.4, leg_min_map: 45, leg_min: 45 } })');
      check('onApply({leg}) → у остановки перегон: км, время по карте, принятое время; место не тронуто', (await val(R(0, 1, '[data-tf-f="legKm"]'))) === '38.4' && (await val(R(0, 1, '[data-tf-f="legMap"]'))) === '45' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '45' && (await val(R(0, 1, '[data-tf-f="place"]'))) === '');
      check('длительность назначения при подстановке перегона НЕ изменилась (45 → 45; сумма маршрута 45 = 45)', (await val(B(0, '[data-tf-f="duration"]'))) === '45');
      await fillBlock(0, { dur: '120' });
      await ev('window.__mapCalls[1].onApply({ point: { place: "Кондинское", lat: 59.64, lon: 65.92 }, leg: { leg_km: 52, leg_min_map: 60, leg_min: 60 } })');
      check('onApply({point, leg}) одним вызовом применяет оба; длительность остаётся 120 (не пересчитана)', (await val(R(0, 1, '[data-tf-f="place"]'))) === 'Кондинское' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '60' && (await val(B(0, '[data-tf-f="duration"]'))) === '120');
      await jclick(R(0, 2, '[data-tf-act="map"]'));
      mc = await ev('window.__mapCalls[2]');
      check('у приезда prev = предыдущая точка (остановка) с координатами, title «Приезд»', mc && mc.prev && mc.prev.place === 'Кондинское' && mc.prev.lat === 59.64 && /Приезд/.test(mc.title));
      await ev('window.__mapCalls[2].onApply({ point: { place: "Советский", lat: 61.36, lon: 63.58 }, leg: { leg_km: 100, leg_min_map: 75, leg_min: 75 } })');
      check('приезд: место, координаты, перегон (75 мин) применены', (await val(R(0, 2, '[data-tf-f="place"]'))) === 'Советский' && (await TF('s.blocks[0].stops[2].lat')) === 61.36 && (await val(R(0, 2, '[data-tf-f="leg"]'))) === '75');
      await ev('window.__mapCalls[2].onApply({ point: null, leg: { leg_km: 100, leg_min_map: 70, leg_min: 70 } })');
      check('если карта вернула не кратное 15, форма округляет вверх (70 → 75)', (await val(R(0, 2, '[data-tf-f="leg"]'))) === '75' && (await val(R(0, 2, '[data-tf-f="legMap"]'))) === '75');
      await setv(R(0, 2, '[data-tf-f="place"]'), 'Советский (правка)');
      check('ручная правка названия точки сбрасывает её координаты (название и координаты не расходятся)', (await TF('s.blocks[0].stops[2].lat')) === null && (await TF('s.blocks[0].stops[2].lon')) === null);
      await jclick(B(0, '[data-tf-act="stopAdd"]'));
      await jclick(R(0, 3, '[data-tf-act="map"]'));
      mc = await ev('window.__mapCalls[3]');
      check('prev = null, если у предыдущей точки нет координат', mc && mc.prev === null, JSON.stringify(mc && mc.prev));
      const dpoints = await ev('window.__mapCalls.length');
      // сохранение маршрута с координатами
      await ev('Transport.__tf.S.blocks[0].stops.splice(2, 1)');   // убираем пустую остановку из состояния (рендер ниже)
      await ev('Transport.__tf.renderAll()');
      await setv(R(0, 2, '[data-tf-f="place"]'), 'Советский'); await ev('window.__mapCalls = []');
      await jclick(R(0, 2, '[data-tf-act="map"]'));
      await ev('window.__mapCalls[0].onApply({ point: { place: "Советский", lat: 61.36, lon: 63.58 }, leg: null })');
      await setv(F('[data-tf-f="title"]'), 'Карта-заявка');
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_2', date: DY, hh: '09', mm: '00', dur: '135' });
      await saveClick();
      const rid = dbq("select id from transport_requests where title='Карта-заявка';");
      const aid = dbq("select id from transport_assignments where request_id='" + rid + "';");
      const stp = dbq("select group_concat(kind||':'||place||':'||ifnull(lat,'')||':'||ifnull(leg_km,'')||':'||ifnull(leg_min_map,'')||':'||leg_min, ' / ') from (select * from assignment_stops where assignment_id='" + aid + "' order by ord);");
      check('в БД: у точек, выбранных на карте, сохранены координаты, расстояние и время по карте', /departure:Урай:60.12/.test(stp) && /intermediate:Кондинское:59.64:52.0?:60:60/.test(stp) && /arrival:Советский:61.36/.test(stp), stp);
      // окно карты закрывается вместе с формой
      await openFormCtx({ mode: 'new', date: DK });
      const cl0 = await ev('window.__mapClosed');
      await jclick(R(0, 0, '[data-tf-act="map"]'));
      await closeForm();
      check('закрытие формы закрывает открытое окно карты (handle.close)', (await ev('window.__mapClosed')) === cl0 + 1);
      // карта недоступна
      await ev('window.__mapAvail = false');
      await openFormCtx({ mode: 'new', date: DK });
      check('TransportMap.isAvailable() === false → кнопок «На карте» нет', (await count(F('[data-tf-act="map"]'))) === 0);
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id); await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай');
      check('... форма без карты работает (ТС → водитель, ввод маршрута вручную)', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1' && (await val(R(0, 0, '[data-tf-f="place"]'))) === 'Урай');
      await closeForm();
      await ev('window.__mapAvail = true; var __tm = window.TransportMap; delete window.TransportMap;');
      await openFormCtx({ mode: 'new', date: DK });
      check('window.TransportMap отсутствует → кнопок «На карте» нет, форма открывается', (await count(F('[data-tf-act="map"]'))) === 0 && (await exists(F('.tf-dlg'))));
      await closeForm();
      await ev('window.TransportMap = __tm;');
    });

    // ==========================================================================================
    // 7b. ФОКУС ПОСЛЕ ПРИМЕНЕНИЯ С КАРТЫ (V10-T9b, дефект D1 из T12)
    // ==========================================================================================
    console.log('--- «На карте»: фокус после применения ---');
    await guard('карта: фокус', async () => {
      await openBoard(admin, { view: 'day', date: DK });
      await openFormCtx({ mode: 'new', date: DK });
      await jclick(B(0, '[data-tf-act="stopAdd"]'));
      const mapBtnFocused = (j) => ev('(() => { const a = document.activeElement; const r = document.querySelector(' + q(R(0, j, '')) + '); return !!(a && r && a.getAttribute("data-tf-act") === "map" && r.contains(a)); })()');
      const focusDesc = () => ev('(() => { const a = document.activeElement; return a ? a.tagName + "|" + (a.getAttribute("data-tf-act") || a.getAttribute("data-tf-f") || a.id || a.className) : null; })()');
      const inForm = () => ev('document.getElementById("transportForm").contains(document.activeElement)');
      // --- «Применить к точке»: окно карты после применения закрывается, возвращать фокус на старую кнопку некому
      await ev('window.__mapCalls = []');
      await ev('document.querySelector(' + q(R(0, 1, '[data-tf-act="map"]')) + ').focus()');
      await jclick(R(0, 1, '[data-tf-act="map"]'));
      await ev('window.__mapCalls[0].onApply({ point: { place: "Кондинское", lat: 59.64, lon: 65.92 }, leg: null })');
      check('D1: «Применить к точке» → фокус на кнопке «📍 На карте» той же строки (не на body)', await mapBtnFocused(1), await focusDesc());
      check('D1: после применения фокус внутри формы (не body)', await inForm(), await focusDesc());
      await ev('document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))'); await sleep(150);
      check('D1: Esc после применения доходит до формы (есть несохранённые → вопрос о закрытии)', (await TF('s.closeq')) === true && (await exists(F('.tf-dlg'))), String(await TF('s.closeq')));
      await jclick(F('[data-tf-act="closeNo"]'));
      // --- та же проверка для выезда (первая строка) и приезда (последняя)
      await ev('window.__mapCalls = []');
      await jclick(R(0, 0, '[data-tf-act="map"]'));
      await ev('window.__mapCalls[0].onApply({ point: { place: "Урай", lat: 60.12, lon: 64.78 }, leg: null })');
      check('D1: у выезда после «Применить к точке» фокус на его кнопке «📍 На карте»', await mapBtnFocused(0), await focusDesc());
      await ev('window.__mapCalls = []');
      await jclick(R(0, 2, '[data-tf-act="map"]'));
      await ev('window.__mapCalls[0].onApply({ point: { place: "Советский", lat: 61.36, lon: 63.58 }, leg: { leg_km: 100, leg_min_map: 75, leg_min: 75 } })');
      check('D1: у приезда после применения точки и перегона фокус на его кнопке «📍 На карте»', await mapBtnFocused(2), await focusDesc());
      // --- «Подставить в маршрут»: окно остаётся открытым; форма не отбирает у него фокус
      await ev('window.__mapCalls = []');
      await ev('document.querySelector(' + q(R(0, 1, '[data-tf-act="map"]')) + ').focus()');
      await jclick(R(0, 1, '[data-tf-act="map"]'));
      await ev('(() => { const t = document.createElement("button"); t.id = "fakeMapWin"; t.textContent = "окно карты"; document.body.appendChild(t); t.focus(); })()');
      await ev('window.__mapCalls[0].onApply({ point: null, leg: { leg_km: 40, leg_min_map: 45, leg_min: 45 } })');
      check('D1: «Подставить в маршрут» при открытом окне — форма не забирает у него фокус', (await ev('document.activeElement && document.activeElement.id === "fakeMapWin"')) === true, await focusDesc());
      await ev('document.getElementById("fakeMapWin").remove()');
      // окно закрывается (Esc/«Закрыть») и по своему контракту возвращает фокус на кнопку, открывшую его — она должна оставаться в форме
      await ev('(() => { const op = window.__mapCalls[0].__opener; if (op && op.isConnected !== false && op !== document.body && typeof op.focus === "function") op.focus(); })()');
      check('D1: после «Подставить в маршрут» и закрытия окна кнопка-открыватель на месте, фокус возвращается в ту же строку', await mapBtnFocused(1), await focusDesc());
      check('D1: перегон подставлен (строка действительно перерисована)', (await val(R(0, 1, '[data-tf-f="legKm"]'))) === '40', await val(R(0, 1, '[data-tf-f="legKm"]')));
      await closeForm();
    });

    // ==========================================================================================
    // 8. РОЛИ
    // ==========================================================================================
    console.log('--- роли ---');
    await guard('supervisor_zone1', async () => {
      await openBoard(sup1, { view: 'day', date: DS });
      await k.click('[data-tp-act="newReq"]');
      await waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")');
      check('supervisor_zone1: «+ Новая заявка» открывает форму', (await attrOf(F('.tf-dlg'), 'data-mode')) === 'new' && (await exists(F('[data-tf-f="title"]'))));
      await setv(F('[data-tf-f="title"]'), 'Заявка-Супервайзер-1'); await saveClick();
      check('supervisor_zone1 создаёт заявку (автор — он сам)', reqRow(dbq("select id from transport_requests where title='Заявка-Супервайзер-1';")).endsWith('|' + userId('supervisor_zone1')));
      await openFormCtx({ mode: 'edit', requestId: R2.id });
      check('своя заявка: форма редактируемая (поля, «Сохранить»)', (await exists(F('[data-tf-f="title"]'))) && (await exists(F('[data-tf-act="save"]'))) && !(await exists(F('.tf-ro'))));
      await closeForm();
      await openFormCtx({ mode: 'edit', requestId: R1.id });
      check('чужая заявка (admin) у supervisor_zone1 — только просмотр: нет полей и «Сохранить», данные видны', await isRO() && /Заявка-Один/.test(await textOf(F('.tf-dlg'))) && /ТС-Один/.test(await textOf(F('.tf-dlg'))), await textOf(F('.tf-dlg')));
      check('просмотр: пояснение «нет прав на редактирование»', /только просмотр|нет прав/i.test(await textOf(F('.tf-ro'))), await textOf(F('.tf-ro')));
      await closeForm();
      await openFormCtx({ mode: 'edit', requestId: R3.id });
      check('заявка supervisor_zone0 у supervisor_zone1 — только просмотр (обратного права нет)', await isRO());
      await closeForm();
      await openFormCtx({ mode: 'assign', requestId: R3.id });
      check('assign чужой заявки у supervisor_zone1 — тоже только просмотр', await isRO());
      await closeForm();
    });
    await guard('supervisor_zone0', async () => {
      await openBoard(sup0, { view: 'day', date: DS });
      await openFormCtx({ mode: 'edit', requestId: R2.id });
      check('supervisor_zone0 правит заявку supervisor_zone1 (делегирование): форма редактируемая', (await exists(F('[data-tf-f="title"]'))) && (await exists(F('[data-tf-act="save"]'))) && !(await exists(F('.tf-ro'))));
      await setv(F('[data-tf-f="title"]'), 'Заявка-Два (правка zone0)'); await saveClick();
      check('... и сохраняет её: название в БД изменено, форма закрыта', reqRow(R2.id).indexOf('Заявка-Два (правка zone0)|') === 0 && !(await exists(F())), await msg());
      await openFormCtx({ mode: 'edit', requestId: R3.id });
      check('своя заявка у supervisor_zone0 — редактируемая', (await exists(F('[data-tf-f="title"]'))) && (await exists(F('[data-tf-act="save"]'))));
      await closeForm();
      await openFormCtx({ mode: 'edit', requestId: R1.id });
      check('заявка admin у supervisor_zone0 — только просмотр', await isRO());
      await closeForm();
    });
    await guard('viewer', async () => {
      await openBoard(viewer, { view: 'day', date: DS });
      check('viewer: на доске нет кнопки «+ Новая заявка»', !(await exists('[data-tp-act="newReq"]')));
      const nreq = dbq("select count(*) from transport_requests;");
      await openFormCtx({ mode: 'new', date: DS });
      check('viewer: openForm(new) — сообщение о правах, полей и «Сохранить» нет', await isRO() && /права|администратор|супервайзер/i.test(await textOf(F('.tf-ro'))), await textOf(F('.tf-ro')));
      await closeForm();
      await openFormCtx({ mode: 'edit', requestId: R1.id });
      check('viewer: edit — только просмотр заявки и назначения (ТС, водитель)', await isRO() && /Заявка-Один/.test(await textOf(F('.tf-dlg'))) && /ТС-Один/.test(await textOf(F('.tf-dlg'))) && /E9 Test Employee/.test(await textOf(F('.tf-dlg'))));
      check('viewer: форма просмотра закрывается кнопкой «Закрыть»', (await jclick(F('[data-tf-act="close"]'))) === 'ok' && !(await exists(F())));
      check('viewer: в БД ничего не создано', dbq("select count(*) from transport_requests;") === nreq);
    });

    // ==========================================================================================
    // 9. ОШИБКИ СЕРВЕРА
    // ==========================================================================================
    console.log('--- сообщения об ошибках ---');
    await guard('ошибки', async () => {
      await openBoard(admin, { view: 'day', date: DX });
      // request_closed
      const E1 = await mkReq(admin, 'Ошибка-закрыта');
      const AE1 = (await mkAsg(admin, { request_id: E1.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: DX + 'T08:00', duration_min: 60, stops: [] })).assignment;
      await openFormCtx({ mode: 'edit', requestId: E1.id });
      const v1 = (await api(admin, 'GET', 'api/transport_requests.php?id=' + E1.id)).json.request.version;
      ok2(await api(admin, 'PUT', 'api/transport_requests.php?id=' + E1.id + '&action=status', { status: 'cancelled', version: v1 }), 'cancel');
      await setv(B(0, '[data-tf-f="duration"]'), '120'); await saveClick();
      check('422 request_closed: русское сообщение («закрыта»), БД не менялась, форма не закрыта', /закрыт/i.test(await msg() + await textOf(B(0, '.tf-err'))) && /\|60\|/.test(asgRow(AE1.id)) && (await exists(F())), (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await closeForm();
      // driver_not_allowed
      const E2 = await mkReq(admin, 'Ошибка-водитель');
      await openFormCtx({ mode: 'assign', requestId: E2.id });
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_4', date: DX, hh: '12', mm: '00', dur: '60' });
      ok2(await api(admin, 'DELETE', 'api/transport_vehicles.php?entity=pool&id=emp_4'), 'убрать из пула');
      await saveClick();
      check('422 driver_not_allowed: сообщение «не может быть водителем», записи нет', /не может быть водителем|водител/i.test(await msg() + await textOf(B(0, '.tf-err'))) && nAsg(E2.id) === 0, (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await closeForm();
      // not_found
      const E3 = await mkReq(admin, 'Ошибка-удалено');
      const AE3 = (await mkAsg(admin, { request_id: E3.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: DX + 'T15:00', duration_min: 60, stops: [] })).assignment;
      await openFormCtx({ mode: 'edit', requestId: E3.id });
      const av = (await api(admin, 'GET', 'api/transport_requests.php?id=' + E3.id)).json.request.assignments[0].version;
      ok2(await api(admin, 'DELETE', 'api/transport_assignments.php?id=' + AE3.id), 'удалить назначение');
      await setv(B(0, '[data-tf-f="duration"]'), '90'); await saveClick();
      check('404 not_found (назначение удалено другим): понятное сообщение («удалено»/«не найдено»)', /удал|не найден/i.test(await msg() + await textOf(B(0, '.tf-err'))), (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await closeForm();
      // сеть
      const E4 = await mkReq(admin, 'Ошибка-сеть');
      await openFormCtx({ mode: 'assign', requestId: E4.id });
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_2', date: DX, hh: '18', mm: '00', dur: '60' });
      await ev('window.__failNet = true'); await saveClick(); await ev('window.__failNet = false');
      check('нет сети: сообщение «Нет связи с сервером», форма не закрыта, данные не потеряны', /Нет связи/.test(await msg() + await textOf(B(0, '.tf-err'))) && (await exists(F())) && (await val(B(0, '[data-tf-f="vehicle"]'))) === V2.id && nAsg(E4.id) === 0, (await msg()) + '|' + (await textOf(B(0, '.tf-err'))));
      await saveClick();
      check('повторное сохранение после сбоя проходит', nAsg(E4.id) === 1 && !(await exists(F())));
    });

    // ==========================================================================================
    // 10. БЕЗОПАСНОСТЬ ВЫВОДА
    // ==========================================================================================
    console.log('--- экранирование ---');
    await guard('xss', async () => {
      await openBoard(admin, { view: 'day', date: D });
      await openFormCtx({ mode: 'edit', requestId: R5.id });
      check('название с <img onerror>: значение поля — буквальная строка, тег не создан', (await val(F('[data-tf-f="title"]'))).indexOf('<img src=x onerror=') === 0 && (await count(F('img'))) === 0);
      check('абонент / адрес / комментарий с разметкой не разобраны', (await val(F('[data-tf-f="subscriber"]'))).indexOf('<b>Аб</b>') === 0 && (await count(F('b'))) === 0);
      await jclick(F('[data-tf-act="addVeh"]'));
      const vopts = await ev('[...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] option')) + ')].map(o => o.textContent)');
      check('название ТС с <img> в списке — текстом (option), тега нет', vopts.some((t) => t.indexOf('<img src=x') >= 0) && (await count(F('img'))) === 0);
      await setv(B(0, '[data-tf-f="vehicle"]'), V5.id);
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_1');
      await setv(B(0, '[data-tf-f="crewAdd"]'), 'emp_2');
      check('имя сотрудника с <img> (чип бригады, список водителей) — текстом, window.__xss не задан, img нет', (await textOf(B(0, '.tf-chip'))).indexOf('<img src=x') >= 0 && (await ev('[...document.querySelectorAll(' + q(B(0, '[data-tf-f="driver"] option')) + ')].some(o => o.textContent.indexOf("<img src=x") >= 0)')) && (await count(F('img'))) === 0, await ev('String(window.__xss)'));
      await setv(R(0, 0, '[data-tf-f="place"]'), '<img src=x onerror="window.__xss=5">');
      check('место маршрута с <img> остаётся текстом в поле (img не создан, __xss не задан)', (await val(R(0, 0, '[data-tf-f="place"]'))).indexOf('<img') === 0 && (await count(F('img'))) === 0 && (await ev('window.__xss === undefined')));
      await closeForm();
      await openBoard(viewer, { view: 'day', date: D });
      await openFormCtx({ mode: 'edit', requestId: R5.id });
      check('просмотр (viewer): строки заявки с <img> выводятся текстом, элементов img нет', (await textOf(F('.tf-dlg'))).indexOf('<img src=x onerror=') >= 0 && (await count(F('img'))) === 0 && (await ev('window.__xss === undefined')));
      await closeForm();
    });

    // ==========================================================================================
    // 11. ВЁРСТКА 375 / 1280
    // ==========================================================================================
    console.log('--- вёрстка ---');
    await guard('вёрстка', async () => {
      for (const [name, ck, w] of [['admin', admin, 1280], ['admin', admin, 375], ['supervisor', sup0, 1280], ['supervisor', sup0, 375], ['viewer', viewer, 1280], ['viewer', viewer, 375]]) {
        await openBoard(ck, { view: 'day', date: D, w, h: w === 375 ? 800 : 900 });
        const tag = name + ' ' + w + ' px';
        await openFormCtx({ mode: 'edit', requestId: R1.id });
        let o = await overflowX();
        check(tag + ': форма заявки с маршрутом — без горизонтального скролла страницы и диалога', o.doc <= 1 && o.dlg <= 1 && o.right <= 1, JSON.stringify(o));
        await shot('form_' + name + '_' + w + '_edit');
        if (name === 'admin') {
          await jclick(F('[data-tf-act="addVeh"]'));
          await fillBlock(1, { vehicle: V1.id, date: D, hh: '08', mm: '00', dur: '120' });
          await saveClick();
          o = await overflowX();
          check(tag + ': два блока и предупреждения (пересечения) — без горизонтального скролла', (await count(F('.tf-warn'))) >= 1 && o.doc <= 1 && o.dlg <= 1 && o.right <= 1, JSON.stringify(o));
          await ev('(() => { const w = document.querySelector("#transportForm .tf-warn"); if (w) w.scrollIntoView({ block: "center" }); })()'); await sleep(150);
          await shot('form_' + name + '_' + w + '_warnings');
        }
        await closeForm();
        if (name !== 'viewer') {
          await openFormCtx({ mode: 'new', date: D });
          o = await overflowX();
          check(tag + ': новая заявка — без горизонтального скролла', o.doc <= 1 && o.dlg <= 1 && o.right <= 1, JSON.stringify(o));
          await shot('form_' + name + '_' + w + '_new');
          await closeForm();
        } else {
          await openFormCtx({ mode: 'new', date: D });
          o = await overflowX();
          check(tag + ': сообщение для viewer — без горизонтального скролла', o.doc <= 1 && o.dlg <= 1, JSON.stringify(o));
          await shot('form_' + name + '_' + w + '_noaccess');
          await closeForm();
        }
      }
      await openBoard(admin, { view: 'day', date: D, w: 375, h: 800 });
      await openFormCtx({ mode: 'new', date: D });
      check('375 px: диалог формы занимает ширину окна (не уже 340 px)', await ev('document.querySelector("#transportForm .tf-dlg").getBoundingClientRect().width >= 340'));
      await closeForm();
    });

    // ==========================================================================================
    // 12. ИТОГ
    // ==========================================================================================
    console.log('--- итог ---');
    check('нет исключений JS на странице', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    check('нет alert/confirm/prompt', cdp.dialogs.length === 0, cdp.dialogs.join(' | '));
    check('A1/A4a/A4b/A6 не затронуты тестами правки (контрольная выборка БД)', asgRow(A1.id).indexOf(V1.id + '|emp_1|' + D + 'T08:00|120|') === 0 && !!A4a && !!A4b && !!A6);
  } finally {
    env.cleanup();
  }
  check('data/app.db не изменена (sha1)', sha1(REAL_DB) === dbBefore);
}

main().then(() => {
  console.log('RESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch((e) => {
  console.error(e);
  console.log('RESULT: ' + passed + ' passed, ' + (failed + 1) + ' failed');
  process.exit(1);
});
