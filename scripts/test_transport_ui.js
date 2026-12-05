#!/usr/bin/env node
// V10-T12 (Транспорт: сквозной UI-сьют): сьют `transportui`.
//
// Что это. Сьюты T8–T11 проверяют каждый модуль отдельно (в T9 окно карты — заглушка, в T11 форма — подмена). Здесь — СКВОЗНЫЕ
// сценарии пользователя на СОБРАННОМ продукте: вкладка «Транспорт» → форма (js/transport_form.js) → НАСТОЯЩЕЕ окно карты
// (js/transport_map.js + Leaflet) → доска (День/Неделя) → реестр → справочник → журнал — под четырьмя учётками
// (admin, supervisor_zone0, supervisor_zone1, viewer_test). Каждая проверка — через границу модулей: действие в одном месте, результат
// в другом (форма → БД → доска → реестр → журнал; справочник → форма; перенос ТС → другой пользователь → журнал; …).
// Внутренние проверки модулей (T8–T11) здесь не дублируются.
//
// Окружение: реальный headless Chromium по CDP + `php -S` на КОПИИ data/app.db (SC_APP_DB; data/app.db не меняется — sha1 до/после).
// Внешних обращений нет: геопрокси api/transport_geo.php смотрит на ПОДДЕЛЬНЫЙ внешний сервис scripts/transport_geo_fake_upstream.php
// (TRANSPORT_GEO_CONFIG), серверу выставлены http(s)_proxy на закрытый порт; тайлы tile.openstreetmap.org подменяются заглушкой (CDP Fetch);
// ВСЕ запросы страницы пишутся (Network.requestWillBeSent), все запросы к поддельному сервису — в его журнал.
// Пароли в браузер не вводятся: cookie берётся запросом к api/login.php (dev-учётки). Данные — синтетика.
//
// Сценарии (метки в выводе: S1…S10):
//   S1  заявка → назначение (admin): вкладка, форма, ТС → водитель из ТС и замена, водитель ≠ бригада, шаг 15 мин → доска / реестр / журнал
//   S2  «На карте» из формы: у каждой точки маршрута, поиск (Enter), пин, округление вверх до 15 мин, «Подставить», «Применить», Esc;
//       прогноз длительности не меняется; наружу не уходят заголовок / абонент / адрес заявки
//   S3  карта недоступна: upstream 500 / таймаут / нет Leaflet — «Нет связи с картой», форма и сохранение вручную работают
//   S4  предупреждения: пересечение ТС / водителя / бригады, отсутствие, ремонт — не блокируют, сохранение после подтверждения, смена набора
//   S5  права четырёх ролей в связке вкладок (интерфейс И прямой вызов API)
//   S6  перенос ТС: admin (перетаскивание) и viewer (меню), постоянство, другой пользователь, версия, журнал, конфликт двух сессий
//   S7  мульти-ТС и назначение через полночь
//   S8  реестр и справочник: закрытые заявки, поиск, клик → форма / карточка; новая база, ТС, совместитель → сразу в форме; журнал и CSV — admin
//   S9  журнал неизменяем (UI, API, БД), очистка audit_log его не затрагивает
//   S10 адаптивность 375/1280, экранирование, исключения JS и отказы промисов, внешние запросы, data/app.db
// Итоговая строка: «RESULT: N passed, M failed».
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto'), zlib = require('zlib'), cp = require('child_process');
const L = require('./v6_accept_lib.js');
const sleep = L.sleep;

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS  ' + name); }
  else { failed++; console.log('  FAIL  ' + name + (extra !== undefined ? ' — ' + String(extra).slice(0, 400) : '')); }
}
const sha1 = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');
const REAL_DB = path.join(L.ROOT, 'data/app.db');
const SHOTS = process.env.TRANSPORTUI_SHOTS || '';
const ONLY = (process.env.TRANSPORTUI_ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);   // для отладки: TRANSPORTUI_ONLY=S1,S2
const TILE_HOST = 'tile.openstreetmap.org';
const OFFLINE = 'Нет связи с картой — введите значения вручную';

