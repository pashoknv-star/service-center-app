#!/usr/bin/env node
// V10-T10 (Транспорт: окно «На карте», js/transport_map.js, window.TransportMap): сьют `transportmap`.
//
// Реальный headless Chromium по CDP + `php -S` на КОПИИ data/app.db (SC_APP_DB; data/app.db не меняется, проверяется sha1).
// Каркас — scripts/v6_accept_lib.js (как у transportboardui). Пароли в браузер не вводятся: cookie берётся запросом к api/login.php.
// Внешних обращений НЕТ: прокси api/transport_geo.php (T7) смотрит на ПОДДЕЛЬНЫЙ внешний сервис scripts/transport_geo_fake_upstream.php
// (потомок scripts/spike/v10_t4_fake_upstream.php: те же ответы, плюс режимы /dur<сек>/, /err500/, /slow/ … — нужны для округления
// и деградации) через TRANSPORT_GEO_CONFIG; серверу выставлены http(s)_proxy на закрытый порт. Тайлы tile.openstreetmap.org
// перехватываются на уровне CDP (Fetch) и подменяются локальной заглушкой (PNG) либо обрываются (режим «тайлы недоступны»);
// ВСЕ запросы страницы пишутся (Network.requestWillBeSent) — проверяется, что наружу из браузера уходят только тайлы.
//
// Что проверяется:
//   подключение  — Leaflet/transport_geo_round/transport_map подключены локально (без CDN), isAvailable(), форма ответа open();
//   открытие     — role=dialog + aria-modal + подпись, фокус в окне, карта Leaflet, атрибуция «© OpenStreetMap contributors» со ссылкой,
//                  тайлы только с tile.openstreetmap.org (без предзагрузки), при открытии запросов к прокси нет;
//   закрытие     — Esc, ×, подложка, «Отмена», handle.close(): onApply НЕ вызывается, фокус возвращается на кнопку-источник,
//                  нажатие внутри окна не «протекает» в document (глобальный «клик вне панели», Esc форм);
//   поиск        — только Enter / кнопка «Найти» (набор символов запросов не создаёт), защита от двойного запроса, список, единственный
//                  результат выбирается сам, «не найдено», отказ прокси на адрес (422) — без «нет связи»;
//   пин          — клик по карте, перетаскивание, один маркер, обратный геокод → название без улицы, ручное название не затирается,
//                  «вне населённых пунктов» + ближайший известный пункт;
//   расчёт       — км и минуты от предыдущей точки, округление вверх до 15 мин (110,3→120; 164,6→165; 368,2→375; <15→15; 0 → «точки совпадают»),
//                  «Подставить в маршрут» → leg {leg_km, leg_min_map, leg_min}, «Применить к точке» → point, независимость кнопок,
//                  без prev расчёта нет;
//   деградация   — 500 / не-JSON / таймаут прокси / клиентский таймаут / rate_limited (повтор) / 403 / сбой сети: сообщение
//                  «Нет связи с картой — введите значения вручную», «Подставить» скрыта, окно и ручное название работают; тайлы недоступны;
//   безопасность — разметка в названиях выводится текстом; в запросах к прокси только {q} / {lat,lon} / {lat1,lon1,lat2,lon2};
//                  заголовок окна и адреса из окна не уходят никуда;
//   доступность  — ловушка Tab (вперёд и назад), подписи кнопок и полей, управление с клавиатуры (Enter / Esc / Enter на карте);
//   вёрстка      — 375 и 1280 px без горизонтального скролла страницы, окно на весь экран на 375;
//   прочее       — нет исключений JS, прогноз длительности окном не меняется (в результате только point/leg), data/app.db не изменена.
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
const SHOTS = process.env.TRANSPORTMAP_SHOTS || '';
const OFFLINE = 'Нет связи с картой — введите значения вручную';
const TILE_HOST = 'tile.openstreetmap.org';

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
  Escape: { key: 'Escape', code: 'Escape', vk: 27 }, Enter: { key: 'Enter', code: 'Enter', vk: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 }, Space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
};

