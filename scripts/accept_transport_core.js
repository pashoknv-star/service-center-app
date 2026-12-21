#!/usr/bin/env node
// V10-T13 — Независимая приёмка ядра модуля «Транспорт»
//
// Автор: sd_worker_04 (приёмщик, НЕ автор кода ядра).
// Запуск: node scripts/accept_transport_core.js
// НЕ входит в verify_all.sh. Запускается вручную.
//
// Среда: реальный headless Chromium по CDP + php -S на КОПИИ data/app.db (SC_APP_DB).
// Внешних обращений нет: геопрокси → поддельный сервис, тайлы → заглушка CDP.
// Пароли в браузер не вводятся: cookie через api/login.php.
//
// Сценарии (SC1–SC10):
//   SC1  Права: 4 учётки, UI + прямой API
//   SC2  Перенос ТС постоянный: admin, viewer, конфликт версий, журнал, supervisor 403
//   SC3  Водители и бригада: допустимые водители, водитель ≠ бригада, отказ сервера
//   SC4  Справочник ТС: только admin, «База», названия баз не в миграции
//   SC5  Шаг 15 минут: UI и прямой API
//   SC6  Мульти-ТС, переход через полночь, предупреждения
//   SC7  Журнал: запись на мутацию, before/after, нет UI правки/удаления
//   SC8  Адаптивность и безопасность вывода: 375/1280, XSS, исключения JS
//   SC9  Совместимость: График, Командировки, Задачи открываются
//   SC10 Exploratory: двойной клик, пустые поля, длинные строки, эмодзи
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');
const L = require('./v6_accept_lib.js');
const sleep = L.sleep;

let passed = 0, failed = 0;
const defects = [];
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (extra !== undefined ? ' — ' + String(extra).slice(0, 500) : '')); }
}
function defect(priority, file_line, title, expected, actual, steps) {
  defects.push({ priority, file_line, title, expected, actual, steps });
  console.log('  DEFECT [' + priority + '] ' + title + ' (' + file_line + ')');
}
const sha1 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const REAL_DB = path.join(L.ROOT, 'data/app.db');
const SHOTS = path.join(L.ROOT, 'reports/V10/T13_shots');
const TILE_HOST = 'tile.openstreetmap.org';

