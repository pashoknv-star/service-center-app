#!/usr/bin/env node
// V10-T11 (Транспорт: реестр, справочник, журнал, мобильная «повестка»): сьют `transportregistry`.
//
// Реальный headless Chromium по CDP + `php -S` на КОПИИ data/app.db (SC_APP_DB; data/app.db не меняется,
// проверяется sha1). Каркас — scripts/v6_accept_lib.js (как у transportboardui). Пароли в браузер не вводятся:
// cookie берётся запросом к api/login.php (dev-учётки). Данные — через настоящие API T1/T5 (синтетика). Внешних
// сервисов нет.
//
// Что проверяется:
//   вкладка       — разделы «Реестр» / «Справочник» / «Журнал» встроены в «Транспорт» (журнал — только admin), переключение с доской;
//   реестр        — все статусы (done, cancelled), фильтр статуса, период, поиск (название / абонент / адрес / №), мульти-ТС —
//                   связанные строки одной заявки, чужие заявки видны всем ролям, клик: правка (can_edit) или карточка просмотра;
//   справочник    — виден всем; правка только admin (базы, ТС с version, конфликт версий, пул, driver_in_use);
//                   перенос ТС — admin и viewer (подтверждение «постоянный», журнал), supervisor — без управления;
//   журнал        — только admin: фильтры, пагинация, ссылка CSV;
//   безопасность  — <img onerror> в названиях/абонентах/адресах/журнале выводится текстом;
//   вёрстка       — 375 и 1280 px без горизонтального скролла страницы, карточки в один столбец на узком экране;
//   прочее        — нет исключений JS, нет alert/confirm, data/app.db не изменена.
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
const SHOTS = process.env.TRANSPORTREGISTRY_SHOTS || '';