async function main() {
  if (!fs.existsSync(process.env.CHROME_BIN || path.join(os.homedir(), '.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell'))) {
    check('Chromium найден (CHROME_BIN / ~/.cache/ms-playwright)', false, 'нет браузера — сьют не может выполняться');
    return;
  }
  const dbBefore = sha1(REAL_DB);
  const tmpd = fs.mkdtempSync(path.join(os.tmpdir(), 'tm_'));
  const cfgFile = path.join(tmpd, 'geo.config.php'), fakeLog = path.join(tmpd, 'fake.jsonl');
  const fakePort = await L.freePort(), FAKE = 'http://127.0.0.1:' + fakePort, DEAD = 'http://127.0.0.1:9';
  const fakeEnv = Object.assign({}, process.env, { FAKE_LOG: fakeLog, PHP_CLI_SERVER_WORKERS: '4' });
  const fake = cp.spawn('php', ['-S', '127.0.0.1:' + fakePort, 'scripts/transport_geo_fake_upstream.php'], { env: fakeEnv, cwd: L.ROOT, stdio: 'ignore' });
  const writeCfg = (o) => {
    const base = Object.assign({ contact_email: 'tm-test@example.org', nominatim_url: FAKE, photon_url: DEAD, osrm_url: FAKE, ors_url: DEAD, valhalla_url: DEAD,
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
    const viewer = (await L.login(env.base, 'viewer_test')).join('; ');
    const resetGeo = (cfg) => { writeCfg(cfg); L.sql(env.tmpDb, 'delete from geo_cache;'); };

    const { cdp } = await env.openBrowser();
    const k = L.pageKit(cdp, env.base, SHOTS || process.env.TMPDIR || '/tmp');
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const shot = async (n) => { if (SHOTS) await k.shot(n); };
    const ev = (x, t) => cdp.ev(x, t);
    const q = (s) => JSON.stringify(s);
    const guard = async (label, fn) => { try { await fn(); } catch (e) { check('Сценарий «' + label + '» выполнен без сбоя теста', false, e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e); } };
    const waitFor = (expr, ms) => k.waitFor(expr, ms || 10000);

    // ---- сеть браузера: ВСЕ запросы страницы + подмена тайлов ----
    const net = [];
    let tileMode = 'ok';
    const PNG = tilePng().toString('base64');
    cdp.ws.addEventListener('message', (m) => {
      let d; try { d = JSON.parse(m.data); } catch (e) { return; }
      if (d.method === 'Network.requestWillBeSent') net.push({ id: d.params.requestId, url: d.params.request.url, method: d.params.request.method, post: d.params.request.postData || null, status: null, type: d.params.type });
      if (d.method === 'Network.responseReceived') { const r = net.find((x) => x.id === d.params.requestId); if (r) r.status = d.params.response.status; }
      if (d.method === 'Fetch.requestPaused') {
        const u = d.params.request.url, id = d.params.requestId;
        if (u.indexOf('https://' + TILE_HOST + '/') === 0) {
          if (tileMode === 'ok') cdp.send('Fetch.fulfillRequest', { requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }], body: PNG }).catch(() => {});
          else cdp.send('Fetch.failRequest', { requestId: id, errorReason: 'ConnectionFailed' }).catch(() => {});
        } else {   // шрифты Google из index.html и прочее внешнее — пустой ответ (сети нет); сам факт запроса уже записан выше
          cdp.send('Fetch.fulfillRequest', { requestId: id, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/css' }], body: '' }).catch(() => {});
        }
      }
    });
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: 'https://*' }] });
    const host = (u) => { try { return new URL(u).host; } catch (e) { return '?'; } };
    const isLocal = (u) => /^(http:\/\/127\.0\.0\.1[:/]|data:|blob:|about:)/.test(u);
    const geoCalls = (from) => net.slice(from || 0).filter((r) => /\/api\/transport_geo\.php/.test(r.url)).map((r) => ({ action: (r.url.match(/action=(\w+)/) || [])[1], body: r.post ? JSON.parse(r.post) : null, method: r.method, status: r.status }));
    const tiles = (from) => net.slice(from || 0).filter((r) => host(r.url) === TILE_HOST);
    const fakeLines = () => (fs.existsSync(fakeLog) ? fs.readFileSync(fakeLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    const keysOf = (o) => (o ? Object.keys(o).sort().join(',') : 'null');

    // ---- помощники страницы ----
    const exists = (sel) => ev('!!document.querySelector(' + q(sel) + ')');
    const count = (sel) => ev('document.querySelectorAll(' + q(sel) + ').length');
    const textOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.textContent : null; })()');
    const valOf = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.value : null; })()');
    const attrOf = (sel, a) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return e ? e.getAttribute(' + q(a) + ') : null; })()');
    const vis = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); if (!e || !e.getClientRects().length) return false; const s = getComputedStyle(e); return s.visibility !== "hidden" && s.display !== "none"; })()');
    const enabled = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); return !!(e && !e.disabled); })()');
    const O = '#transportMapOverlay';
    const T = (n) => O + ' [data-tm="' + n + '"]';
    const overlayOpen = () => exists(O);
    const focusInside = () => ev('(() => { const o = document.querySelector("#transportMapOverlay"); return !!(o && o.contains(document.activeElement)); })()');
    const activeInfo = () => ev('(() => { const a = document.activeElement; return a ? (a.getAttribute("data-tm") || a.id || a.tagName) : null; })()');
    const applies = () => ev('window.__ap');
    const sessionPin = () => ev('(() => { const s = TransportMap.__t.S(); return s && s.pin ? { lat: s.pin.lat, lon: s.pin.lon } : null; })()');
    const idle = () => waitFor('!TransportMap.__t.isBusy()', 15000);
    const near = (a, b, d) => typeof a === 'number' && Math.abs(a - b) <= (d || 1e-4);

    async function key(name, mods) {
      const d = KEYS[name];
      const p = { key: d.key, code: d.code, windowsVirtualKeyCode: d.vk, modifiers: mods || 0 };
      await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, p, d.text ? { text: d.text } : {}));
      await cdp.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, p));
      await sleep(60);
    }
    async function typeChars(text) {   // посимвольный набор: keyDown с text, как с настоящей клавиатуры
      for (const ch of text) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
        await sleep(25);
      }
    }
    const clearField = (sel) => ev('(() => { const e = document.querySelector(' + q(sel) + '); e.focus(); e.value = ""; e.dispatchEvent(new Event("input", { bubbles: true })); })()');
    async function typeInto(sel, text) { await clearField(sel); await typeChars(text); }

    async function loadPage(ck, w, h, mobile) {
      await k.size(w || 1280, h || 900, !!mobile);
      await k.load(ck.split('; '));
      await ev('(() => { window.__docClicks = 0; window.__docEsc = 0; window.__docKeys = 0; document.addEventListener("click", () => { window.__docClicks++; });' +
        ' document.addEventListener("keydown", (e) => { window.__docKeys++; if (e.key === "Escape") window.__docEsc++; }); return true; })()');
    }
    // открыть окно как форма: фокус на «кнопке-источнике», onApply складывает результаты в window.__ap
    async function openWin(o) {
      await ev('(() => { window.__ap = []; let b = document.getElementById("tmSrc"); if (!b) { b = document.createElement("button"); b.id = "tmSrc"; b.textContent = "📍 На карте"; b.style.cssText = "position:fixed;left:2px;top:2px;z-index:1"; document.body.appendChild(b); } b.focus();' +
        ' window.__h = TransportMap.open(Object.assign({}, ' + JSON.stringify(o) + ', { onApply: (r) => window.__ap.push(JSON.parse(JSON.stringify(r))) })); return typeof window.__h; })()');
      const ok = await waitFor('!!document.querySelector("#transportMapOverlay .leaflet-container")', 8000);
      await sleep(250);
      return ok;
    }
    async function ensureClosed() {
      if (await overlayOpen().catch(() => false)) { await ev('window.__h && window.__h.close()').catch(() => {}); await sleep(100); }
    }
    async function clickMap(lat, lon, zoom) {
      await ev('TransportMap.__t.S().map.setView([' + lat + ', ' + lon + '], ' + (zoom || 9) + ', { animate: false }), true');
      await sleep(120);
      const r = await k.rect(T('map'));
      await k.clickXY(r.x, r.y);
      await sleep(150);
    }
    const PREV = { place: 'Междуреченский', lat: 59.59248, lon: 65.90851 };
    const URAI = { lat: 60.12912, lon: 64.80363 };
    const TITLE_CANARY = 'канарейка-ЗАГОЛОВОК';
    const base = { point: { place: 'Кондинское', lat: null, lon: null }, prev: PREV, title: 'Остановка 2 · ' + TITLE_CANARY };
    const stubFetch = (js) => ev('(() => { if (!window.__fetch0) window.__fetch0 = window.fetch; window.fetch = ' + js + '; return true; })()');
    const unstubFetch = () => ev('(() => { if (window.__fetch0) { window.fetch = window.__fetch0; } return true; })()');
    const setCfg = (o) => ev('Object.assign(TransportMap.__t.cfg, ' + JSON.stringify(o) + ')');
    const DEF_CFG = { timeoutMs: 8000, rateRetryMs: 1200 };
    const normText = (s) => (s || '').replace(/\s+/g, ' ').trim();
    const warnText = async () => ((await vis(T('warn'))) ? normText(await textOf(T('warn'))) : '');   // только ВИДИМОЕ сообщение

    // ==========================================================================================
    // 1. ПОДКЛЮЧЕНИЕ
    // ==========================================================================================
    console.log('--- подключение ---');
    await guard('подключение', async () => {
      const html = fs.readFileSync(path.join(L.ROOT, 'index.html'), 'utf8');
      const iT = html.indexOf('<script src="js/transport.js"></script>');
      const tags = ['<link rel="stylesheet" href="js/vendor/leaflet/leaflet.css">', '<script src="js/vendor/leaflet/leaflet.js"></script>', '<script src="js/transport_geo_round.js"></script>', '<script src="js/transport_map.js"></script>'];
      tags.forEach((t, i) => check('index.html: подключено локально — ' + t, html.indexOf(t) > 0, ''));
      check('index.html: новые теги стоят рядом с js/transport.js (в пределах 700 знаков)', iT > 0 && tags.every((t) => Math.abs(html.indexOf(t) - iT) < 700), tags.map((t) => html.indexOf(t) - iT).join(','));
      check('index.html: Leaflet не тянется с CDN (unpkg / cdnjs / jsdelivr / tile-хост в разметке нет)', !/unpkg\.com|cdnjs|jsdelivr|leaflet[^"']*\.(js|css)["'][^>]*https?:/.test(html) && !/src="https?:[^"]*leaflet/i.test(html));
      check('js/transport_map.js существует', fs.existsSync(path.join(L.ROOT, 'js/transport_map.js')));
      await loadPage(admin);
      check('window.L (Leaflet 1.9.4) загружен локально', (await ev('!!(window.L && L.version)')) && (await ev('L.version')) === '1.9.4');
      check('window.TransportGeoRound.legMinMap доступен', await ev('!!(window.TransportGeoRound && typeof TransportGeoRound.legMinMap === "function")'));
      check('window.TransportMap: isAvailable() и open() — функции', await ev('typeof (window.TransportMap && TransportMap.isAvailable) === "function" && typeof TransportMap.open === "function"'));
      check('TransportMap.isAvailable() === true', (await ev('window.TransportMap && TransportMap.isAvailable()')) === true);
      check('загрузка страницы: к прокси карты запросов нет (карта создаётся лениво)', geoCalls().length === 0);
      check('загрузка страницы: тайлов OSM не запрашивалось (карта лениво, без предзагрузки)', tiles().length === 0, tiles().length);
      const lh = await ev('(() => { const h = TransportMap.open({ point: { place: "", lat: null, lon: null }, prev: null, onApply() {} }); const ok = !!h && typeof h.close === "function"; h.close(); return ok; })()');
      check('open() возвращает объект с close(); close() сразу после open() безопасен', lh === true);
      await sleep(200);
      check('после open()+close() окна в DOM нет', !(await overlayOpen()));
      const noL = await ev('(() => { const L0 = window.L; window.L = undefined; const a = TransportMap.isAvailable(); let h = null, err = null; try { h = TransportMap.open({ point: { place: "", lat: null, lon: null }, prev: null, onApply() {} }); } catch (e) { err = String(e); } window.L = L0; return { a, err, hasClose: !!(h && typeof h.close === "function"), dom: !!document.getElementById("transportMapOverlay") }; })()');
      check('без Leaflet isAvailable() === false', noL.a === false, JSON.stringify(noL));
      check('без Leaflet open() не бросает, окно не создаётся, close() есть', !noL.err && noL.hasClose && !noL.dom, JSON.stringify(noL));
    });

    // ==========================================================================================
    // 2. ОТКРЫТИЕ
    // ==========================================================================================
    console.log('--- открытие окна ---');
    await guard('открытие', async () => {
      await ensureClosed();
      const n0 = net.length, f0 = fakeLines().length;
      const okOpen = await openWin(base);
      check('окно открылось: есть контейнер карты Leaflet', okOpen);
      check('overlay #transportMapOverlay есть, он один', (await count(O)) === 1);
      check('role="dialog"', (await attrOf(O + ' .tm-dlg', 'role')) === 'dialog');
      check('aria-modal="true"', (await attrOf(O + ' .tm-dlg', 'aria-modal')) === 'true');
      const lab = await attrOf(O + ' .tm-dlg', 'aria-labelledby');
      check('aria-labelledby указывает на заголовок с переданным title', !!lab && (await textOf('#' + lab)) === base.title, lab);
      check('фокус внутри окна (на поле поиска)', (await focusInside()) && (await activeInfo()) === 'q', await activeInfo());
      check('поле поиска заполнено названием точки (запроса при этом нет)', (await valOf(T('q'))) === 'Кондинское' && geoCalls(n0).length === 0);
      check('поле «Название точки» заполнено', (await valOf(T('name'))) === 'Кондинское');
      check('карта: .leaflet-container и панель тайлов', (await exists(O + ' .leaflet-container')) && (await exists(O + ' .leaflet-tile-pane')));
      check('кнопки масштаба Leaflet есть', (await count(O + ' .leaflet-control-zoom a')) === 2);
      const attr = await ev('(() => { const a = document.querySelector("#transportMapOverlay .leaflet-control-attribution"); if (!a) return null; const l = [...a.querySelectorAll("a")].find((x) => /openstreetmap\\.org\\/copyright/.test(x.href)); return { text: a.textContent.replace(/\\s+/g, " "), href: l ? l.href : null, rel: l ? l.rel : null, shown: a.getClientRects().length > 0 }; })()');
      check('атрибуция «© OpenStreetMap contributors» на месте и видна', !!attr && /© OpenStreetMap contributors/.test(attr.text) && attr.shown, JSON.stringify(attr));
      check('атрибуция — ссылка на openstreetmap.org/copyright (https)', !!attr && attr.href === 'https://www.openstreetmap.org/copyright', attr && attr.href);
      await waitFor('document.querySelectorAll("#transportMapOverlay .leaflet-tile-loaded").length > 0', 5000);
      const tl = tiles(n0);
      check('тайлы запрошены (карта показывает подложку)', tl.length > 0, tl.length);
      check('тайлы — только https://tile.openstreetmap.org/{z}/{x}/{y}.png, метод GET', tl.every((r) => /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(r.url) && r.method === 'GET'), tl.slice(0, 3).map((r) => r.url).join(' '));
      check('без предзагрузки: на открытие ушло не более 20 тайлов', tl.length <= 20, tl.length);
      check('при открытии (нет координат точки) запросов к прокси нет', geoCalls(n0).length === 0);
      check('при открытии запросов к поддельному внешнему сервису нет', fakeLines().length === f0);
      check('«Применить к точке» неактивна, пока точка не поставлена', !(await enabled(T('apply'))));
      check('«Подставить в маршрут» нет, пока нет расчёта', !(await vis(T('leg'))));
      check('расчёт: подсказка «поставьте точку», расчёта нет', /Поставьте точку/.test((await textOf(T('calc'))) || ''), await textOf(T('calc')));
      check('сообщения «нет связи» нет', !(await vis(T('warn'))));
      check('подпись про населённый пункт без улицы и дома есть в окне', /без улицы и дома/.test((await textOf(O + ' .tm-dlg')) || ''));
      check('горячие подсказки: клик, перетаскивание, Esc', /клик/.test((await textOf(O)) || '') && /Esc/.test((await textOf(O)) || ''));
      await shot('01_open_1280');
    });

    // ==========================================================================================
    // 3. ЗАКРЫТИЕ
    // ==========================================================================================
    console.log('--- закрытие окна ---');
    await guard('закрытие', async () => {
      await ensureClosed();
      check('окно открылось для проверки закрытия', await openWin(base));
      await ev('window.__docEsc = 0; window.__docClicks = 0');
      await key('Escape');
      check('Esc закрывает окно', !(await overlayOpen()));
      check('Esc: onApply не вызывался', (await applies()).length === 0);
      check('Esc: фокус вернулся на кнопку-источник', (await ev('document.activeElement && document.activeElement.id')) === 'tmSrc');
      check('Esc не «протекает» в document (формы под окном не закрываются)', (await ev('window.__docEsc')) === 0);

      await openWin(base);
      await k.click(T('close'));
      check('× закрывает окно, onApply не вызывался', !(await overlayOpen()) && (await applies()).length === 0);
      check('×: фокус вернулся на кнопку-источник', (await ev('document.activeElement && document.activeElement.id')) === 'tmSrc');

      await openWin(base);
      const rr = await ev('(() => { const r = document.querySelector("#transportMapOverlay").getBoundingClientRect(); return { w: r.width, h: r.height }; })()');
      await k.clickXY(4, rr.h - 4);
      await sleep(200);
      check('клик по подложке закрывает окно, onApply не вызывался', !(await overlayOpen()) && (await applies()).length === 0);
      check('подложка: фокус вернулся на кнопку-источник', (await ev('document.activeElement && document.activeElement.id')) === 'tmSrc');

      await openWin(base);
      const dr = await k.rect(O + ' .tm-dlg');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dr.x, y: dr.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: dr.x, y: dr.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 4, y: 4, button: 'left', buttons: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 4, y: 4, button: 'left', clickCount: 1 });
      await sleep(250);
      check('нажали внутри окна, отпустили на подложке (протяжка карты) — окно НЕ закрывается', await overlayOpen());
      await ev('window.__docClicks = 0');
      await k.click(O + ' .tm-title');
      check('клик внутри окна не закрывает его', await overlayOpen());
      check('клик внутри окна не доходит до document (глобальный «клик вне панели» не срабатывает)', (await ev('window.__docClicks')) === 0, await ev('window.__docClicks'));
      await k.click(T('cancel'));
      check('«Отмена» закрывает окно, onApply не вызывался', !(await overlayOpen()) && (await applies()).length === 0);

      await openWin(base);
      await ev('window.__h.close()');
      await sleep(150);
      check('handle.close() закрывает окно', !(await overlayOpen()));
      const dbl = await ev('(() => { try { window.__h.close(); window.__h.close(); return "ok"; } catch (e) { return String(e); } })()');
      check('повторный close() безопасен', dbl === 'ok', dbl);
      check('handle.close(): onApply не вызывался', (await applies()).length === 0);

      await openWin(base);
      await ev('window.__h1 = window.__h; window.__h2 = TransportMap.open({ point: { place: "Другая", lat: null, lon: null }, prev: null, title: "Вторая", onApply() {} });');
      await sleep(400);
      check('повторный open() при открытом окне: окно одно (старое закрыто)', (await count(O)) === 1 && (await textOf(O + ' .tm-title')) === 'Вторая');
      await ev('window.__h1.close()');
      check('close() устаревшего handle не закрывает новое окно', await overlayOpen());
      await ev('window.__h2.close()');
      await sleep(100);
      check('close() актуального handle закрывает окно', !(await overlayOpen()));
      check('после закрытия карта Leaflet убрана из DOM (нет утечки контейнеров)', (await count('.leaflet-container')) === 0);
    });

    // ==========================================================================================
    // 4. ПОИСК
    // ==========================================================================================
    console.log('--- поиск населённого пункта ---');
    await guard('поиск', async () => {
      resetGeo();
      await ensureClosed();
      await openWin(base);
      const n0 = net.length, f0 = fakeLines().length;
      await typeInto(T('q'), 'Урай');
      await sleep(900);
      check('набор символов в поле поиска не создаёт запросов к прокси (нет автодополнения)', geoCalls(n0).length === 0 && (await valOf(T('q'))) === 'Урай', geoCalls(n0).length);
      check('набор символов не создаёт запросов к внешнему сервису', fakeLines().length === f0);
      await key('Enter');
      await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length > 0', 8000);
      await idle();
      let gc = geoCalls(n0);
      check('Enter: ровно один запрос к прокси, действие search', gc.length === 1 && gc[0].action === 'search' && gc[0].method === 'POST', JSON.stringify(gc));
      check('тело запроса поиска — только {q:"Урай"}', gc.length === 1 && keysOf(gc[0].body) === 'q' && gc[0].body.q === 'Урай', JSON.stringify(gc[0] && gc[0].body));
      const n1 = await count(T('result'));
      check('список результатов: 2 пункта «Урай» (ХМАО первым, дубль-административная единица убран прокси)', n1 === 2, n1);
      const r0 = (await textOf(T('result'))) || '';
      check('первый результат: название и регион (ХМАО), без улиц и индексов', /Урай/.test(r0) && /Ханты-Мансийский/.test(r0) && !/Ленина|628285/.test(r0), r0);
      check('результаты — кнопки (доступны с клавиатуры)', (await ev('[...document.querySelectorAll("#transportMapOverlay [data-tm=result]")].every((b) => b.tagName === "BUTTON")')) === true);
      check('пока результат не выбран, пина нет', (await sessionPin()) === null);
      await shot('02_search_results_1280');
      const n2 = net.length;
      await k.click(O + ' [data-tm=result]', 0);
      await idle();
      const p = await sessionPin();
      check('выбор результата ставит пин в координаты результата (60,12912; 64,80363)', !!p && near(p.lat, 60.12912) && near(p.lon, 64.80363), JSON.stringify(p));
      check('поле «Название точки» = название из результата', (await valOf(T('name'))) === 'Урай');
      check('координаты показаны в панели точки', /60[.,]12912/.test((await textOf(T('coords'))) || '') && /64[.,]80363/.test((await textOf(T('coords'))) || ''), await textOf(T('coords')));
      check('маркер ровно один', (await count(O + ' .leaflet-marker-icon.tm-pin-b')) === 1);
      const z = await ev('TransportMap.__t.S().map.getZoom()');
      check('карта приблизилась к найденному пункту (масштаб не меньше 8)', z >= 8, z);
      gc = geoCalls(n2);
      check('выбор результата поиска НЕ вызывает обратный геокод (название уже известно)', gc.every((c) => c.action !== 'reverse'), JSON.stringify(gc.map((c) => c.action)));
      check('выбор результата → один запрос расчёта маршрута от предыдущей точки', gc.length === 1 && gc[0].action === 'route', JSON.stringify(gc.map((c) => c.action)));
      check('тело запроса маршрута — только {lat1, lon1, lat2, lon2}', gc.length === 1 && keysOf(gc[0].body) === 'lat1,lat2,lon1,lon2', JSON.stringify(gc[0] && gc[0].body));
      check('маршрут: из предыдущей точки в найденную', gc.length === 1 && near(gc[0].body.lat1, PREV.lat) && near(gc[0].body.lon1, PREV.lon) && near(gc[0].body.lat2, 60.12912) && near(gc[0].body.lon2, 64.80363), JSON.stringify(gc[0] && gc[0].body));

      // кнопка «Найти»
      const n3 = net.length;
      await typeInto(T('q'), 'Советский');
      check('«Найти» доступна', await enabled(T('search')));
      await k.click(T('search'));
      await idle();
      await sleep(200);
      gc = geoCalls(n3).filter((c) => c.action === 'search');
      check('кнопка «Найти»: один запрос search {q:"Советский"}', gc.length === 1 && gc[0].body.q === 'Советский' && keysOf(gc[0].body) === 'q', JSON.stringify(gc));
      const p2 = await sessionPin();
      check('единственный результат выбирается сам: пин на Советском (61,358; 63,562)', !!p2 && near(p2.lat, 61.35802) && near(p2.lon, 63.56218), JSON.stringify(p2));
      check('название точки = «Советский» (префикс «городское поселение» не показан)', (await valOf(T('name'))) === 'Советский', await valOf(T('name')));
      await ev('TransportMap.__t.S().map.setView([61.358, 63.562], 9, { animate: false }), true');

      // пустой ввод
      const n4 = net.length;
      await clearField(T('q'));
      await key('Enter');
      await sleep(300);
      check('пустой ввод: запроса нет, подсказка «Введите название»', geoCalls(n4).length === 0 && /Введите название/.test((await textOf(T('results'))) || ''), await textOf(T('results')));

      // «не найдено»
      const n5 = net.length;
      await typeInto(T('q'), 'Нигдевия');
      await key('Enter');
      await idle();
      await waitFor('/Ничего не найдено/.test((document.querySelector("#transportMapOverlay [data-tm=results]") || {}).textContent || "")', 6000);
      check('«не найдено»: сообщение, пин не двигается, «нет связи» не показывается', /Ничего не найдено/.test((await textOf(T('results'))) || '') && !(await vis(T('warn'))) && geoCalls(n5).length === 1);

      // адрес в поле поиска: прокси отказывает (422), наружу ничего не уходит
      const n6 = net.length, f6 = fakeLines().length;
      await typeInto(T('q'), 'ул. Ленина 5');
      await key('Enter');
      await idle();
      await sleep(300);
      gc = geoCalls(n6);
      check('адрес в поиске: запрос дошёл только до нашего прокси, он ответил отказом (422)', gc.length === 1 && gc[0].action === 'search', JSON.stringify(gc));
      check('адрес в поиске: к внешнему сервису запроса НЕ было', fakeLines().length === f6);
      check('адрес в поиске: подсказка «только название населённого пункта», это не «нет связи»', /только название|без улицы/.test((await textOf(T('results'))) || '') && !(await vis(T('warn'))), await textOf(T('results')));

      // защита от двойного запроса: медленный сервис, два Enter подряд
      resetGeo({ nominatim_url: FAKE + '/slow', timeout_search_ms: 8000 });
      await setCfg({ timeoutMs: 9000 });
      const n7 = net.length;
      await typeInto(T('q'), 'Урай');
      await key('Enter');
      await sleep(120);
      check('во время запроса кнопка «Найти» заблокирована, виден индикатор загрузки', !(await enabled(T('search'))) && (await vis(T('status'))), await textOf(T('status')));
      await key('Enter');
      await key('Enter');
      await ev('document.querySelector("#transportMapOverlay [data-tm=search]").click()');
      await ev('document.querySelector("#transportMapOverlay form").requestSubmit()');   // обходит заблокированную кнопку: защита должна быть и в самой функции поиска
      await sleep(300);
      check('двойной Enter / клик по кнопке во время запроса не создают второго запроса', geoCalls(n7).filter((c) => c.action === 'search').length === 1, geoCalls(n7).length);
      await ev('(() => { const e = document.querySelector("#transportMapOverlay [data-tm=name]"); e.focus(); return true; })()');
      await typeChars('Ж');
      check('во время запроса интерфейс отзывчив: в «Название точки» можно печатать', /Ж$/.test(await valOf(T('name'))));
      await idle();
      await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length > 0', 8000);
      check('после ответа кнопка «Найти» снова доступна, индикатор погас', (await enabled(T('search'))) && !(await vis(T('status'))), await textOf(T('status')));
      await setCfg(DEF_CFG);
      await ensureClosed();
    });

    // ==========================================================================================
    // 5. ПИН: клик, перетаскивание, обратный геокод
    // ==========================================================================================
    console.log('--- пин: клик, перетаскивание, обратный геокод ---');
    await guard('пин', async () => {
      resetGeo();
      await openWin(base);
      const n0 = net.length;
      await clickMap(60.3, 65.1, 9);
      await idle();
      let p = await sessionPin();
      check('клик по карте ставит пин в координаты клика (центр карты 60,3; 65,1; пять знаков)', !!p && near(p.lat, 60.3, 0.01) && near(p.lon, 65.1, 0.01), JSON.stringify(p));
      check('координаты округлены до 5 знаков', !!p && String(p.lat).replace(/^-?\d+\.?/, '').length <= 5 && String(p.lon).replace(/^-?\d+\.?/, '').length <= 5, JSON.stringify(p));
      check('маркер ровно один, он перетаскиваемый', (await count(O + ' .leaflet-marker-icon.tm-pin-b')) === 1 && (await ev('TransportMap.__t.S().marker.dragging.enabled()')) === true);
      let gc = geoCalls(n0);
      check('клик → один обратный геокод и один расчёт маршрута', gc.filter((c) => c.action === 'reverse').length === 1 && gc.filter((c) => c.action === 'route').length === 1 && gc.length === 2, JSON.stringify(gc.map((c) => c.action)));
      const rv = gc.find((c) => c.action === 'reverse');
      check('тело обратного геокода — только {lat, lon}', !!rv && keysOf(rv.body) === 'lat,lon' && near(rv.body.lat, p.lat) && near(rv.body.lon, p.lon), JSON.stringify(rv && rv.body));
      check('панель: «Ближайший населённый пункт: Урай» (без улицы и дома)', /Ближайший населённый пункт: Урай/.test(normText(await textOf(T('rev')))) && !/Ленина|628285/.test((await textOf(O)) || ''), normText(await textOf(T('rev'))));
      check('название точки подставлено из обратного геокода (оно не было правлено вручную)', (await valOf(T('name'))) === 'Урай', await valOf(T('name')));
      check('«Применить к точке» стала доступна', await enabled(T('apply')));

      // второй клик — пин переносится, не добавляется
      await clickMap(60.9, 64.2, 9);
      await idle();
      const p2 = await sessionPin();
      check('второй клик переносит тот же пин (маркер по-прежнему один)', !!p2 && near(p2.lat, 60.9, 0.01) && (await count(O + ' .leaflet-marker-icon.tm-pin-b')) === 1, JSON.stringify(p2));

      // перетаскивание маркера
      const n1 = net.length;
      await ev('TransportMap.__t.S().map.setView([' + p2.lat + ', ' + p2.lon + '], 9, { animate: false }), true');
      await sleep(150);
      const mr = await k.rect(O + ' .leaflet-marker-icon.tm-pin-b');
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mr.x, y: mr.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mr.x, y: mr.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 8; i++) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: mr.x + i * 12, y: mr.y + i * 6, button: 'left', buttons: 1 });
      await sleep(80);
      const dur = await ev('TransportMap.__t.S().pin');
      check('пока пин тянут, запросов нет (запрос — по отпусканию)', geoCalls(n1).length === 0, geoCalls(n1).length);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mr.x + 96, y: mr.y + 48, button: 'left', clickCount: 1 });
      await sleep(250);
      await idle();
      const p3 = await sessionPin();
      check('перетаскивание сдвинуло пин (долгота выросла, широта уменьшилась)', !!p3 && p3.lon > p2.lon + 0.01 && p3.lat < p2.lat - 0.005, JSON.stringify([p2, p3]));
      check('панель координат обновилась после перетаскивания', (await textOf(T('coords'))).indexOf(String(p3.lat).replace('.', ',')) >= 0 || (await textOf(T('coords'))).indexOf(String(p3.lat)) >= 0, await textOf(T('coords')));
      gc = geoCalls(n1);
      check('перетаскивание → один обратный геокод и один расчёт', gc.filter((c) => c.action === 'reverse').length === 1 && gc.filter((c) => c.action === 'route').length === 1, JSON.stringify(gc.map((c) => c.action)));
      check('координаты в запросе перетаскивания совпадают с новым положением пина', gc.length >= 1 && near(gc[0].body.lat !== undefined ? gc[0].body.lat : gc[0].body.lat2, p3.lat, 1e-4), JSON.stringify(gc[0] && gc[0].body));
      check('одиночный клик после перетаскивания не ставит второй пин (Leaflet подавляет click)', (await count(O + ' .leaflet-marker-icon.tm-pin-b')) === 1);

      // ручное название не затирается
      await ev('(() => { const e = document.querySelector("#transportMapOverlay [data-tm=name]"); e.focus(); e.select(); return true; })()');
      await typeChars('Мой посёлок');
      await clickMap(60.45, 66.0, 9);
      await idle();
      check('название, введённое вручную, не затирается новым обратным геокодом', (await valOf(T('name'))) === 'Мой посёлок', await valOf(T('name')));
      const useBtn = await exists(T('use-rev'));
      check('вместо этого предлагается кнопка «Взять название» из карты', useBtn && /Взять название/.test((await textOf(T('use-rev'))) || ''));
      if (useBtn) { await k.click(T('use-rev')); }
      check('«Взять название» подставляет название из обратного геокода', (await valOf(T('name'))) === 'Урай', await valOf(T('name')));

      // вне населённых пунктов
      await clickMap(5.0, 60.0, 6);
      await idle();
      const rev = normText(await textOf(T('rev')));
      check('«в поле»: «Вне населённых пунктов» и район (Кондинский район)', /Вне населённых пунктов/.test(rev) && /Кондинский район/.test(rev), rev);
      check('«в поле»: предложен ближайший известный пункт с расстоянием (км)', /Междуреченский/.test(rev) && /км/.test(rev), rev);
      check('«в поле»: название точки не затёрто пустым значением', (await valOf(T('name'))).length > 0);
      check('«в поле»: «Применить к точке» доступна (координаты есть, название — введённое/прежнее)', await enabled(T('apply')));
      await shot('03_pin_field_1280');
      if (await exists(T('use-known'))) await k.click(T('use-known'));
      check('«Взять название» известного пункта подставляет «Междуреченский»', (await valOf(T('name'))) === 'Междуреченский', await valOf(T('name')));
      await ensureClosed();
    });

    // ==========================================================================================
    // 6. РАСЧЁТ ПО КАРТЕ, ОКРУГЛЕНИЕ, «ПОДСТАВИТЬ В МАРШРУТ», «ПРИМЕНИТЬ К ТОЧКЕ»
    // ==========================================================================================
    console.log('--- расчёт по карте и применение ---');
    await guard('расчёт', async () => {
      const cases = [
        { dur: 6618, raw: '110,3', min: 120, name: '110,3 → 120' },
        { dur: 9876, raw: '164,6', min: 165, name: '164,6 → 165' },
        { dur: 22092, raw: '368,2', min: 375, name: '368,2 → 375' },
        { dur: 100, raw: '1,7', min: 15, name: 'положительное < 15 → 15' },
        { dur: 900, raw: '15', min: 15, name: '15,0 → 15 (граница)' },
        { dur: 901, raw: '15', min: 30, name: '15,02 → 30 (граница: секунды вверх)' },
      ];
      for (const c of cases) {
        resetGeo({ osrm_url: FAKE + '/dur' + c.dur });
        await openWin(base);
        await clickMap(60.3, 65.1, 9);
        await idle();
        const calc = normText(await textOf(T('calc')));
        check('расчёт «' + c.name + '»: показано «124,3 км», «' + c.raw + ' мин» по карте, «' + c.min + ' мин» после округления', /124,3 км/.test(calc) && calc.indexOf(c.raw + ' мин') >= 0 && new RegExp('Округление вверх до 15 мин: ' + c.min + ' мин').test(calc), calc);
        check('расчёт «' + c.name + '»: кнопка «Подставить в маршрут» видна', await vis(T('leg')));
        await k.click(T('leg'));
        const ap = await applies();
        check('«Подставить в маршрут» → onApply({point: null, leg:{leg_km:124.3, leg_min_map:' + c.min + ', leg_min:' + c.min + '}}) — «' + c.name + '»',
          ap.length === 1 && ap[0].point === null && !!ap[0].leg && ap[0].leg.leg_km === 124.3 && ap[0].leg.leg_min_map === c.min && ap[0].leg.leg_min === c.min, JSON.stringify(ap));
        if (c.dur === 6618) {
          check('результат содержит только point и leg (прогноз длительности окно не трогает)', keysOf(ap[0]) === 'leg,point' && keysOf(ap[0].leg) === 'leg_km,leg_min,leg_min_map', JSON.stringify(ap[0]));
          check('«Подставить в маршрут» не закрывает окно (точку ещё можно применить)', await overlayOpen());
          check('после подстановки показана отметка и кнопка «Отмена» стала «Закрыть»', /Подставлено в маршрут/.test((await textOf(O)) || '') && /Закрыть/.test((await textOf(T('cancel'))) || ''), await textOf(T('cancel')));
          check('после «Подставить» фокус остался в окне', await focusInside());
          await shot('04_calc_1280');
          // теперь «Применить к точке» — второй, независимый вызов
          await k.click(T('apply'));
          const ap2 = await applies();
          check('«Применить к точке» → второй независимый вызов onApply({point:{place, lat, lon}, leg: null})', ap2.length === 2 && ap2[1].leg === null && !!ap2[1].point && ap2[1].point.place === 'Урай' && near(ap2[1].point.lat, 60.3, 0.01) && near(ap2[1].point.lon, 65.1, 0.01), JSON.stringify(ap2[1]));
          check('point содержит ровно place, lat, lon', keysOf(ap2[1].point) === 'lat,lon,place');
          check('«Применить к точке» закрывает окно', !(await overlayOpen()));
          check('после применения фокус вернулся на кнопку-источник', (await ev('document.activeElement && document.activeElement.id')) === 'tmSrc');
        } else {
          await ensureClosed();
        }
      }

      // нулевой перегон
      resetGeo({ osrm_url: FAKE + '/dur0' });
      await openWin(base);
      await clickMap(60.3, 65.1, 9);
      await idle();
      const c0 = normText(await textOf(T('calc')));
      check('перегон 0 с: «точки совпадают», кнопки «Подставить» нет', /точки совпадают/.test(c0) && !(await vis(T('leg'))), c0);
      await ensureClosed();

      // другая дистанция
      resetGeo({ osrm_url: FAKE + '/dist5000/dur600' });
      await openWin(base);
      await clickMap(60.3, 65.1, 9);
      await idle();
      const cs = normText(await textOf(T('calc')));
      check('перегон 5 км / 10 мин: «5 км», «Округление вверх до 15 мин: 15 мин», подсказка «меньше шага»', /5 км/.test(cs) && /Округление вверх до 15 мин: 15 мин/.test(cs) && /меньше шага/.test(cs), cs);
      await k.click(T('leg'));
      const ap = await applies();
      check('перегон 5 км: leg {5; 15; 15}', ap.length === 1 && ap[0].leg.leg_km === 5 && ap[0].leg.leg_min === 15 && ap[0].leg.leg_min_map === 15, JSON.stringify(ap));
      check('по прямой показан ориентир (км по прямой), считается без внешнего запроса', /по прямой/.test(cs));
      await ensureClosed();

      // «Применить к точке» сама по себе не отдаёт leg
      resetGeo();
      await openWin(base);
      await clickMap(60.3, 65.1, 9);
      await idle();
      await k.click(T('apply'));
      const apA = await applies();
      check('«Применить к точке» без «Подставить»: leg = null (расчёт сам не подставляется)', apA.length === 1 && apA[0].leg === null && !!apA[0].point, JSON.stringify(apA));

      // название пустое — не применяется
      await openWin(Object.assign({}, base, { point: { place: '', lat: null, lon: null } }));
      await clickMap(60.3, 65.1, 9);
      await idle();
      await clearField(T('name'));
      await k.click(T('apply'));
      await sleep(150);
      check('пустое название: «Применить к точке» не вызывает onApply, окно остаётся, подсказка про название', (await applies()).length === 0 && (await overlayOpen()) && /название/i.test((await textOf(T('name-msg'))) || ''), await textOf(T('name-msg')));
      check('пустое название: фокус на поле «Название точки»', (await activeInfo()) === 'name', await activeInfo());
      await ensureClosed();

      // без prev расчёта нет
      resetGeo();
      const nN = net.length;
      await openWin({ point: { place: 'Кондинское', lat: null, lon: null }, prev: null, title: 'Остановка 1' });
      await clickMap(60.3, 65.1, 9);
      await idle();
      const cN = normText(await textOf(T('calc')));
      check('без prev: в панели «предыдущей точки нет», расчёта нет', /нет предыдущей точки|Предыдущей точки нет/i.test(cN) && !(await vis(T('leg'))), cN);
      check('без prev: запрос маршрута не отправляется, обратный геокод — да', geoCalls(nN).every((c) => c.action !== 'route') && geoCalls(nN).some((c) => c.action === 'reverse'), JSON.stringify(geoCalls(nN).map((c) => c.action)));
      await k.click(T('apply'));
      const apN = await applies();
      check('без prev «Применить к точке» работает: point есть, leg = null', apN.length === 1 && !!apN[0].point && apN[0].leg === null, JSON.stringify(apN));

      // prev без координат — как отсутствие prev
      const nP = net.length;
      await openWin({ point: { place: 'Кондинское', lat: null, lon: null }, prev: { place: 'Без координат', lat: null, lon: null }, title: 'x' });
      await clickMap(60.3, 65.1, 9);
      await idle();
      check('prev без координат: расчёта нет, маршрут не запрашивается', geoCalls(nP).every((c) => c.action !== 'route') && !(await vis(T('leg'))));
      await ensureClosed();

      // точка с координатами при открытии: пин сразу, маршрут считается, обратный геокод не нужен (название есть)
      resetGeo();
      const nI = net.length;
      await openWin({ point: { place: 'Урай', lat: URAI.lat, lon: URAI.lon }, prev: PREV, title: 'Остановка 3' });
      await idle();
      const pI = await sessionPin();
      check('точка с координатами: пин стоит сразу, окно центрировано на нём', !!pI && near(pI.lat, URAI.lat) && near(pI.lon, URAI.lon) && near((await ev('TransportMap.__t.S().map.getCenter().lat')), URAI.lat, 2), JSON.stringify(pI));
      check('точка с координатами: «Применить к точке» доступна сразу', await enabled(T('apply')));
      const gI = geoCalls(nI);
      check('точка с координатами и названием: только расчёт маршрута (reverse не нужен)', gI.length === 1 && gI[0].action === 'route', JSON.stringify(gI.map((c) => c.action)));
      check('расчёт виден сразу при открытии (есть prev и координаты)', /км/.test(await textOf(T('calc'))) && (await vis(T('leg'))));
      await ensureClosed();
      resetGeo();
      const nJ = net.length;
      await openWin({ point: { place: '', lat: URAI.lat, lon: URAI.lon }, prev: null, title: 'Остановка 1' });
      await idle();
      check('точка с координатами, но без названия: запрашивается обратный геокод, название заполняется', geoCalls(nJ).length === 1 && geoCalls(nJ)[0].action === 'reverse' && (await valOf(T('name'))) === 'Урай', JSON.stringify(geoCalls(nJ).map((c) => c.action)) + ' / ' + await valOf(T('name')));
      await ensureClosed();
    });

    // ==========================================================================================
    // 7. ДЕГРАДАЦИЯ
    // ==========================================================================================
    console.log('--- деградация ---');
    async function degradedChecks(label, cfg, opts) {
      opts = opts || {};
      resetGeo(cfg);
      await openWin(base);
      const nD = net.length;
      await clickMap(60.3, 65.1, 9);
      await idle();
      if (opts.wait) await sleep(opts.wait);
      await idle();
      const w = (await warnText());
      check(label + ': сообщение «' + OFFLINE + '»', w.indexOf(OFFLINE) >= 0, w);
      check(label + ': «Подставить в маршрут» скрыта', !(await vis(T('leg'))));
      check(label + ': окно не закрылось и работает (карта, поле названия)', (await overlayOpen()) && (await enabled(T('name'))));
      check(label + ': пин остался, координаты показаны', !!(await sessionPin()) && /\d/.test((await textOf(T('coords'))) || ''));
      await ev('(() => { const e = document.querySelector("#transportMapOverlay [data-tm=name]"); e.focus(); e.select(); return true; })()');
      await typeChars('Ручной пункт');
      check(label + ': ручное название точки вводится', (await valOf(T('name'))) === 'Ручной пункт', await valOf(T('name')));
      check(label + ': «Применить к точке» доступна (название и координаты есть)', await enabled(T('apply')));
      return { nD };
    }
    await guard('деградация', async () => {
      await setCfg(DEF_CFG);
      // 500 от внешнего сервиса → прокси отвечает HTTP 200 degraded
      await degradedChecks('внешний сервис отвечает 500', { nominatim_url: FAKE + '/err500', osrm_url: FAKE + '/err500' });
      await shot('05_degraded_1280');
      await k.click(T('apply'));
      const ap = await applies();
      check('при деградации «Применить к точке» отдаёт point с ручным названием и координатами, leg = null', ap.length === 1 && ap[0].point && ap[0].point.place === 'Ручной пункт' && near(ap[0].point.lat, 60.3, 0.01) && ap[0].leg === null, JSON.stringify(ap));
      const stDeg = geoCalls(0).filter((c) => c.status !== null);
      check('при деградации внешнего сервиса прокси отвечает HTTP 200 (штатная деградация, а не ошибка сервера)', stDeg.length > 0 && stDeg.slice(-4).every((c) => c.status === 200), JSON.stringify(stDeg.slice(-4).map((c) => c.status)));
      await degradedChecks('внешний сервис отвечает не-JSON', { nominatim_url: FAKE + '/garbage', osrm_url: FAKE + '/garbage' });
      await ensureClosed();

      // поиск при деградации
      resetGeo({ nominatim_url: FAKE + '/err500', osrm_url: FAKE + '/err500' });
      await openWin(base);
      await typeInto(T('q'), 'Урай');
      await key('Enter');
      await idle();
      check('поиск при деградации: сообщение «' + OFFLINE + '», окно работает', (await warnText()).indexOf(OFFLINE) >= 0 && (await enabled(T('search'))) && (await overlayOpen()));
      check('поиск при деградации: список результатов пуст', (await count(T('result'))) === 0);
      // следующее успешное действие снимает сообщение
      resetGeo();
      await clickMap(60.3, 65.1, 9);
      await idle();
      check('связь восстановилась: следующий клик снимает сообщение и возвращает «Подставить»', !(await vis(T('warn'))) && (await vis(T('leg'))), (await warnText()));
      await ensureClosed();

      // таймаут прокси: внешний сервис отвечает 3 с, прокси ждёт 500 мс
      await degradedChecks('таймаут прокси (внешний сервис молчит дольше 500 мс)', { nominatim_url: FAKE + '/slow', osrm_url: FAKE + '/slow', timeout_search_ms: 500, timeout_route_ms: 500 });
      await ensureClosed();

      // клиентский таймаут: прокси ждёт 8 с, окно — 1,2 с
      resetGeo({ nominatim_url: FAKE + '/slow', osrm_url: FAKE + '/slow', timeout_search_ms: 8000, timeout_route_ms: 8000 });
      await openWin(base);
      await setCfg({ timeoutMs: 1200 });
      await typeInto(T('q'), 'Урай');
      const t0 = Date.now();
      await key('Enter');
      await sleep(300);
      check('клиентский таймаут: пока ждём, виден индикатор загрузки', await vis(T('status')));
      await ev('(() => { const e = document.querySelector("#transportMapOverlay [data-tm=name]"); e.focus(); return true; })()');
      await typeChars('А');
      check('клиентский таймаут: пока ждём, окно отзывчиво', /А$/.test(await valOf(T('name'))));
      await waitFor('(document.querySelector("#transportMapOverlay [data-tm=warn]") || {}).textContent && /Нет связи/.test(document.querySelector("#transportMapOverlay [data-tm=warn]").textContent)', 6000);
      const dt = Date.now() - t0;
      check('клиентский таймаут 1,2 с: сообщение появилось быстрее ответа сервиса (< 2,8 с, сервис отвечает 3 с)', dt < 2800 && (await warnText()).indexOf(OFFLINE) >= 0, dt + ' мс');
      check('после таймаута кнопка «Найти» снова доступна, индикатор погас', (await enabled(T('search'))) && !(await vis(T('status'))));
      await setCfg(DEF_CFG);
      await ensureClosed();

      // rate_limited: повтор один раз, затем сообщение
      resetGeo({ gap_ms: 60000 });
      await setCfg({ rateRetryMs: 300 });
      await openWin(base);
      await typeInto(T('q'), 'Урай');
      await key('Enter');
      await idle();
      check('rate_limited: первый поиск проходит', (await count(T('result'))) === 2);
      const nR = net.length;
      await typeInto(T('q'), 'Советский');
      await key('Enter');
      await idle();
      await sleep(200);
      await idle();
      const gR = geoCalls(nR).filter((c) => c.action === 'search');
      check('rate_limited: окно повторило запрос ровно один раз (всего 2 обращения к прокси)', gR.length === 2, gR.length);
      const wr = (await warnText());
      check('rate_limited после повтора: сообщение «' + OFFLINE + '» и подсказка «повторите через секунду»', wr.indexOf(OFFLINE) >= 0 && /повторите через секунду/.test(wr), wr);
      check('rate_limited: окно работает, «Подставить» скрыта', (await overlayOpen()) && !(await vis(T('leg'))));
      await ensureClosed();

      // rate_limited, повтор успешен: два быстрых клика
      resetGeo({ gap_ms: 1100 });
      await setCfg({ rateRetryMs: 1300 });
      await openWin(base);
      const nQ = net.length;
      await clickMap(60.3, 65.1, 9);
      await clickMap(60.31, 65.11, 9);
      await idle();
      await sleep(300);
      await idle();
      const gQ = geoCalls(nQ).filter((c) => c.action === 'reverse');
      check('два быстрых клика: второй обратный геокод получил rate_limited и был повторён автоматически (3 обращения к reverse)', gQ.length === 3, gQ.length + ' ' + JSON.stringify(gQ.map((c) => c.body.lat)));
      check('после успешного повтора сообщение «нет связи» не показывается, название определено', !(await vis(T('warn'))) && (await valOf(T('name'))) === 'Урай', (await warnText()));
      await setCfg(DEF_CFG);
      await ensureClosed();

      // защита от лавины запросов: серия кликов — не более одного запроса каждого вида в полёте
      resetGeo({ nominatim_url: FAKE + '/slow', osrm_url: FAKE + '/slow', timeout_search_ms: 8000, timeout_route_ms: 8000 });
      await setCfg({ timeoutMs: 9000 });
      await openWin(base);
      const nB = net.length;
      await clickMap(60.3, 65.1, 9);
      await clickMap(60.4, 65.2, 9);
      await clickMap(60.5, 65.3, 9);
      await sleep(600);
      check('серия кликов, пока идёт запрос: в полёте не более одного обратного геокода и одного расчёта', geoCalls(nB).filter((c) => c.action === 'reverse').length === 1 && geoCalls(nB).filter((c) => c.action === 'route').length === 1, JSON.stringify(geoCalls(nB).map((c) => c.action)));
      await idle();
      await sleep(500);
      await idle();
      const gB = geoCalls(nB);
      check('после ответа уходит ровно один запрос с последними координатами (промежуточные клики схлопнуты)', gB.filter((c) => c.action === 'reverse').length === 2 && near(gB.filter((c) => c.action === 'reverse')[1].body.lat, (await sessionPin()).lat), JSON.stringify(gB.map((c) => c.action)));
      await setCfg(DEF_CFG);
      await ensureClosed();

      // роль viewer: прокси отвечает 403
      await loadPage(viewer);
      resetGeo();
      await openWin(base);
      const nV = net.length;
      await clickMap(60.3, 65.1, 9);
      await idle();
      const gV = geoCalls(nV);
      await sleep(200);
      check('viewer: прокси ответил отказом 403 на каждый вызов', gV.length >= 1 && geoCalls(nV).every((c) => c.status === 403), JSON.stringify(geoCalls(nV).map((c) => c.status)));
      check('viewer: сообщение «' + OFFLINE + '», «Подставить» скрыта, окно работает', (await warnText()).indexOf(OFFLINE) >= 0 && !(await vis(T('leg'))) && (await overlayOpen()));
      await ensureClosed();
      await loadPage(admin);

      // сбои на уровне fetch: 500 с HTML, HTTP 401, сеть, отказ в разборе JSON
      const stubs = [
        ['ответ нашего прокси — HTTP 500 с HTML', '() => Promise.resolve(new Response("<html>boom</html>", { status: 500 }))'],
        ['ответ нашего прокси — HTTP 401', '() => Promise.resolve(new Response("{\\"error\\":\\"unauthorized\\"}", { status: 401, headers: { "Content-Type": "application/json" } }))'],
        ['сеть недоступна (fetch отклонён)', '() => Promise.reject(new TypeError("Failed to fetch"))'],
        ['200, но не JSON', '() => Promise.resolve(new Response("not json", { status: 200 }))'],
        ['200 {success:true, degraded:true, reason:"rate_limited"}', '() => Promise.resolve(new Response(JSON.stringify({ success: true, degraded: true, reason: "rate_limited" }), { status: 200, headers: { "Content-Type": "application/json" } }))'],
        ['200 {success:true} без нужных полей', '() => Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200, headers: { "Content-Type": "application/json" } }))'],
      ];
      for (const [name, js] of stubs) {
        await setCfg({ rateRetryMs: 50 });
        await openWin(base);
        await stubFetch(js);
        await clickMap(60.3, 65.1, 9);
        await idle();
        await sleep(200);
        await idle();
        check('сбой «' + name + '»: сообщение «' + OFFLINE + '», «Подставить» скрыта, окно работает', (await warnText()).indexOf(OFFLINE) >= 0 && !(await vis(T('leg'))) && (await overlayOpen()) && (await enabled(T('name'))), (await warnText()));
        await unstubFetch();
        await ensureClosed();
      }
      await setCfg(DEF_CFG);

      // частичные отказы: обратный геокод недоступен, а маршрут посчитан — по контракту «Подставить» всё равно скрыта
      const okRoute = '{ success: true, degraded: false, cached: false, route: { km: 12.3, sec: 1000, min_map: 30 } }';
      const okRev = '{ success: true, degraded: false, cached: false, place: { name: "Урай", level: "town", county: "", state: "" } }';
      const bad = '{ success: true, degraded: true, reason: "http_500" }';
      const mkStub = (rev, route) => '(u, o) => { const a = String(u).match(/action=(\\w+)/)[1]; const j = a === "route" ? ' + route + ' : ' + rev + '; return Promise.resolve(new Response(JSON.stringify(j), { status: 200, headers: { "Content-Type": "application/json" } })); }';
      await openWin(base);
      await stubFetch(mkStub(bad, okRoute));
      await clickMap(60.3, 65.1, 9);
      await idle();
      check('частичный отказ (обратный геокод недоступен, маршрут посчитан): сообщение «' + OFFLINE + '» видно, «Подставить» скрыта', (await warnText()).indexOf(OFFLINE) >= 0 && !(await vis(T('leg'))) && /12,3 км/.test((await textOf(T('calc'))) || ''), (await warnText()));
      check('частичный отказ: посчитанный маршрут показан (км и минуты), окно работает', /30 мин/.test((await textOf(T('calc'))) || '') && (await enabled(T('apply'))));
      await stubFetch(mkStub(okRev, okRoute));
      await clickMap(60.31, 65.11, 9);
      await idle();
      check('после успешного повтора сообщение снято, «Подставить» вернулась', !(await vis(T('warn'))) && (await vis(T('leg'))));
      await stubFetch(mkStub(okRev, bad));
      await clickMap(60.32, 65.12, 9);
      await idle();
      check('частичный отказ (маршрут недоступен, геокод есть): сообщение видно, «Подставить» скрыта, название определено', (await warnText()).indexOf(OFFLINE) >= 0 && !(await vis(T('leg'))) && (await valOf(T('name'))) === 'Урай');
      await unstubFetch();
      await ensureClosed();

      // тайлы недоступны
      tileMode = 'fail';
      resetGeo();
      await openWin(base);
      await waitFor('/Подложка карты недоступна/.test(((document.querySelector("#transportMapOverlay [data-tm=tilemsg]") || {}).textContent || ""))', 8000);
      check('тайлы недоступны: сообщение «Подложка карты недоступна», окно открыто', (await vis(T('tilemsg'))) && /Подложка карты недоступна/.test((await textOf(T('tilemsg'))) || '') && (await overlayOpen()));
      check('тайлы недоступны: подложка серая, битых картинок нет', (await ev('(() => { const c = document.querySelector("#transportMapOverlay .leaflet-container"); const bg = getComputedStyle(c).backgroundColor; const broken = [...c.querySelectorAll("img.leaflet-tile")].filter((i) => i.complete && i.naturalWidth === 0 && getComputedStyle(i).visibility !== "hidden").length; return { bg, broken }; })()')).broken === 0);
      const bgc = await ev('getComputedStyle(document.querySelector("#transportMapOverlay .leaflet-container")).backgroundColor');
      const m = /rgb\((\d+), (\d+), (\d+)\)/.exec(bgc) || [];
      check('тайлы недоступны: фон карты — серый (равные/близкие каналы)', m.length === 4 && Math.abs(m[1] - m[2]) <= 12 && Math.abs(m[2] - m[3]) <= 12, bgc);
      const nT = net.length;
      await clickMap(60.3, 65.1, 9);
      await idle();
      check('тайлы недоступны: пин, обратный геокод и расчёт работают', !!(await sessionPin()) && (await vis(T('leg'))) && /Ближайший/.test((await textOf(T('rev'))) || ''), normText(await textOf(T('rev'))));
      check('тайлы недоступны: это не «нет связи с картой» для геокодера (сообщение warn не показано)', !(await vis(T('warn'))));
      await shot('06_tiles_off_1280');
      await ensureClosed();
      tileMode = 'ok';
      await openWin(base);
      await waitFor('document.querySelectorAll("#transportMapOverlay .leaflet-tile-loaded").length > 0', 6000);
      await sleep(200);
      check('тайлы снова доступны: сообщение о подложке не показывается', !(await vis(T('tilemsg'))));
      await ensureClosed();
    });

    // ==========================================================================================
    // 8. БЕЗОПАСНОСТЬ ВЫВОДА
    // ==========================================================================================
    console.log('--- безопасность вывода ---');
    await guard('безопасность', async () => {
      resetGeo();
      const XSS = '<img src=x onerror="window.__xss=1">';
      await ev('window.__xss = undefined');
      await openWin({ point: { place: XSS + 'Точка', lat: null, lon: null }, prev: { place: '<b onmouseover="window.__xss=2">Пред</b>' + XSS, lat: PREV.lat, lon: PREV.lon }, title: XSS + 'Заголовок <script>window.__xss=3</script>' });
      await sleep(300);
      check('разметка в title / place / prev.place выводится текстом: тегов <img>/<b>/<script> в окне нет', (await count(O + ' .tm-dlg img[src="x"]')) === 0 && (await count(O + ' .tm-dlg script')) === 0 && (await count(O + ' .tm-dlg b[onmouseover]')) === 0);
      check('заголовок окна — текст, как передан', (await textOf(O + ' .tm-title')) === XSS + 'Заголовок <script>window.__xss=3</script>');
      check('поле «Название точки» хранит строку как текст', (await valOf(T('name'))) === XSS + 'Точка');
      await stubFetch('(u, o) => { const a = String(u).match(/action=(\\w+)/)[1]; const body = a === "search" ? { success: true, degraded: false, cached: false, items: [{ name: "<img src=x onerror=\\"window.__xss=4\\">Посёлок", lat: 60.1, lon: 64.8, kind: "town", county: "<i>район</i>", state: "<script>window.__xss=5</script>" }, { name: "Второй", lat: 60.2, lon: 64.9, kind: "town", county: "", state: "" }] } : a === "reverse" ? { success: true, degraded: false, cached: false, place: { name: "<img src=x onerror=\\"window.__xss=6\\">Пункт", level: "town", county: "<u>к</u>", state: "" } } : { success: true, degraded: false, cached: false, route: { km: 10, sec: 600, min_map: 15 } }; return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } })); }');
      await typeInto(T('q'), 'Посёлок');
      await key('Enter');
      await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length === 2', 6000);
      check('названия в результатах поиска выводятся как текст (нет <img>/<i>/<script> внутри окна)', (await count(O + ' img[src="x"]')) === 0 && (await count(T('results') + ' i')) === 0 && (await count(T('results') + ' script')) === 0 && /<img src=x/.test((await textOf(T('results'))) || ''));
      await clickMap(60.3, 65.1, 9);
      await idle();
      check('название из обратного геокода выводится как текст (панель и поле названия)', (await count(T('rev') + ' img')) === 0 && /<img src=x/.test((await textOf(T('rev'))) || '') && /<img src=x/.test(await valOf(T('name'))));
      check('ни один обработчик из разметки не исполнился (window.__xss не задан)', (await ev('window.__xss')) === undefined, await ev('String(window.__xss)'));
      await unstubFetch();
      await ensureClosed();
    });

    // ==========================================================================================
    // 9. ДОСТУПНОСТЬ
    // ==========================================================================================
    console.log('--- доступность ---');
    await guard('доступность', async () => {
      resetGeo();
      await openWin(base);
      await clickMap(60.3, 65.1, 9);
      await idle();
      const lab = await ev('(() => { const o = document.querySelector("#transportMapOverlay"); const bad = []; o.querySelectorAll("button, input, a[href], [tabindex]").forEach((e) => { if (e.closest(".leaflet-control-attribution")) return; const name = (e.getAttribute("aria-label") || e.textContent || e.getAttribute("title") || "").trim() || (e.id && document.querySelector("label[for=" + JSON.stringify(e.id) + "]") ? "lbl" : "") || (e.closest("label") ? "lbl" : ""); if (!name) bad.push(e.tagName + "." + e.className); }); return bad; })()');
      check('у всех кнопок и полей окна есть доступное имя (текст / aria-label / label)', lab.length === 0, JSON.stringify(lab));
      check('кнопка × подписана «Закрыть»', (await attrOf(T('close'), 'aria-label')) === 'Закрыть');
      check('поле поиска подписано', /Населённый пункт|Найти/.test((await attrOf(T('q'), 'aria-label')) || ''), await attrOf(T('q'), 'aria-label'));
      check('карта подписана (aria-label у контейнера)', /Карта/.test((await attrOf(T('map'), 'aria-label')) || ''), await attrOf(T('map'), 'aria-label'));
      check('область сообщений — aria-live', /polite|assertive/.test((await attrOf(T('warn'), 'aria-live')) || (await attrOf(T('status'), 'aria-live')) || ''));

      // ловушка Tab: вперёд 30 раз — фокус не выходит из окна
      await ev('document.querySelector("#transportMapOverlay [data-tm=q]").focus()');
      let leaked = 0, seen = new Set();
      for (let i = 0; i < 30; i++) { await key('Tab'); if (!(await focusInside())) leaked++; seen.add(await ev('(() => { const a = document.activeElement; return a ? (a.getAttribute("data-tm") || a.className || a.tagName) : ""; })()')); }
      check('Tab вперёд (30 нажатий): фокус ни разу не вышел из окна', leaked === 0, leaked);
      check('Tab обходит поиск, карту, поле названия и кнопки (≥ 6 разных элементов)', seen.size >= 6, [...seen].join('|'));
      let leaked2 = 0;
      for (let i = 0; i < 30; i++) { await key('Tab', 8); if (!(await focusInside())) leaked2++; }
      check('Shift+Tab назад (30 нажатий): фокус не вышел из окна', leaked2 === 0, leaked2);
      // с последнего элемента — на первый, и наоборот
      await ev('(() => { const o = document.querySelector("#transportMapOverlay"); const f = [...o.querySelectorAll("button, input, a[href], [tabindex]")].filter((e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length); f[f.length - 1].focus(); return true; })()');
      await key('Tab');
      const firstNow = await ev('(() => { const o = document.querySelector("#transportMapOverlay"); const f = [...o.querySelectorAll("button, input, a[href], [tabindex]")].filter((e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length); return document.activeElement === f[0]; })()');
      check('Tab с последнего элемента переносит фокус на первый (замкнутый круг)', firstNow === true);
      await key('Tab', 8);
      const lastNow = await ev('(() => { const o = document.querySelector("#transportMapOverlay"); const f = [...o.querySelectorAll("button, input, a[href], [tabindex]")].filter((e) => !e.disabled && e.tabIndex >= 0 && e.getClientRects().length); return document.activeElement === f[f.length - 1]; })()');
      check('Shift+Tab с первого элемента переносит фокус на последний', lastNow === true);
      await ensureClosed();

      // клавиатура: поиск → результат → применить, без мыши
      resetGeo();
      await openWin({ point: { place: 'Урай', lat: null, lon: null }, prev: PREV, title: 'Остановка 2' });
      check('клавиатура: фокус сразу в поле поиска, оно заполнено', (await activeInfo()) === 'q' && (await valOf(T('q'))) === 'Урай');
      await key('Enter');
      await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length === 2', 8000);
      await idle();
      await ev('document.querySelector("#transportMapOverlay [data-tm=result]").focus()');
      await key('Enter');
      await idle();
      const pk = await sessionPin();
      check('клавиатура: Enter на результате ставит пин', !!pk && near(pk.lat, 60.12912) && near(pk.lon, 64.80363), JSON.stringify(pk));
      await ev('document.querySelector("#transportMapOverlay [data-tm=leg]").focus()');
      await key('Enter');
      const apk = await applies();
      check('клавиатура: Enter на «Подставить в маршрут» вызывает onApply с leg', apk.length === 1 && !!apk[0].leg && apk[0].point === null, JSON.stringify(apk));
      await ev('document.querySelector("#transportMapOverlay [data-tm=apply]").focus()');
      await key('Enter');
      const apk2 = await applies();
      check('клавиатура: Enter на «Применить к точке» применяет и закрывает окно', apk2.length === 2 && !!apk2[1].point && !(await overlayOpen()));
      check('клавиатура: после закрытия фокус на кнопке-источнике', (await ev('document.activeElement && document.activeElement.id')) === 'tmSrc');

      // Enter на карте — пин в центре
      resetGeo();
      await openWin({ point: { place: 'Точка', lat: null, lon: null }, prev: PREV, title: 'Остановка 2' });
      await ev('TransportMap.__t.S().map.setView([60.7, 65.5], 9, { animate: false }), true');
      await ev('TransportMap.__t.S().map.getContainer().focus()');
      await key('Enter');
      await idle();
      const pc = await sessionPin();
      check('клавиатура: Enter на карте ставит пин в центр карты', !!pc && near(pc.lat, 60.7, 0.01) && near(pc.lon, 65.5, 0.01), JSON.stringify(pc));
      await key('Escape');
      check('клавиатура: Esc из любого места окна закрывает его', !(await overlayOpen()));
      // Esc, когда фокус в поле ввода
      await openWin(base);
      await ev('document.querySelector("#transportMapOverlay [data-tm=name]").focus()');
      await key('Escape');
      check('клавиатура: Esc в поле ввода закрывает окно, onApply не вызывался', !(await overlayOpen()) && (await applies()).length === 0);
      // события не протекают в document
      await openWin(base);
      await ev('window.__docKeys = 0');
      await ev('document.querySelector("#transportMapOverlay [data-tm=q]").focus()');
      await typeChars('аб');
      check('клавиши внутри окна не «протекают» в document (формы под окном не реагируют)', (await ev('window.__docKeys')) === 0, await ev('window.__docKeys'));
      await ensureClosed();
    });

    // ==========================================================================================
    // 10. ВЁРСТКА
    // ==========================================================================================
    console.log('--- вёрстка 1280 / 375 ---');
    await guard('вёрстка', async () => {
      for (const [w, h, mobile] of [[1280, 900, false], [375, 760, true]]) {
        await loadPage(admin, w, h, mobile);
        resetGeo();
        await openWin(base);
        const lay = () => ev('(() => { const o = document.querySelector("#transportMapOverlay"), d = o.querySelector(".tm-dlg"), r = d.getBoundingClientRect(), m = o.querySelector("[data-tm=map]").getBoundingClientRect(); return { dw: r.width, dh: r.height, left: r.left, right: r.right, top: r.top, bottom: r.bottom, vw: window.innerWidth, vh: window.innerHeight, docSW: document.documentElement.scrollWidth, dlgSW: d.scrollWidth, dlgCW: d.clientWidth, mapW: m.width, mapH: m.height, bodySW: document.body.scrollWidth }; })()');
        let l = await lay();
        check(w + ': окно открыто, горизонтального скролла страницы нет', l.docSW <= l.vw + 1 && l.bodySW <= l.vw + 1, JSON.stringify(l));
        check(w + ': окно внутри экрана по ширине', l.left >= -1 && l.right <= l.vw + 1, JSON.stringify(l));
        check(w + ': окно не имеет внутреннего горизонтального скролла', l.dlgSW <= l.dlgCW + 1, JSON.stringify(l));
        check(w + ': карта видна (ширина и высота не нулевые)', l.mapW >= (w === 375 ? 280 : 400) && l.mapH >= 200, JSON.stringify(l));
        if (mobile) check(w + ': на 375 окно занимает весь экран', l.dw >= l.vw - 2 && l.dh >= l.vh - 2, JSON.stringify(l));
        else check(w + ': на 1280 окно — карточка по центру (не на весь экран)', l.dw < l.vw - 40 && l.dw >= 700, JSON.stringify(l));
        await shot('07_open_' + w);
        await typeInto(T('q'), 'Урай');
        await key('Enter');
        await waitFor('document.querySelectorAll("#transportMapOverlay [data-tm=result]").length > 0', 8000);
        await idle();
        await shot('08_search_' + w);
        await k.click(O + ' [data-tm=result]', 0);
        await idle();
        await sleep(200);
        l = await lay();
        check(w + ': после выбора пункта и расчёта скролла страницы нет', l.docSW <= l.vw + 1 && l.dlgSW <= l.dlgCW + 1, JSON.stringify(l));
        await shot('09_pin_calc_' + w);
        const btnRects = await ev('(() => { const o = document.querySelector("#transportMapOverlay"); const dlg = o.querySelector(".tm-dlg").getBoundingClientRect(); const out = {}; ["apply", "cancel", "close", "search", "leg"].forEach((n) => { const e = o.querySelector("[data-tm=" + n + "]"); if (!e) { out[n] = null; return; } e.scrollIntoView({ block: "nearest" }); const r = e.getBoundingClientRect(); out[n] = { h: r.height, w: r.width, inside: r.left >= dlg.left - 1 && r.right <= dlg.right + 1 && r.top >= dlg.top - 1 && r.bottom <= dlg.bottom + 1 }; }); return out; })()');
        check(w + ': кнопки «Применить к точке», «Отмена», ×, «Найти», «Подставить» целиком в окне и доступны', ['apply', 'cancel', 'close', 'search', 'leg'].every((n) => btnRects[n] && btnRects[n].inside), JSON.stringify(btnRects));
        if (mobile) check(w + ': кнопки удобны для пальца (высота ≥ 36 px)', ['apply', 'cancel', 'search', 'leg'].every((n) => btnRects[n] && btnRects[n].h >= 36), JSON.stringify(btnRects));
        const longName = 'Очень-очень-длинное-название-населённого-пункта-без-пробелов-' + 'ж'.repeat(80);
        await ev('(() => { const e = document.querySelector("#transportMapOverlay [data-tm=name]"); e.value = ' + q(longName) + '; e.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
        l = await lay();
        check(w + ': длинное название не создаёт горизонтального скролла', l.docSW <= l.vw + 1 && l.dlgSW <= l.dlgCW + 1, JSON.stringify(l));
        await ensureClosed();
        // деградация на этой ширине
        resetGeo({ nominatim_url: FAKE + '/err500', osrm_url: FAKE + '/err500' });
        await openWin(base);
        await clickMap(60.3, 65.1, 9);
        await idle();
        l = await lay();
        check(w + ': окно с сообщением о деградации без горизонтального скролла', (await warnText()).indexOf(OFFLINE) >= 0 && l.docSW <= l.vw + 1 && l.dlgSW <= l.dlgCW + 1, JSON.stringify(l));
        await shot('10_degraded_' + w);
        await ensureClosed();
      }
      await loadPage(admin);
    });

    // ==========================================================================================
    // 11. ЧТО УШЛО НАРУЖУ ЗА ВЕСЬ ПРОГОН
    // ==========================================================================================
    console.log('--- что ушло из браузера за весь прогон ---');
    await guard('исходящие', async () => {
      const first = net.findIndex((r) => /\/api\/transport_geo\.php/.test(r.url) || host(r.url) === TILE_HOST);
      const extAll = net.filter((r) => !isLocal(r.url));
      const FONT = /^(fonts\.googleapis\.com|fonts\.gstatic\.com)$/;
      // шрифты Google — уже существующая зависимость index.html (строка <link href="https://fonts.googleapis.com/…">), к окну не относится;
      // окно «На карте» ничего, кроме тайлов, наружу не просит: любой внешний запрос, кроме тайлов и этих шрифтов, — нарушение
      const extHosts = [...new Set(extAll.filter((r) => net.indexOf(r) >= first && !(FONT.test(host(r.url)) && /^(Stylesheet|Font)$/.test(r.type || ''))).map((r) => host(r.url)))];
      check('наружу из браузера уходят запросы только к ' + TILE_HOST + ' (шрифты index.html — отдельная, существующая зависимость страницы)', extHosts.length === 1 && extHosts[0] === TILE_HOST, extHosts.join(','));
      check('внешние запросы типа fetch/XHR/script из браузера отсутствуют (карта геокодирует только через свой прокси)', !extAll.some((r) => /^(Fetch|XHR|Script|Ping|Other)$/.test(r.type || '')), JSON.stringify(extAll.filter((r) => /^(Fetch|XHR|Script|Ping|Other)$/.test(r.type || '')).slice(0, 3)));
      const proxyCalls = geoCalls();
      check('к прокси карты за прогон было ≥ 40 обращений (проверка не пустая)', proxyCalls.length >= 40, proxyCalls.length);
      check('все обращения — POST api/transport_geo.php?action=search|reverse|route', proxyCalls.every((c) => c.method === 'POST' && ['search', 'reverse', 'route'].indexOf(c.action) >= 0));
      const badBody = proxyCalls.filter((c) => !(c.body && ((c.action === 'search' && keysOf(c.body) === 'q') || (c.action === 'reverse' && keysOf(c.body) === 'lat,lon') || (c.action === 'route' && keysOf(c.body) === 'lat1,lat2,lon1,lon2'))));
      check('в телах обращений к прокси нет лишних полей (search {q}, reverse {lat,lon}, route {lat1,lon1,lat2,lon2})', badBody.length === 0, JSON.stringify(badBody.slice(0, 2)));
      const nums = proxyCalls.filter((c) => c.action !== 'search').every((c) => Object.values(c.body).every((v) => typeof v === 'number' && isFinite(v)));
      check('координаты в обращениях — числа', nums);
      const bodies = proxyCalls.map((c) => JSON.stringify(c.body)).join('\n');
      check('заголовок окна (title) не ушёл ни в одно обращение к прокси', bodies.indexOf(TITLE_CANARY) < 0 && bodies.indexOf('Остановка') < 0);
      const fl = fakeLines();
      const flText = JSON.stringify(fl);
      check('поддельный внешний сервис получил запросы (проверка не пустая)', fl.length >= 20, fl.length);
      check('во внешний сервис не ушли заголовок окна, слова «Остановка» / «Заявка», адрес «Ленина 5»', flText.indexOf(TITLE_CANARY) < 0 && flText.indexOf('Остановка') < 0 && flText.indexOf('Заявка') < 0 && flText.indexOf('Ленина') < 0 && flText.indexOf('%D0%9B%D0%B5%D0%BD%D0%B8%D0%BD%D0%B0') < 0);
      check('внешний сервис не получал Cookie и Referer от браузера', fl.every((l2) => !(l2.headers && (l2.headers.Cookie || l2.headers.cookie || l2.headers.Referer || l2.headers.referer))));
      const tl = tiles();
      check('тайлы шли только запросами GET по шаблону https://tile.openstreetmap.org/{z}/{x}/{y}.png', tl.length > 0 && tl.every((r) => r.method === 'GET' && /^https:\/\/tile\.openstreetmap\.org\/\d+\/\d+\/\d+\.png$/.test(r.url)), tl.length);
      check('никаких запросов к CDN библиотек (unpkg, cdnjs, jsdelivr), к nominatim/osrm из браузера', !net.some((r) => /unpkg|cdnjs|jsdelivr|nominatim|routing\.openstreetmap|photon|openrouteservice|valhalla/.test(r.url)));
    });

    // ==========================================================================================
    // 12. ИТОГИ
    // ==========================================================================================
    check('нет необработанных исключений JS за весь прогон', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    check('нет диалогов alert/confirm', cdp.dialogs.length === 0, JSON.stringify(cdp.dialogs));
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