// ---------------------------------------------------------------------------------------------- вспомогательное
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xffffffff) >>> 0;
}
function tilePng() {   // 256×256, однотонный (заглушка тайла)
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

// даты сценариев (локальное +05, YYYY-MM-DD): у каждого сценария свой день — чтобы пересечения возникали только там, где нужны
const D1 = '2032-03-12', D2 = '2032-03-13', D3 = '2032-03-14', D4 = '2032-03-15', D4A = '2032-03-16', D5 = '2032-03-17', D7 = '2032-03-18', D7N = '2032-03-19', D8 = '2032-03-20', D6 = '2032-03-22';

async function main() {
  if (!fs.existsSync(process.env.CHROME_BIN || path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell'))) {
    check('Chromium найден (CHROME_BIN / ~/.cache/ms-playwright)', false, 'нет браузера — сьют не может выполняться');
    return;
  }
  const dbBefore = sha1(REAL_DB);
  const tmpd = fs.mkdtempSync(path.join(os.tmpdir(), 'tui_'));
  const cfgFile = path.join(tmpd, 'geo.config.php'), fakeLog = path.join(tmpd, 'fake.jsonl');
  const fakePort = await L.freePort(), FAKE = 'http://127.0.0.1:' + fakePort, DEAD = 'http://127.0.0.1:9';
  const fakeEnv = Object.assign({}, process.env, { FAKE_LOG: fakeLog, PHP_CLI_SERVER_WORKERS: '4' });
  const fake = cp.spawn('php', ['-S', '127.0.0.1:' + fakePort, 'scripts/transport_geo_fake_upstream.php'], { env: fakeEnv, cwd: L.ROOT, stdio: 'ignore' });
  const writeCfg = (o) => {
    const base = Object.assign({ contact_email: 'tui-test@example.org', nominatim_url: FAKE, photon_url: DEAD, osrm_url: FAKE, ors_url: DEAD, valhalla_url: DEAD,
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
    const resetGeo = (cfg) => { writeCfg(cfg); L.sql(env.tmpDb, 'delete from geo_cache;'); };

    const { cdp } = await env.openBrowser();
    const k = L.pageKit(cdp, env.base, SHOTS || process.env.TMPDIR || '/tmp');
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const shot = async (n) => { if (SHOTS) await k.shot(n); };
    const ev = (x, t) => cdp.ev(x, t);
    const q = (s) => JSON.stringify(s);
    const waitFor = (expr, ms) => k.waitFor(expr, ms || 10000);
    const scenario = async (id, label, fn) => {
      if (ONLY.length && ONLY.indexOf(id) < 0) return;
      console.log('--- ' + id + ': ' + label + ' ---');
      try { await fn(); } catch (e) { check(id + ': сценарий «' + label + '» выполнен без сбоя теста', false, e && e.stack ? e.stack.split('\n').slice(0, 4).join(' | ') : e); }
    };

    // ---- сеть браузера: ВСЕ запросы страницы + подмена тайлов; необработанные ошибки страницы (в т.ч. отказы промисов) ----
    const net = [], jsReports = [];
    let tileMode = 'ok', blockLeaflet = false;
    const PNG = tilePng().toString('base64');
    cdp.ws.addEventListener('message', (m) => {
      let d; try { d = JSON.parse(m.data); } catch (e) { return; }
      if (d.method === 'Network.requestWillBeSent') net.push({ id: d.params.requestId, url: d.params.request.url, method: d.params.request.method, post: d.params.request.postData || null, status: null, type: d.params.type });
      if (d.method === 'Network.responseReceived') { const r = net.find((x) => x.id === d.params.requestId); if (r) r.status = d.params.response.status; }
      if (d.method === 'Runtime.bindingCalled' && d.params.name === '__tuiReport') jsReports.push(d.params.payload);
      if (d.method === 'Fetch.requestPaused') {
        const u = d.params.request.url, id = d.params.requestId;
        if (u.indexOf('https://' + TILE_HOST + '/') === 0) {
          if (tileMode === 'ok') cdp.send('Fetch.fulfillRequest', { requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }], body: PNG }).catch(() => {});
          else cdp.send('Fetch.failRequest', { requestId: id, errorReason: 'ConnectionFailed' }).catch(() => {});
        } else if (/\/js\/vendor\/leaflet\/leaflet\.js/.test(u)) {
          if (blockLeaflet) cdp.send('Fetch.failRequest', { requestId: id, errorReason: 'ConnectionFailed' }).catch(() => {});
          else cdp.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
        } else {   // шрифты Google из index.html и прочее внешнее — пустой ответ (сети нет); сам факт запроса уже записан выше
          cdp.send('Fetch.fulfillRequest', { requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/css' }], body: '' }).catch(() => {});
        }
      }
    });
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }, { urlPattern: '*/js/vendor/leaflet/leaflet.js*' }] });
    await cdp.send('Runtime.addBinding', { name: '__tuiReport' });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: '(function () { var v; try { Object.defineProperty(window, "__xss", { configurable: true, get: function () { return v; }, set: function (x) { v = x; try { window.__tuiReport("xss-executed: " + x); } catch (e) {} } }); } catch (e) {} })();' +
        ' window.addEventListener("unhandledrejection", function (e) { try { window.__tuiReport("rejection: " + String((e.reason && (e.reason.stack || e.reason.message)) || e.reason).slice(0, 300)); } catch (x) {} });' +
        ' window.addEventListener("error", function (e) { if (e && e.message) { try { window.__tuiReport("error: " + e.message + " @" + (e.filename || "") + ":" + (e.lineno || "")); } catch (x) {} } });' +
        ' window.__calls = []; (function () { var of = window.fetch; window.fetch = function (u, o) { var rec = { url: String(u), method: (o && o.method) || "GET", body: (o && o.body) || null }; window.__calls.push(rec);' +
        ' return of.apply(this, arguments).then(function (r) { rec.status = r.status; return r; }); }; })();'
    });
    const host = (u) => { try { return new URL(u).host; } catch (e) { return '?'; } };
    const isLocal = (u) => /^(http:\/\/127\.0\.0\.1[:/]|data:|blob:|about:)/.test(u);
    const geoCalls = (from) => net.slice(from || 0).filter((r) => /\/api\/transport_geo\.php/.test(r.url)).map((r) => ({ action: (r.url.match(/action=(\w+)/) || [])[1], body: r.post ? JSON.parse(r.post) : null, method: r.method, status: r.status }));
    const tiles = (from) => net.slice(from || 0).filter((r) => host(r.url) === TILE_HOST);
    const fakeLines = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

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
    const setStatus = async (ck, req, status) => {
      const cur = ok2(await api(ck, 'GET', 'api/transport_requests.php?id=' + encodeURIComponent(req.id)), 'GET request').request;
      return ok2(await api(ck, 'PUT', 'api/transport_requests.php?id=' + encodeURIComponent(req.id) + '&action=status', { status, version: cur.version }), 'status ' + status);
    };
    const XSS = '<img src=x onerror="window.__xss=1">';
    await api(admin, 'GET', 'api/employees.php');       // миграция копии БД (схема v15)
    // сотрудники — только emp_1…emp_4 (страница при загрузке стирает через save.php тех, кого нет в её данных); имя emp_2 — с разметкой (экранирование)
    L.sql(env.tmpDb, "update employees set full_name = 'Ivanov Ivan' where id = 'emp_2';");
    const NAME = {}; dbq('select id || \'|\' || full_name from employees;').split('\n').forEach((l) => { const [i, n] = l.split('|'); NAME[i] = n; });
    for (const e of ['emp_1', 'emp_2', 'emp_4']) ok2(await api(admin, 'POST', 'api/transport_vehicles.php?entity=pool', { employee_id: e }), 'pool ' + e);
    const BA = await mkBase('Тест-База А', 1), BB = await mkBase('Тест-База Б', 2), BC = await mkBase('Пустая база', 3), BX = await mkBase(XSS.replace('__xss=1', '__xss=11') + 'База-XSS', 4);
    const V1 = await mkVeh('ТС-Один', 'Т001ТТ86', BA, { default_driver_id: 'emp_1' });
    const V2 = await mkVeh('ТС-Два', 'Т002ТТ86', BA);
    const V3 = await mkVeh('ТС-Три', 'Т003ТТ86', BA, { status: 'repair' });
    const V4 = await mkVeh('ТС-Четыре', 'Т004ТТ86', BB, { default_driver_id: 'emp_2' });
    const V5 = await mkVeh(XSS.replace('__xss=1', '__xss=12') + 'ТС-XSS', 'Т005ТТ86', BX);
    const stops = (a, b, c) => [
      { ord: 1, kind: 'departure', place: a, stay_min: 0, leg_min: 0 },
      { ord: 2, kind: 'intermediate', place: b, stay_min: 15, leg_min: 30, leg_km: 20 },
      { ord: 3, kind: 'arrival', place: c, stay_min: 0, leg_min: 45 }];

    // ------------------------------------------------------------------------------------------
    // помощники браузера
    // ------------------------------------------------------------------------------------------
    const exists = (sel) => ev('!!document.querySelector(' + q(sel) + ')');
    const count = (sel) => ev('document.querySelectorAll(' + q(sel) + ').length');
    const textOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.textContent : null; })()');
    const attrOf = (sel, a) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.getAttribute(' + q(a) + ') : null; })()');
    const val = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.value : null; })()');
    const vis = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e || !e.getClientRects().length) return false; const s = getComputedStyle(e); return s.visibility !== "hidden" && s.display !== "none"; })()');
    const ids = (sel, attr) => ev('[...document.querySelectorAll(' + q(sel) + ')].map(e => e.getAttribute(' + q(attr) + '))');
    const optVals = (sel) => ev('[...document.querySelectorAll(' + q(sel + ' option') + ')].map(o => o.value)');
    const setv = (sel, v, evt) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.value = ' + q(String(v)) + '; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); return e.value; })()');
    const jclick = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return "no-element"; e.click(); return "ok"; })()');
    const normText = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const near = (a, b, d) => typeof a === 'number' && Math.abs(a - b) <= (d || 1e-4);
    const sameSet = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
    const sqlRows = (s) => dbq(s).split('\n').filter(Boolean);
    const nAsg = (rid) => parseInt(dbq("select count(*) from transport_assignments where request_id='" + rid + "';"), 10);
    const reqRow = (rid) => dbq("select title||'|'||status||'|'||version||'|'||ifnull(created_by,'') from transport_requests where id='" + rid + "';");
    const asgRow = (aid) => dbq("select vehicle_id||'|'||driver_id||'|'||start_at||'|'||duration_min||'|'||version from transport_assignments where id='" + aid + "';");
    const crewOf = (aid) => dbq("select group_concat(employee_id) from (select employee_id from assignment_crew where assignment_id='" + aid + "' order by employee_id);");
    const stopsOf = (aid) => dbq("select group_concat(ord||':'||kind||':'||place||':'||ifnull(lat,'')||':'||ifnull(lon,'')||':'||stay_min||':'||ifnull(leg_km,'')||':'||ifnull(leg_min_map,'')||':'||leg_min, ' / ') from (select * from assignment_stops where assignment_id='" + aid + "' order by ord);");
    const stopArr = (aid) => sqlRows("select ord||'|'||kind||'|'||place||'|'||ifnull(lat,'')||'|'||ifnull(lon,'')||'|'||stay_min||'|'||ifnull(leg_km,'')||'|'||ifnull(leg_min_map,'')||'|'||leg_min from assignment_stops where assignment_id='" + aid + "' order by ord;").map((l) => { const p = l.split('|'); return { ord: +p[0], kind: p[1], place: p[2], lat: p[3] === '' ? null : +p[3], lon: p[4] === '' ? null : +p[4], stay_min: +p[5], leg_km: p[6] === '' ? null : +p[6], leg_min_map: p[7] === '' ? null : +p[7], leg_min: +p[8] }; });
    const jcount = (where) => parseInt(dbq('select count(*) from transport_journal' + (where ? ' where ' + where : '') + ';'), 10);
    const userId = (name) => dbq("select id from users where username='" + name + "';");
    const vehBase = (vid) => dbq("select base_id from vehicles where id='" + vid + "';");
    const vehVersion = (vid) => parseInt(dbq("select version from vehicles where id='" + vid + "';"), 10);
    const overflowDoc = () => ev('document.documentElement.scrollWidth - window.innerWidth');

    const F = (s) => '#transportForm ' + (s || '');
    const B = (i, s) => '#transportForm .tf-asg[data-idx="' + i + '"] ' + (s || '');
    const R = (i, j, s) => B(i, '.tf-stop[data-idx="' + j + '"] ' + (s || ''));
    const TV = (s) => '#transportView ' + (s || '');
    const SEC = (v) => '#transportView [data-tp-section="' + v + '"]';
    const O = '#transportMapOverlay';
    const T = (n) => O + ' [data-tm="' + n + '"]';
    const TF = (expr) => ev('(() => { const s = Transport.__tf.S; return ' + expr + '; })()');
    const READY = {
      board: '!!(Transport.isActive() && Transport.__t.S.board && !Transport.__t.S.loading && document.querySelector("#transportView .tp-base"))',
      registry: '!!(window.TransportRegistry && TransportRegistry.__t.M.items !== null && !TransportRegistry.__t.M.loading && document.querySelector(' + q(SEC('registry') + ' .tr-list') + '))',
      directory: '!!(window.TransportDirectory && TransportDirectory.__t.D.loaded && !TransportDirectory.__t.D.loading && document.querySelector(' + q(SEC('directory') + ' .td-wrap') + '))',
      journal: '!!(window.TransportDirectory && TransportDirectory.__t.J.items !== null && !TransportDirectory.__t.J.loading && document.querySelector(' + q(SEC('journal') + ' .tj-wrap') + '))',
    };

    async function key(name, mods) {
      const d = KEYS[name];
      const p = { key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, modifiers: mods || 0 };
      await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, p, d.text ? { text: d.text } : {}));
      await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, p));
      await sleep(60);
    }
    const focusEl = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e) return false; e.scrollIntoView({ block: "center" }); e.focus(); if (e.select) e.select(); return document.activeElement === e; })()');
    // «набор руками»: фокус → выделить всё → Input.insertText (то же, что вставка с клавиатуры)
    async function typeInto(sel, text) {
      const okf = await focusEl(sel);
      if (!okf) throw new Error('не удалось сфокусировать ' + sel);
      await ev('(() => { const e = document.querySelector(' + q(sel) + '); e.value = ""; e.dispatchEvent(new Event("input", { bubbles: true })); })()');
      await cdp.send('Input.insertText', { text });
      await sleep(80);
    }
    // панель выезжает с анимацией: клики мышью — только когда контейнер перестал двигаться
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
    async function setView(view, date) {
      await ev('Transport.open(' + JSON.stringify({ view, date }) + ')');
      if (!(await waitFor('!!(Transport.__t.S.board && !Transport.__t.S.loading && Transport.__t.S.view === ' + q(view) + ' && document.querySelector("#transportView .tp-base"))', 15000))) throw new Error('вид «' + view + '» не открылся');
      await sleep(200);
    }
    async function openSection(view) {   // реальным кликом по вкладке раздела
      await k.click('#transportView [data-tp-act="viewSection"][data-section="' + view + '"]');
      if (!(await waitFor(READY[view], 12000))) throw new Error('раздел «' + view + '» не открылся по клику');
      await sleep(250);
    }
    async function backToBoard(view) {
      await k.click('#transportView [data-tp-act="' + (view === 'week' ? 'viewWeek' : 'viewDay') + '"]');
      if (!(await waitFor(READY.board, 12000))) throw new Error('доска не открылась по клику');
      await sleep(250);
    }
    const formReady = () => waitFor('!!document.querySelector("#transportForm .tf-dlg[data-ready=\\"1\\"]")', 15000);
    async function openFormCtx(ctx) {
      await ev('Transport.openForm(' + JSON.stringify(ctx) + ')');
      if (!(await formReady())) throw new Error('форма не открылась: ' + JSON.stringify(ctx));
      await sleep(150);
    }
    const closeForm = async () => { await ev('Transport.__tf && Transport.__tf.close(true)'); await sleep(150); };
    const formGone = () => waitFor('!document.querySelector("#transportForm")', 12000);
    async function saveForm() { await k.click(F('[data-tf-act="save"]')); await waitFor('!Transport.__tf.S.busy', 20000); await sleep(250); }
    const msg = async () => (await textOf(F('.tf-msg'))) || '';
    async function fillBlock(i, o) {
      if (o.vehicle !== undefined) await setv(B(i, '[data-tf-f="vehicle"]'), o.vehicle);
      if (o.driver !== undefined) await setv(B(i, '[data-tf-f="driver"]'), o.driver);
      for (const c of (o.crew || [])) await setv(B(i, '[data-tf-f="crewAdd"]'), c);
      if (o.date !== undefined) await setv(B(i, '[data-tf-f="date"]'), o.date);
      if (o.hh !== undefined) await setv(B(i, '[data-tf-f="hh"]'), o.hh);
      if (o.mm !== undefined) await setv(B(i, '[data-tf-f="mm"]'), o.mm);
      if (o.dur !== undefined) await setv(B(i, '[data-tf-f="duration"]'), o.dur);
    }
    const warnCodes = (i) => ev('[...document.querySelectorAll(' + q(B(i, '.tf-warn')) + ')].map(e => e.getAttribute("data-code")).sort()');

    // ---- окно карты ----
    const mapOpen = () => exists(O);
    const mapIdle = () => waitFor('!TransportMap.__t.isBusy()', 15000);
    const mapWarn = async () => ((await vis(T('warn'))) ? normText(await textOf(T('warn'))) : '');
    async function mapOpenFor(i, j) {   // реальный клик по «📍 На карте» у точки j блока i
      await k.click(R(i, j, '[data-tf-act="map"]'));
      if (!(await waitFor('!!document.querySelector("#transportMapOverlay .leaflet-container")', 8000))) throw new Error('окно карты не открылось у точки ' + j);
      await sleep(250);
    }
    async function mapSearch(text) { await typeInto(T('q'), text); await key('Enter'); await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length > 0 || /Ничего не найдено|Нет связи/.test(document.querySelector("#transportMapOverlay [data-tm=results]").textContent + document.querySelector("#transportMapOverlay [data-tm=warn]").textContent)', 9000); await mapIdle(); }
    async function mapClick(lat, lon, zoom) {
      await ev('TransportMap.__t.S().map.setView([' + lat + ', ' + lon + '], ' + (zoom || 9) + ', { animate: false }), true');
      await sleep(120);
      const r = await k.rect(T('map'));
      await k.clickXY(r.x, r.y);
      await sleep(150);
      await mapIdle();
    }

    // ==========================================================================================
    // S1. СОЗДАНИЕ ЗАЯВКИ → НАЗНАЧЕНИЕ (admin): форма → доска → реестр → журнал
    // ==========================================================================================
    await scenario('S1', 'заявка → назначение (admin)', async () => {
      await loadAs(admin);
      await k.click('#vacationTrigger');
      await waitFor('document.getElementById("vacationPanel").classList.contains("open")', 8000);
      await settleBox('#vacationPanel');
      await k.click('#tabTransport');
      check('S1: вкладка «Транспорт» открывается обычными кликами (триггер панели → #tabTransport): панель открыта, доска показана',
        await waitFor(READY.board, 20000) && (await ev('document.getElementById("vacationPanel").classList.contains("open")')) && (await vis('#transportView')));
      await ev('Transport.open(' + q({ view: 'day', date: D1 }) + ')');
      await waitFor(READY.board, 15000); await settleBox('#transportView');
      await k.click('[data-tp-act="newReq"]');
      check('S1: «+ Новая заявка» на доске открывает форму T9 с датой доски (день ' + D1 + ')', (await formReady()) && (await attrOf(F('.tf-dlg'), 'data-mode')) === 'new' && (await val(B(0, '[data-tf-f="date"]'))) === D1);
      const vehOpts = await optVals(B(0, '[data-tf-f="vehicle"]'));
      check('S1: список ТС формы = ТС справочника (по базам), включая ТС в ремонте', [V1, V2, V3, V4, V5].every((v) => vehOpts.indexOf(v.id) >= 0), JSON.stringify(vehOpts));
      await typeInto(F('[data-tf-f="title"]'), 'Сквозная-заявка-1');
      await setv(F('[data-tf-f="subscriber"]'), 'Абонент-С1'); await setv(F('[data-tf-f="address"]'), 'Адрес-С1');
      await setv(B(0, '[data-tf-f="vehicle"]'), V1.id);
      check('S1: выбор ТС-Один подставляет водителя по умолчанию из справочника (emp_1)', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1' && (await vis(B(0, '.tf-def'))));
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_4');
      await setv(B(0, '[data-tf-f="crewAdd"]'), 'emp_3'); await setv(B(0, '[data-tf-f="crewAdd"]'), 'emp_2');
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_2');
      check('S1: водитель заменён вручную; выбранный водитель (emp_2) убран из бригады, в бригаде остался emp_3', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_2' && JSON.stringify(await ids(B(0, '.tf-chip'), 'data-emp-id')) === '["emp_3"]');
      await setv(B(0, '[data-tf-f="driver"]'), 'emp_4');
      check('S1: после смены водителя на emp_4 emp_2 снова доступен для бригады, а emp_4 — нет', (await optVals(B(0, '[data-tf-f="crewAdd"]'))).indexOf('emp_2') >= 0 && (await optVals(B(0, '[data-tf-f="crewAdd"]'))).indexOf('emp_4') < 0);
      await fillBlock(0, { date: D1, hh: '10', mm: '15', dur: '100' });
      check('S1: длительность 100 мин округляется вверх до шага 15 → 105; начало — минуты только 00/15/30/45', (await val(B(0, '[data-tf-f="duration"]'))) === '105' && JSON.stringify(await optVals(B(0, '[data-tf-f="mm"]'))) === '["00","15","30","45"]');
      await k.click(B(0, '[data-tf-act="durPlus"]'));
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Советский'); await setv(R(0, 1, '[data-tf-f="leg"]'), '110');
      check('S1: «+15» → 120 мин; перегон 110 → 120 (шаг 15 вверх); сумма маршрута равна длительности — подсказки о расхождении нет', (await val(B(0, '[data-tf-f="duration"]'))) === '120' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '120' && !/расхожд/i.test(await textOf(B(0, '.tf-sum'))), await textOf(B(0, '.tf-sum')));
      await shot('s1_form_1280');
      const j0 = jcount();
      await saveForm();
      check('S1: «Создать» закрывает форму (после записи доска перечитана)', await formGone(), (await msg()) + ' | ' + (await textOf(B(0, '.tf-err'))) + ' | ' + (await textOf(B(0, '.tf-warns'))));
      const rid = dbq("select id from transport_requests where title='Сквозная-заявка-1';");
      const aid = dbq("select id from transport_assignments where request_id='" + rid + "';");
      check('S1: БД — заявка в статусе «assigned» с абонентом и адресом; назначение: ТС-Один, водитель emp_4, 10:15, 120 мин',
        /^tr_/.test(rid) && dbq("select status||'|'||subscriber||'|'||address from transport_requests where id='" + rid + "';") === 'assigned|Абонент-С1|Адрес-С1' && asgRow(aid).replace(/\|\d+$/, '') === V1.id + '|emp_4|' + D1 + 'T10:15|120', rid + ' ' + asgRow(aid));
      check('S1: БД — бригада только emp_3 (водитель в бригаду не попал); маршрут Урай → Советский, перегон 120', crewOf(aid) === 'emp_3' && /^1:departure:Урай:.*\/ 2:arrival:Советский:.*:120$/.test(stopsOf(aid)), crewOf(aid) + ' | ' + stopsOf(aid));
      // доска: День
      await waitFor(READY.board, 10000); await sleep(300);
      const blk = '.tp-blk[data-assign-id="' + aid + '"]';
      const dno = dbq("select display_no from transport_requests where id='" + rid + "';");
      check('S1: доска «День»: полоса назначения в строке ТС-Один с номером заявки, временем и водителем', (await exists('.tp-base[data-base-id="' + BA.id + '"] ' + blk)) && new RegExp('№' + dno + '\\b').test(await textOf(blk)) && /10:15–12:15/.test(await textOf(blk)) && /Sidorov Sid/.test(await textOf(blk)), await textOf(blk));
      check('S1: очередь нераспределённых не содержит новую заявку (она распределена)', (await count('.tp-q[data-request-id="' + rid + '"]')) === 0);
      await k.click(blk);
      const dt = normText(await textOf(TV('.tp-detail')));
      check('S1: карточка на доске: водитель Sidorov Sid, бригада Petrov Petr, время 12.03 10:15–12:15, маршрут', /Водитель: Sidorov Sid/.test(dt) && /Бригада: Petrov Petr/.test(dt) && /10:15–12:15/.test(dt) && /Урай/.test(dt) && /Советский/.test(dt), dt);
      // доска: Неделя
      await setView('week', D1);
      check('S1: доска «Неделя»: назначение — чип в ячейке ТС-Один / пятница', (await count('.tp-chip[data-assign-id="' + aid + '"]')) === 1 && (await exists('.tp-wk-cell[data-vehicle-id="' + V1.id + '"][data-date="' + D1 + '"] .tp-chip[data-assign-id="' + aid + '"]')));
      // реестр
      await openSection('registry');
      const rrow = '.tr-req[data-request-id="' + rid + '"]';
      check('S1: реестр: заявка есть, статус «распределена» (assigned), абонент/адрес, строка назначения с ТС-Один и водителем', (await attrOf(rrow, 'data-status')) === 'assigned' && /распределена/.test(await textOf(rrow + ' .tp-pill')) && /Абонент-С1/.test(await textOf(rrow)) && /ТС-Один/.test(await textOf(rrow + ' .tr-asg')) && /Sidorov Sid/.test(await textOf(rrow + ' .tr-asg')), normText(await textOf(rrow)));
      // журнал
      await openSection('journal');
      const jf = async (name, v) => { await setv(SEC('journal') + ' [data-tj-field="' + name + '"]', v); await sleep(150); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(150); };
      await jf('entity_id', rid);
      check('S1: журнал (admin): запись request.create по новой заявке, автор admin', (await ids('#transportView .tj-item', 'data-action')).indexOf('request.create') >= 0 && /admin/.test(await textOf('#transportView .tj-item')), JSON.stringify(await ids('#transportView .tj-item', 'data-action')));
      await jf('entity_id', aid);
      check('S1: журнал: запись assignment.create по назначению; в БД на этих двух записях +2 к исходному числу', (await ids('#transportView .tj-item', 'data-action')).indexOf('assignment.create') >= 0 && jcount() >= j0 + 2, jcount() + ' vs ' + j0);
      await jf('entity_id', '');
      // правка через реестр → форма → доска
      await openSection('registry');
      await k.click(rrow + ' .tr-head');
      check('S1: клик по заявке в реестре (admin) открывает ту же форму T9: поля и блок назначения заполнены из БД', (await formReady()) && (await val(F('[data-tf-f="title"]'))) === 'Сквозная-заявка-1' && (await val(B(0, '[data-tf-f="vehicle"]'))) === V1.id && (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_4' && (await val(B(0, '[data-tf-f="duration"]'))) === '120');
      await closeForm();
      globalThis.__S1 = { rid, aid };
    });

    // ==========================================================================================
    // S2. «НА КАРТЕ» ИЗ ФОРМЫ (настоящее окно T10 поверх формы T9, поддельный внешний сервис)
    // ==========================================================================================
    const CAN = { t: 'канарейка-ЗАГОЛОВОК', s: 'канарейка-АБОНЕНТ', a: 'канарейка-АДРЕС', c: 'канарейка-КОММЕНТАРИЙ' };
    const canText = (text) => Object.values(CAN).filter((c2) => text.indexOf(c2) >= 0 || text.indexOf(encodeURIComponent(c2)) >= 0);
    await scenario('S2', '«На карте» из формы', async () => {
      resetGeo();
      const f0 = fakeLines().length, n0 = net.length;
      await openBoard(admin, { date: D2 });
      await k.click('[data-tp-act="newReq"]'); await formReady();
      await typeInto(F('[data-tf-f="title"]'), CAN.t);
      await setv(F('[data-tf-f="subscriber"]'), CAN.s); await setv(F('[data-tf-f="address"]'), CAN.a); await setv(F('[data-tf-f="comment"]'), CAN.c);
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_2', date: D2, hh: '09', mm: '00', dur: '240' });
      await k.click(B(0, '[data-tf-act="stopAdd"]'));
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Советский'); await setv(R(0, 2, '[data-tf-f="place"]'), 'Кондинское');
      check('S2: у каждой из трёх точек маршрута (выезд, остановка, приезд) есть кнопка «📍 На карте» — модуль карты подключён и доступен форме', (await count(F('[data-tf-act="map"]'))) === 3 && (await ev('TransportMap.isAvailable()')) === true);
      const dur0 = await val(B(0, '[data-tf-f="duration"]'));

      // --- Esc закрывает окно без применения; форма остаётся (Esc не доходит до формы)
      await mapOpenFor(0, 1);
      check('S2: окно карты открылось поверх формы: заголовок «Остановка 1», role=dialog, форма T9 под ним не закрыта', /Остановка 1/.test(await textOf(O + ' .tm-title')) && (await attrOf(O + ' .tm-dlg', 'role')) === 'dialog' && (await exists(F('.tf-dlg'))));
      check('S2: окно карты выше формы по z-order: в центре экрана верхний элемент — внутри окна карты, а не формы', await ev('(() => { const e = document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2); return !!(e && e.closest("#transportMapOverlay")); })()'));
      check('S2: поле поиска предзаполнено названием точки из формы («Советский»), запросов к карте при открытии нет', (await val(T('q'))) === 'Советский' && geoCalls(n0).length === 0);
      await key('Enter'); await mapIdle(); await sleep(300);
      check('S2: Enter в поиске → единственный результат ставит пин (61,358; 63,562); расчёта нет — у выезда в форме ещё нет координат', near((await ev('(() => { const p = TransportMap.__t.S().pin; return p ? p.lat : null; })()')), 61.35802) && geoCalls(n0).every((c) => c.action !== 'route'), JSON.stringify(geoCalls(n0).map((c) => c.action)));
      await key('Escape'); await sleep(200);
      check('S2: Esc закрывает окно карты, а форма остаётся открытой без вопроса о несохранённом', !(await mapOpen()) && (await exists(F('.tf-dlg'))) && !(await vis(F('.tf-closeq'))));
      check('S2: Esc без применения: у остановки место и координаты прежние (lat пуст), перегон не менялся', (await val(R(0, 1, '[data-tf-f="place"]'))) === 'Советский' && (await TF('s.blocks[0].stops[1].lat === null && !s.blocks[0].stops[1].leg_min')) === true);
      check('S2: после Esc фокус вернулся на кнопку «📍 На карте» остановки', await ev('(() => { const a = document.activeElement; return !!(a && a.getAttribute("data-tf-act") === "map" && a.closest(".tf-stop") && a.closest(".tf-stop").getAttribute("data-idx") === "1"); })()'));

      // --- выезд: поиск → пин → «Применить к точке»
      await mapOpenFor(0, 0);
      check('S2: окно у выезда: заголовок «Выезд»', /Выезд/.test(await textOf(O + ' .tm-title')));
      await mapSearch('Урай');
      check('S2: поиск «Урай» (Enter): два пункта в списке', (await count(T('result'))) === 2);
      await k.click(O + ' [data-tm=result]', 0); await mapIdle();
      const nRoute0 = geoCalls(n0).filter((c) => c.action === 'route').length;
      check('S2: у выезда нет предыдущей точки — расчёт перегона не запрашивается, «Подставить в маршрут» нет', nRoute0 === 0 && !(await vis(T('leg'))));
      await k.click(T('apply')); await sleep(250);
      const st0 = await TF('s.blocks[0].stops[0]');
      check('S2: «Применить к точке»: окно закрыто; в строке выезда — «Урай» и координаты (60,129; 64,804) из карты', !(await mapOpen()) && st0.place === 'Урай' && near(st0.lat, 60.12912) && near(st0.lon, 64.80363), JSON.stringify(st0));
      check('S2: прогноз длительности после применения точки не изменился', (await val(B(0, '[data-tf-f="duration"]'))) === dur0);
      // ДЕФЕКТ D1 (js/transport_form.js applyMap → rerenderBlock заменяет строку, кнопка-источник «📍 На карте» откреплена; js/transport_map.js closeSession
      // возвращает фокус на неё, она уже не в DOM → фокус уходит на <body>; T10_REPORT §4 и §8 п. 8: «форма T9 должна вернуть его сама»)
      const fIn = await ev('(() => { const a = document.activeElement; return !!(a && a !== document.body && a.closest("#transportForm")); })()');
      check('S2/ДЕФЕКТ D1: после «Применить к точке» фокус клавиатуры остаётся внутри формы (не теряется на <body>)', fIn, await ev('(() => { const a = document.activeElement; return a ? a.tagName + "." + a.className : null; })()'));
      await key('Tab');
      check('S2/ДЕФЕКТ D1: после «Применить к точке» Tab не выводит фокус из модальной формы на элементы страницы под ней', await ev('(() => { const a = document.activeElement; return !!(a && a !== document.body && a.closest("#transportForm")); })()'), await ev('(() => { const a = document.activeElement; return a ? (a.tagName + "." + a.className + "#" + a.id) : null; })()'));
      await focusEl(F('[data-tf-f="title"]'));

      // --- остановка: расчёт от выезда (его координаты — из формы), округление вверх, «Подставить в маршрут»
      await mapOpenFor(0, 1);
      await key('Enter'); await mapIdle(); await sleep(300);
      const rc = geoCalls(n0).filter((c) => c.action === 'route');
      check('S2: расчёт перегона идёт от ВЫЕЗДА, координаты взяты из формы (60,129; 64,804 → 61,358; 63,562)', rc.length === 1 && near(rc[0].body.lat1, 60.12912) && near(rc[0].body.lon1, 64.80363) && near(rc[0].body.lat2, 61.35802) && near(rc[0].body.lon2, 63.56218), JSON.stringify(rc));
      const calc = normText(await textOf(T('calc')));
      check('S2: в окне: 124,3 км, 110,3 мин → «Округление вверх до 15 мин: 120 мин»', /124[.,]3 км/.test(calc) && /120 мин/.test(calc), calc);
      await k.click(T('leg')); await sleep(250);
      const st1 = await TF('s.blocks[0].stops[1]');
      check('S2: «Подставить в маршрут» → в строке остановки перегон 120 мин (карта и итог), 124,3 км; окно остаётся открытым', st1.leg_min === 120 && st1.leg_min_map === 120 && near(st1.leg_km, 124.3, 0.05) && (await mapOpen()), JSON.stringify(st1));
      check('S2: значения видны в полях строки формы (км, по карте, в пути)', (await val(R(0, 1, '[data-tf-f="legKm"]'))) !== '' && (await val(R(0, 1, '[data-tf-f="legMap"]'))) === '120' && (await val(R(0, 1, '[data-tf-f="leg"]'))) === '120');
      check('S2: прогноз длительности НЕ изменился после «Подставить» (всё ещё ' + dur0 + ' мин), подсказка о расхождении суммы маршрута показана', (await val(B(0, '[data-tf-f="duration"]'))) === dur0 && /расхожд/i.test(await textOf(B(0, '.tf-sum'))), await textOf(B(0, '.tf-sum')));
      check('S2: до «Применить к точке» место остановки в форме не менялось (координаты пусты)', (await TF('s.blocks[0].stops[1].lat === null')) === true);
      await k.click(T('apply')); await sleep(250);
      const st1b = await TF('s.blocks[0].stops[1]');
      check('S2: «Применить к точке» (второй, независимый вызов): место «Советский» и координаты (61,358; 63,562) в строке; перегон остался', !(await mapOpen()) && st1b.place === 'Советский' && near(st1b.lat, 61.35802) && near(st1b.lon, 63.56218) && st1b.leg_min === 120, JSON.stringify(st1b));

      // --- приезд: клик по карте → обратный геокод, перегон 50 мин → 60
      resetGeo({ osrm_url: FAKE + '/dist50000/dur3000' });
      await mapOpenFor(0, 2);
      check('S2: окно у приезда: заголовок «Приезд»', /Приезд/.test(await textOf(O + ' .tm-title')));
      const nRev = geoCalls(n0).filter((c) => c.action === 'reverse').length;
      await mapClick(60.3, 65.1, 9);
      const revC = geoCalls(n0).filter((c) => c.action === 'reverse');
      check('S2: клик по карте → обратный геокод только с координатами {lat, lon}', revC.length === nRev + 1 && Object.keys(revC[revC.length - 1].body).sort().join() === 'lat,lon', JSON.stringify(revC[revC.length - 1]));
      const calc3 = normText(await textOf(T('calc')));
      check('S2: 50 км за 50 мин → «Округление вверх до 15 мин: 60 мин» (3000 с = 50 мин → 60)', /50 км/.test(calc3) && /60 мин/.test(calc3), calc3);
      const nameInWin = await val(T('name'));
      await k.click(T('leg')); await sleep(200);
      await k.click(T('apply')); await sleep(250);
      const st2 = await TF('s.blocks[0].stops[2]');
      check('S2: приезд: перегон 60 мин / 50 км подставлен, название из окна (' + nameInWin + ') и координаты (60,3; 65,1) применены к строке', !(await mapOpen()) && st2.leg_min === 60 && st2.leg_min_map === 60 && near(st2.leg_km, 50, 0.05) && st2.place === nameInWin && nameInWin !== '' && near(st2.lat, 60.3, 0.01) && near(st2.lon, 65.1, 0.01), JSON.stringify(st2) + ' ' + nameInWin);
      check('S2: после трёх подстановок прогноз длительности по-прежнему ' + dur0 + ' мин (форма ничего не пересчитывала)', (await val(B(0, '[data-tf-f="duration"]'))) === dur0);
      await shot('s2_form_after_map_1280');

      // --- сохранение: расхождение суммы маршрута (120 + 60 = 180 ≠ 240) — предупреждение, подтверждается
      await saveForm();
      check('S2: расхождение суммы маршрута с прогнозом — предупреждение route_sum_mismatch, запись ещё не выполнена', JSON.stringify(await warnCodes(0)) === '["route_sum_mismatch"]' && dbq("select count(*) from transport_requests where title='" + CAN.t + "';") === '1' && true);
      await jclick(B(0, '[data-tf-f="confirm"]')); await saveForm();
      check('S2: с подтверждением запись прошла и форма закрылась', await formGone());
      const rid = dbq("select id from transport_requests where title='" + CAN.t + "';");
      const aid = dbq("select id from transport_assignments where request_id='" + rid + "';");
      check('S2: БД: у всех трёх точек есть координаты; перегоны 0 / 120 / 60; длительность — ручная (' + dur0 + ')', /^1:departure:Урай:60\.12912:64\.80363:0:::0 \/ 2:intermediate:Советский:61\.35802:63\.56218:0:124\.3:120:120 \/ 3:arrival:Урай:60\.3\d*:65\.\d+:0:50(\.0)?:60:60$/.test(stopsOf(aid)) && asgRow(aid).indexOf('|' + dur0 + '|') > 0, stopsOf(aid) + ' | ' + asgRow(aid));
      await openBoard(admin, { date: D2 });
      await k.click('.tp-blk[data-assign-id="' + aid + '"]');
      const dt = normText(await textOf(TV('.tp-detail')));
      check('S2: карточка на доске показывает маршрут из карты: Урай → Советский → …, перегоны (2 ч, 1 ч) и км', /Урай/.test(dt) && /Советский/.test(dt) && /2 ч, 124[.,]3 км/.test(dt) && /1 ч, 50 км/.test(dt), dt);

      // --- сохранённые координаты из БД питают окно карты при повторном открытии формы (БД → форма → карта → прокси)
      const nR = net.length;
      await openFormCtx({ mode: 'edit', requestId: rid });
      await mapOpenFor(0, 2);
      await mapIdle(); await sleep(400);
      const sdb = stopArr(aid), rr = geoCalls(nR).filter((c) => c.action === 'route');
      check('S2: при повторном открытии формы окно у «Приезда» открывается с пином в сохранённых координатах и сразу считает перегон от сохранённой остановки (запрос route = координаты из БД)', rr.length === 1 && near(rr[0].body.lat1, sdb[1].lat) && near(rr[0].body.lon1, sdb[1].lon) && near(rr[0].body.lat2, sdb[2].lat) && near(rr[0].body.lon2, sdb[2].lon) && near(await ev('(() => { const p = TransportMap.__t.S().pin; return p ? p.lat : null; })()'), sdb[2].lat), JSON.stringify(rr));
      check('S2: в окне виден сохранённый перегон 50 км → «60 мин» (расчёт повторён по сохранённым точкам)', /50 км/.test(normText(await textOf(T('calc')))) && /60 мин/.test(normText(await textOf(T('calc')))), normText(await textOf(T('calc'))));
      await key('Escape'); await sleep(200);
      await closeForm();

      // --- что ушло наружу
      const calls = geoCalls(n0);
      check('S2: к прокси карты было ≥ 5 обращений (поиск ×2, обратный геокод, расчёт ×2): проверка не пустая', calls.length >= 5, calls.length);
      const bodies = calls.map((c) => JSON.stringify(c.body)).join('\n');
      check('S2: в телах запросов к прокси нет названия заявки, абонента, адреса, комментария и заголовка окна («Остановка»)', canText(bodies).length === 0 && bodies.indexOf('Остановка') < 0 && bodies.indexOf('Приезд') < 0 && bodies.indexOf('Выезд') < 0, bodies.slice(0, 200));
      check('S2: тела запросов — только {q} / {lat,lon} / {lat1,lon1,lat2,lon2}', calls.every((c) => c.method === 'POST' && ((c.action === 'search' && Object.keys(c.body).join() === 'q') || (c.action === 'reverse' && Object.keys(c.body).sort().join() === 'lat,lon') || (c.action === 'route' && Object.keys(c.body).sort().join() === 'lat1,lat2,lon1,lon2'))), JSON.stringify(calls.slice(0, 3)));
      const fl = fakeLines().slice(f0), flText = JSON.stringify(fl);
      check('S2: поддельный внешний сервис получил запросы (проверка не пустая), в них нет ни названия заявки, ни абонента, ни адреса, ни комментария', fl.length >= 4 && canText(flText).length === 0, fl.length);
      check('S2: наружу из браузера за сценарий ушли только тайлы OSM (https, GET по шаблону) и запросы к своему серверу', net.slice(n0).filter((r) => !isLocal(r.url) && !/^(Stylesheet|Font)$/.test(r.type || '')).every((r) => host(r.url) === TILE_HOST && r.method === 'GET' && /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(r.url)) && tiles(n0).length > 0);
      globalThis.__S2 = { rid, aid };
    });

    // ==========================================================================================
    // S3. КАРТА НЕДОСТУПНА: upstream 500 / таймаут / тайлы / нет Leaflet — форма и ручной ввод работают
    // ==========================================================================================
    await scenario('S3', 'недоступность карты', async () => {
      // --- (a) внешний сервис отвечает 500
      resetGeo({ nominatim_url: FAKE + '/err500', osrm_url: FAKE + '/err500' });
      await openBoard(admin, { date: D3 });
      await k.click('[data-tp-act="newReq"]'); await formReady();
      await typeInto(F('[data-tf-f="title"]'), 'S3-ручная-заявка');
      await fillBlock(0, { vehicle: V4.id, driver: 'emp_2', date: D3, hh: '08', mm: '00', dur: '120' });
      await k.click(B(0, '[data-tf-act="stopAdd"]'));
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Советский');
      await mapOpenFor(0, 1);
      await key('Enter'); await mapIdle(); await sleep(300);
      check('S3: upstream 500: окно карты показывает «Нет связи с картой — введите значения вручную» (видимое сообщение)', (await mapWarn()).indexOf(OFFLINE) >= 0, await mapWarn());
      await mapClick(60.3, 65.1, 9);
      check('S3: upstream 500: после клика по карте — то же сообщение, «Подставить в маршрут» скрыта, пин поставлен', (await mapWarn()).indexOf(OFFLINE) >= 0 && !(await vis(T('leg'))) && (await ev('!!TransportMap.__t.S().pin')));
      await typeInto(T('name'), 'Ручной пункт');
      await k.click(T('apply')); await sleep(250);
      const sa = await TF('s.blocks[0].stops[1]');
      check('S3: «Применить к точке» работает без связи: в форме название, введённое вручную («Ручной пункт»), и координаты пина', !(await mapOpen()) && sa.place === 'Ручной пункт' && near(sa.lat, 60.3, 0.01), JSON.stringify(sa));
      check('S3: форма остаётся рабочей после сбоя карты: поля редактируются, диалогов/сообщений об ошибке формы нет', (await exists(F('.tf-dlg'))) && (await setv(B(0, '[data-tf-f="duration"]'), '120')) === '120' && !(await vis(F('.tf-msg.tf-error'))));
      await setv(R(0, 1, '[data-tf-f="leg"]'), '60'); await setv(R(0, 2, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 2, '[data-tf-f="leg"]'), '60');
      await saveForm();
      check('S3: сохранение вручную без карты проходит (сумма маршрута 120 = длительность — без предупреждений), форма закрыта', await formGone(), (await msg()) + ' | ' + (await textOf(B(0, '.tf-err'))) + ' | ' + (await textOf(B(0, '.tf-warns'))));
      const rid = dbq("select id from transport_requests where title='S3-ручная-заявка';");
      const aid = dbq("select id from transport_assignments where request_id='" + rid + "';");
      const sr = stopArr(aid);
      check('S3: БД: назначение и маршрут записаны с введёнными вручную значениями (Ручной пункт с координатами пина, перегоны 60 + 60)', sr.length === 3 && sr[1].place === 'Ручной пункт' && near(sr[1].lat, 60.3, 0.01) && sr[1].leg_min === 60 && sr[2].place === 'Урай' && sr[2].leg_min === 60, JSON.stringify(sr));
      check('S3: заявка видна на доске (полоса у ТС-Четыре)', (await waitFor('!!document.querySelector(".tp-blk[data-assign-id=\\"' + aid + '\\"]")', 8000)));

      // --- (b) тайм-аут внешнего сервиса (прокси ждёт 0,5 с, сервис молчит 3 с)
      resetGeo({ nominatim_url: FAKE + '/slow', osrm_url: FAKE + '/slow', timeout_search_ms: 500, timeout_route_ms: 500 });
      await openFormCtx({ mode: 'edit', requestId: rid });
      await mapOpenFor(0, 1);
      await typeInto(T('q'), 'Урай'); await key('Enter');
      const gotWarn = await waitFor('/Нет связи с картой/.test((document.querySelector("#transportMapOverlay [data-tm=warn]") || {}).textContent || "")', 9000);
      check('S3: таймаут внешнего сервиса: окно за разумное время показывает «Нет связи с картой», не зависает', gotWarn && (await mapWarn()).indexOf(OFFLINE) >= 0, await mapWarn());
      check('S3: во время недоступности окно можно закрыть Esc, форма под ним остаётся', await (async () => { await key('Escape'); await sleep(200); return !(await mapOpen()) && (await exists(F('.tf-dlg'))); })());
      await closeForm();

      // --- (c) тайлы карты недоступны (OSM заблокирован), сервис работает
      resetGeo();
      tileMode = 'fail';
      await openFormCtx({ mode: 'edit', requestId: rid });
      await mapOpenFor(0, 1);
      await waitFor('/Подложка карты недоступна/.test((document.querySelector("#transportMapOverlay [data-tm=tilemsg]") || {}).textContent || "")', 9000);
      check('S3: тайлы OSM недоступны: окно сообщает «Подложка карты недоступна», но поиск и применение работают (форма получает значения)', /Подложка карты недоступна/.test((await textOf(T('tilemsg'))) || ''), await textOf(T('tilemsg')));
      await mapSearch('Урай'); await k.click(O + ' [data-tm=result]', 0); await mapIdle();
      await k.click(T('apply')); await sleep(250);
      check('S3: при недоступных тайлах «Применить к точке» всё равно заполняет строку формы (Урай)', !(await mapOpen()) && (await TF('s.blocks[0].stops[1].place')) === 'Урай' && near(await TF('s.blocks[0].stops[1].lat'), 60.12912));
      tileMode = 'ok';
      await closeForm();

      // --- (d) Leaflet не загрузился: кнопок «На карте» нет, форма полностью работоспособна
      blockLeaflet = true;
      await openBoard(admin, { date: D3 });
      check('S3: Leaflet не загрузился: window.L нет, TransportMap.isAvailable() === false', (await ev('typeof window.L')) === 'undefined' && (await ev('window.TransportMap && TransportMap.isAvailable()')) === false);
      await k.click('[data-tp-act="newReq"]'); await formReady();
      await typeInto(F('[data-tf-f="title"]'), 'S3-без-Leaflet');
      await fillBlock(0, { vehicle: V2.id, driver: 'emp_4', date: D3, hh: '14', mm: '00', dur: '60' });
      await setv(R(0, 0, '[data-tf-f="place"]'), 'Урай'); await setv(R(0, 1, '[data-tf-f="place"]'), 'Кондинское'); await setv(R(0, 1, '[data-tf-f="leg"]'), '60');
      check('S3: без Leaflet кнопок «📍 На карте» в форме нет, а строки маршрута (место, км, время) на месте', (await count(F('[data-tf-act="map"]'))) === 0 && (await count(B(0, '.tf-stop'))) === 2 && (await exists(R(0, 1, '[data-tf-f="legKm"]'))));
      await saveForm();
      const rid2 = dbq("select id from transport_requests where title='S3-без-Leaflet';");
      check('S3: без Leaflet заявка со значениями вручную сохраняется и распределяется (БД: assigned, перегон 60)', (await formGone()) && dbq("select status from transport_requests where id='" + rid2 + "';") === 'assigned' && /:60$/.test(stopsOf(dbq("select id from transport_assignments where request_id='" + rid2 + "';"))));
      blockLeaflet = false;
      await sleep(100);
    });

    // ==========================================================================================
    // S4. ПРЕДУПРЕЖДЕНИЯ: показываются, не блокируют, запись только после подтверждения; смена набора → новое подтверждение
    // ==========================================================================================
    await scenario('S4', 'предупреждения при распределении', async () => {
      const W = {};
      for (let i = 1; i <= 7; i++) W[i] = await mkReq(admin, 'S4-заявка-' + i);
      const A0 = (await mkAsg(admin, { request_id: (await mkReq(admin, 'S4-базовая')).id, vehicle_id: V2.id, driver_id: 'emp_4', crew: ['emp_3'], start_at: D4 + 'T10:00', duration_min: 120, stops: [] })).assignment;
      L.sql(env.tmpDb, "insert into schedule_entries (employee_id, date, status, comment, approval_status, updated_at, version) values ('emp_3','" + D4A + "','vacation',null,'approved','2032-01-01',1),('emp_4','" + D4A + "','sick',null,'approved','2032-01-01',1);");
      await openBoard(admin, { date: D4 });
      const warnSave = async (rid, o) => {      // «Назначить» из очереди доски (реальный клик) → заполнить → «Сохранить»
        await waitFor('!!document.querySelector(".tp-q[data-request-id=\\"' + rid + '\\"]")', 10000);
        await k.click('.tp-q[data-request-id="' + rid + '"] [data-tp-act="assign"]');
        if (!(await formReady())) throw new Error('форма «Назначить» не открылась');
        await fillBlock(0, o);
        await saveForm();
      };
      const confirmSave = async () => { await jclick(B(0, '[data-tf-f="confirm"]')); await saveForm(); await formGone(); await sleep(300); };

      // 1) пересечение ТС
      let c0 = nAsg(W[1].id);
      await warnSave(W[1].id, { vehicle: V2.id, driver: 'emp_2', date: D4, hh: '11', mm: '00', dur: '60' });
      check('S4: заявка из очереди доски → «Назначить»: пересечение ТС показано предупреждением vehicle_overlap (только оно), запись не выполнена', JSON.stringify(await warnCodes(0)) === '["vehicle_overlap"]' && nAsg(W[1].id) === c0 && (await exists(F('.tf-dlg'))), JSON.stringify(await warnCodes(0)));
      check('S4: текст предупреждения человеческий, показана галочка подтверждения (снята), кнопка называется «Сохранить с предупреждениями»', /ТС уже занято/.test(await textOf(B(0, '.tf-warns'))) && !(await ev('document.querySelector(' + q(B(0, '[data-tf-f="confirm"]')) + ').checked')) && /с предупреждениями/.test(await textOf(F('[data-tf-act="save"]'))));
      await saveForm();
      check('S4: «Сохранить» без галочки: предупреждение не блокирует навсегда, но без подтверждения запись не идёт (в БД по-прежнему нет назначения)', nAsg(W[1].id) === c0 && (await exists(F('.tf-dlg'))));
      await confirmSave();
      const a1 = dbq("select id from transport_assignments where request_id='" + W[1].id + "';");
      check('S4: с галочкой запись прошла поверх пересечения (в БД два назначения у ТС-Два на 10:00–12:00 и 11:00–12:00), заявка «assigned»', a1 !== '' && dbq("select status from transport_requests where id='" + W[1].id + "';") === 'assigned' && dbq("select count(*) from transport_assignments where vehicle_id='" + V2.id + "' and start_at like '" + D4 + "%';") === '2');
      await waitFor(READY.board, 10000); await sleep(300);
      const tops = await ev('[...document.querySelectorAll(".tp-row[data-vehicle-id=\\"' + V2.id + '\\"] .tp-blk, .tp-blk")].filter(e => ["' + A0.id + '","' + a1 + '"].indexOf(e.getAttribute("data-assign-id")) >= 0).map(e => e.style.top)');
      check('S4: доска «День»: оба пересекающихся назначения ТС-Два видны на разных дорожках (разный top)', tops.length === 2 && tops[0] !== tops[1], JSON.stringify(tops));
      await openSection('journal');
      await setv(SEC('journal') + ' [data-tj-field="entity_id"]', a1); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('S4: журнал (admin): запись assignment.create с предупреждением vehicle_overlap — решение пользователя сохранено', /assignment\.create/.test(await textOf('#transportView .tj-item')) && /vehicle_overlap/.test(await textOf('#transportView .tj-item')), normText(await textOf('#transportView .tj-item')).slice(0, 200));
      await backToBoard('day');

      // 2) пересечение водителя
      await warnSave(W[2].id, { vehicle: V1.id, driver: 'emp_4', date: D4, hh: '11', mm: '00', dur: '60' });
      check('S4: водитель emp_4 уже занят в 10:00–12:00 → driver_overlap (ТС-Один свободно — vehicle_overlap нет)', JSON.stringify(await warnCodes(0)) === '["driver_overlap"]' && /Sidorov Sid/.test(await textOf(B(0, '.tf-warns'))), JSON.stringify(await warnCodes(0)) + await textOf(B(0, '.tf-warns')));
      await confirmSave();
      check('S4: водитель-пересечение сохранено после подтверждения', nAsg(W[2].id) === 1);

      // 3) пересечение бригады
      await warnSave(W[3].id, { vehicle: V1.id, driver: 'emp_1', crew: ['emp_3'], date: D4, hh: '10', mm: '00', dur: '45' });
      check('S4: член бригады emp_3 занят в другом назначении → crew_overlap (ТС и водитель свободны)', JSON.stringify(await warnCodes(0)) === '["crew_overlap"]', JSON.stringify(await warnCodes(0)));
      await confirmSave();
      check('S4: бригада-пересечение сохранено после подтверждения; бригада в БД — emp_3', nAsg(W[3].id) === 1 && crewOf(dbq("select id from transport_assignments where request_id='" + W[3].id + "';")) === 'emp_3');

      // 4) отсутствие (отпуск/болезнь из матрицы) → карточка на доске показывает пометку
      await warnSave(W[4].id, { vehicle: V2.id, driver: 'emp_4', crew: ['emp_3'], date: D4A, hh: '09', mm: '00', dur: '60' });
      check('S4: водитель на больничном и член бригады в отпуске (график отпусков) → driver_absent и crew_absent', JSON.stringify(await warnCodes(0)) === '["crew_absent","driver_absent"]' && /Sidorov Sid/.test(await textOf(B(0, '.tf-warns'))) && /Petrov Petr/.test(await textOf(B(0, '.tf-warns'))), JSON.stringify(await warnCodes(0)));
      await confirmSave();
      const a4 = dbq("select id from transport_assignments where request_id='" + W[4].id + "';");
      check('S4: запись с отсутствиями создана только после подтверждения (не блокирует)', a4 !== '' && nAsg(W[4].id) === 1);
      await setView('day', D4A);
      await k.click('.tp-blk[data-assign-id="' + a4 + '"]');
      check('S4: на доске карточка этого назначения показывает отметку «⚠» об отсутствии водителя и члена бригады (данные графика → доска)', (normText(await textOf(TV('.tp-detail'))).match(/⚠/g) || []).length >= 2, normText(await textOf(TV('.tp-detail'))));

      // 5) ТС в ремонте
      await warnSave(W[5].id, { vehicle: V3.id, driver: 'emp_1', date: D4A, hh: '15', mm: '00', dur: '60' });
      check('S4: ТС в ремонте (справочник → форма) → vehicle_in_repair', JSON.stringify(await warnCodes(0)) === '["vehicle_in_repair"]' && /ремонт/i.test(await textOf(B(0, '[data-tf-f="vehicle"] option:checked'))), JSON.stringify(await warnCodes(0)));
      await confirmSave();
      check('S4: назначение на ТС в ремонте записано после подтверждения', nAsg(W[5].id) === 1);

      // 6) набор предупреждений изменился между подтверждением и записью → новое подтверждение
      await setView('day', D4);
      await warnSave(W[6].id, { vehicle: V2.id, driver: 'emp_2', date: D4, hh: '10', mm: '30', dur: '30' });
      const before = await warnCodes(0);
      check('S4: исходный набор — только пересечение ТС (vehicle_overlap)', JSON.stringify(before) === '["vehicle_overlap"]', JSON.stringify(before));
      await jclick(B(0, '[data-tf-f="confirm"]'));
      // пока пользователь думает, кто-то другой занимает водителя emp_1 на это же время (другое ТС)
      await mkAsg(admin, { request_id: W[7].id, vehicle_id: V4.id, driver_id: 'emp_2', crew: [], start_at: D4 + 'T10:30', duration_min: 60, stops: [] });
      const c6 = nAsg(W[6].id);
      await saveForm();
      const after = await warnCodes(0);
      check('S4: набор изменился (появился driver_overlap) → запись НЕ выполнена, показан новый список предупреждений', nAsg(W[6].id) === c6 && after.indexOf('driver_overlap') >= 0 && after.indexOf('vehicle_overlap') >= 0, JSON.stringify(after));
      check('S4: прежнее подтверждение сброшено — галочка снова снята, нужна новая', (await exists(B(0, '[data-tf-f="confirm"]'))) && !(await ev('document.querySelector(' + q(B(0, '[data-tf-f="confirm"]')) + ').checked')) && (await exists(F('.tf-dlg'))));
      await confirmSave();
      const a6 = dbq("select id from transport_assignments where request_id='" + W[6].id + "';");
      check('S4: после нового подтверждения запись выполнена; в журнале — оба кода (vehicle_overlap, driver_overlap)', nAsg(W[6].id) === 1 && /vehicle_overlap/.test(dbq("select warnings_json from transport_journal where entity_id='" + a6 + "' and action='assignment.create';")) && /driver_overlap/.test(dbq("select warnings_json from transport_journal where entity_id='" + a6 + "' and action='assignment.create';")));

      // 7) исправление без предупреждений проходит без подтверждения (сквозной контроль)
      const W8 = await mkReq(admin, 'S4-заявка-8');
      await openBoard(admin, { date: D4 });
      await warnSave(W8.id, { vehicle: V2.id, driver: 'emp_2', date: D4, hh: '18', mm: '00', dur: '60' });
      check('S4: без пересечений предупреждений нет, запись проходит с первого нажатия, форма закрывается', (await formGone()) && nAsg(W8.id) === 1);
      await shot('s4_board_after_warnings_1280');
    });

    // ==========================================================================================
    // S5. ПРАВА ЧЕТЫРЁХ РОЛЕЙ В СВЯЗКЕ ВКЛАДОК: интерфейс И прямой вызов API (CONTRACT.md, «Права — сводная таблица»)
    // ==========================================================================================
    await scenario('S5', 'права admin / supervisor_zone0 / supervisor_zone1 / viewer_test', async () => {
      const RA = await mkReq(admin, 'S5-заявка-admin', { subscriber: 'Аб-A' });
      const RS0 = await mkReq(sup0, 'S5-заявка-zone0', { subscriber: 'Аб-0' });
      const RS1 = await mkReq(sup1, 'S5-заявка-zone1', { subscriber: 'Аб-1' });
      const AA = (await mkAsg(admin, { request_id: RA.id, vehicle_id: V1.id, driver_id: 'emp_1', crew: [], start_at: D5 + 'T08:00', duration_min: 60, stops: [] })).assignment;
      const A0 = (await mkAsg(sup0, { request_id: RS0.id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: D5 + 'T08:00', duration_min: 60, stops: [] })).assignment;
      const A1 = (await mkAsg(sup1, { request_id: RS1.id, vehicle_id: V4.id, driver_id: 'emp_4', crew: [], start_at: D5 + 'T08:00', duration_min: 60, stops: [] })).assignment;
      const REQ = [[RA, AA], [RS0, A0], [RS1, A1]];
      // ожидаемое право правки: [admin-заявка, zone0-заявка, zone1-заявка] — CONTRACT.md (zone0 правит свои и zone1; zone1 — только свои; viewer — никаких)
      const ROLES = [['admin', admin, [1, 1, 1], true, true], ['supervisor_zone0', sup0, [0, 1, 1], false, false], ['supervisor_zone1', sup1, [0, 0, 1], false, false], ['viewer_test', viewer, [0, 0, 0], false, true]];   // [имя, cookie, правка, admin?, перенос ТС]
      const byCk = {};
      for (const [name, ck, exp, isAdmin, canMove] of ROLES) {
        await openBoard(ck, { date: D5 });
        const sess = (await api(ck, 'GET', 'api/session.php')).json;
        check('S5/' + name + ': доска «День»: видны назначения всех трёх заявок (чужие заявки видны всем ролям)', JSON.stringify(await ids('#transportView .tp-blk', 'data-assign-id').then((a) => [...new Set(a)].filter((x) => [AA.id, A0.id, A1.id].indexOf(x) >= 0).sort())) === JSON.stringify([AA.id, A0.id, A1.id].sort()));
        check('S5/' + name + ': кнопка «+ Новая заявка» ' + (name === 'viewer_test' ? 'отсутствует (viewer заявки не создаёт)' : 'есть'), (await exists('[data-tp-act="newReq"]')) === (name !== 'viewer_test'));
        const editBtns = [];
        for (const [r, a] of REQ) { await k.click('.tp-blk[data-assign-id="' + a.id + '"]'); editBtns.push((await exists('#transportView .tp-detail [data-tp-act="editReq"]')) ? 1 : 0); }
        check('S5/' + name + ': кнопка «Изменить» в карточке доски только у заявок, которые роль вправе править: ' + JSON.stringify(exp), JSON.stringify(editBtns) === JSON.stringify(exp), JSON.stringify(editBtns));
        check('S5/' + name + ': управление переносом ТС на доске ' + (canMove ? 'есть (перетаскивание и «Переместить в базу…»)' : 'не показано (нет ручек и кнопок)'), canMove ? ((await count('.tp-veh[draggable="true"]')) >= 4 && (await count('[data-tp-act="moveMenu"]')) >= 4) : ((await count('.tp-veh[draggable="true"]')) === 0 && (await count('[data-tp-act="moveMenu"]')) === 0));
        // API напрямую
        const putCodes = [], asgCodes = [];
        for (const [r] of REQ) {
          const cur = (await api(admin, 'GET', 'api/transport_requests.php?id=' + encodeURIComponent(r.id))).json.request;
          putCodes.push((await api(ck, 'PUT', 'api/transport_requests.php?id=' + encodeURIComponent(r.id), { title: cur.title, version: cur.version })).status);
          asgCodes.push((await api(ck, 'POST', 'api/transport_assignments.php', { dry_run: true, request_id: r.id, vehicle_id: V3.id, driver_id: 'emp_1', crew: [], start_at: D5 + 'T20:00', duration_min: 60, stops: [] })).status);
        }
        const want = exp.map((x) => (x ? 200 : 403));
        check('S5/' + name + ': прямой PUT заявки: ' + JSON.stringify(want) + ' (чужая — 403, ничего не меняется)', JSON.stringify(putCodes) === JSON.stringify(want), JSON.stringify(putCodes));
        check('S5/' + name + ': прямой POST назначения (dry_run) к заявке: ' + JSON.stringify(want), JSON.stringify(asgCodes) === JSON.stringify(want), JSON.stringify(asgCodes));
        const crt = await api(ck, 'POST', 'api/transport_requests.php', { title: 'S5-создана-' + name });
        check('S5/' + name + ': прямой POST заявки: ' + (name === 'viewer_test' ? '403' : '201'), crt.status === (name === 'viewer_test' ? 403 : 201), crt.status);
        const mv = await api(ck, 'POST', 'api/transport_vehicles.php?action=move&id=' + encodeURIComponent(V1.id), { base_id: BA.id, version: vehVersion(V1.id) });
        check('S5/' + name + ': перенос ТС по API: ' + (canMove ? 'доступ есть (отказ только по существу — 422 same_base)' : '403'), canMove ? mv.status === 422 : mv.status === 403, mv.status + ' ' + JSON.stringify(mv.json).slice(0, 80));
        check('S5/' + name + ': справочник и пул по API: POST базы — ' + (isAdmin ? '201' : '403'), (await api(ck, 'POST', 'api/transport_vehicles.php?entity=base', { name: 'S5-база-' + name })).status === (isAdmin ? 201 : 403));
        const jr = await api(ck, 'GET', 'api/transport_journal.php');
        check('S5/' + name + ': журнал по API: ' + (isAdmin ? '200' : '403') + '; CSV — то же', jr.status === (isAdmin ? 200 : 403) && (await fetch(env.base + '/api/transport_journal.php?format=csv', { headers: { Cookie: ck } })).status === (isAdmin ? 200 : 403));
        // вкладки разделов
        const tabs = await ids('#transportView [data-tp-act="viewSection"]', 'data-section');
        check('S5/' + name + ': вкладки разделов: ' + (isAdmin ? 'Реестр, Справочник, Журнал' : 'Реестр, Справочник (журнала нет)'), JSON.stringify(tabs) === JSON.stringify(isAdmin ? ['registry', 'directory', 'journal'] : ['registry', 'directory']), JSON.stringify(tabs));
        // реестр: клик по своей/чужой заявке
        await openSection('registry');
        let opened = [];
        for (const [r] of REQ) {
          await k.click('.tr-req[data-request-id="' + r.id + '"] .tr-head');
          await sleep(500);
          opened.push((await exists('#transportForm .tf-dlg')) ? ((await exists('#transportForm [data-tf-f="title"]')) ? 'form' : 'ro-form') : ((await exists('#transportRegView')) ? 'view' : 'none'));
          if (await exists('#transportForm')) await closeForm();
          if (await exists('#transportRegView')) { await key('Escape'); await sleep(200); if (await exists('#transportRegView')) await jclick('#transportRegView [data-tr-act="viewClose"]'); await sleep(200); }
        }
        const wantOpen = exp.map((x) => (x ? 'form' : 'view'));
        check('S5/' + name + ': реестр: клик по заявке открывает форму правки там, где есть право, и карточку просмотра — где нет: ' + JSON.stringify(wantOpen), JSON.stringify(opened) === JSON.stringify(wantOpen), JSON.stringify(opened));
        // справочник
        await openSection('directory');
        const adminBtns = await count('[data-td-act="newBase"],[data-td-act="newVeh"],[data-td-act="editBase"],[data-td-act="editVeh"],[data-td-act="addPool"],[data-td-act="removePool"]');
        const moveBtns = await count('[data-td-act="moveVeh"]');
        check('S5/' + name + ': справочник: кнопки правки (+База, +ТС, Изменить, пул) ' + (isAdmin ? 'есть' : 'отсутствуют') + '; «⇄ Перенести…» ' + (canMove ? 'есть' : 'нет'), (isAdmin ? adminBtns > 0 : adminBtns === 0) && (canMove ? moveBtns > 0 : moveBtns === 0), adminBtns + ' / ' + moveBtns);
        byCk[name] = { putCodes, asgCodes };
      }
      const anon = [(await api(null, 'GET', 'api/transport_board.php?from=' + D5 + '&to=' + D5)).status, (await api(null, 'GET', 'api/transport_journal.php')).status, (await api(null, 'POST', 'api/transport_requests.php', { title: 'x' })).status, (await api(null, 'POST', 'api/transport_vehicles.php?action=move&id=' + V1.id, { base_id: BB.id, version: 1 })).status];
      check('S5/аноним: доска, журнал, создание заявки и перенос ТС — 401 (во всех эндпоинтах модуля)', JSON.stringify(anon) === '[401,401,401,401]', JSON.stringify(anon));
      // чужая правка не изменила данные: заявки прежние
      check('S5: после всех запрещённых PUT в БД названия заявок прежние, версии растут только от разрешённых правок', reqRow(RA.id).indexOf('S5-заявка-admin|') === 0 && reqRow(RS0.id).indexOf('S5-заявка-zone0|') === 0 && reqRow(RS1.id).indexOf('S5-заявка-zone1|') === 0);
      // форма не для своей заявки: открытие правки чужой заявки даёт только просмотр
      await openBoard(sup1, { date: D5 });
      await openFormCtx({ mode: 'edit', requestId: RS0.id });
      check('S5/supervisor_zone1: Transport.openForm({mode:"edit"}) для чужой заявки (zone0) — только просмотр: полей и «Сохранить» нет', !(await exists(F('[data-tf-f]'))) && !(await exists(F('[data-tf-act="save"]'))) && (await exists(F('.tf-ro'))));
      await closeForm();
      await openBoard(sup0, { date: D5 });
      await openFormCtx({ mode: 'edit', requestId: RS1.id });
      check('S5/supervisor_zone0: заявка zone1 открывается в форме правки (делегирование): поля и «Сохранить» есть', (await exists(F('[data-tf-f="title"]'))) && (await exists(F('[data-tf-act="save"]'))));
      await closeForm();
    });

    // ==========================================================================================
    // S7. МУЛЬТИ-ТС И НАЗНАЧЕНИЕ ЧЕРЕЗ ПОЛНОЧЬ
    // ==========================================================================================
    await scenario('S7', 'мульти-ТС и ночь', async () => {
      await openBoard(admin, { date: D7 });
      await k.click('[data-tp-act="newReq"]'); await formReady();
      await typeInto(F('[data-tf-f="title"]'), 'S7-мульти-ночь');
      await fillBlock(0, { vehicle: V1.id, date: D7, hh: '22', mm: '00', dur: '240' });
      await k.click(F('[data-tf-act="addVeh"]'));
      check('S7: «+ ТС» добавляет второй блок: наследует дату, время (22:00) и длительность (240), ТС и водитель пусты', (await count(F('.tf-asg'))) === 2 && (await val(B(1, '[data-tf-f="date"]'))) === D7 && (await val(B(1, '[data-tf-f="hh"]'))) === '22' && (await val(B(1, '[data-tf-f="duration"]'))) === '240' && (await val(B(1, '[data-tf-f="vehicle"]'))) === '');
      await fillBlock(1, { vehicle: V4.id, crew: ['emp_3'] });
      check('S7: у второго ТС (ТС-Четыре, база Б) водитель подставился из справочника (emp_2), у первого — emp_1', (await val(B(1, '[data-tf-f="driver"]'))) === 'emp_2' && (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_1');
      await saveForm();
      check('S7: оба ТС распределены сразу без предупреждений, форма закрыта', await formGone());
      const rid = dbq("select id from transport_requests where title='S7-мульти-ночь';");
      const aids = sqlRows("select id from transport_assignments where request_id='" + rid + "' order by vehicle_id;");
      check('S7: БД: у заявки два назначения (ТС-Один и ТС-Четыре), начало 22:00, конец — на следующий день 02:00', aids.length === 2 && dbq("select count(*) from transport_assignments where request_id='" + rid + "' and start_at='" + D7 + "T22:00' and end_at='" + D7N + "T02:00';") === '2' && dbq("select status from transport_requests where id='" + rid + "';") === 'assigned');
      const [aV1, aV4] = [dbq("select id from transport_assignments where request_id='" + rid + "' and vehicle_id='" + V1.id + "';"), dbq("select id from transport_assignments where request_id='" + rid + "' and vehicle_id='" + V4.id + "';")];
      await waitFor(READY.board, 10000); await sleep(300);
      const dayState = () => ev('(() => { const o = {}; for (const id of ' + q([aV1, aV4]) + ') { const e = document.querySelector(".tp-blk[data-assign-id=\\"" + id + "\\"]"); o[id] = e ? { l: parseFloat(e.style.left), w: parseFloat(e.style.width), contL: e.classList.contains("tp-cont-l"), contR: e.classList.contains("tp-cont-r") } : null; } return o; })()');
      let ds = await dayState();
      check('S7: «День» ' + D7 + ': оба назначения видны у своих ТС и доходят до конца суток (22:00–24:00: left ≈ 91,7 %, width ≈ 8,3 %)', [aV1, aV4].every((id) => ds[id] && near(ds[id].l, 91.667, 0.1) && near(ds[id].w, 8.333, 0.1)), JSON.stringify(ds));
      await k.click('[data-tp-act="next"]');
      await waitFor('Transport.__t.S.date === ' + q(D7N) + ' && !Transport.__t.S.loading', 10000); await sleep(400);
      ds = await dayState();
      check('S7: следующий день (клик ▶) ' + D7N + ': то же назначение продолжается 00:00–02:00 (left 0, width ≈ 8,3 %, пометка «продолжение»)', [aV1, aV4].every((id) => ds[id] && ds[id].l === 0 && near(ds[id].w, 8.333, 0.1) && ds[id].contL), JSON.stringify(ds));
      await setView('week', D7);
      const cells = (id) => ev('[...document.querySelectorAll(".tp-chip[data-assign-id=\\"' + id + '\\"]")].map(e => { const c = e.closest(".tp-wk-cell"); return c ? c.getAttribute("data-date") : null; }).sort()');
      check('S7: «Неделя»: каждое из двух назначений — чип в двух ячейках: ' + D7 + ' и ' + D7N, JSON.stringify(await cells(aV1)) === JSON.stringify([D7, D7N]) && JSON.stringify(await cells(aV4)) === JSON.stringify([D7, D7N]), JSON.stringify(await cells(aV1)) + JSON.stringify(await cells(aV4)));
      await openSection('registry');
      const rrow = '.tr-req[data-request-id="' + rid + '"]';
      const t = normText(await textOf(rrow));
      check('S7: реестр: заявка одна, у неё две связанные строки назначений («ТС 1 из 2», «ТС 2 из 2»), время «18.03 22:00 – 19.03 02:00»', (await count(rrow)) === 1 && (await count(rrow + ' .tr-asg')) === 2 && /ТС 1 из 2/.test(t) && /ТС 2 из 2/.test(t) && /18\.03 22:00 – 19\.03 02:00/.test(t) && /ТС-Один/.test(t) && /ТС-Четыре/.test(t), t);
      await k.click(rrow + ' .tr-asg[data-assign-id="' + aV4 + '"]');
      check('S7: клик по строке второго ТС в реестре → форма с двумя блоками; блок ТС-Четыре раскрыт, первый свёрнут', (await formReady()) && (await count(F('.tf-asg'))) === 2 && (await ev('document.querySelector(' + q(B(0)) + ').classList.contains("tf-collapsed")')) && !(await ev('document.querySelector(' + q(B(1)) + ').classList.contains("tf-collapsed")')));
      const blkIdx = (await attrOf(B(1), 'data-assign-id')) === aV4 ? 1 : 0;
      await jclick(B(blkIdx, '[data-tf-act="del"]')); await jclick(B(blkIdx, '[data-tf-act="delOk"]'));
      await waitFor('!Transport.__tf.S.busy', 15000); await sleep(300);
      await closeForm(); await sleep(500);
      check('S7: удаление назначения второго ТС из формы: в БД остаётся одно (ТС-Один), заявка по-прежнему «assigned»', nAsg(rid) === 1 && dbq("select vehicle_id from transport_assignments where request_id='" + rid + "';") === V1.id && dbq("select status from transport_requests where id='" + rid + "';") === 'assigned');
      await waitFor('!!document.querySelector(' + q(rrow + ' .tr-asg') + ')', 8000);
      check('S7: реестр после удаления: у заявки одна строка назначения без подписи «из 2»', (await count(rrow + ' .tr-asg')) === 1 && !/из \d/.test(await textOf(rrow)), normText(await textOf(rrow)));
      await backToBoard('day');
      check('S7: доска: полосы удалённого назначения нет, у ТС-Один остаётся', !(await exists('.tp-blk[data-assign-id="' + aV4 + '"]')) && (await exists('.tp-blk[data-assign-id="' + aV1 + '"]')), await ev('Transport.__t.S.date'));
    });

    // ==========================================================================================
    // S6. ПЕРЕНОС ТС: admin (перетаскивание), viewer (меню); постоянство, другой пользователь, версия, журнал, конфликт двух сессий
    // ==========================================================================================
    async function realDrag(srcSel, dstSel) {   // настоящий жест мышью: Input.setInterceptDrags + dispatchDragEvent (HTML5 DnD в headless)
      await cdp.send('Input.setInterceptDrags', { enabled: true });
      let dragData = null;
      const onMsg = (m) => { let d; try { d = JSON.parse(m.data); } catch (e) { return; } if (d.method === 'Input.dragIntercepted') dragData = d.params.data; };
      cdp.ws.addEventListener('message', onMsg);
      try {
        await ev('document.querySelector(' + q(srcSel) + ').scrollIntoView({ block: "center" })');
        const a = await k.rect(srcSel), b = await k.rect(dstSel);
        const a2 = await k.rect(srcSel);
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a2.x, y: a2.y });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a2.x, y: a2.y, button: 'left', buttons: 1, clickCount: 1 });
        for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a2.x + i * 4, y: a2.y + i * 3, button: 'left', buttons: 1 });
        for (let i = 0; i < 30 && !dragData; i++) await sleep(50);
        if (!dragData) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: a2.x, y: a2.y, button: 'left', clickCount: 1 }); return false; }
        const rb = await k.rect(dstSel);
        await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: rb.x, y: rb.y, data: dragData });
        await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: rb.x + 2, y: rb.y + 2, data: dragData });
        const hl = await ev('document.querySelector(' + q(dstSel) + ').classList.contains("tp-drop")');
        await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: rb.x + 2, y: rb.y + 2, data: dragData });
        await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rb.x + 2, y: rb.y + 2, button: 'left', clickCount: 1 });
        return hl ? 'ok' : 'no-highlight';
      } finally { cdp.ws.removeEventListener('message', onMsg); await cdp.send('Input.setInterceptDrags', { enabled: false }).catch(() => {}); }
    }
    const dlgText = () => textOf('#transportDlg');
    const moveByMenu = async (vid, baseId) => {
      await k.click('[data-tp-act="moveMenu"][data-vehicle-id="' + vid + '"]');
      await waitFor('!!document.querySelector("#transportMenu")', 4000);
      await k.click('#transportMenu [data-base-id="' + baseId + '"]');
      await waitFor('!!document.querySelector("#transportDlg")', 4000);
    };
    const confirmMove = async () => { await k.click('#transportDlg [data-tp-act="dlgOk"]'); await waitFor('!document.querySelector("#transportDlg") && !Transport.__t.S.loading', 10000); await sleep(500); };
    await scenario('S6', 'перенос ТС между базами', async () => {
      const AS6 = (await mkAsg(admin, { request_id: (await mkReq(admin, 'S6-заявка')).id, vehicle_id: V2.id, driver_id: 'emp_2', crew: [], start_at: D6 + 'T09:00', duration_min: 60, stops: [] })).assignment;
      // --- admin: перетаскивание ТС-Два из базы А в базу Б
      await openBoard(admin, { date: D6 });
      const ver0 = vehVersion(V2.id), jm0 = jcount("action = 'vehicle.move'");
      const dr = await realDrag('.tp-veh[data-vehicle-id="' + V2.id + '"]', '.tp-base[data-base-id="' + BB.id + '"]');
      await waitFor('!!document.querySelector("#transportDlg")', 4000);
      check('S6/admin: реальное перетаскивание строки ТС-Два на группу «Тест-База Б» подсвечивает зону сброса и открывает диалог подтверждения', dr === 'ok' && (await exists('#transportDlg')) && /ТС-Два/.test(await dlgText()) && /Тест-База А/.test(await dlgText()) && /Тест-База Б/.test(await dlgText()), String(dr) + ' ' + (await dlgText()));
      check('S6/admin: диалог предупреждает, что перенос постоянный; до подтверждения БД и журнал не тронуты', /постоянн/i.test(await dlgText()) && vehBase(V2.id) === BA.id && jcount("action = 'vehicle.move'") === jm0);
      await confirmMove();
      check('S6/admin: после «Переместить» в БД база ТС-Два — Б, version +1, в журнале ровно одна новая запись vehicle.move', vehBase(V2.id) === BB.id && vehVersion(V2.id) === ver0 + 1 && jcount("action = 'vehicle.move'") === jm0 + 1, vehBase(V2.id) + ' v' + vehVersion(V2.id));
      check('S6/admin: на доске ТС-Два теперь в группе базы Б, а назначение на него осталось на том же ТС (полоса видна в новой группе)', (await exists('.tp-base[data-base-id="' + BB.id + '"] .tp-veh[data-vehicle-id="' + V2.id + '"]')) && (await exists('.tp-base[data-base-id="' + BB.id + '"] .tp-blk[data-assign-id="' + AS6.id + '"]')) && dbq("select vehicle_id from transport_assignments where id='" + AS6.id + "';") === V2.id);
      // --- перезагрузка страницы
      await openBoard(admin, { date: D6 });
      check('S6/admin: после полной перезагрузки страницы перенос сохранился (ТС-Два в базе Б)', (await exists('.tp-base[data-base-id="' + BB.id + '"] .tp-veh[data-vehicle-id="' + V2.id + '"]')) && !(await exists('.tp-base[data-base-id="' + BA.id + '"] .tp-veh[data-vehicle-id="' + V2.id + '"]')));
      // --- другой пользователь (supervisor): доска, справочник, форма видят новую базу
      await openBoard(sup0, { date: D6 });
      check('S6/supervisor_zone0 (другой пользователь): на его доске ТС-Два тоже в базе Б; ручек переноса нет', (await exists('.tp-base[data-base-id="' + BB.id + '"] .tp-veh[data-vehicle-id="' + V2.id + '"]')) && (await count('.tp-veh[draggable="true"]')) === 0);
      await openSection('directory');
      check('S6/supervisor_zone0: «Справочник» показывает ТС-Два в базе Б', await exists('.td-base[data-base-id="' + BB.id + '"] .td-veh[data-vehicle-id="' + V2.id + '"]'));
      await backToBoard('day');
      await k.click('[data-tp-act="newReq"]'); await formReady();
      check('S6/supervisor_zone0: в форме заявки ТС-Два теперь в группе «Тест-База Б» (optgroup)', await ev('(() => { const o = [...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] optgroup')) + ')].find(g => g.label === "Тест-База Б"); return !!o && [...o.querySelectorAll("option")].some(x => x.value === ' + q(V2.id) + '); })()'));
      await closeForm();
      // --- supervisor: перенос по API запрещён, база не меняется
      const mv = await api(sup0, 'POST', 'api/transport_vehicles.php?action=move&id=' + encodeURIComponent(V2.id), { base_id: BA.id, version: vehVersion(V2.id) });
      check('S6/supervisor_zone0: прямой перенос ТС → 403, база и версия не изменились, журнал не пополнился', mv.status === 403 && vehBase(V2.id) === BB.id && vehVersion(V2.id) === ver0 + 1 && jcount("action = 'vehicle.move'") === jm0 + 1);
      // --- viewer: перенос через меню «Переместить в базу…» (ТС-Три, ремонт: А → Пустая)
      await openBoard(viewer, { date: D6 });
      const ver3 = vehVersion(V3.id), jm1 = jcount("action = 'vehicle.move'");
      await moveByMenu(V3.id, BC.id);
      check('S6/viewer: меню «Переместить в базу…» → диалог подтверждения называет ТС-Три, «Пустая база», «постоянный»', /ТС-Три/.test(await dlgText()) && /Пустая база/.test(await dlgText()) && /постоянн/i.test(await dlgText()), await dlgText());
      await confirmMove();
      check('S6/viewer: перенос выполнен (запись viewer не запрещена только для переноса): БД — база «Пустая», version +1, журнал vehicle.move от viewer_test', vehBase(V3.id) === BC.id && vehVersion(V3.id) === ver3 + 1 && jcount("action = 'vehicle.move'") === jm1 + 1 && dbq("select actor from transport_journal where action='vehicle.move' order by id desc limit 1;") === 'viewer_test');
      // --- admin видит перенос viewer'а и в журнале (before/after)
      await openBoard(admin, { date: D6 });
      check('S6/admin: перенос, сделанный viewer, виден на доске admin (ТС-Три в «Пустая база», у базы пропала пометка «нет ТС»)', (await exists('.tp-base[data-base-id="' + BC.id + '"] .tp-veh[data-vehicle-id="' + V3.id + '"]')) && !/нет ТС/.test(await textOf('.tp-base[data-base-id="' + BC.id + '"]')));
      await openSection('journal');
      await setv(SEC('journal') + ' [data-tj-field="action"]', 'vehicle.move'); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      const jt = await ev('[...document.querySelectorAll("#transportView .tj-item")].map(e => e.textContent).join("\\n")');
      check('S6/admin: журнал, фильтр «vehicle.move»: записи обоих переносов; у переноса viewer_test — before и after содержат базы А → «Пустая» (id)', (await count('#transportView .tj-item')) === jm1 + 1 && /viewer_test/.test(jt) && jt.indexOf(BA.id) >= 0 && jt.indexOf(BC.id) >= 0, jt.slice(0, 300));
      await backToBoard('day');
      // --- конфликт версий двух сессий: ТС-Четыре
      const stale = vehVersion(V4.id);
      await ev('Transport.reload()'); await sleep(600);
      const other = await api(viewer, 'POST', 'api/transport_vehicles.php?action=move&id=' + encodeURIComponent(V4.id), { base_id: BA.id, version: stale });
      check('S6: вторая сессия (viewer, API) переносит ТС-Четыре в базу А, пока у admin на доске старая версия', other.status === 200 && vehBase(V4.id) === BA.id && vehVersion(V4.id) === stale + 1, other.status);
      const jm2 = jcount("action = 'vehicle.move'");
      await moveByMenu(V4.id, BC.id); await confirmMove();
      const mt = normText(await textOf('#transportView .tp-msg, #transportView [data-tp-msg], #transportView .tp-banner') || '');
      check('S6/конфликт версий: admin с устаревшей доски → перенос не выполнен (БД: база остаётся А, журнал без новой записи)', vehBase(V4.id) === BA.id && jcount("action = 'vehicle.move'") === jm2, vehBase(V4.id));
      check('S6/конфликт версий: пользователь видит понятное сообщение «уже изменён другим пользователем» и доска перечитана (ТС-Четыре в базе А)', /другим пользователем/.test(normText(await textOf('#transportView'))) && (await exists('.tp-base[data-base-id="' + BA.id + '"] .tp-veh[data-vehicle-id="' + V4.id + '"]')), mt);
      await moveByMenu(V4.id, BC.id); await confirmMove();
      check('S6/конфликт версий: повторный перенос после перечитывания проходит (БД: «Пустая база», version ещё +1, журнал +1)', vehBase(V4.id) === BC.id && vehVersion(V4.id) === stale + 2 && jcount("action = 'vehicle.move'") === jm2 + 1);
      // --- возврат баз для следующих сценариев
      for (const [v, b] of [[V2, BA], [V3, BA], [V4, BB]]) { const cur = vehVersion(v.id); if (vehBase(v.id) !== b.id) ok2(await api(admin, 'POST', 'api/transport_vehicles.php?action=move&id=' + encodeURIComponent(v.id), { base_id: b.id, version: cur }), 'возврат ' + v.name); }
      check('S6: возврат баз (admin, API) выполнен для следующих сценариев', vehBase(V2.id) === BA.id && vehBase(V3.id) === BA.id && vehBase(V4.id) === BB.id);
    });

    // ==========================================================================================
    // S8. РЕЕСТР И СПРАВОЧНИК: закрытые заявки, поиск, клик → форма / карточка; новая база, ТС, совместитель → сразу в форме; журнал и CSV — admin
    // ==========================================================================================
    const dirDlg = '#transportDirDlg';
    const dirWait = async () => { await sleep(200); await waitFor('!TransportDirectory.__t.D.loading && !document.querySelector("#transportDirDlg")', 8000); await sleep(250); };
    const dlgOkDir = async () => { await k.click(dirDlg + ' [data-td-act="dlgOk"]'); await sleep(350); };
    const dirMsg = () => ev('(() => { const e = document.querySelector("#transportView [data-td-msg]"); return e ? e.textContent : ""; })()');
    const regWait = async () => { await sleep(200); await waitFor('!TransportRegistry.__t.M.loading', 8000); await sleep(200); };
    await scenario('S8', 'реестр, справочник, журнал, CSV', async () => {
      const mkClosed = async (title, vid, drv, hh) => {
        const r = await mkReq(admin, title, { subscriber: 'Аб-' + title, address: 'Адрес-' + title });
        await mkAsg(admin, { request_id: r.id, vehicle_id: vid, driver_id: drv, crew: [], start_at: D8 + 'T' + hh + ':00', duration_min: 60, stops: stops('Урай', 'Кондинское', 'Советский') });
        return r;
      };
      const RD = await mkClosed('S8-Выполненная', V1.id, 'emp_1', '08'), RC = await mkClosed('S8-Отменённая', V2.id, 'emp_2', '08'), RN = await mkClosed('S8-Активная', V4.id, 'emp_4', '08');
      await openBoard(admin, { date: D8 });
      await openSection('registry');
      // --- статусы через форму → реестр
      for (const [r, st, word] of [[RD, 'done', 'выполнена'], [RC, 'cancelled', 'отменена']]) {
        await k.click('.tr-req[data-request-id="' + r.id + '"] .tr-head'); await formReady();
        await k.click(F('[data-tf-act="stAsk"][data-tf-st="' + st + '"]'));
        check('S8: статус «' + word + '» — двухшаговый: после первого клика в БД статус прежний, форма спрашивает подтверждение', dbq("select status from transport_requests where id='" + r.id + "';") === 'assigned' && (await vis(F('[data-tf-act="stOk"]'))));
        await k.click(F('[data-tf-act="stOk"]')); await waitFor('!Transport.__tf.S.busy', 15000); await sleep(300);
        await closeForm(); await regWait();
      }
      check('S8: после закрытия формы реестр сразу показывает «выполнена» и «отменена» (закрытые заявки не прячутся)', dbq("select status from transport_requests where id='" + RD.id + "';") === 'done' && dbq("select status from transport_requests where id='" + RC.id + "';") === 'cancelled' && (await attrOf('.tr-req[data-request-id="' + RD.id + '"]', 'data-status')) === 'done' && (await attrOf('.tr-req[data-request-id="' + RC.id + '"]', 'data-status')) === 'cancelled' && /выполнена/.test(await textOf('.tr-req[data-request-id="' + RD.id + '"] .tp-pill')) && /отменена/.test(await textOf('.tr-req[data-request-id="' + RC.id + '"] .tp-pill')));
      // --- закрытая заявка: форма — назначения только для просмотра
      await k.click('.tr-req[data-request-id="' + RD.id + '"] .tr-head'); await formReady();
      check('S8: клик по выполненной заявке (admin) → форма; назначения закрытой заявки только для просмотра («Заявка закрыта…»), поля назначения не редактируются', /Заявка закрыта/.test(await textOf(F('.tf-closed'))) && !(await exists(B(0, '[data-tf-f="vehicle"]'))));
      await closeForm();
      // --- поиск и фильтр статуса (реальный ввод)
      await typeInto(SEC('registry') + ' [data-tr-field="q"]', 'отменён'); await regWait();
      check('S8: поиск по части названия («отменён», вводом с клавиатуры) оставляет в реестре только «S8-Отменённая»', JSON.stringify(await ids('#transportView .tr-req', 'data-request-id')) === JSON.stringify([RC.id]), JSON.stringify(await ids('#transportView .tr-req', 'data-request-id')));
      await typeInto(SEC('registry') + ' [data-tr-field="q"]', 'Адрес-S8-Выпол'); await regWait();
      check('S8: поиск по адресу находит выполненную заявку', JSON.stringify(await ids('#transportView .tr-req', 'data-request-id')) === JSON.stringify([RD.id]));
      await typeInto(SEC('registry') + ' [data-tr-field="q"]', 'S8-'); await regWait();
      await setv(SEC('registry') + ' [data-tr-field="status"]', 'done'); await regWait();
      check('S8: фильтр статуса «выполнена» + поиск «S8-» сводит реестр к одной заявке', JSON.stringify(await ids('#transportView .tr-req', 'data-request-id')) === JSON.stringify([RD.id]));
      await k.click(SEC('registry') + ' [data-tr-act="reset"]'); await regWait();
      // --- viewer: закрытая заявка — карточка просмотра
      await openBoard(viewer, { date: D8 });
      await openSection('registry');
      await k.click('.tr-req[data-request-id="' + RD.id + '"] .tr-head'); await sleep(400);
      const vt = normText(await textOf('#transportRegView'));
      check('S8: viewer: клик по выполненной заявке открывает карточку просмотра (формы нет); в ней статус, абонент, ТС, водитель, маршрут', !(await exists('#transportForm')) && /выполнена/.test(vt) && /Аб-S8-Выполненная/.test(vt) && /ТС-Один/.test(vt) && /E9 Test Employee/.test(vt) && /Урай/.test(vt) && /Советский/.test(vt), vt);
      await key('Escape'); await sleep(250);
      check('S8: карточка просмотра закрывается Esc, панель «Транспорт» остаётся открытой', !(await exists('#transportRegView')) && (await ev('document.getElementById("vacationPanel").classList.contains("open")')));

      // --- admin: справочник → форма
      await openBoard(admin, { date: D8 });
      await openSection('directory');
      const jb = jcount("action = 'base.create'"), jv = jcount("action = 'vehicle.create'"), jp = jcount("action = 'driver_pool.add'");
      await k.click('[data-td-act="newBase"]'); await sleep(200);
      await setv(dirDlg + ' [name="name"]', 'S8-База-Новая', 'input'); await setv(dirDlg + ' [name="sort_order"]', '8', 'input');
      await dlgOkDir(); await dirWait();
      const NB = dbq("select id from transport_bases where name='S8-База-Новая';");
      check('S8: «+ База» (admin): база создана (БД, журнал base.create +1) и сразу видна в справочнике как пустая группа', NB !== '' && jcount("action = 'base.create'") === jb + 1 && (await exists('.td-base[data-base-id="' + NB + '"]')) && /нет ТС/.test(await textOf('.td-base[data-base-id="' + NB + '"]')));
      await k.click('[data-td-act="addPool"]'); await waitFor('!!document.querySelector("#transportDirDlg select[name=employee_id]")', 8000); await sleep(200);
      await setv(dirDlg + ' [name="employee_id"]', 'emp_3');
      await dlgOkDir(); await dirWait();
      check('S8: «+ Добавить совместителя» (emp_3): пул в БД, журнал driver_pool.add +1, водитель виден в справочнике с пометкой «совместитель»', dbq("select count(*) from transport_driver_pool where employee_id='emp_3';") === '1' && jcount("action = 'driver_pool.add'") === jp + 1 && /совместитель/.test(await textOf('.td-drv[data-employee-id="emp_3"]')));
      await k.click('[data-td-act="newVeh"]'); await sleep(250);
      await setv(dirDlg + ' [name="name"]', 'S8-ТС', 'input'); await setv(dirDlg + ' [name="plate"]', 'Т888ТТ86', 'input'); await setv(dirDlg + ' [name="base_id"]', NB);
      check('S8: в окне «+ ТС» водитель по умолчанию выбирается из пула, куда только что добавлен emp_3', (await ev('[...document.querySelectorAll("#transportDirDlg [name=default_driver_id] option")].map(o => o.value)')).indexOf('emp_3') >= 0);
      await setv(dirDlg + ' [name="default_driver_id"]', 'emp_3');
      await dlgOkDir(); await dirWait();
      const NV = dbq("select id from vehicles where plate='Т888ТТ86';");
      check('S8: «+ ТС»: ТС создано в новой базе с водителем emp_3 (БД), журнал vehicle.create +1, ТС в справочнике внутри новой базы', NV !== '' && vehBase(NV) === NB && dbq("select default_driver_id from vehicles where id='" + NV + "';") === 'emp_3' && jcount("action = 'vehicle.create'") === jv + 1 && (await exists('.td-base[data-base-id="' + NB + '"] .td-veh[data-vehicle-id="' + NV + '"]')));
      await backToBoard('day');
      check('S8: доска сразу показывает новую базу и новое ТС без перезагрузки страницы', await waitFor('!!document.querySelector(".tp-base[data-base-id=\\"' + NB + '\\"] .tp-veh[data-vehicle-id=\\"' + NV + '\\"]")', 8000));
      await k.click('[data-tp-act="newReq"]'); await formReady();
      check('S8: в форме заявки новое ТС стоит в группе новой базы («S8-База-Новая»), без перезагрузки страницы', await ev('(() => { const g = [...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] optgroup')) + ')].find(x => x.label === "S8-База-Новая"); return !!g && [...g.querySelectorAll("option")].some(o => o.value === ' + q(NV) + '); })()'));
      await typeInto(F('[data-tf-f="title"]'), 'S8-на-новом-ТС');
      await fillBlock(0, { vehicle: NV, date: D8, hh: '12', mm: '00', dur: '60' });
      check('S8: при выборе нового ТС водитель по умолчанию — совместитель emp_3 (справочник → пул → форма)', (await val(B(0, '[data-tf-f="driver"]'))) === 'emp_3' && (await optVals(B(0, '[data-tf-f="driver"]'))).indexOf('emp_3') >= 0);
      await saveForm();
      const rN = dbq("select id from transport_requests where title='S8-на-новом-ТС';");
      const aN = dbq("select id from transport_assignments where request_id='" + rN + "';");
      check('S8: заявка на новом ТС сохранена (assigned, водитель emp_3) и полоса видна в группе новой базы', (await formGone()) && dbq("select driver_id from transport_assignments where id='" + aN + "';") === 'emp_3' && (await waitFor('!!document.querySelector(".tp-base[data-base-id=\\"' + NB + '\\"] .tp-blk[data-assign-id=\\"' + aN + '\\"]")', 8000)));
      await openSection('registry');
      check('S8: реестр показывает назначение с новым ТС, его новой базой и водителем-совместителем', /S8-ТС/.test(await textOf('.tr-req[data-request-id="' + rN + '"] .tr-asg')) && /S8-База-Новая/.test(await textOf('.tr-req[data-request-id="' + rN + '"] .tr-asg')) && /Petrov Petr/.test(await textOf('.tr-req[data-request-id="' + rN + '"] .tr-asg')));
      // --- журнал и CSV (admin)
      await openSection('journal');
      const csvHref = await attrOf('#transportView a[data-tj-csv]', 'href');
      const csv = await ev('fetch(document.querySelector("#transportView a[data-tj-csv]").getAttribute("href"), { credentials: "same-origin" }).then(r => r.arrayBuffer().then(b => ({ st: r.status, bom: [...new Uint8Array(b).slice(0, 3)].join(","), t: new TextDecoder().decode(b) })))');
      check('S8: журнал (admin): CSV-ссылка отдаёт файл (BOM, «;»), в нём записи только что сделанных действий — base.create, vehicle.create, driver_pool.add, assignment.create', csv.st === 200 && csv.bom === '239,187,191' && /base\.create/.test(csv.t) && /vehicle\.create/.test(csv.t) && /driver_pool\.add/.test(csv.t) && /assignment\.create/.test(csv.t) && csv.t.indexOf('S8-База-Новая') >= 0, csvHref + ' ' + csv.st);
      await setv(SEC('journal') + ' [data-tj-field="entity_id"]', NB); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('S8: журнал по ID новой базы: запись base.create с автором admin', (await ids('#transportView .tj-item', 'data-action')).indexOf('base.create') >= 0 && /admin/.test(await textOf('#transportView .tj-item')));
      const csvViewer = await fetch(env.base + '/' + csvHref.replace(/^\.?\//, ''), { headers: { Cookie: viewer } });
      check('S8: тот же CSV-адрес под viewer → 403 (журнал и выгрузка только у admin)', csvViewer.status === 403, csvViewer.status);
    });

    // ==========================================================================================
    // S9. ЖУРНАЛ НЕИЗМЕНЯЕМ: интерфейс, API, БД; 7-дневная очистка audit_log его не затрагивает
    // ==========================================================================================
    const cleanupPhp = path.join(tmpd, 'cleanup.php');
    fs.writeFileSync(cleanupPhp, '<?php\nputenv("SC_APP_DB=" . $argv[1]); $_ENV["SC_APP_DB"] = $argv[1];\nini_set("session.save_path", sys_get_temp_dir()); ini_set("session.use_cookies", "0");\nrequire_once $argv[2] . "/api/helpers.php"; require_once $argv[2] . "/api/db.php";\n$pdo = Database::getInstance()->getPDO(); audit_cleanup($pdo); echo "cleanup-done";\n');
    await scenario('S9', 'журнал неизменяем', async () => {
      // записи для проверки (через настоящие действия UI/API уже есть из S1–S8; добавляем «старую» запись журнала и состарённые audit_log)
      const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().replace(/\.\d+Z$/, '+00:00');
      L.sql(env.tmpDb, "insert into transport_journal (ts, actor, role, action, entity_type, entity_id, before_json, after_json) values ('2020-01-01T00:00:00+05:00', 'old_actor', 'admin', 'vehicle.update', 'vehicle', 'tv_old_s9', '{\"n\":1}', '{\"n\":2}');" +
        "insert into audit_log (ts, actor, role, action, entity_type, entity_id, details) values ('" + ago(10) + "', 's9_old', 'admin', 's9.old1', 'system', null, '{}'),('" + ago(30) + "', 's9_old', 'admin', 's9.old2', 'system', null, '{}'),('" + ago(1) + "', 's9_new', 'admin', 's9.fresh', 'system', null, '{}');");
      await openBoard(admin, { date: D1 });
      await openSection('journal');
      const jn = jcount();
      check('S9: журнал (admin) открыт: в реестре записей модуля их много (≥ 30), счётчик «Записей: N» совпадает с БД', jn >= 30 && new RegExp('Записей: ' + jn + '\\b').test(await textOf(SEC('journal') + ' .tj-pager')), jn + ' ' + (await textOf(SEC('journal') + ' .tj-pager')));
      const jtext = normText(await textOf(SEC('journal')));
      check('S9: в интерфейсе журнала нет кнопок правки/удаления: внутри записей ни одной кнопки и поля, в разделе нет слов «Удалить», «Изменить», «Править»; только фильтры, пагинация и CSV', (await count('#transportView .tj-item button, #transportView .tj-item input, #transportView .tj-item [contenteditable]')) === 0 && !/Удалить|Изменить|Править|Редактировать/.test(jtext), jtext.slice(0, 200));
      // API: любые записывающие методы
      const verbs = {};
      for (const [who, ck] of [['admin', admin], ['supervisor', sup0], ['viewer', viewer]]) {
        for (const m of ['POST', 'PUT', 'DELETE', 'PATCH']) verbs[who + ' ' + m] = (await api(ck, m, 'api/transport_journal.php?id=1', { action: 'x', actor: 'hack' })).status;
      }
      check('S9: прямые POST / PUT / DELETE / PATCH к transport_journal.php под admin → 405 (метод не поддержан)', ['POST', 'PUT', 'DELETE', 'PATCH'].every((m) => verbs['admin ' + m] === 405), JSON.stringify(verbs));
      check('S9: те же запросы под supervisor и viewer — 403/405, не 2xx', ['supervisor', 'viewer'].every((w) => ['POST', 'PUT', 'DELETE', 'PATCH'].every((m) => [403, 405].indexOf(verbs[w + ' ' + m]) >= 0)), JSON.stringify(verbs));
      check('S9: аноним: POST / PUT / DELETE → 401', (await Promise.all(['POST', 'PUT', 'DELETE'].map((m) => api(null, m, 'api/transport_journal.php?id=1', {})))).every((r) => r.status === 401));
      check('S9: после всех попыток записи число записей журнала не изменилось', jcount() === jn && jcount("actor = 'hack'") === 0);
      // БД: триггеры
      const trap = (sqlText) => { try { L.sql(env.tmpDb, sqlText); return 'прошло'; } catch (e) { return /append-only/.test(String(e)) ? 'append-only' : String(e).slice(0, 80); } };
      const rUpd = trap("update transport_journal set actor = 'x' where entity_id = 'tv_old_s9';"), rDel = trap("delete from transport_journal where entity_id = 'tv_old_s9';");
      const oldId = dbq("select id from transport_journal where entity_id = 'tv_old_s9';");
      const rRep = trap("insert or replace into transport_journal (id, ts, actor, role, action, entity_type, entity_id) values (" + oldId + ", '2999-01-01', 'forged', 'admin', 'x', 'vehicle', 'tv_old_s9');");
      check('S9: на уровне БД UPDATE, DELETE и INSERT OR REPLACE существующей записи отклоняются триггером append-only; запись цела', rUpd === 'append-only' && rDel === 'append-only' && rRep === 'append-only' && dbq("select actor from transport_journal where id = " + oldId + ";") === 'old_actor', [rUpd, rDel, rRep].join(','));
      // 7-дневная очистка audit_log
      const auditBefore = dbq("select group_concat(action) from audit_log where action like 's9.%';");
      const r = cp.spawnSync('php', [cleanupPhp, env.tmpDb, L.ROOT], { encoding: 'utf8', cwd: L.ROOT });
      check('S9: очистка audit_log (api/helpers.php audit_cleanup) выполнена на копии БД', /cleanup-done/.test(r.stdout || ''), (r.stdout || '') + (r.stderr || '').slice(0, 200));
      check('S9: очистка удалила состарённые audit_log (10 и 30 дней), свежая запись осталась', /s9\.old1/.test(auditBefore) && dbq("select count(*) from audit_log where action in ('s9.old1','s9.old2');") === '0' && dbq("select count(*) from audit_log where action = 's9.fresh';") === '1', auditBefore);
      check('S9: журнал транспорта очисткой не затронут: число записей прежнее, запись 2020 года на месте', jcount() === jn && dbq("select actor from transport_journal where id = " + oldId + ";") === 'old_actor');
      await openBoard(admin, { date: D1 });
      await openSection('journal');
      await setv(SEC('journal') + ' [data-tj-field="entity_id"]', 'tv_old_s9'); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('S9: после очистки и перезагрузки страницы старая запись по-прежнему видна в журнале (UI) с автором old_actor и «было/стало»', (await count('#transportView .tj-item')) === 1 && /old_actor/.test(await textOf('#transportView .tj-item')) && /vehicle\.update/.test(await textOf('#transportView .tj-item')));
      await setv(SEC('journal') + ' [data-tj-field="entity_id"]', ''); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
      check('S9: общий счётчик журнала в UI после очистки равен числу записей в БД', new RegExp('Записей: ' + jcount() + '\\b').test(await textOf(SEC('journal') + ' .tj-pager')), await textOf(SEC('journal') + ' .tj-pager'));
    });

    // ==========================================================================================
    // S10. АДАПТИВНОСТЬ 375 / 1280, ЭКРАНИРОВАНИЕ ВО ВСЕХ ВИДАХ
    // ==========================================================================================
    const D10 = '2032-03-24';
    await scenario('S10', 'адаптивность и экранирование', async () => {
      const XT = XSS.replace('__xss=1', '__xss=21'), XS = '<b>Аб</b> ' + XSS.replace('__xss=1', '__xss=22'), XA = 'ул. ' + XSS.replace('__xss=1', '__xss=23'), XC = XSS.replace('__xss=1', '__xss=24');
      const RX = await mkReq(admin, XT + 'S10-XSS-заявка', { subscriber: XS, address: XA, comment: XC });
      const RQ = await mkReq(admin, XT + 'S10-XSS-очередь', { subscriber: XS, address: XA });
      const AX = (await mkAsg(admin, { request_id: RX.id, vehicle_id: V5.id, driver_id: 'emp_4', crew: ['emp_3'], start_at: D10 + 'T09:00', duration_min: 60, stops: stops(XSS.replace('__xss=1', '__xss=25') + 'Урай', 'Кондинское', 'Советский') })).assignment;
      const imgs = () => count('#transportView img, #transportForm img, #transportDlg img, #transportMenu img, #transportRegView img, #transportDirDlg img, #transportMapOverlay img:not(.leaflet-tile):not(.leaflet-marker-icon):not(.leaflet-marker-shadow)');
      const noX = () => ev('window.__xss === undefined');
      const lay = () => ev('(() => ({ doc: document.documentElement.scrollWidth - window.innerWidth, body: document.body.scrollWidth - window.innerWidth, view: (() => { const e = document.getElementById("transportView"); return e ? e.scrollWidth - e.clientWidth : -99; })(), panel: (() => { const e = document.getElementById("vacationPanel"); return e ? e.scrollWidth - e.clientWidth : 0; })() }))()');
      const flat = (o) => o.doc <= 1 && o.body <= 1 && o.view <= 1 && o.panel <= 1;
      const dlgLay = (sel) => ev('(() => { const d = document.querySelector(' + q(sel) + '); if (!d) return null; const r = d.getBoundingClientRect(); return { own: d.scrollWidth - d.clientWidth, left: Math.round(r.left), right: Math.round(r.right - window.innerWidth), doc: document.documentElement.scrollWidth - window.innerWidth }; })()');
      for (const [w, h, mobile] of [[1280, 900, false], [375, 800, true]]) {
        const P = 'S10/' + w + ': ';
        await openBoard(admin, { w, h, date: D10 });
        check(P + 'доска «День» (' + (mobile ? 'повестка' : 'шкала') + '): горизонтального скролла страницы, панели и вкладки нет', flat(await lay()), JSON.stringify(await lay()));
        await shot('s10_board_day_' + w);
        await k.click('#transportView [data-tp-act="selAsg"][data-assign-id="' + AX.id + '"]');
        const dtxt = await textOf(TV('.tp-detail'));
        check(P + 'XSS: <img onerror> из названия базы, ТС, заявки, абонента, адреса, места маршрута в доске и карточке показан текстом, не исполнен (window.__xss не задан, <img> в DOM нет)', (await noX()) && (await imgs()) === 0 && dtxt.indexOf('<img src=x onerror="window.__xss=21">') >= 0 && dtxt.indexOf('<b>Аб</b>') >= 0 && dtxt.indexOf('<img src=x onerror="window.__xss=23">') >= 0 && dtxt.indexOf('window.__xss=25') >= 0, dtxt.slice(0, 160));
        check(P + 'XSS: очередь нераспределённых (заявка с разметкой в названии) — текстом', (await exists('.tp-q[data-request-id="' + RQ.id + '"]')) && (await textOf('.tp-q[data-request-id="' + RQ.id + '"]')).indexOf('window.__xss=21') >= 0 && (await noX()));
        await moveByMenu(V1.id, BX.id);
        const dl = await dlgText();
        check(P + 'XSS: окно переноса ТС с названием базы-XSS — текстом (буквально), не исполнено', dl.indexOf('window.__xss=11') >= 0 && (await noX()) && (await imgs()) === 0, dl.slice(0, 160));
        await k.click('#transportDlg [data-tp-act="dlgCancel"]'); await sleep(200);
        await setView('week', D10);
        check(P + 'доска «Неделя»: скролла страницы нет (внутренний скролл допустим только в .tp-scroll)', flat(await lay()), JSON.stringify(await lay()));
        check(P + 'XSS: неделя — чип с водителем/номером, название базы-XSS и ТС-XSS текстом', (await noX()) && (await imgs()) === 0 && (await count('.tp-chip[data-assign-id="' + AX.id + '"]')) === 1);
        await shot('s10_board_week_' + w);
        await backToBoard('day');
        // форма
        await openFormCtx({ mode: 'edit', requestId: RX.id });
        let dl2 = await dlgLay('#transportForm .tf-dlg');
        check(P + 'форма (правка заявки с маршрутом): скролла страницы нет, окно целиком в экране, внутреннего горизонтального скролла нет', dl2 && dl2.doc <= 1 && dl2.own <= 1 && dl2.left >= -1 && dl2.right <= 1, JSON.stringify(dl2));
        check(P + 'XSS в форме: поля заявки заполнены буквальным текстом, ТС-XSS и база-XSS в списке ТС — текстом, <img> нет', (await val(F('[data-tf-f="title"]'))).indexOf('window.__xss=21') >= 0 && (await val(F('[data-tf-f="subscriber"]'))).indexOf('window.__xss=22') >= 0 && (await val(F('[data-tf-f="address"]'))).indexOf('window.__xss=23') >= 0 && (await val(R(0, 0, '[data-tf-f="place"]'))).indexOf('window.__xss=25') >= 0 && (await noX()) && (await imgs()) === 0 && (await ev('[...document.querySelectorAll(' + q(B(0, '[data-tf-f="vehicle"] optgroup')) + ')].some(g => g.label.indexOf("window.__xss=11") >= 0)')));
        await shot('s10_form_' + w);
        // окно карты поверх формы
        await mapOpenFor(0, 1);
        const ml = await dlgLay(O + ' .tm-dlg');
        check(P + 'окно «На карте» поверх формы: скролла страницы нет, окно в экране' + (mobile ? ' и занимает весь экран' : ''), ml && ml.doc <= 1 && ml.own <= 1 && ml.left >= -1 && ml.right <= 1 && (!mobile || (await ev('(() => { const r = document.querySelector("#transportMapOverlay .tm-dlg").getBoundingClientRect(); return r.width >= window.innerWidth - 2 && r.height >= window.innerHeight - 2; })()'))), JSON.stringify(ml));
        await shot('s10_map_over_form_' + w);
        await key('Escape'); await sleep(200);
        await closeForm();
        // разделы
        await openSection('registry');
        check(P + 'реестр: скролла страницы нет; заявка с разметкой — текстом', flat(await lay()) && (await noX()) && (await imgs()) === 0 && (await textOf('.tr-req[data-request-id="' + RX.id + '"]')).indexOf('window.__xss=21') >= 0, JSON.stringify(await lay()));
        await shot('s10_registry_' + w);
        await openSection('directory');
        check(P + 'справочник: скролла страницы нет; база-XSS и ТС-XSS — текстом', flat(await lay()) && (await noX()) && (await imgs()) === 0 && (await textOf('.td-base[data-base-id="' + BX.id + '"]')).indexOf('window.__xss=11') >= 0, JSON.stringify(await lay()));
        await shot('s10_directory_' + w);
        await openSection('journal');
        await setv(SEC('journal') + ' [data-tj-field="entity_id"]', RX.id); await sleep(200); await waitFor('!TransportDirectory.__t.J.loading', 8000); await sleep(200);
        check(P + 'журнал: скролла страницы нет; запись request.create с разметкой в данных показана текстом (JSON), не исполнена', flat(await lay()) && (await noX()) && (await imgs()) === 0 && /window\.__xss=21/.test(await ev('[...document.querySelectorAll("#transportView .tj-pre")].map(e => e.textContent).join("\\n")')), JSON.stringify(await lay()));
        await shot('s10_journal_' + w);
        // viewer: карточка просмотра заявки на этой ширине
        await openBoard(viewer, { w, h, date: D10 });
        await openSection('registry');
        await k.click('.tr-req[data-request-id="' + RX.id + '"] .tr-head'); await sleep(400);
        const vl = await dlgLay('#transportRegView .tr-view, #transportRegView > div');
        check(P + 'viewer: карточка просмотра заявки — в экране, скролла нет; разметка — текстом', !!vl && vl.doc <= 1 && vl.left >= -1 && vl.right <= 1 && (await noX()) && (await imgs()) === 0 && (await textOf('#transportRegView')).indexOf('window.__xss=21') >= 0, JSON.stringify(vl));
        await shot('s10_viewer_card_' + w);
        await key('Escape'); await sleep(200);
        await setv(SEC('registry') + ' [data-tr-field="q"]', 'zzz-нет', 'input'); await sleep(300);
        await openSection('directory');
        check(P + 'viewer: справочник на этой ширине без горизонтального скролла', flat(await lay()), JSON.stringify(await lay()));
      }
    });

    // ==========================================================================================
    // ИТОГИ ЗА ВЕСЬ ПРОГОН
    // ==========================================================================================
    console.log('--- итоги за весь прогон ---');
    const full = !ONLY.length;
    const extAll = net.filter((r) => !isLocal(r.url) && !/^(Stylesheet|Font)$/.test(r.type || ''));
    check('весь прогон: наружу из браузера уходили только тайлы OSM (GET https://tile.openstreetmap.org/{z}/{x}/{y}.png); шрифты index.html — прежняя зависимость страницы, исключена по типу', extAll.every((r) => host(r.url) === TILE_HOST && r.method === 'GET' && /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(r.url)), extAll.filter((r) => host(r.url) !== TILE_HOST).slice(0, 3).map((r) => r.url).join(' '));
    check('весь прогон: нет запросов из браузера к CDN библиотек и напрямую к nominatim / osrm / photon / openrouteservice / valhalla', !net.some((r) => /unpkg|cdnjs|jsdelivr|nominatim|routing\.openstreetmap|photon|openrouteservice|valhalla/.test(r.url)));
    const allGeo = geoCalls();
    check('весь прогон: каждое обращение к геопрокси — POST api/transport_geo.php?action=search|reverse|route, тела — только {q} / {lat,lon} / {lat1,lon1,lat2,lon2}' + (full ? ' (≥ 8 обращений: проверка не пустая)' : ''), (!full || allGeo.length >= 8) && allGeo.every((c) => c.method === 'POST' && ((c.action === 'search' && Object.keys(c.body || {}).join() === 'q') || (c.action === 'reverse' && Object.keys(c.body || {}).sort().join() === 'lat,lon') || (c.action === 'route' && Object.keys(c.body || {}).sort().join() === 'lat1,lat2,lon1,lon2'))), allGeo.length);
    const geoBodies = allGeo.map((c) => JSON.stringify(c.body)).join('\n');
    const fAll = fakeLines(), fText = JSON.stringify(fAll);
    check('весь прогон: ни название заявки, ни абонент, ни адрес, ни комментарий (канарейки) не попали ни в запросы к прокси, ни в журнал поддельного внешнего сервиса' + (full ? ' (≥ 10 его запросов)' : ''), canText(geoBodies).length === 0 && canText(fText).length === 0 && (!full || fAll.length >= 10), canText(fText).join(',') + ' / ' + fAll.length);
    check('весь прогон: внешнему сервису не уходили Cookie и Referer браузера', fAll.every((l2) => !(l2.headers && (l2.headers.Cookie || l2.headers.cookie || l2.headers.Referer || l2.headers.referer))));
    check('нет необработанных исключений JS за весь прогон', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    check('нет необработанных отказов промисов и ошибок страницы за весь прогон (unhandledrejection / window.onerror, перехват на каждой загруженной странице)', jsReports.length === 0, jsReports.slice(0, 3).join(' | '));
    check('нет диалогов alert/confirm за весь прогон', cdp.dialogs.length === 0, JSON.stringify(cdp.dialogs));
    check('весь прогон: ни один <img onerror> из названий / абонентов / адресов / баз / ТС не исполнился ни на одной загруженной странице (перехват присваиваний window.__xss)', jsReports.filter((x) => /^xss-executed/.test(x)).length === 0, jsReports.filter((x) => /^xss-executed/.test(x)).join(' | '));
  } finally {
    env.cleanup();
    try { fake.kill(); } catch (e) { /* */ }
    try { fs.rmSync(tmpd, { recursive: true, force: true }); } catch (e) { /* */ }
  }
  check('data/app.db не изменена (sha1 до = после)', sha1(REAL_DB) === dbBefore);
}

main().then(() => {
  console.log('\nRESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch((e) => { console.log('FATAL ' + (e && e.stack || e)); console.log('\nRESULT: ' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1); });