const D = '2032-03-12', D2 = '2032-03-13', D3 = '2032-03-20';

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

    // ------------------------------------------------------------------------------------------
    // данные (настоящий API)
    // ------------------------------------------------------------------------------------------
    const ok2 = (r, what) => { if (r.status < 200 || r.status >= 300) throw new Error(what + ' → ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 300)); return r.json; };
    const mkBase = async (name, so) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=base', { name, sort_order: so }), 'base ' + name).base;
    const mkVeh = async (name, plate, base, status, drv) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=vehicle', Object.assign({ name, plate, base_id: base.id, status: status || 'in_service' }, drv ? { default_driver_id: drv } : {})), 'vehicle ' + name).vehicle;
    const mkReq = async (ck, title, extra) => ok2(await api(ck, 'POST', 'api/transport_requests.php', Object.assign({ title }, extra || {})), 'request ' + title).request;
    const mkAsg = async (ck, body) => {
      const dry = ok2(await api(ck, 'POST', 'api/transport_assignments.php', Object.assign({ dry_run: true }, body)), 'dry_run');
      const b = Object.assign({}, body);
      if (dry.warnings && dry.warnings.length) b.confirm_token = dry.confirm_token;
      return ok2(await api(ck, 'POST', 'api/transport_assignments.php', b), 'assignment');
    };
    const setStatus = async (ck, req, status) => {
      const cur = ok2(await api(ck, 'GET', 'api/transport_requests.php?id=' + encodeURIComponent(req.id)), 'GET request').request;
      return ok2(await api(ck, 'PUT', 'api/transport_requests.php?id=' + encodeURIComponent(req.id) + '&action=status', { status, version: cur.version }), 'status ' + status);
    };
    const stops = (a, b, c) => [
      { ord: 1, kind: 'departure', place: a, stay_min: 0, leg_min: 0 },
      { ord: 2, kind: 'intermediate', place: b, stay_min: 15, leg_min: 30, leg_km: 20 },
      { ord: 3, kind: 'arrival', place: c, stay_min: 0, leg_min: 45 }];

    for (const e of ['emp_1', 'emp_2']) ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: e }), 'pool ' + e);
    const BA = await mkBase('Тест-База А', 1), BB = await mkBase('Тест-База Б', 2), BC = await mkBase('Пустая база', 3);
    const V1 = await mkVeh('ТС-Один', 'Т001ТТ86', BA), V2 = await mkVeh('ТС-Два', 'Т002ТТ86', BA, 'in_service', 'emp_1');
    const V3 = await mkVeh('ТС-Три', 'Т003ТТ86', BB, 'repair'), V4 = await mkVeh('ТС-Четыре', 'Т004ТТ86', BB);
    const XSS = '<img src=x onerror="window.__xss=1">';
    const R1 = await mkReq(admin, XSS + 'Заявка-ХСС', { subscriber: '<b>Абонент</b> <img src=x onerror="window.__xss=2">', address: 'ул. <i>Х</i> ' + XSS });
    const R2 = await mkReq(admin, 'Заявка-Два-Альфа', { subscriber: 'Абонент-Бета', address: 'ул. Гамма, 5' });
    const R3 = await mkReq(sup1, 'Заявка-Три (zone1)', { subscriber: 'Абонент-3', address: 'Адрес-3' });
    const R4 = await mkReq(admin, 'Заявка-Четыре-Мульти', { subscriber: 'Абонент-4' });
    const R5 = await mkReq(admin, 'Заявка-Пять-Выполнена');
    const R6 = await mkReq(sup0, 'Заявка-Шесть-Отменена');
    const R7 = await mkReq(sup0, 'Заявка-Семь-В-Работе');
    const R8 = await mkReq(sup0, 'Заявка-Восемь-Новая');
    const ALL = [R1, R2, R3, R4, R5, R6, R7, R8];
    const A1 = (await mkAsg(admin, { request_id: R2.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: ['emp_3'], start_at: D + 'T08:00', duration_min: 120, stops: stops('Урай', 'Кондинское', 'Советский') })).assignment;
    const A2 = (await mkAsg(sup1, { request_id: R3.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: D + 'T22:00', duration_min: 240, stops: [] })).assignment;
    const A3 = (await mkAsg(admin, { request_id: R4.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D + 'T12:00', duration_min: 120, stops: [] })).assignment;
    const A4 = (await mkAsg(admin, { request_id: R4.id, vehicle_id: V3.id, driver_id: 'emp_2', crew: ['emp_4'], start_at: D + 'T12:00', duration_min: 180, stops: [] })).assignment;
    const A5 = (await mkAsg(admin, { request_id: R5.id, vehicle_id: V4.id, driver_id: 'emp_1', crew: [], start_at: D2 + 'T09:00', duration_min: 60, stops: [] })).assignment;
    const A6 = (await mkAsg(sup0, { request_id: R7.id, vehicle_id: V4.id, driver_id: 'emp_2', crew: [], start_at: D3 + 'T10:00', duration_min: 60, stops: [] })).assignment;
    await setStatus(admin, R5, 'done');
    await setStatus(sup0, R7, 'in_progress');
    await setStatus(sup0, R6, 'cancelled');
    const byNo = (r) => r.display_no;

    const sqlv = (t) => L.sql(env.tmpDb, t).trim();
    const dbVeh = (id, col) => sqlv("select " + col + " from vehicles where id = '" + id + "';");
    const journalCount = (action) => parseInt(sqlv("select count(*) from transport_journal where action = '" + action + "';"), 10);
    const poolHas = (e) => sqlv("select count(*) from transport_driver_pool where employee_id = '" + e + "';") === '1';

    // ------------------------------------------------------------------------------------------
    // помощники браузера
    // ------------------------------------------------------------------------------------------
    const exists = (sel) => ev('!!document.querySelector(' + q(sel) + ')');
    const count = (sel) => ev('document.querySelectorAll(' + q(sel) + ').length');
    const textOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.textContent : null; })()');
    const attrOf = (sel, a) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.getAttribute(' + q(a) + ') : null; })()');
    const ids = (sel, attr) => ev('[...document.querySelectorAll(' + q(sel) + ')].map(e => e.getAttribute(' + q(attr) + '))');
    const vis = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return !!(e && e.offsetParent !== null && getComputedStyle(e).display !== "none"); })()');
    const resUrls = (re) => ev('performance.getEntriesByType("resource").map(r => r.name).filter(n => ' + re + '.test(n)).map(n => n.replace(/^https?:\\/\\/[^/]+\\//, ""))');
    const nReq = async (re) => (await resUrls(re)).length;
    const REQ_RE = '/api\\/transport_requests\\.php/', BOARD_RE = '/api\\/transport_board\\.php/', VEH_RE = '/api\\/transport_vehicles\\.php/', JRN_RE = '/api\\/transport_journal\\.php/';
    const overflowX = () => ev('(() => { const r = document.getElementById("transportView"), p = document.getElementById("vacationPanel"); return { view: r ? r.scrollWidth - r.clientWidth : -99, panel: p ? p.scrollWidth - p.clientWidth : 0, doc: document.documentElement.scrollWidth - window.innerWidth }; })()');
    const noHScroll = (o) => o.view <= 1 && o.panel <= 1 && o.doc <= 1;
    const panelOpen = () => ev('document.getElementById("vacationPanel").classList.contains("open")');
    const inWin = (sel) => ev('(() => { const m = document.querySelector(' + q(sel) + '); if (!m) return false; const r = m.getBoundingClientRect(); return r.left >= -1 && r.right <= window.innerWidth + 1 && r.top >= -1 && r.bottom <= window.innerHeight + 1; })()');

    const SEC = (v) => '#transportView [data-tp-section="' + v + '"]';
    const READY = {
      registry: '!!(window.TransportRegistry && TransportRegistry.__t.M.items !== null && !TransportRegistry.__t.M.loading && document.querySelector(' + q(SEC('registry') + ' .tr-list') + '))',
      directory: '!!(window.TransportDirectory && TransportDirectory.__t.D.loaded && !TransportDirectory.__t.D.loading && document.querySelector(' + q(SEC('directory') + ' .td-wrap') + '))',
      journal: '!!(window.TransportDirectory && TransportDirectory.__t.J.items !== null && !TransportDirectory.__t.J.loading && document.querySelector(' + q(SEC('journal') + ' .tj-wrap') + '))'
    };
    async function openSec(ck, view, o) {
      o = o || {};
      await k.size(o.w || 1280, o.h || 900, (o.w || 1280) < 500);
      await k.load(ck.split('; '));
      await ev('Transport.open(' + JSON.stringify({ view, date: D }) + ')');
      if (!(await waitFor('Transport.isActive() && ' + READY[view], 15000))) throw new Error('раздел «' + view + '» не открылся');
      await sleep(250);
    }
    async function gotoSec(view) {
      await k.click('#transportView [data-tp-act="viewSection"][data-section="' + view + '"]');
      if (!(await waitFor(READY[view], 10000))) {
        // диагностика: что перекрывает вкладку (форма T9 / окно просмотра / иное)
        const dbg = await ev('(() => { const t = document.querySelector(\'#transportView [data-tp-act="viewSection"][data-section="' + view + '"]\'); const r = t.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); const f = document.getElementById("transportForm"); return JSON.stringify({ formInDom: !!f, formVisible: !!(f && f.getClientRects().length), topEl: top ? (top.id || top.className || top.tagName) : null, topInsideForm: !!(top && f && f.contains(top)) }); })()');
        throw new Error('раздел «' + view + '» не открылся по клику: ' + dbg);
      }
      await sleep(250);
    }
    const setVal = (sel, v, evt) => ev('(() => { const f = document.querySelector(' + q(sel) + '); if (!f) return false; f.value = ' + q(v) + '; f.dispatchEvent(new Event(' + q(evt || 'change') + ', { bubbles: true })); return true; })()');
    const regRows = () => ids('#transportView .tr-req', 'data-request-id');
    const regWait = async () => { await sleep(150); await waitFor('!TransportRegistry.__t.M.loading', 8000); await sleep(150); };
    const regFilter = async (name, v) => { await setVal(SEC('registry') + ' [data-tr-field="' + name + '"]', v, name === 'q' ? 'input' : 'change'); await regWait(); };
    const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const regIdsOf = (rs) => rs.map((r) => r.id);
    const msgOf = () => ev('(() => { const e = document.querySelector("#transportView [data-td-msg]"); return e ? e.textContent : ""; })()');
    const dirDlg = '#transportDirDlg';
    const dirWait = async () => { await sleep(200); await waitFor('!TransportDirectory.__t.D.loading && !document.querySelector("#transportDirDlg")', 8000); await sleep(200); };
    const dlgErr = () => textOf(dirDlg + ' .td-err');
    const clickDlgOk = async () => { await k.click(dirDlg + ' [data-td-act="dlgOk"]'); await sleep(350); };
    const recOpenForm = () => ev('window.__ctx = []; Transport.openForm = function (c) { window.__ctx.push(c); };');
    const ctxs = () => ev('window.__ctx || []');
    const viewDlg = '#transportRegView';

    // ==========================================================================================
    // 1. ВКЛАДКА: разделы встроены
    // ==========================================================================================
    console.log('--- вкладка «Транспорт»: разделы ---');
    await guard('разделы', async () => {
      await k.size(1280, 900);
      await k.load(admin.split('; '));
      check('скрипты js/transport_registry.js и js/transport_directory.js подключены локально, по одному разу', await ev('(() => { const s = [...document.scripts].map(x => x.getAttribute("src") || ""); const one = (re) => s.filter(x => re.test(x)).length === 1 && !/^(https?:)?\\/\\//.test(s.find(x => re.test(x))); return one(/transport_registry\\.js/) && one(/transport_directory\\.js/); })()'));
      check('точка встраивания Transport.registerSection — функция; модули зарегистрированы', await ev('typeof Transport.registerSection === "function" && typeof TransportRegistry === "object" && typeof TransportDirectory === "object"'));
      await ev('Transport.open({ view: "day", date: ' + q(D) + ' })');
      await waitFor('!!document.querySelector("#transportView .tp-base")', 15000);
      const tabs = await ids('#transportView [data-tp-act="viewSection"]', 'data-section');
      check('admin: в панели вкладки разделов «Реестр», «Справочник», «Журнал» (в этом порядке)', JSON.stringify(tabs) === JSON.stringify(['registry', 'directory', 'journal']), JSON.stringify(tabs));
      check('подписи разделов по-русски', (await ev('[...document.querySelectorAll("#transportView [data-tp-act=viewSection]")].map(b => b.textContent).join("|")')) === 'Реестр|Справочник|Журнал');
      const b0 = await nReq(BOARD_RE);
      await k.click('#transportView [data-tp-act="viewSection"][data-section="registry"]');
      check('клик по «Реестр»: раздел показан, доска скрыта (нет шкалы и очереди), навигации по датам нет', await waitFor(READY.registry, 10000) && !(await exists('#transportView .tp-base')) && !(await exists('#transportView [data-tp-act="prev"]')) && !(await exists('#transportView .tp-legend')));
      check('кнопка «Реестр» отмечена активной (aria-pressed), «День» — нет', (await attrOf('#transportView [data-section="registry"]', 'aria-pressed')) === 'true' && (await attrOf('#transportView [data-tp-act="viewDay"]', 'aria-pressed')) === 'false');
      check('открытие раздела не перечитывает доску (transport_board.php не запрашивался)', (await nReq(BOARD_RE)) === b0, (await nReq(BOARD_RE)) + ' vs ' + b0);
      await k.click('#transportView [data-tp-act="viewDay"]');
      check('«День» из раздела: доска снова на месте (группы баз, навигация)', await waitFor('!!document.querySelector("#transportView .tp-base") && !Transport.__t.S.loading', 10000) && (await exists('#transportView [data-tp-act="prev"]')));
      await gotoSec('directory');
      check('«Справочник» открывается кликом, «Реестр» — снова', (await exists(SEC('directory') + ' .td-base')) && (await (async () => { await gotoSec('registry'); return exists(SEC('registry') + ' .tr-req'); })()));
      await k.click('#tabTasks'); await sleep(400);
      check('переход на «Задачи»: «Транспорт» скрыт, таймер снят', !(await vis('#transportView')) && !(await ev('Transport.isActive()')));
      await k.click('#tabTransport'); await sleep(900);
      check('возврат на «Транспорт»: раздел «Реестр» показан и снова загружен', (await vis('#transportView')) && (await exists(SEC('registry') + ' .tr-req')));
      for (const [name, ck, hasJournal] of [['supervisor', sup0, false], ['viewer', viewer, false]]) {
        await k.size(1280, 900); await k.load(ck.split('; '));
        await ev('Transport.open({ view: "day", date: ' + q(D) + ' })');
        await waitFor('!!document.querySelector("#transportView .tp-base")', 15000);
        const t = await ids('#transportView [data-tp-act="viewSection"]', 'data-section');
        check(name + ': разделы «Реестр» и «Справочник» есть, «Журнала» нет', JSON.stringify(t) === JSON.stringify(['registry', 'directory']), JSON.stringify(t));
      }
      await ev('Transport.open({ view: "journal", date: ' + q(D) + ' })');
      await waitFor('Transport.isActive() && !Transport.__t.S.loading', 10000); await sleep(300);
      check('viewer: прямой Transport.open({view:"journal"}) не открывает журнал — остаётся доска', (await ev('Transport.__t.S.view')) === 'day' && !(await exists(SEC('journal'))));
    });

    // ==========================================================================================
    // 2. РЕЕСТР: admin
    // ==========================================================================================
    console.log('--- реестр (admin) ---');
    await guard('реестр admin', async () => {
      await openSec(admin, 'registry');
      const rows = await regRows();
      check('реестр показывает все 8 заявок (все статусы)', sameSet(rows, regIdsOf(ALL)), JSON.stringify(rows));
      const byStatus = async (s) => (await ids('#transportView .tr-req[data-status="' + s + '"]', 'data-request-id'));
      check('статусы: new — R1, R8; assigned — R2, R3, R4; in_progress — R7', sameSet(await byStatus('new'), [R1.id, R8.id]) && sameSet(await byStatus('assigned'), [R2.id, R3.id, R4.id]) && sameSet(await byStatus('in_progress'), [R7.id]));
      check('done показан (R5, «выполнена») и cancelled показан (R6, «отменена»)', sameSet(await byStatus('done'), [R5.id]) && sameSet(await byStatus('cancelled'), [R6.id]) && /выполнена/.test(await textOf('.tr-req[data-request-id="' + R5.id + '"] .tp-pill')) && /отменена/.test(await textOf('.tr-req[data-request-id="' + R6.id + '"] .tp-pill')));
      check('порядок — новые номера сверху (R8 … R1)', JSON.stringify(rows) === JSON.stringify([R8, R7, R6, R5, R4, R3, R2, R1].map((r) => r.id)), JSON.stringify(rows));
      check('счётчик: «Найдено заявок: 8»', /Найдено заявок: 8/.test(await textOf(SEC('registry') + ' .tr-count')), await textOf(SEC('registry') + ' .tr-count'));
      const t2 = await textOf('.tr-req[data-request-id="' + R2.id + '"]');
      check('карточка заявки: № (' + byNo(R2) + '), название, абонент, адрес, автор', new RegExp('№' + byNo(R2)).test(t2) && /Заявка-Два-Альфа/.test(t2) && /Абонент-Бета/.test(t2) && /ул\. Гамма, 5/.test(t2) && /создал: Administrator/.test(t2), t2);
      const a1 = await textOf('.tr-asg[data-assign-id="' + A1.id + '"]');
      check('строка назначения: ТС, госномер, база, водитель, бригада, время и длительность', /ТС-Один/.test(a1) && /Т001ТТ86/.test(a1) && /Тест-База А/.test(a1) && /Водитель: E9 Test Employee/.test(a1) && /бригада: Petrov Petr/.test(a1) && /12\.03 08:00–10:00/.test(a1) && /2 ч/.test(a1), a1);
      check('назначение через полночь: «12.03 22:00 – 13.03 02:00»', /12\.03 22:00 – 13\.03 02:00/.test(await textOf('.tr-asg[data-assign-id="' + A2.id + '"]')), await textOf('.tr-asg[data-assign-id="' + A2.id + '"]'));
      check('заявка без назначений: «Назначений нет» (R1, R6, R8)', [R1, R6, R8].every((r) => true) && (await count('.tr-req .tr-none')) === 3);
      // мульти-ТС
      check('мульти-ТС: у R4 две связанные строки назначений внутри одной заявки (A3 и A4), класс tr-multi', sameSet(await ids('.tr-req[data-request-id="' + R4.id + '"] .tr-asg', 'data-assign-id'), [A3.id, A4.id]) && (await ev('document.querySelector(".tr-req[data-request-id=" + ' + q(JSON.stringify(R4.id)) + ' + "]").classList.contains("tr-multi")')));
      check('... подписи «ТС 1 из 2» и «ТС 2 из 2»; у одиночных назначений подписи нет', /ТС 1 из 2/.test(await textOf('.tr-asg[data-assign-id="' + A3.id + '"]')) && /ТС 2 из 2/.test(await textOf('.tr-asg[data-assign-id="' + A4.id + '"]')) && !/из \d/.test(await textOf('.tr-asg[data-assign-id="' + A1.id + '"]')));
      check('... разные ТС: ТС-Один и ТС-Три (в ремонте база Б)', /ТС-Один/.test(await textOf('.tr-asg[data-assign-id="' + A3.id + '"]')) && /ТС-Три/.test(await textOf('.tr-asg[data-assign-id="' + A4.id + '"]')) && /Тест-База Б/.test(await textOf('.tr-asg[data-assign-id="' + A4.id + '"]')));
      check('заявка R4 в списке одна (не размножена по назначениям)', (await count('.tr-req[data-request-id="' + R4.id + '"]')) === 1);
      // XSS
      const t1 = await textOf('.tr-req[data-request-id="' + R1.id + '"]');
      check('<img onerror> в названии/абоненте/адресе выведен ТЕКСТОМ, не исполнен', t1.indexOf(XSS + 'Заявка-ХСС') >= 0 && t1.indexOf('<b>Абонент</b>') >= 0 && (await ev('window.__xss === undefined')) && (await count('#transportView img')) === 0, t1);
      // фильтр статуса
      const r0 = await nReq(REQ_RE);
      await regFilter('status', 'done');
      check('фильтр статуса «выполнена»: одна строка R5; запрос с status=done', JSON.stringify(await regRows()) === JSON.stringify([R5.id]) && (await resUrls(REQ_RE)).slice(r0).some((u) => /status=done/.test(u)), JSON.stringify(await regRows()));
      await regFilter('status', 'cancelled');
      check('фильтр «отменена»: одна строка R6', JSON.stringify(await regRows()) === JSON.stringify([R6.id]));
      await regFilter('status', 'new');
      check('фильтр «новая»: R1 и R8 (заявки без назначений тоже в реестре)', sameSet(await regRows(), [R1.id, R8.id]));
      await regFilter('status', '');
      check('«Все статусы»: снова 8 заявок', (await regRows()).length === 8);
      // поиск (на клиенте)
      const r1 = await nReq(REQ_RE);
      await ev('document.querySelector(' + q(SEC('registry') + ' [data-tr-field="q"]') + ').focus()');
      await cdp.send('Input.insertText', { text: 'АЛЬФА' });
      await sleep(250);
      check('поиск набором текста (реальный ввод, «АЛЬФА» → без учёта регистра): по названию — R2; счётчик «1 из 8»', JSON.stringify(await regRows()) === JSON.stringify([R2.id]) && /Найдено заявок: 1 из 8/.test(await textOf(SEC('registry') + ' .tr-count')), JSON.stringify(await regRows()));
      check('поиск не обращается к серверу (работает на клиенте)', (await nReq(REQ_RE)) === r1);
      check('поле поиска не потеряло значение и фокус при отборе', (await ev('document.querySelector(' + q(SEC('registry') + ' [data-tr-field="q"]') + ').value')) === 'АЛЬФА' && (await ev('document.activeElement && document.activeElement.getAttribute("data-tr-field")')) === 'q');
      await regFilter('q', 'абонент-3');
      check('поиск по абоненту: R3', JSON.stringify(await regRows()) === JSON.stringify([R3.id]));
      await regFilter('q', 'гамма');
      check('поиск по адресу: R2', JSON.stringify(await regRows()) === JSON.stringify([R2.id]));
      await regFilter('q', '№' + byNo(R5));
      check('поиск по номеру «№' + byNo(R5) + '»: R5', JSON.stringify(await regRows()) === JSON.stringify([R5.id]), JSON.stringify(await regRows()));
      await regFilter('q', '#' + byNo(R4));
      check('поиск по номеру «#' + byNo(R4) + '»: R4', JSON.stringify(await regRows()) === JSON.stringify([R4.id]), JSON.stringify(await regRows()));
      await regFilter('q', 'нет-такой-заявки');
      check('поиск без совпадений: «ничего не найдено», строк нет', (await count('#transportView .tr-req')) === 0 && /ничего не найдено/i.test(await textOf(SEC('registry') + ' .tr-list')));
      await regFilter('q', '');
      check('очистка поиска возвращает все 8', (await regRows()).length === 8);
      // период
      await regFilter('from', D); await regFilter('to', D);
      check('период ' + D + '…' + D + ': заявки с назначениями в эти дни — R2, R3, R4 (R4 один раз); запрос с from/to', sameSet(await regRows(), [R2.id, R3.id, R4.id]) && (await resUrls(REQ_RE)).some((u) => new RegExp('from=' + D + '&to=' + D).test(u)), JSON.stringify(await regRows()));
      await regFilter('from', D2); await regFilter('to', D2);
      check('период ' + D2 + ': R3 (назначение A2 заканчивается в 02:00) и R5', sameSet(await regRows(), [R3.id, R5.id]), JSON.stringify(await regRows()));
      await regFilter('from', D3); await regFilter('to', D3);
      check('период ' + D3 + ': только R7 (в работе)', JSON.stringify(await regRows()) === JSON.stringify([R7.id]));
      await regFilter('status', 'done');
      check('период + статус сочетаются: ' + D3 + ' и «выполнена» — пусто («Заявок нет»)', (await count('#transportView .tr-req')) === 0 && /Заявок нет/.test(await textOf(SEC('registry') + ' .tr-list')));
      await regFilter('status', '');
      const r2 = await nReq(REQ_RE);
      await regFilter('from', '2032-04-01'); await regFilter('to', '2032-03-01');
      check('неверный период (с позже по): понятное сообщение, запрос не отправляется', /Неверный период/.test(await textOf(SEC('registry') + ' .tr-list')) && (await nReq(REQ_RE)) === r2, await textOf(SEC('registry') + ' .tr-list'));
      await k.click(SEC('registry') + ' [data-tr-act="reset"]'); await regWait();
      check('«Сбросить»: поля пусты, снова 8 заявок', (await regRows()).length === 8 && (await ev('["from","to","status","q"].every(n => document.querySelector(' + q(SEC('registry') + ' [data-tr-field="') + ' + n + "\\"]").value === "")')));
      // клик
      await recOpenForm();
      await k.click('.tr-req[data-request-id="' + R3.id + '"] .tr-head');
      await k.click('.tr-asg[data-assign-id="' + A4.id + '"]');
      let c = await ctxs();
      check('admin: клик по заявке (в т.ч. чужой — R3 автор zone1) → Transport.openForm({mode:"edit", requestId}); по назначению — с assignmentId', c.length === 2 && c[0].mode === 'edit' && c[0].requestId === R3.id && c[0].assignmentId === undefined && c[1].requestId === R4.id && c[1].assignmentId === A4.id, JSON.stringify(c));
      check('admin: окна просмотра нет (форма — через openForm)', !(await exists(viewDlg)));
      await ev('document.querySelector(".tr-req[data-request-id=" + ' + q(JSON.stringify(R5.id)) + ' + "]").focus()');
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      await sleep(200);
      c = await ctxs();
      check('клавиатура: Enter на заявке (done) тоже открывает форму правки', c.length === 3 && c[2].requestId === R5.id, JSON.stringify(c));
      check('после сохранения формы Transport.reload() перечитывает реестр', await (async () => { const n = await nReq(REQ_RE); await ev('Transport.reload()'); await sleep(800); return (await nReq(REQ_RE)) === n + 1; })());
      check('опрос доски в разделе запросов не делает (Transport.__t.tick)', await (async () => { const n = await nReq(REQ_RE), nb = await nReq(BOARD_RE); await ev('Transport.__t.tick()'); await sleep(500); return (await nReq(REQ_RE)) === n && (await nReq(BOARD_RE)) === nb; })());
      check('реестр использует только GET transport_requests.php и transport_vehicles.php (без доски)', (await nReq(BOARD_RE)) === 0, await nReq(BOARD_RE));
      await shot('admin_1280_registry');
    });

    // ==========================================================================================
    // 3. РЕЕСТР: supervisor / viewer — права на клик
    // ==========================================================================================
    console.log('--- реестр (supervisor, viewer): чужие заявки и клик ---');
    await guard('реестр supervisor zone0', async () => {
      await openSec(sup0, 'registry');
      check('zone0 видит все 8 заявок (чужие тоже)', sameSet(await regRows(), regIdsOf(ALL)));
      const can = await ev('[...document.querySelectorAll("#transportView .tr-req")].filter(e => e.getAttribute("data-can-edit") === "1").map(e => e.getAttribute("data-request-id"))');
      check('can_edit от сервера: свои (R6, R7, R8) и заявки zone1 (R3) — можно; admin-овские R1, R2, R4, R5 — нельзя', sameSet(can, [R3.id, R6.id, R7.id, R8.id]), JSON.stringify(can));
      await recOpenForm();
      await k.click('.tr-req[data-request-id="' + R3.id + '"] .tr-head');
      await k.click('.tr-req[data-request-id="' + R8.id + '"] .tr-head');
      let c = await ctxs();
      check('zone0: клик по заявке zone1 (R3) и своей (R8) → openForm edit', c.length === 2 && c[0].mode === 'edit' && c[0].requestId === R3.id && c[1].requestId === R8.id, JSON.stringify(c));
      check('zone0: окна просмотра при этом нет', !(await exists(viewDlg)));
      await k.click('.tr-asg[data-assign-id="' + A1.id + '"]');
      check('zone0: клик по чужой заявке admin (R2) → карточка просмотра, openForm не вызван', (await exists(viewDlg)) && (await ctxs()).length === 2);
      const dt = await textOf(viewDlg);
      check('карточка просмотра: № и название, абонент, адрес, автор, ТС с госномером и базой, водитель, бригада, время', new RegExp('Заявка №' + byNo(R2)).test(dt) && /Заявка-Два-Альфа/.test(dt) && /Абонент-Бета/.test(dt) && /ул\. Гамма, 5/.test(dt) && /Administrator/.test(dt) && /ТС-Один Т001ТТ86 · Тест-База А/.test(dt) && /Водитель: E9 Test Employee/.test(dt) && /Бригада: Petrov Petr/.test(dt) && /12\.03 08:00–10:00/.test(dt), dt);
      check('карточка: маршрут (Урай → Кондинское → Советский) с перегонами и стоянкой', /Выезд: Урай[\s\S]*Остановка: Кондинское[\s\S]*Приезд: Советский/.test(dt) && /стоянка 15 мин/.test(dt) && /30 мин, 20 км/.test(dt), dt);
      check('карточка — модальное окно (role=dialog, aria-modal), указывает «только просматривать»', (await attrOf(viewDlg + ' [role="dialog"]', 'aria-modal')) === 'true' && /только просматривать/.test(dt));
      check('клик в окне не закрывает панель (глобальный «клик вне панели» окно не видит)', await panelOpen());
      await shot('supervisor_1280_view_card');
      await k.click(viewDlg + ' [data-tr-act="viewClose"]'); await sleep(200);
      check('«Закрыть» закрывает карточку', !(await exists(viewDlg)));
      await k.click('.tr-req[data-request-id="' + R4.id + '"] .tr-head'); await sleep(200);
      check('мульти-ТС в карточке: обе строки назначений (ТС 1 из 2, ТС 2 из 2)', /ТС 1 из 2/.test(await textOf(viewDlg)) && /ТС 2 из 2/.test(await textOf(viewDlg)) && (await count(viewDlg + ' .tr-dasg')) === 2);
      await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))'); await sleep(200);
      check('Esc закрывает карточку', !(await exists(viewDlg)));
      await k.click('.tr-req[data-request-id="' + R1.id + '"] .tr-head'); await sleep(200);
      check('карточка заявки с <img onerror>: выведено текстом, не исполнено, <img> нет', (await textOf(viewDlg)).indexOf(XSS + 'Заявка-ХСС') >= 0 && (await ev('window.__xss === undefined')) && (await count(viewDlg + ' img')) === 0);
      await k.clickXY(5, 5); await sleep(250);
      check('клик по подложке закрывает карточку; панель остаётся открытой', !(await exists(viewDlg)) && (await panelOpen()));
      await k.click('.tr-req[data-request-id="' + R5.id + '"] .tr-head'); await sleep(200);
      await k.click('#tabTasks'); await sleep(400);
      check('уход с вкладки закрывает карточку просмотра', !(await exists(viewDlg)));
    });
    await guard('реестр supervisor zone1', async () => {
      await openSec(sup1, 'registry');
      check('zone1 видит все 8 заявок', sameSet(await regRows(), regIdsOf(ALL)));
      const can = await ev('[...document.querySelectorAll("#transportView .tr-req")].filter(e => e.getAttribute("data-can-edit") === "1").map(e => e.getAttribute("data-request-id"))');
      check('zone1: править можно только свою (R3); заявки zone0 (R6, R7, R8) — нельзя (обратного права нет)', sameSet(can, [R3.id]), JSON.stringify(can));
      await recOpenForm();
      await k.click('.tr-req[data-request-id="' + R3.id + '"] .tr-head');
      await k.click('.tr-req[data-request-id="' + R6.id + '"] .tr-head'); await sleep(200);
      check('zone1: своя → openForm; заявка zone0 (R6, отменена) → карточка просмотра', (await ctxs()).length === 1 && (await ctxs())[0].requestId === R3.id && (await exists(viewDlg)) && /отменена/.test(await textOf(viewDlg)));
    });
    await guard('реестр viewer', async () => {
      await openSec(viewer, 'registry');
      check('viewer видит все 8 заявок', sameSet(await regRows(), regIdsOf(ALL)));
      check('viewer: ни одна заявка не редактируема (data-can-edit=0)', (await count('#transportView .tr-req[data-can-edit="1"]')) === 0);
      await recOpenForm();
      await k.click('.tr-req[data-request-id="' + R3.id + '"] .tr-head'); await sleep(250);
      check('viewer: клик по заявке → карточка просмотра, форма не открывается', (await exists(viewDlg)) && (await ctxs()).length === 0);
      await k.click(viewDlg + ' [data-tr-act="viewClose"]');
      await regFilter('status', 'in_progress');
      check('viewer: фильтр статуса работает (в работе → R7)', JSON.stringify(await regRows()) === JSON.stringify([R7.id]));
      check('viewer: «+ Новая заявка» нет', !(await exists('#transportView [data-tp-act="newReq"]')));
    });

    // ==========================================================================================
    // 4. СПРАВОЧНИК: admin
    // ==========================================================================================
    console.log('--- справочник (admin) ---');
    let BN = null;      // новая база, созданная в UI
    await guard('справочник admin', async () => {
      await openSec(admin, 'directory');
      check('базы по порядку sort_order: А, Б, пустая', JSON.stringify(await ids('#transportView .td-base', 'data-base-id')) === JSON.stringify([BA.id, BB.id, BC.id]), JSON.stringify(await ids('#transportView .td-base', 'data-base-id')));
      check('ТС сгруппированы по базам (А: 1, 2; Б: 3, 4); пустая база — «нет ТС»', JSON.stringify(await ids('.td-base[data-base-id="' + BA.id + '"] .td-veh', 'data-vehicle-id')) === JSON.stringify([V1.id, V2.id]) && JSON.stringify(await ids('.td-base[data-base-id="' + BB.id + '"] .td-veh', 'data-vehicle-id')) === JSON.stringify([V3.id, V4.id]) && /нет ТС/.test(await textOf('.td-base[data-base-id="' + BC.id + '"]')));
      check('заголовок базы: название, «2 ТС», порядок', /Тест-База А/.test(await textOf('.td-base[data-base-id="' + BA.id + '"] .td-base-h')) && /2 ТС · порядок 1/.test(await textOf('.td-base[data-base-id="' + BA.id + '"] .td-base-h')), await textOf('.td-base[data-base-id="' + BA.id + '"] .td-base-h'));
      check('строка ТС: название, госномер; ТС в ремонте — пометка «ремонт»', /ТС-Один/.test(await textOf('.td-veh[data-vehicle-id="' + V1.id + '"]')) && /Т001ТТ86/.test(await textOf('.td-veh[data-vehicle-id="' + V1.id + '"]')) && /ремонт/.test(await textOf('.td-veh[data-vehicle-id="' + V3.id + '"]')) && !/ремонт/.test(await textOf('.td-veh[data-vehicle-id="' + V1.id + '"]')));
      check('водитель по умолчанию: у ТС-Два — «E9 Test Employee», у ТС-Один — «—»', /Водитель по умолчанию: E9 Test Employee/.test(await textOf('.td-veh[data-vehicle-id="' + V2.id + '"]')) && /Водитель по умолчанию: —/.test(await textOf('.td-veh[data-vehicle-id="' + V1.id + '"]')));
      check('пул водителей: emp_1 и emp_2 с пометкой «совместитель (пул)»', sameSet(await ids('.td-pool .td-drv[data-source="pool"]', 'data-employee-id'), ['emp_1', 'emp_2']) && /совместитель \(пул\)/.test(await textOf('.td-drv[data-employee-id="emp_1"]')));
      check('admin: кнопки «+ База», «+ ТС», «Изменить» у каждой базы (3) и ТС (4), «⇄ Перенести…» (4), «+ Добавить совместителя», «Убрать из пула» (2)', (await count('[data-td-act="newBase"]')) === 1 && (await count('[data-td-act="newVeh"]')) === 1 && (await count('[data-td-act="editBase"]')) === 3 && (await count('[data-td-act="editVeh"]')) === 4 && (await count('[data-td-act="moveVeh"]')) === 4 && (await count('[data-td-act="addPool"]')) === 1 && (await count('[data-td-act="removePool"]')) === 2);
      await shot('admin_1280_directory');
      // --- база: создание
      await k.click('[data-td-act="newBase"]'); await sleep(200);
      check('«+ База»: модальное окно с полями «Название», «Порядок»', (await exists(dirDlg + ' [name="name"]')) && (await exists(dirDlg + ' [name="sort_order"]')) && (await attrOf(dirDlg + ' [role="dialog"]', 'aria-modal')) === 'true');
      const nb0 = parseInt(sqlv('select count(*) from transport_bases;'), 10);
      await clickDlgOk();
      check('пустое название: ошибка «Укажите название», база не создана, окно остаётся', /Укажите название/.test(await dlgErr()) && parseInt(sqlv('select count(*) from transport_bases;'), 10) === nb0 && (await exists(dirDlg)));
      await setVal(dirDlg + ' [name="name"]', 'тест-база а', 'input');
      await clickDlgOk(); await sleep(400);
      check('дубликат названия (без учёта регистра): сообщение «уже есть», окно остаётся', /уже есть/.test(await dlgErr()) && (await exists(dirDlg)), await dlgErr());
      await setVal(dirDlg + ' [name="name"]', XSS + 'Новая-База', 'input'); await setVal(dirDlg + ' [name="sort_order"]', '9', 'input');
      const jb = journalCount('base.create');
      await clickDlgOk(); await dirWait();
      BN = { id: sqlv("select id from transport_bases where sort_order = 9;") };
      check('база создана: в БД с порядком 9, журнал base.create (+1), сообщение «создана»', !!BN.id && journalCount('base.create') === jb + 1 && /создана/.test(await msgOf()), BN.id);
      check('новая база в списке (4 группы, последняя), название с <img onerror> — ТЕКСТОМ, не исполнено', (await count('#transportView .td-base')) === 4 && (await textOf('.td-base[data-base-id="' + BN.id + '"] .td-bn')) === XSS + 'Новая-База' && (await ev('window.__xss === undefined')) && (await count('#transportView img')) === 0);
      // --- база: правка
      await k.click('[data-td-act="editBase"][data-base-id="' + BN.id + '"]'); await sleep(200);
      check('«Изменить» базы: поле заполнено текущим названием', (await ev('document.querySelector(' + q(dirDlg + ' [name="name"]') + ').value')) === XSS + 'Новая-База');
      await setVal(dirDlg + ' [name="name"]', 'Новая-База-2', 'input');
      const ju = journalCount('base.update');
      await clickDlgOk(); await dirWait();
      check('правка базы: переименована в БД, журнал base.update (+1), в списке новое название', sqlv("select name from transport_bases where id = '" + BN.id + "';") === 'Новая-База-2' && journalCount('base.update') === ju + 1 && (await textOf('.td-base[data-base-id="' + BN.id + '"] .td-bn')) === 'Новая-База-2');
      // --- ТС: создание
      await k.click('[data-td-act="newVeh"]'); await sleep(200);
      check('«+ ТС»: поля название, госномер, база (список из 4 баз), состояние, водитель, порядок', (await count(dirDlg + ' select[name="base_id"] option')) === 4 && (await exists(dirDlg + ' [name="plate"]')) && (await exists(dirDlg + ' [name="status"]')) && (await exists(dirDlg + ' [name="default_driver_id"]')));
      check('список водителей по умолчанию — из пула (emp_1, emp_2) + «не назначен»', sameSet(await ev('[...document.querySelectorAll(' + q(dirDlg + ' [name="default_driver_id"] option') + ')].map(o => o.value)'), ['', 'emp_1', 'emp_2']));
      await setVal(dirDlg + ' [name="name"]', 'ТС-Пять', 'input');
      await clickDlgOk();
      check('пустой госномер: ошибка «Укажите госномер», окно остаётся', /госномер/.test(await dlgErr()) && (await exists(dirDlg)));
      await setVal(dirDlg + ' [name="plate"]', 'Т001ТТ86', 'input');
      await clickDlgOk(); await sleep(400);
      check('дубликат госномера: «уже есть», ТС не создано', /уже есть/.test(await dlgErr()) && sqlv("select count(*) from vehicles where name = 'ТС-Пять';") === '0', await dlgErr());
      await setVal(dirDlg + ' [name="plate"]', 'Т005ТТ86', 'input'); await setVal(dirDlg + ' [name="base_id"]', BN.id); await setVal(dirDlg + ' [name="status"]', 'repair'); await setVal(dirDlg + ' [name="default_driver_id"]', 'emp_2');
      const jv = journalCount('vehicle.create');
      await clickDlgOk(); await dirWait();
      const V5id = sqlv("select id from vehicles where plate = 'Т005ТТ86';");
      check('ТС создано: база, состояние «ремонт», водитель по умолчанию emp_2; журнал vehicle.create (+1)', !!V5id && dbVeh(V5id, 'base_id') === BN.id && dbVeh(V5id, 'status') === 'repair' && dbVeh(V5id, 'default_driver_id') === 'emp_2' && journalCount('vehicle.create') === jv + 1);
      check('ТС-Пять в списке в «Новая-База-2» с пометкой «ремонт» и водителем', /ремонт/.test(await textOf('.td-veh[data-vehicle-id="' + V5id + '"]')) && /Водитель по умолчанию: Ivanov Ivan/.test(await textOf('.td-veh[data-vehicle-id="' + V5id + '"]')) && (await ids('.td-base[data-base-id="' + BN.id + '"] .td-veh', 'data-vehicle-id')).indexOf(V5id) >= 0);
      // --- ТС: правка
      const v5ver = parseInt(dbVeh(V5id, 'version'), 10);
      await k.click('[data-td-act="editVeh"][data-vehicle-id="' + V5id + '"]'); await sleep(200);
      check('правка ТС: базу в форме менять нельзя (нет списка баз, есть пояснение про «Перенести…»)', !(await exists(dirDlg + ' select[name="base_id"]')) && /Перенести/.test(await textOf(dirDlg)) && /Новая-База-2/.test(await textOf(dirDlg)));
      await setVal(dirDlg + ' [name="name"]', 'ТС-Пять-Б', 'input'); await setVal(dirDlg + ' [name="status"]', 'in_service'); await setVal(dirDlg + ' [name="default_driver_id"]', '');
      await clickDlgOk(); await dirWait();
      check('правка ТС: имя и состояние изменены, водитель снят (null), version +1, база та же', dbVeh(V5id, 'name') === 'ТС-Пять-Б' && dbVeh(V5id, 'status') === 'in_service' && dbVeh(V5id, 'default_driver_id') === '' && parseInt(dbVeh(V5id, 'version'), 10) === v5ver + 1 && dbVeh(V5id, 'base_id') === BN.id);
      // --- конфликт версий
      await k.click('[data-td-act="editVeh"][data-vehicle-id="' + V4.id + '"]'); await sleep(200);
      const cur = ok2(await api(admin, 'GET', 'api/transport_vehicles.php'), 'GET vehicles').vehicles.find((v) => v.id === V4.id);
      ok2(await api(admin, 'PUT', 'api/transport_vehicles.php?entity=vehicle&id=' + encodeURIComponent(V4.id), { version: cur.version, name: 'ТС-Четыре-API' }), 'PUT vehicle');
      await setVal(dirDlg + ' [name="name"]', 'ТС-Четыре-Форма', 'input');
      await clickDlgOk(); await dirWait();
      check('конфликт версий: окно закрыто, сообщение «уже изменено другим пользователем … повторите», запись формы не применена', !(await exists(dirDlg)) && /изменено другим/.test(await msgOf()) && /повторите/.test(await msgOf()) && dbVeh(V4.id, 'name') === 'ТС-Четыре-API', await msgOf());
      check('... список перечитан: у ТС-Четыре актуальное название из API', /ТС-Четыре-API/.test(await textOf('.td-veh[data-vehicle-id="' + V4.id + '"]')));
      await k.click('[data-td-act="editVeh"][data-vehicle-id="' + V4.id + '"]'); await sleep(200);
      await setVal(dirDlg + ' [name="name"]', 'ТС-Четыре-Форма', 'input');
      await clickDlgOk(); await dirWait();
      check('повторная правка после перечитывания проходит', dbVeh(V4.id, 'name') === 'ТС-Четыре-Форма');
      // --- пул
      await k.click('[data-td-act="addPool"]');
      await waitFor('!!document.querySelector("#transportDirDlg select[name=employee_id]")', 8000); await sleep(200);
      const opts = await ev('[...document.querySelectorAll("#transportDirDlg select[name=employee_id] option")].map(o => o.value)');
      check('«+ Добавить совместителя»: список сотрудников без тех, кто уже в списке водителей (нет emp_1, emp_2; есть emp_3)', opts.length > 0 && opts.indexOf('emp_1') < 0 && opts.indexOf('emp_2') < 0 && opts.indexOf('emp_3') >= 0, JSON.stringify(opts));
      check('кнопка «Добавить» неактивна, пока сотрудник не выбран', await ev('document.querySelector("#transportDirDlg [data-td-act=dlgOk]").disabled'));
      await setVal(dirDlg + ' [name="q"]', 'Petrov', 'input'); await sleep(150);
      check('поиск по ФИО сужает список (Petrov Petr)', JSON.stringify(await ev('[...document.querySelectorAll("#transportDirDlg select[name=employee_id] option")].map(o => o.value)')) === JSON.stringify(['emp_3']));
      await setVal(dirDlg + ' [name="employee_id"]', 'emp_3');
      const jp = journalCount('driver_pool.add');
      await clickDlgOk(); await dirWait();
      check('совместитель добавлен: в БД пула emp_3, журнал driver_pool.add (+1), в списке «Petrov Petr · совместитель»', poolHas('emp_3') && journalCount('driver_pool.add') === jp + 1 && /Petrov Petr/.test(await textOf('.td-drv[data-employee-id="emp_3"]')) && /пул/.test(await textOf('.td-drv[data-employee-id="emp_3"]')));
      await k.click('[data-td-act="removePool"][data-employee-id="emp_3"]'); await dirWait();
      check('совместитель emp_3 убран из пула (не был водителем по умолчанию): БД, журнал driver_pool.remove', !poolHas('emp_3') && journalCount('driver_pool.remove') === 1 && !(await exists('.td-drv[data-employee-id="emp_3"]')) && /убран/.test(await msgOf()));
      await k.click('[data-td-act="removePool"][data-employee-id="emp_1"]'); await dirWait();
      const miu = await msgOf();
      check('driver_in_use: emp_1 — водитель по умолчанию у ТС-Два → понятное сообщение с названием ТС, emp_1 остался в пуле', poolHas('emp_1') && /Нельзя убрать/.test(miu) && /ТС-Два/.test(miu) && /замените водителя/i.test(miu), miu);
      check('... и emp_1 по-прежнему в списке водителей', await exists('.td-drv[data-employee-id="emp_1"]'));
      await k.click('[data-td-act="editVeh"][data-vehicle-id="' + V2.id + '"]'); await sleep(200);
      await setVal(dirDlg + ' [name="default_driver_id"]', '');
      await clickDlgOk(); await dirWait();
      await k.click('[data-td-act="removePool"][data-employee-id="emp_1"]'); await dirWait();
      check('после снятия водителя у ТС-Два emp_1 убирается из пула', !poolHas('emp_1') && dbVeh(V2.id, 'default_driver_id') === '' && journalCount('driver_pool.remove') === 2);
      // --- перенос admin
      const jm = journalCount('vehicle.move');
      await k.click('[data-td-act="moveVeh"][data-vehicle-id="' + V1.id + '"]'); await sleep(250);
      const mt = await textOf(dirDlg);
      check('«⇄ Перенести…» (admin): диалог называет ТС, текущую базу, предупреждает «перенос постоянный»', /ТС-Один/.test(mt) && /Т001ТТ86/.test(mt) && /Тест-База А/.test(mt) && /постоянн/i.test(mt), mt);
      check('... в списке назначения нет текущей базы (Б, пустая, новая)', sameSet(await ev('[...document.querySelectorAll("#transportDirDlg select[name=base_id] option")].map(o => o.value)'), [BB.id, BC.id, BN.id]));
      await k.click(dirDlg + ' [data-td-act="dlgCancel"]'); await sleep(200);
      check('«Отмена»: ничего не отправлено (БД, журнал), окна нет', !(await exists(dirDlg)) && dbVeh(V1.id, 'base_id') === BA.id && journalCount('vehicle.move') === jm);
      await k.click('[data-td-act="moveVeh"][data-vehicle-id="' + V1.id + '"]'); await sleep(250);
      await setVal(dirDlg + ' [name="base_id"]', BC.id);
      await clickDlgOk(); await dirWait();
      check('«Переместить»: base_id = «Пустая база» в БД, журнал vehicle.move (+1), сообщение «Перенос постоянный»', dbVeh(V1.id, 'base_id') === BC.id && journalCount('vehicle.move') === jm + 1 && /Перенос постоянный/.test(await msgOf()));
      check('в списке ТС-Один теперь в «Пустая база», пометка «нет ТС» там исчезла; панель открыта', (await ids('.td-base[data-base-id="' + BC.id + '"] .td-veh', 'data-vehicle-id')).indexOf(V1.id) >= 0 && !/нет ТС/.test(await textOf('.td-base[data-base-id="' + BC.id + '"]')) && (await panelOpen()));
      check('перенос не менял назначения прошлых дат (A1 остаётся на ТС-Один; реестр показывает ТС-Один уже в новой базе)', sqlv("select vehicle_id from transport_assignments where id = '" + A1.id + "';") === V1.id);
      check('PUT с base_id запрещён контрактом (use_move) — форма его не отправляет, сервер отвечает 422', (await api(admin, 'PUT', 'api/transport_vehicles.php?entity=vehicle&id=' + encodeURIComponent(V1.id), { version: parseInt(dbVeh(V1.id, 'version'), 10), base_id: BA.id })).status === 422);
    });

    // ==========================================================================================
    // 5. СПРАВОЧНИК: viewer (перенос) и supervisor (только чтение)
    // ==========================================================================================
    console.log('--- справочник (viewer, supervisor) ---');
    await guard('справочник viewer', async () => {
      await openSec(viewer, 'directory');
      check('viewer видит справочник: базы, ТС, водители', (await count('#transportView .td-base')) === 4 && (await count('#transportView .td-veh')) === 5 && (await count('#transportView .td-drv')) === 1 && /Справочник правит администратор/.test(await textOf(SEC('directory'))));
      check('viewer: кнопок правки нет (+ База, + ТС, Изменить, пул)', (await count('[data-td-act="newBase"],[data-td-act="newVeh"],[data-td-act="editBase"],[data-td-act="editVeh"],[data-td-act="addPool"],[data-td-act="removePool"]')) === 0);
      check('viewer: «⇄ Перенести…» у каждого ТС (5)', (await count('[data-td-act="moveVeh"]')) === 5);
      const jm = journalCount('vehicle.move');
      await k.click('[data-td-act="moveVeh"][data-vehicle-id="' + V3.id + '"]'); await sleep(250);
      check('viewer: диалог переноса с «постоянный»', /ТС-Три/.test(await textOf(dirDlg)) && /постоянн/i.test(await textOf(dirDlg)));
      const cur = ok2(await api(admin, 'GET', 'api/transport_vehicles.php'), 'GET vehicles').vehicles.find((v) => v.id === V3.id);
      ok2(await api(admin, 'PUT', 'api/transport_vehicles.php?entity=vehicle&id=' + encodeURIComponent(V3.id), { version: cur.version, status: 'in_service' }), 'PUT vehicle');
      await setVal(dirDlg + ' [name="base_id"]', BA.id);
      await clickDlgOk(); await dirWait();
      check('viewer + конфликт версий: перенос не выполнен (БД, журнал), сообщение «изменено … повторите»', dbVeh(V3.id, 'base_id') === BB.id && journalCount('vehicle.move') === jm && /изменено другим/.test(await msgOf()) && /повторите/.test(await msgOf()), await msgOf());
      await k.click('[data-td-act="moveVeh"][data-vehicle-id="' + V3.id + '"]'); await sleep(250);
      await setVal(dirDlg + ' [name="base_id"]', BA.id);
      await clickDlgOk(); await dirWait();
      check('viewer: повторный перенос проходит — БД base_id = база А, журнал vehicle.move (+1), актор viewer_test', dbVeh(V3.id, 'base_id') === BA.id && journalCount('vehicle.move') === jm + 1 && sqlv("select actor from transport_journal where action = 'vehicle.move' order by id desc limit 1;") === 'viewer_test');
      check('serverside: viewer PUT справочника → 403, POST пула → 403 (UI права не подменяет)', (await api(viewer, 'PUT', 'api/transport_vehicles.php?entity=vehicle&id=' + encodeURIComponent(V3.id), { version: 1, name: 'X' })).status === 403 && (await api(viewer, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: 'emp_3' })).status === 403);
    });
    await guard('справочник supervisor', async () => {
      await openSec(sup0, 'directory');
      check('supervisor видит справочник (базы, ТС, водители)', (await count('#transportView .td-base')) === 4 && (await count('#transportView .td-veh')) === 5);
      check('supervisor: нет ни кнопок правки, ни переноса ТС', (await count('[data-td-act="newBase"],[data-td-act="newVeh"],[data-td-act="editBase"],[data-td-act="editVeh"],[data-td-act="addPool"],[data-td-act="removePool"],[data-td-act="moveVeh"]')) === 0);
      check('supervisor: пометка «Справочник правит администратор»', /Справочник правит администратор/.test(await textOf(SEC('directory'))) && !/Вы можете переносить/.test(await textOf(SEC('directory'))));
      check('supervisor: вызов окон переноса и правки из консоли ничего не открывает (нет права) и не меняет БД', await (async () => { const b = dbVeh(V4.id, 'base_id'); await ev('TransportDirectory.__t.openMove(' + q(V4.id) + '); TransportDirectory.__t.openVehForm(' + q(V4.id) + '); TransportDirectory.__t.openBaseForm(null); TransportDirectory.__t.openPoolAdd();'); await sleep(300); return !(await exists(dirDlg)) && dbVeh(V4.id, 'base_id') === b; })());
      check('serverside: supervisor move → 403, справочник (PUT) → 403', (await api(sup0, 'POST', 'api/transport_vehicles.php?action=move&id=' + encodeURIComponent(V4.id), { base_id: BA.id, version: 1 })).status === 403 && (await api(sup0, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'Хак' })).status === 403);
    });

    // ==========================================================================================
    // 6. ЖУРНАЛ (admin)
    // ==========================================================================================
    console.log('--- журнал (admin) ---');
    await guard('журнал', async () => {
      const mk = [];
      for (let i = 1; i <= 60; i++) mk.push("insert into transport_journal (ts, actor, role, action, entity_type, entity_id, before_json, after_json, warnings_json) values ('2032-01-01 10:" + String(i % 60).padStart(2, '0') + ":00', 'pager_test', 'admin', 'vehicle.update', 'vehicle', 'tv_pager', '{\"n\":" + (i - 1) + "}', '{\"n\":" + i + "}', null);");
      L.sql(env.tmpDb, mk.join('\n'));
      await openSec(admin, 'journal');
      const total = parseInt(sqlv('select count(*) from transport_journal;'), 10);
      check('журнал открывается (admin): первая страница — 50 записей, «Записей: N»', (await count('#transportView .tj-item')) === 50 && new RegExp('Записей: ' + total).test(await textOf(SEC('journal') + ' .tj-pager')), await textOf(SEC('journal') + ' .tj-pager'));
      check('запись: действие, объект, время, автор (роль); подробности (было/стало) — в сворачиваемом блоке', /vehicle\.update/.test(await textOf('#transportView .tj-item')) && (await exists('#transportView .tj-item .tj-det')));
      check('ссылка «Скачать CSV»: format=csv, download, без limit/offset', await ev('(() => { const a = document.querySelector("#transportView a[data-tj-csv]"); return !!a && /api\\/transport_journal\\.php\\?format=csv/.test(a.getAttribute("href")) && a.hasAttribute("download") && !/limit|offset/.test(a.getAttribute("href")); })()'));
      // фильтры
      const jf = async (name, v) => { await setVal(SEC('journal') + ' [data-tj-field="' + name + '"]', v); await sleep(150); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(150); };
      await jf('action', 'vehicle.move');
      const nMove = journalCount('vehicle.move');
      check('фильтр «действие = vehicle.move»: только такие записи, число как в БД', (await count('#transportView .tj-item')) === nMove && (await ev('[...document.querySelectorAll("#transportView .tj-item")].every(e => e.getAttribute("data-action") === "vehicle.move")')) && new RegExp('Записей: ' + nMove).test(await textOf(SEC('journal') + ' .tj-pager')), String(nMove));
      check('ссылка CSV подхватывает фильтр (action=vehicle.move)', /format=csv/.test(await attrOf('#transportView a[data-tj-csv]', 'href')) && /action=vehicle\.move/.test(await attrOf('#transportView a[data-tj-csv]', 'href')), await attrOf('#transportView a[data-tj-csv]', 'href'));
      await jf('action', ''); await jf('entity_type', 'base');
      const nBase = parseInt(sqlv("select count(*) from transport_journal where entity_type = 'base';"), 10);
      check('фильтр «объект = base»: только base.* (число как в БД)', (await count('#transportView .tj-item')) === nBase && (await ev('[...document.querySelectorAll("#transportView .tj-item")].every(e => /^base\\./.test(e.getAttribute("data-action")))')), String(nBase));
      await jf('entity_type', ''); await jf('actor', 'viewer_test');
      check('фильтр «кто = viewer_test»: записи переноса, сделанного viewer', (await count('#transportView .tj-item')) === parseInt(sqlv("select count(*) from transport_journal where actor = 'viewer_test';"), 10) && (await count('#transportView .tj-item')) >= 1);
      await jf('actor', ''); await jf('entity_id', V1.id);
      check('фильтр «ID объекта = ТС-Один»: записи этого ТС (создание, перенос)', (await count('#transportView .tj-item')) === parseInt(sqlv("select count(*) from transport_journal where entity_id = '" + V1.id + "';"), 10) && (await count('#transportView .tj-item')) >= 2);
      await jf('entity_id', 'tv_pager');
      check('пагинация: 60 записей с фильтром — показаны 1–50, «Новее» неактивна, «Старше» активна', (await count('#transportView .tj-item')) === 50 && /Записей: 60 · показаны 1–50/.test(await textOf(SEC('journal') + ' .tj-pager')) && (await ev('document.querySelector("[data-td-act=jNewer]").disabled')) && !(await ev('document.querySelector("[data-td-act=jOlder]").disabled')), await textOf(SEC('journal') + ' .tj-pager'));
      await k.click('[data-td-act="jOlder"]'); await sleep(300); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('«Старше»: вторая страница — 10 записей (51–60), «Старше» неактивна', (await count('#transportView .tj-item')) === 10 && /показаны 51–60/.test(await textOf(SEC('journal') + ' .tj-pager')) && (await ev('document.querySelector("[data-td-act=jOlder]").disabled')));
      await k.click('[data-td-act="jNewer"]'); await sleep(300); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('«Новее»: назад на первую страницу (50)', (await count('#transportView .tj-item')) === 50);
      const csv = await ev('fetch(document.querySelector("#transportView a[data-tj-csv]").getAttribute("href"), { credentials: "same-origin" }).then(r => r.arrayBuffer().then(b => ({ ct: r.headers.get("content-type"), bom: [...new Uint8Array(b).slice(0, 3)].join(","), t: new TextDecoder().decode(b) })))');
      const lines = csv.t.split('\r\n').filter((x) => x.length);
      check('CSV по ссылке (фильтр tv_pager): BOM (EF BB BF), ; и все 60 записей без постраничного среза (+ строка заголовков)', /csv/.test(csv.ct) && csv.bom === '239,187,191' && lines.length === 61 && /;/.test(lines[0]), lines.length + ' ' + csv.ct + ' ' + csv.bom);
      await jf('entity_id', '');
      await jf('from', '2099-01-01');
      check('период в будущем: «Записей нет»', (await count('#transportView .tj-item')) === 0 && /Записей нет/.test(await textOf(SEC('journal') + ' .tj-list')));
      await jf('from', '2032-01-01'); await jf('to', '2032-01-01'); await jf('entity_id', 'tv_pager');
      check('период 2032-01-01…2032-01-01 + tv_pager: те же записи (даты по ts, обе границы включительно)', /Записей: 60/.test(await textOf(SEC('journal') + ' .tj-pager')));
      await k.click('[data-td-act="jReset"]'); await sleep(500); await waitFor('!TransportDirectory.__t.J.loading', 8000);
      check('«Сбросить»: фильтры пусты, снова вся лента', (await count('#transportView .tj-item')) === 50 && (await ev('[...document.querySelectorAll("#transportView [data-tj-field]")].every(e => e.value === "")')));
      // XSS в журнале: создание заявки R1 с <img onerror> попало в журнал
      await jf('entity_id', R1.id);
      check('журнал: <img onerror> из названия заявки (request.create) выведен текстом, не исполнен', (await ev('window.__xss === undefined')) && (await count('#transportView img')) === 0 && /<img src=x onerror=/.test(await ev('[...document.querySelectorAll("#transportView .tj-pre")].map(e => e.textContent).join("\\n")')));
      await shot('admin_1280_journal');
      check('журнал: нет кнопок записи/удаления', (await count('#transportView .tj-item button')) === 0);
    });
    await guard('журнал: чужим ролям нет', async () => {
      check('server: журнал для supervisor и viewer → 403 (JSON и CSV)', (await api(sup0, 'GET', 'api/transport_journal.php')).status === 403 && (await api(viewer, 'GET', 'api/transport_journal.php?format=csv')).status === 403);
    });

    // ==========================================================================================
    // 7. ВЁРСТКА 375 / 1280 по ролям
    // ==========================================================================================
    console.log('--- вёрстка 375 / 1280 ---');
    await guard('вёрстка', async () => {
      for (const [name, ck] of [['admin', admin], ['supervisor', sup0], ['viewer', viewer]]) {
        for (const w of [1280, 375]) {
          await openSec(ck, 'registry', { w, h: w === 375 ? 800 : 900 });
          const o1 = await overflowX();
          check(name + ' ' + w + ' «Реестр»: без горизонтального скролла страницы', noHScroll(o1), JSON.stringify(o1));
          const geo = await ev('(() => { const c = document.querySelector(".tr-req.tr-multi"); if (!c) return null; const l = c.querySelector(".tr-left").getBoundingClientRect(), r = c.querySelector(".tr-asgs").getBoundingClientRect(); return { stacked: r.top >= l.bottom - 1, sideBySide: r.left > l.left + 40 && Math.abs(r.top - l.top) < 40, w: c.getBoundingClientRect().width, vw: window.innerWidth }; })()');
          check(name + ' ' + w + ' «Реестр»: ' + (w === 375 ? 'карточки списком (назначения под заявкой, карточка не шире экрана)' : 'две колонки (заявка | назначения)'), geo && (w === 375 ? geo.stacked && geo.w <= geo.vw : geo.sideBySide), JSON.stringify(geo));
          await shot(name + '_' + w + '_registry');
          await k.click('.tr-req[data-request-id="' + R2.id + '"] .tr-head'); await sleep(250);
          if (name === 'admin') {
            // у admin клик по заявке открывает форму: настоящую T9 (#transportForm, Transport.__tf) или заглушку T8
            // (тост, без окна). Форму — закрыть до перехода, иначе она перекрывает вкладки разделов.
            const hasTf = await ev('!!(window.Transport && Transport.__tf)');
            if (hasTf) {
              check(name + ' ' + w + ' клик по заявке открыл форму #transportForm (T9)', await waitFor('!!document.getElementById("transportForm")', 8000));
              check(name + ' ' + w + ' форма заявки: целиком в окне, скролла страницы нет', (await inWin('#transportForm .tf-dlg')) && noHScroll(await overflowX()));
              await ev('Transport.__tf.close(true)');
              check(name + ' ' + w + ' форма закрыта (#transportForm удалена из DOM)', await waitFor('!document.getElementById("transportForm")', 8000));
            } else {
              check(name + ' ' + w + ' заглушка T8: окно просмотра не открылось, #transportForm нет', !(await exists(viewDlg)) && !(await exists('#transportForm')));
            }
          } else {
            check(name + ' ' + w + ' карточка просмотра: целиком в окне, скролла страницы нет', (await inWin(viewDlg + ' .tp-dlg')) && noHScroll(await overflowX()));
            await shot(name + '_' + w + '_view_card');
            await k.click(viewDlg + ' [data-tr-act="viewClose"]');
          }
          await gotoSec('directory');
          const o2 = await overflowX();
          check(name + ' ' + w + ' «Справочник»: без горизонтального скролла страницы', noHScroll(o2), JSON.stringify(o2));
          await shot(name + '_' + w + '_directory');
          if (name === 'admin') {
            await k.click('[data-td-act="editVeh"][data-vehicle-id="' + V2.id + '"]'); await sleep(250);
            check(name + ' ' + w + ' диалог правки ТС: в окне, скролла страницы нет', (await inWin(dirDlg + ' .tp-dlg')) && noHScroll(await overflowX()));
            await shot(name + '_' + w + '_vehicle_dialog');
            await k.click(dirDlg + ' [data-td-act="dlgCancel"]');
            await gotoSec('journal');
            const o3 = await overflowX();
            check(name + ' ' + w + ' «Журнал»: без горизонтального скролла страницы', noHScroll(o3), JSON.stringify(o3));
            await shot(name + '_' + w + '_journal');
          } else if (name === 'viewer') {
            await k.click('[data-td-act="moveVeh"][data-vehicle-id="' + V4.id + '"]'); await sleep(250);
            check(name + ' ' + w + ' диалог переноса: в окне, скролла страницы нет', (await inWin(dirDlg + ' .tp-dlg')) && noHScroll(await overflowX()));
            await shot(name + '_' + w + '_move_dialog');
            await k.click(dirDlg + ' [data-td-act="dlgCancel"]');
          }
        }
      }
    });

    // ==========================================================================================
    // 8. ИТОГИ
    // ==========================================================================================
    check('нет необработанных исключений JS за весь прогон', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    check('нет диалогов alert/confirm (всё через собственные окна)', cdp.dialogs.length === 0, JSON.stringify(cdp.dialogs));
  } finally {
    env.cleanup();
  }
  check('data/app.db не изменена (sha1 до = после)', sha1(REAL_DB) === dbBefore);
}

main().then(() => {
  console.log('\nRESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch((e) => { console.log('FATAL ' + (e && e.stack || e)); console.log('\nRESULT: ' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1); });