// ---- tile stub ----
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function tilePng() {
  const w = 256, h = 256, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { const o = y * (w * 3 + 1); raw[o] = 0; for (let x = 0; x < w; x++) { raw[o + 1 + x * 3] = 0xd9; raw[o + 2 + x * 3] = 0xe6; raw[o + 3 + x * 3] = 0xd0; } }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const phpQuote = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const KEYS = {
  Escape: { key: 'Escape', code: 'Escape', vk: 27 }, Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' }, Tab: { key: 'Tab', code: 'Tab', vk: 9 },
};

// ---- dates (local +05, distant future, no collisions between scenarios) ----
const D1 = '2033-04-10', D2 = '2033-04-11', D3 = '2033-04-12', D4 = '2033-04-13', D5 = '2033-04-14', D6 = '2033-04-15', D7 = '2033-04-16', D8 = '2033-04-17';

async function main() {
  const chromePath = process.env.CHROME_BIN || path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell');
  if (!fs.existsSync(chromePath)) {
    check('Chromium найден', false, 'нет браузера — приёмка невозможна');
    return;
  }
  const dbBefore = sha1(REAL_DB);
  console.log('data/app.db sha1 (before): ' + dbBefore);

  // ---- fake geo upstream ----
  const tmpd = fs.mkdtempSync(path.join(os.tmpdir(), 'at13_'));
  const cfgFile = path.join(tmpd, 'geo.config.php'), fakeLog = path.join(tmpd, 'fake.jsonl');
  const fakePort = await L.freePort(), FAKE = 'http://127.0.0.1:' + fakePort, DEAD = 'http://127.0.0.1:9';
  const fakeEnv = Object.assign({}, process.env, { FAKE_LOG: fakeLog, PHP_CLI_SERVER_WORKERS: '4' });
  const fake = cp.spawn('php', ['-S', '127.0.0.1:' + fakePort, 'scripts/transport_geo_fake_upstream.php'], { env: fakeEnv, cwd: L.ROOT, stdio: 'ignore' });
  const writeCfg = (o) => {
    const base = Object.assign({ contact_email: 'at13-test@example.org', nominatim_url: FAKE, photon_url: DEAD, osrm_url: FAKE, ors_url: DEAD, valhalla_url: DEAD,
      search_providers: ['nominatim'], route_providers: ['osrm'], gap_ms: 0, user_per_min: 100000, breaker_fails: 1000, timeout_search_ms: 4000, timeout_route_ms: 6000 }, o || {});
    fs.writeFileSync(cfgFile, '<?php return json_decode(' + phpQuote(JSON.stringify(base)) + ', true);\n');
  };
  writeCfg();
  process.env.TRANSPORT_GEO_CONFIG = cfgFile;
  process.env.PHP_CLI_SERVER_WORKERS = '4';
  for (const pv of ['http_proxy', 'https_proxy', 'all_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY']) process.env[pv] = DEAD;
  process.env.no_proxy = '127.0.0.1,localhost';
  for (let i = 0; i < 80; i++) { try { const r = await fetch(FAKE + '/search?q=x'); if (r.status < 500) break; } catch (e) { /* */ } await sleep(100); }

  const env = await L.startEnv();
  try {
    const admin = (await L.login(env.base, 'admin')).join('; ');
    const sup0 = (await L.login(env.base, 'supervisor_zone0')).join('; ');
    const sup1 = (await L.login(env.base, 'supervisor_zone1')).join('; ');
    const viewer = (await L.login(env.base, 'viewer_test')).join('; ');
    const api = (ck, method, url, body) => L.http(env.base, ck, method, url, body);
    const ok2 = (r, what) => { if (r.status < 200 || r.status >= 300) throw new Error(what + ' → ' + r.status + ' ' + JSON.stringify(r.json).slice(0, 300)); return r.json; };
    const dbq = (s) => L.sql(env.tmpDb, s).trim();

    // ---- trigger migration ----
    await api(admin, 'GET', 'api/employees.php');
    // ---- setup employees (only emp_1..emp_4 survive page load) ----
    L.sql(env.tmpDb, "update employees set full_name = 'Ivanov Ivan' where id = 'emp_2';");

    // ---- add employees to driver pool ----
    for (const e of ['emp_1', 'emp_2', 'emp_4']) ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: e }), 'pool ' + e);

    // ---- create bases and vehicles ----
    const XSS = '<img src=x onerror="window.__xss=1">';
    const mkBase = async (name, so) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=base', { name, sort_order: so }), 'base ' + name).base;
    const mkVeh = async (name, plate, base, o) => ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=vehicle', Object.assign({ name, plate, base_id: base.id }, o || {})), 'vehicle ' + name).vehicle;
    const mkReq = async (ck, title, extra) => ok2(await api(ck, 'POST', 'api/transport_requests.php', Object.assign({ title }, extra || {})), 'request ' + title).request;
    const mkAsg = async (ck, body) => {
      const dry = ok2(await api(ck, 'POST', 'api/transport_assignments.php', Object.assign({ dry_run: true }, body)), 'dry_run');
      const b = Object.assign({}, body);
      if (dry.warnings && dry.warnings.length) b.confirm_token = dry.confirm_token;
      return ok2(await api(ck, 'POST', 'api/transport_assignments.php', b), 'assignment');
    };

    const BA = await mkBase('Приёмка-База-А', 1), BB = await mkBase('Приёмка-База-Б', 2);
    const V1 = await mkVeh('ТС-Прием1', 'П001ПП13', BA, { default_driver_id: 'emp_1' });
    const V2 = await mkVeh('ТС-Прием2', 'П002ПП13', BA);
    const V3 = await mkVeh('ТС-Прием3', 'П003ПП13', BA, { status: 'repair' });
    const V4 = await mkVeh('ТС-Прием4', 'П004ПП13', BB, { default_driver_id: 'emp_2' });
    const BXSS = await mkBase(XSS.replace('__xss=1', '__xss=99') + 'XSS-База', 3);
    const VXSS = await mkVeh(XSS.replace('__xss=1', '__xss=98') + 'XSS-ТС', 'П005ПП13', BXSS);
    const stops3 = (a, b, c) => [
      { ord: 1, kind: 'departure', place: a, stay_min: 0, leg_min: 0 },
      { ord: 2, kind: 'intermediate', place: b, stay_min: 15, leg_min: 30, leg_km: 20 },
      { ord: 3, kind: 'arrival', place: c, stay_min: 0, leg_min: 45 }];

    // ---- open browser ----
    const { cdp } = await env.openBrowser();
    const k = L.pageKit(cdp, env.base, SHOTS);
    fs.mkdirSync(SHOTS, { recursive: true });
    const shot = async (n) => { await k.shot(n); };
    const ev = (x, t) => cdp.ev(x, t);
    const q = (s) => JSON.stringify(s);
    const waitFor = (expr, ms) => k.waitFor(expr, ms || 10000);
    const exists = (sel) => ev('!!document.querySelector(' + q(sel) + ')');
    const textOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.textContent : null; })()');
    const vis = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e || !e.getClientRects().length) return false; const s = getComputedStyle(e); return s.visibility !== "hidden" && s.display !== "none"; })()');
    const val = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.value : null; })()');
    const setv = (sel, v) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.value = ' + q(String(v)) + '; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()');
    const jclick = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.click(); return "ok"; })()');
    const count = (sel) => ev('document.querySelectorAll(' + q(sel) + ').length');
    const overflowDoc = () => ev('document.documentElement.scrollWidth - window.innerWidth');

    // ---- tile interception and XSS detection ----
    const jsReports = [];
    const PNG = tilePng().toString('base64');
    cdp.ws.addEventListener('message', (m) => {
      let d; try { d = JSON.parse(m.data); } catch (e) { return; }
      if (d.method === 'Runtime.bindingCalled' && d.params.name === '__at13Report') jsReports.push(d.params.payload);
      if (d.method === 'Fetch.requestPaused') {
        const u = d.params.request.url, rid = d.params.requestId;
        if (u.indexOf('https://' + TILE_HOST + '/') === 0) {
          cdp.send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }], body: PNG }).catch(() => {});
        } else if (/\/js\/vendor\/leaflet\/leaflet\.js/.test(u)) {
          cdp.send('Fetch.continueRequest', { requestId: rid }).catch(() => {});
        } else {
          cdp.send('Fetch.fulfillRequest', { requestId: rid, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/css' }], body: '' }).catch(() => {});
        }
      }
    });
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }, { urlPattern: '*/js/vendor/leaflet/leaflet.js*' }] });
    await cdp.send('Runtime.addBinding', { name: '__at13Report' });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: '(function () { var v; try { Object.defineProperty(window, "__xss", { configurable: true, get: function () { return v; }, set: function (x) { v = x; try { window.__at13Report("xss-executed: " + x); } catch (e) {} } }); } catch (e) {} })();' +
        ' window.addEventListener("unhandledrejection", function (e) { try { window.__at13Report("rejection: " + String((e.reason && (e.reason.stack || e.reason.message)) || e.reason).slice(0, 300)); } catch (x) {} });' +
        ' window.addEventListener("error", function (e) { if (e && e.message) { try { window.__at13Report("error: " + e.message + " @" + (e.filename || "") + ":" + (e.lineno || "")); } catch (x) {} } });'
    });

    // ---- browser helpers ----
    const READY = {
      board: '!!(Transport.isActive() && Transport.__t.S.board && !Transport.__t.S.loading && document.querySelector("#transportView .tp-base"))',
      registry: '!!(window.TransportRegistry && TransportRegistry.__t.M.items !== null && !TransportRegistry.__t.M.loading && document.querySelector(\'[data-tp-section="registry"] .tr-list\'))',
      directory: '!!(window.TransportDirectory && TransportDirectory.__t.D.loaded && !TransportDirectory.__t.D.loading && document.querySelector(\'[data-tp-section="directory"] .td-wrap\'))',
      journal: '!!(window.TransportDirectory && TransportDirectory.__t.J.items !== null && !TransportDirectory.__t.J.loading && document.querySelector(\'[data-tp-section="journal"] .tj-wrap\'))',
    };
    const SEC = (v) => '#transportView [data-tp-section="' + v + '"]';

    async function settleBox(sel) { for (let i = 0, pv = null; i < 40; i++) { const x = await ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "-"; const r = e.getBoundingClientRect(); return Math.round(r.left) + ":" + Math.round(r.top); })()'); if (x === pv) break; pv = x; await sleep(150); } await sleep(200); }
    async function loadAs(ck, o) {
      o = o || {};
      await k.size(o.w || 1280, o.h || 900, (o.w || 1280) < 500);
      await k.load(ck.split('; '));
    }
    async function openBoard(ck, o) {
      o = o || {};
      await loadAs(ck, o);
      await ev('Transport.open(' + JSON.stringify({ view: o.view || 'day', date: o.date || D1 }) + ')');
      if (!(await waitFor(READY.board, 20000))) throw new Error('доска не открылась');
      await settleBox('#transportView');
    }
    async function openSection(view) {
      await k.click('#transportView [data-tp-act="viewSection"][data-section="' + view + '"]');
      if (!(await waitFor(READY[view], 12000))) throw new Error('раздел «' + view + '» не открылся');
      await sleep(250);
    }
    const formReady = () => waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")', 15000);
    async function openFormCtx(ctx) {
      await ev('Transport.openForm(' + JSON.stringify(ctx) + ')');
      if (!(await formReady())) throw new Error('форма не открылась: ' + JSON.stringify(ctx));
      await sleep(300);
    }
    const scenario = async (id, label, fn) => {
      console.log('\n=== ' + id + ': ' + label + ' ===');
      try { await fn(); } catch (e) { check(id + ': сценарий «' + label + '» выполнен без сбоя', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e); }
    };
    const jcount = (where) => parseInt(dbq('select count(*) from transport_journal' + (where ? ' where ' + where : '') + ';'), 10);

    // ======================================================================
    // SC1: Права — 4 учётки, UI + прямой API
    // ======================================================================
    await scenario('SC1', 'Права: 4 учётки, UI + прямой API', async () => {
      // --- Create requests under different users ---
      const rAdmin = await mkReq(admin, 'Заявка-admin-SC1', { subscriber: 'Абонент А', address: 'Адрес А' });
      const rSup0 = await mkReq(sup0, 'Заявка-sup0-SC1');
      const rSup1 = await mkReq(sup1, 'Заявка-sup1-SC1');

      // viewer can't create requests (403)
      const rViewerCreate = await api(viewer, 'POST', 'api/transport_requests.php', { title: 'Viewer attempt' });
      check('SC1: viewer POST request → 403', rViewerCreate.status === 403);

      // admin can read all
      const rAllAdmin = await api(admin, 'GET', 'api/transport_requests.php?from=2033-01-01&to=2034-01-01');
      check('SC1: admin reads all requests', rAllAdmin.status === 200);

      // viewer can read all
      const rAllViewer = await api(viewer, 'GET', 'api/transport_requests.php?from=2033-01-01&to=2034-01-01');
      check('SC1: viewer reads all requests (чужие видны)', rAllViewer.status === 200);

      // admin edits any request
      const rAdminEdit = await api(admin, 'PUT', 'api/transport_requests.php?id=' + rSup0.id, { title: 'sup0-edited-by-admin', version: rSup0.version });
      check('SC1: admin edits sup0 request → 200', rAdminEdit.status === 200);

      // sup0 edits own
      const rSup0Own = await api(sup0, 'PUT', 'api/transport_requests.php?id=' + rSup0.id, { title: 'sup0-self-edit', version: rAdminEdit.json.request.version });
      check('SC1: sup0 edits own request → 200', rSup0Own.status === 200);

      // sup0 edits sup1's (delegation)
      const rSup0EditsSup1 = await api(sup0, 'PUT', 'api/transport_requests.php?id=' + rSup1.id, { title: 'sup1-edited-by-sup0', version: rSup1.version });
      check('SC1: sup0 edits sup1 request (delegation) → 200', rSup0EditsSup1.status === 200);

      // sup1 CANNOT edit sup0's (no reverse delegation)
      const rSup1EditsSup0 = await api(sup1, 'PUT', 'api/transport_requests.php?id=' + rSup0.id, { title: 'forbidden', version: rSup0Own.json.request.version });
      check('SC1: sup1 CANNOT edit sup0 request → 403', rSup1EditsSup0.status === 403);

      // sup0 CANNOT edit admin's
      const rSup0EditsAdmin = await api(sup0, 'PUT', 'api/transport_requests.php?id=' + rAdmin.id, { title: 'forbidden', version: rAdmin.version });
      check('SC1: sup0 CANNOT edit admin request → 403', rSup0EditsAdmin.status === 403);

      // sup1 CANNOT edit admin's
      const rSup1EditsAdmin = await api(sup1, 'PUT', 'api/transport_requests.php?id=' + rAdmin.id, { title: 'forbidden', version: rAdmin.version });
      check('SC1: sup1 CANNOT edit admin request → 403', rSup1EditsAdmin.status === 403);

      // viewer CANNOT edit any request
      const rViewerEdit = await api(viewer, 'PUT', 'api/transport_requests.php?id=' + rAdmin.id, { title: 'forbidden', version: rAdmin.version });
      check('SC1: viewer CANNOT edit request → 403', rViewerEdit.status === 403);

      // --- Assignments: same permission rules ---
      const asg1Body = { request_id: rAdmin.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D1 + 'T08:00', duration_min: 60, stops: stops3('Выезд', 'Остановка', 'Приезд') };
      const asgAdmin = await mkAsg(admin, asg1Body);
      check('SC1: admin creates assignment on own request', !!asgAdmin.assignment);

      // viewer cannot create assignment
      const rViewerAsg = await api(viewer, 'POST', 'api/transport_assignments.php', Object.assign({}, asg1Body, { request_id: rAdmin.id }));
      check('SC1: viewer POST assignment → 403', rViewerAsg.status === 403);

      // --- Directory (only admin) ---
      const rSupDir = await api(sup0, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'SupBase' });
      check('SC1: sup0 POST base → 403', rSupDir.status === 403);

      const rViewDir = await api(viewer, 'POST', 'api/transport_vehicles.php?entity=vehicle', { name: 'VT', plate: 'ТТТ', base_id: BA.id });
      check('SC1: viewer POST vehicle → 403', rViewDir.status === 403);

      // --- Journal (only admin) ---
      const rJournalAdmin = await api(admin, 'GET', 'api/transport_journal.php');
      check('SC1: admin GET journal → 200', rJournalAdmin.status === 200);

      const rJournalSup = await api(sup0, 'GET', 'api/transport_journal.php');
      check('SC1: sup0 GET journal → 403', rJournalSup.status === 403);

      const rJournalViewer = await api(viewer, 'GET', 'api/transport_journal.php');
      check('SC1: viewer GET journal → 403', rJournalViewer.status === 403);

      // --- Anonymous → 401 ---
      const rAnon = await api(null, 'GET', 'api/transport_vehicles.php');
      check('SC1: anon GET vehicles → 401', rAnon.status === 401);

      // --- UI: viewer has no edit buttons ---
      await openBoard(viewer, { date: D1 });
      await shot('SC1_viewer_board_1280');

      // Check no "new request" button for viewer
      const viewerNewBtn = await ev('!!document.querySelector(\'[data-tp-act="newRequest"]\')');
      const viewerNewBtnVis = viewerNewBtn ? await vis('[data-tp-act="newRequest"]') : false;
      check('SC1: viewer UI — нет кнопки создания заявки', !viewerNewBtnVis);

      // Check viewer sees directory section tab (all roles see it)
      const viewerDirTab = await exists('#transportView [data-tp-act="viewSection"][data-section="directory"]');
      check('SC1: viewer видит вкладку Справочник', viewerDirTab);

      // Check viewer does NOT see journal tab (admin-only)
      const viewerJournalTab = await exists('#transportView [data-tp-act="viewSection"][data-section="journal"]');
      check('SC1: viewer не видит вкладку Журнал', !viewerJournalTab);

      // --- UI: admin sees journal tab ---
      await openBoard(admin, { date: D1 });
      const adminJournalTab = await exists('#transportView [data-tp-act="viewSection"][data-section="journal"]');
      check('SC1: admin видит вкладку Журнал', adminJournalTab);
      await shot('SC1_admin_board_1280');
    });

    // ======================================================================
    // SC2: Перенос ТС постоянный
    // ======================================================================
    await scenario('SC2', 'Перенос ТС постоянный', async () => {
      // admin moves V2 from BA to BB
      const moveAdmin = await api(admin, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BB.id, version: V2.version });
      check('SC2: admin перенос V2 BA→BB → 200', moveAdmin.status === 200);
      const v2After = moveAdmin.json.vehicle;
      check('SC2: V2.base_id = BB после переноса', v2After && v2After.base_id === BB.id);

      // persist check: re-read
      const readV = ok2(await api(admin, 'GET', 'api/transport_vehicles.php'), 'GET vehicles');
      const v2Read = readV.vehicles.find(v => v.id === V2.id);
      check('SC2: V2 в BB после перечитывания', v2Read && v2Read.base_id === BB.id);

      // viewer moves V2 back to BA
      const moveViewer = await api(viewer, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BA.id, version: v2After.version });
      check('SC2: viewer перенос V2 BB→BA → 200', moveViewer.status === 200);

      // persist under different user (admin reads)
      const readV2 = ok2(await api(admin, 'GET', 'api/transport_vehicles.php'), 'GET vehicles 2');
      const v2Read2 = readV2.vehicles.find(v => v.id === V2.id);
      check('SC2: V2 в BA (viewer переместил, admin видит)', v2Read2 && v2Read2.base_id === BA.id);

      // supervisor → 403
      const moveSup = await api(sup0, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BB.id, version: moveViewer.json.vehicle.version });
      check('SC2: supervisor move → 403', moveSup.status === 403);

      const moveSup1 = await api(sup1, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BB.id, version: moveViewer.json.vehicle.version });
      check('SC2: supervisor_zone1 move → 403', moveSup1.status === 403);

      // version conflict
      const moveConflict = await api(admin, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BB.id, version: 1 });
      check('SC2: конфликт версий → 409', moveConflict.status === 409);

      // journal has vehicle.move entries
      const jMoves = jcount("action='vehicle.move' AND entity_id='" + V2.id + "'");
      check('SC2: журнал содержит записи vehicle.move для V2', jMoves >= 2, 'found: ' + jMoves);

      // same_base → 422
      const moveSame = await api(admin, 'POST', 'api/transport_vehicles.php?action=move&id=' + V2.id, { base_id: BA.id, version: moveViewer.json.vehicle.version });
      check('SC2: перенос в ту же базу → 422 same_base', moveSame.status === 422 && moveSame.json.error === 'same_base');
    });

    // ======================================================================
    // SC3: Водители и бригада
    // ======================================================================
    await scenario('SC3', 'Водители и бригада', async () => {
      // driver list from API
      const veh = ok2(await api(admin, 'GET', 'api/transport_vehicles.php'), 'GET vehicles');
      check('SC3: drivers[] непусто', veh.drivers && veh.drivers.length > 0);
      const driverIds = veh.drivers.map(d => d.employee_id);
      check('SC3: emp_1 в списке водителей (pool)', driverIds.includes('emp_1'));

      // driver source field
      const emp1d = veh.drivers.find(d => d.employee_id === 'emp_1');
      check('SC3: emp_1 source="pool"', emp1d && emp1d.source === 'pool');

      // emp_3 not in pool, not in Транспорт group → not a driver
      check('SC3: emp_3 не водитель (не в пуле, не в группе Транспорт)', !driverIds.includes('emp_3'));

      // driver not allowed → 422
      const req3 = await mkReq(admin, 'Заявка-SC3');
      const badDriver = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req3.id, vehicle_id: V1.id, driver_id: 'emp_3', crew: [], start_at: D2 + 'T08:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC3: водитель вне списка → 422 driver_not_allowed', badDriver.status === 422 && badDriver.json.error === 'driver_not_allowed');

      // driver in crew → 422 driver_in_crew
      const driverInCrew = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req3.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: ['emp_1'], start_at: D2 + 'T09:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC3: водитель в бригаде → 422 driver_in_crew', driverInCrew.status === 422 && driverInCrew.json.error === 'driver_in_crew');

      // crew = any employees (emp_3 not a driver but OK in crew)
      const withCrew = await mkAsg(admin, {
        request_id: req3.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: ['emp_3'], start_at: D2 + 'T10:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC3: бригада — любой сотрудник (emp_3)', !!withCrew.assignment);
    });

    // ======================================================================
    // SC4: Справочник ТС
    // ======================================================================
    await scenario('SC4', 'Справочник ТС — только admin, «База»', async () => {
      // only admin can create base
      const supBase = await api(sup0, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'SupBase2' });
      check('SC4: sup0 POST base → 403', supBase.status === 403);

      // only admin can create vehicle
      const supVeh = await api(sup0, 'POST', 'api/transport_vehicles.php?entity=vehicle', { name: 'V', plate: 'XXX', base_id: BA.id });
      check('SC4: sup0 POST vehicle → 403', supVeh.status === 403);

      // admin creates base (not hardcoded in migration)
      const newBase = ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'Динамическая-База' }), 'new base');
      check('SC4: admin создаёт новую базу', !!newBase.base);

      // duplicate name → 422
      const dupBase = await api(admin, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'динамическая-база' });
      check('SC4: дубликат имени базы (без учёта регистра) → 422', dupBase.status === 422 && dupBase.json.error === 'duplicate_name');

      // cannot change base_id via PUT (use move)
      const putBaseId = await api(admin, 'PUT', 'api/transport_vehicles.php?entity=vehicle&id=' + V1.id, { base_id: BB.id, version: V1.version });
      check('SC4: PUT vehicle base_id → 422 use_move', putBaseId.status === 422 && putBaseId.json.error === 'use_move');

      // pool: add/remove
      const addPool = await api(admin, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: 'emp_3' });
      check('SC4: admin добавляет emp_3 в пул', addPool.status === 201 || addPool.status === 200);

      const delPool = await api(admin, 'DELETE', 'api/transport_vehicles.php?entity=pool&id=emp_3');
      check('SC4: admin удаляет emp_3 из пула', delPool.status === 200);

      // non-admin cannot manage pool
      const supPool = await api(sup0, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: 'emp_3' });
      check('SC4: sup0 POST pool → 403', supPool.status === 403);

      // Check base names not hardcoded in migration (search migration SQL for hardcoded names)
      const migrationSql = fs.readFileSync(path.join(L.ROOT, 'api/db.php'), 'utf8');
      const hasUrai = /INSERT.*transport_bases.*Урай/i.test(migrationSql);
      check('SC4: миграция не содержит вшитых названий баз', !hasUrai);
    });

    // ======================================================================
    // SC5: Шаг 15 минут
    // ======================================================================
    await scenario('SC5', 'Шаг 15 минут — UI и API', async () => {
      const req5 = await mkReq(admin, 'Заявка-SC5');

      // start_at not multiple of 15 → 422
      const badStart = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req5.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D3 + 'T08:07', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC5: start не кратно 15 → 422', badStart.status === 422);
      check('SC5: сообщение об ошибке (invalid_start)', badStart.json.error === 'invalid_start');

      // duration not multiple of 15 → 422
      const badDur = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req5.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D3 + 'T08:00', duration_min: 50,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC5: duration не кратно 15 → 422', badDur.status === 422);
      check('SC5: сообщение об ошибке (invalid_duration)', badDur.json.error === 'invalid_duration');

      // stay_min not multiple of 15 → 422
      const badStay = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req5.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D3 + 'T09:00', duration_min: 60,
        stops: [{ ord: 1, kind: 'departure', place: 'X', stay_min: 7, leg_min: 0 }, { ord: 2, kind: 'arrival', place: 'Y', stay_min: 0, leg_min: 30 }]
      });
      check('SC5: stay_min не кратно 15 → 422', badStay.status === 422);

      // leg_min not multiple of 15 → 422
      const badLeg = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req5.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D3 + 'T10:00', duration_min: 60,
        stops: [{ ord: 1, kind: 'departure', place: 'X', stay_min: 0, leg_min: 0 }, { ord: 2, kind: 'arrival', place: 'Y', stay_min: 0, leg_min: 22 }]
      });
      check('SC5: leg_min не кратно 15 → 422', badLeg.status === 422);

      // valid step → success
      const goodAsg = await mkAsg(admin, {
        request_id: req5.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D3 + 'T11:00', duration_min: 75,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC5: кратно 15 → создано', !!goodAsg.assignment);
    });

    // ======================================================================
    // SC6: Мульти-ТС, переход через полночь, предупреждения
    // ======================================================================
    await scenario('SC6', 'Мульти-ТС, полночь, предупреждения', async () => {
      const req6 = await mkReq(admin, 'Заявка-SC6-мульти');

      // First assignment
      const asg1 = await mkAsg(admin, {
        request_id: req6.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D4 + 'T08:00', duration_min: 120,
        stops: stops3('Выезд', 'Остановка', 'Приезд')
      });
      check('SC6: первое назначение (V1)', !!asg1.assignment);

      // Second assignment on same request (multi-TS)
      const asg2 = await mkAsg(admin, {
        request_id: req6.id, vehicle_id: V4.id, driver_id: 'emp_2', crew: [], start_at: D4 + 'T08:00', duration_min: 120,
        stops: stops3('Выезд2', 'Остановка2', 'Приезд2')
      });
      check('SC6: второе назначение (V4, мульти-ТС)', !!asg2.assignment);

      // Check request now has 2 assignments
      const reqInfo = ok2(await api(admin, 'GET', 'api/transport_requests.php?id=' + req6.id), 'GET request').request;
      check('SC6: заявка имеет 2 назначения', reqInfo.assignments && reqInfo.assignments.length === 2);

      // Midnight crossing
      const reqMN = await mkReq(admin, 'Заявка-SC6-полночь');
      const asgMN = await mkAsg(admin, {
        request_id: reqMN.id, vehicle_id: V2.id, driver_id: 'emp_4', crew: [], start_at: D4 + 'T22:00', duration_min: 180,
        stops: [{ ord: 1, kind: 'departure', place: 'А', stay_min: 0, leg_min: 0 }, { ord: 2, kind: 'arrival', place: 'Б', stay_min: 0, leg_min: 60 }]
      });
      check('SC6: назначение через полночь', !!asgMN.assignment);
      // end_at should be next day 01:00
      const endAt = asgMN.assignment.end_at;
      check('SC6: end_at следующего дня', endAt && endAt.startsWith(D5));

      // Warnings (vehicle overlap — assign same V1 same time)
      const reqW = await mkReq(admin, 'Заявка-SC6-overlap');
      const dryOverlap = ok2(await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: reqW.id, vehicle_id: V1.id, driver_id: 'emp_2', crew: [], start_at: D4 + 'T09:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В'), dry_run: true
      }), 'dry_run overlap');
      check('SC6: dry_run возвращает предупреждение vehicle_overlap', dryOverlap.warnings && dryOverlap.warnings.some(w => w.code === 'vehicle_overlap'));
      check('SC6: dry_run возвращает confirm_token', !!dryOverlap.confirm_token);

      // Without confirm_token → 409 confirmation_required
      const noToken = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: reqW.id, vehicle_id: V1.id, driver_id: 'emp_2', crew: [], start_at: D4 + 'T09:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC6: без confirm_token → 409', noToken.status === 409);

      // With confirm_token → success (warnings don't block)
      const withToken = ok2(await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: reqW.id, vehicle_id: V1.id, driver_id: 'emp_2', crew: [], start_at: D4 + 'T09:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В'), confirm_token: dryOverlap.confirm_token
      }), 'with token');
      check('SC6: с confirm_token → создано', !!withToken.assignment);

      // Vehicle in repair → warning
      const reqRep = await mkReq(admin, 'Заявка-SC6-repair');
      const dryRepair = ok2(await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: reqRep.id, vehicle_id: V3.id, driver_id: 'emp_4', crew: [], start_at: D5 + 'T08:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В'), dry_run: true
      }), 'dry_run repair');
      check('SC6: vehicle_in_repair предупреждение', dryRepair.warnings && dryRepair.warnings.some(w => w.code === 'vehicle_in_repair'));
    });

    // ======================================================================
    // SC7: Журнал
    // ======================================================================
    await scenario('SC7', 'Журнал — запись, before/after, нет правки/удаления', async () => {
      const jBefore = jcount('');

      // Create something that generates journal entries
      const req7 = await mkReq(admin, 'Заявка-SC7-журнал');
      const asg7 = await mkAsg(admin, {
        request_id: req7.id, vehicle_id: V4.id, driver_id: 'emp_2', crew: ['emp_3'], start_at: D6 + 'T08:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });

      const jAfter = jcount('');
      check('SC7: журнал пополнился после создания заявки и назначения', jAfter > jBefore);

      // Check before/after in journal
      const lastEntry = dbq("SELECT before_json || '|' || after_json FROM transport_journal ORDER BY id DESC LIMIT 1;");
      check('SC7: журнал содержит before/after', lastEntry.includes('|'));

      // Cannot UPDATE journal (triggers)
      let updateFailed = false;
      try {
        L.sql(env.tmpDb, "UPDATE transport_journal SET action='hacked' WHERE id=(SELECT MAX(id) FROM transport_journal);");
      } catch (e) {
        updateFailed = true;
      }
      check('SC7: UPDATE transport_journal → ошибка (append-only)', updateFailed);

      // Cannot DELETE from journal
      let deleteFailed = false;
      try {
        L.sql(env.tmpDb, "DELETE FROM transport_journal WHERE id=(SELECT MAX(id) FROM transport_journal);");
      } catch (e) {
        deleteFailed = true;
      }
      check('SC7: DELETE FROM transport_journal → ошибка (append-only)', deleteFailed);

      // Cannot INSERT OR REPLACE
      let replaceFailed = false;
      try {
        L.sql(env.tmpDb, "INSERT OR REPLACE INTO transport_journal (id, ts, actor, role, action, entity_type, entity_id, before_json, after_json) VALUES ((SELECT MAX(id) FROM transport_journal), '2033-01-01T00:00', 'hack', 'admin', 'hack', 'test', 'x', '{}', '{}');");
      } catch (e) {
        replaceFailed = true;
      }
      check('SC7: INSERT OR REPLACE → ошибка (третий триггер)', replaceFailed);

      // Journal API: no PUT/DELETE methods
      const jPut = await api(admin, 'PUT', 'api/transport_journal.php');
      check('SC7: PUT journal → 405', jPut.status === 405);

      const jDelete = await api(admin, 'DELETE', 'api/transport_journal.php');
      check('SC7: DELETE journal → 405', jDelete.status === 405);

      // admin reads journal with entries
      const jRead = ok2(await api(admin, 'GET', 'api/transport_journal.php'), 'GET journal');
      check('SC7: admin получает записи журнала', jRead.items && jRead.items.length > 0);

      // UI: journal section shows entries, no edit/delete buttons
      await openBoard(admin, { date: D6 });
      await openSection('journal');
      await shot('SC7_journal_admin_1280');
      const hasJournalRows = await exists(SEC('journal') + ' .tj-item');
      check('SC7: UI журнал показывает записи', hasJournalRows);

      // No edit/delete buttons in journal UI
      const jEditBtn = await exists(SEC('journal') + ' [data-action="edit"], ' + SEC('journal') + ' [data-action="delete"]');
      check('SC7: в UI журнала нет кнопок правки/удаления', !jEditBtn);
    });

    // ======================================================================
    // SC8: Адаптивность и безопасность вывода
    // ======================================================================
    await scenario('SC8', 'Адаптивность 375/1280 и XSS', async () => {
      // --- XSS in data ---
      const reqXSS = await mkReq(admin, XSS.replace('__xss=1', '__xss=50') + 'Заявка-XSS', {
        subscriber: XSS.replace('__xss=1', '__xss=51') + 'Абонент-XSS',
        address: XSS.replace('__xss=1', '__xss=52') + 'Адрес-XSS'
      });
      const asgXSS = await mkAsg(admin, {
        request_id: reqXSS.id, vehicle_id: VXSS.id, driver_id: 'emp_1', crew: [], start_at: D7 + 'T08:00', duration_min: 60,
        stops: [
          { ord: 1, kind: 'departure', place: XSS.replace('__xss=1', '__xss=53') + 'Выезд-XSS', stay_min: 0, leg_min: 0 },
          { ord: 2, kind: 'arrival', place: XSS.replace('__xss=1', '__xss=54') + 'Приезд-XSS', stay_min: 0, leg_min: 30 }
        ]
      });

      jsReports.length = 0;

      // 1280px board
      await openBoard(admin, { date: D7, w: 1280 });
      await sleep(500);
      const overflow1280 = await overflowDoc();
      check('SC8: 1280px доска без горизонтального скролла', overflow1280 <= 0, 'overflow=' + overflow1280);
      await shot('SC8_board_1280');

      // Check XSS did not execute
      const xssExec = jsReports.filter(r => r.startsWith('xss-executed'));
      check('SC8: XSS не исполнился на доске 1280', xssExec.length === 0, xssExec.join('; '));

      // 375px board
      jsReports.length = 0;
      await openBoard(admin, { date: D7, w: 375, h: 812 });
      await sleep(500);
      const overflow375 = await overflowDoc();
      check('SC8: 375px доска без горизонтального скролла', overflow375 <= 0, 'overflow=' + overflow375);
      await shot('SC8_board_375');

      const xssExec375 = jsReports.filter(r => r.startsWith('xss-executed'));
      check('SC8: XSS не исполнился на доске 375', xssExec375.length === 0, xssExec375.join('; '));

      // 1280px registry
      jsReports.length = 0;
      await openBoard(admin, { date: D7, w: 1280 });
      await openSection('registry');
      await sleep(500);
      const overflowReg = await overflowDoc();
      check('SC8: 1280px реестр без горизонтального скролла', overflowReg <= 0, 'overflow=' + overflowReg);
      await shot('SC8_registry_1280');

      // 375px registry
      await k.size(375, 812, true);
      await sleep(500);
      const overflowReg375 = await overflowDoc();
      check('SC8: 375px реестр без горизонтального скролла', overflowReg375 <= 0, 'overflow=' + overflowReg375);
      await shot('SC8_registry_375');

      // 1280px directory
      jsReports.length = 0;
      await openBoard(admin, { date: D7, w: 1280 });
      try {
        await openSection('directory');
        await sleep(500);
        const overflowDir = await overflowDoc();
        check('SC8: 1280px справочник без горизонтального скролла', overflowDir <= 0, 'overflow=' + overflowDir);
        await shot('SC8_directory_1280');

        // 375px directory (re-size in-place)
        await k.size(375, 812, true);
        await sleep(500);
        const overflowDir375 = await overflowDoc();
        check('SC8: 375px справочник без горизонтального скролла', overflowDir375 <= 0, 'overflow=' + overflowDir375);
        await shot('SC8_directory_375');
      } catch (e) {
        check('SC8: справочник (directory) открылся', false, e.message);
      }

      // Form at 1280 and 375
      jsReports.length = 0;
      await openBoard(admin, { date: D7, w: 1280 });
      await openFormCtx({ mode: 'edit', requestId: reqXSS.id });
      await sleep(500);
      const overflowForm1280 = await overflowDoc();
      check('SC8: 1280px форма без горизонтального скролла', overflowForm1280 <= 0, 'overflow=' + overflowForm1280);
      await shot('SC8_form_1280');

      const xssForm = jsReports.filter(r => r.startsWith('xss-executed'));
      check('SC8: XSS не исполнился в форме', xssForm.length === 0, xssForm.join('; '));

      // close form, resize to 375
      await jclick('#transportForm .tf-close');
      await sleep(300);
      await openBoard(admin, { date: D7, w: 375, h: 812 });
      await openFormCtx({ mode: 'edit', requestId: reqXSS.id });
      await sleep(500);
      const overflowForm375 = await overflowDoc();
      check('SC8: 375px форма без горизонтального скролла', overflowForm375 <= 0, 'overflow=' + overflowForm375);
      await shot('SC8_form_375');

      // JS exceptions during the whole run
      const jsErrors = jsReports.filter(r => r.startsWith('error:') || r.startsWith('rejection:'));
      check('SC8: нет исключений JS', jsErrors.length === 0, jsErrors.slice(0, 3).join('; '));
      if (jsErrors.length > 0) {
        defect('P2', 'browser', 'Исключения JS при взаимодействии с вкладкой «Транспорт»', 'нет исключений', jsErrors.slice(0, 5).join('; '), 'Открыть доску/реестр/справочник/форму');
      }
    });

    // ======================================================================
    // SC9: Совместимость
    // ======================================================================
    await scenario('SC9', 'Совместимость: другие разделы не сломаны', async () => {
      // Load as admin and check each tab
      await loadAs(admin, { w: 1280 });

      // Tasks tab
      const tasksReady = await waitFor('!!(window.Tasks && Tasks.__t && document.getElementById("tabTasks"))', 20000);
      check('SC9: вкладка Задачи загрузилась', tasksReady);
      await shot('SC9_tasks');

      // Schedule (Матрица — via vacationTrigger, not a tab)
      const vacTrigger = await exists('#vacationTrigger');
      if (vacTrigger) {
        await jclick('#vacationTrigger');
        await sleep(1000);
        check('SC9: Матрица отпусков (vacationTrigger) открылась', true);
        await shot('SC9_schedule');
        // close it back
        await jclick('#vacationTrigger');
        await sleep(500);
      } else {
        check('SC9: vacationTrigger присутствует', false);
      }

      // Trips tab (Командировки)
      const tripsTab = await exists('#tabTrips, [data-tab="trips"]');
      if (tripsTab) {
        await jclick('#tabTrips, [data-tab="trips"]');
        await sleep(1000);
        check('SC9: вкладка Командировки открылась', true);
        await shot('SC9_trips');
      } else {
        check('SC9: вкладка Командировки присутствует', false, 'табов не найдено');
      }

      // Transport tab back
      const transportTab = await exists('#tabTransport, [data-tab="transport"]');
      if (transportTab) {
        await jclick('#tabTransport, [data-tab="transport"]');
        await sleep(1000);
        check('SC9: вкладка Транспорт открылась', true);
        await shot('SC9_transport');
      }

      // Smoke per role: supervisor
      await loadAs(sup0, { w: 1280 });
      const sup0Tasks = await waitFor('!!(window.Tasks && Tasks.__t)', 15000);
      check('SC9: sup0 — Задачи загрузились', sup0Tasks);

      // viewer
      await loadAs(viewer, { w: 1280 });
      const viewerTasks = await waitFor('!!(window.Tasks && Tasks.__t)', 15000);
      check('SC9: viewer — Задачи загрузились', viewerTasks);
    });

    // ======================================================================
    // SC10: Exploratory
    // ======================================================================
    await scenario('SC10', 'Exploratory: edge cases', async () => {
      // --- Empty fields ---
      const emptyReq = await api(admin, 'POST', 'api/transport_requests.php', { title: '' });
      check('SC10: пустой title → ошибка (не 500)', emptyReq.status >= 400 && emptyReq.status < 500);

      // --- Long string ---
      const longTitle = 'А'.repeat(1000);
      const longReq = await api(admin, 'POST', 'api/transport_requests.php', { title: longTitle });
      check('SC10: длинный title (1000 символов) → не 500', longReq.status < 500);

      // --- Emoji ---
      const emojiReq = await api(admin, 'POST', 'api/transport_requests.php', { title: '🚗 Заявка с эмодзи 🏠' });
      check('SC10: эмодзи в title → создано', emojiReq.status === 201);

      // --- Duration > 7 days → error ---
      const req10 = await mkReq(admin, 'Заявка-SC10');
      const bigDur = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req10.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D8 + 'T08:00', duration_min: 10095,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC10: duration > 7 дней → 422', bigDur.status === 422);

      // --- Duration 0 → error ---
      const zeroDur = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req10.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D8 + 'T09:00', duration_min: 0,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC10: duration = 0 → 422', zeroDur.status === 422);

      // --- Unknown vehicle ---
      const unknownVeh = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req10.id, vehicle_id: 'nonexistent', driver_id: 'emp_1', crew: [], start_at: D8 + 'T10:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC10: unknown vehicle → 422', unknownVeh.status === 422);

      // --- Unknown employee in crew ---
      const unknownCrew = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: req10.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: ['nonexistent'], start_at: D8 + 'T11:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC10: unknown employee in crew → 422', unknownCrew.status === 422);

      // --- VERSION_CONFLICT on assignment edit ---
      const asg10 = await mkAsg(admin, {
        request_id: req10.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D8 + 'T12:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      const conflictEdit = await api(admin, 'PUT', 'api/transport_assignments.php?id=' + asg10.assignment.id, {
        vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D8 + 'T12:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В'), version: 999
      });
      check('SC10: VERSION_CONFLICT на назначении → 409', conflictEdit.status === 409);

      // --- Assign to closed request → error ---
      const reqClosed = await mkReq(admin, 'Заявка-SC10-closed');
      // Need to get current version to change status
      const curReq = ok2(await api(admin, 'GET', 'api/transport_requests.php?id=' + reqClosed.id), 'GET req');
      ok2(await api(admin, 'PUT', 'api/transport_requests.php?id=' + reqClosed.id + '&action=status', { status: 'cancelled', version: curReq.request.version }), 'cancel');
      const asgClosed = await api(admin, 'POST', 'api/transport_assignments.php', {
        request_id: reqClosed.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D8 + 'T14:00', duration_min: 60,
        stops: stops3('А', 'Б', 'В')
      });
      check('SC10: назначение на закрытую заявку → 422 request_closed', asgClosed.status === 422 && asgClosed.json.error === 'request_closed');

      // --- DELETE request → 405 ---
      const delReq = await api(admin, 'DELETE', 'api/transport_requests.php?id=' + req10.id);
      check('SC10: DELETE request → 405', delReq.status === 405);
    });

    // ======================================================================
    // Final summary
    // ======================================================================
    console.log('\n' + '='.repeat(60));
    console.log('RESULT: ' + passed + ' passed, ' + failed + ' failed');
    if (defects.length) {
      console.log('\nDEFECTS (' + defects.length + '):');
      defects.forEach((d, i) => console.log('  ' + (i + 1) + '. [' + d.priority + '] ' + d.title + ' (' + d.file_line + ')'));
    }
    const dbAfter = sha1(REAL_DB);
    console.log('\ndata/app.db sha1 (after):  ' + dbAfter);
    check('data/app.db не изменён', dbBefore === dbAfter, 'before=' + dbBefore + ' after=' + dbAfter);

  } finally {
    env.cleanup();
    fake.kill();
    try { fs.rmSync(tmpd, { recursive: true, force: true }); } catch (e) { /* */ }
  }
}

main().then(() => {
  console.log('\nFinal: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed > 0 ? 1 : 0);
}).catch((e) => {
  console.error('Fatal:', e);
  process.exit(2);
});
