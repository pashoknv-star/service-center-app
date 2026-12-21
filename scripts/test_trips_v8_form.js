#!/usr/bin/env node
// V8-T1 (Командировки: ошибки формы, п.1 владельца): сьют `tripsform`.
//
// Реальный headless Chromium по CDP + `php -S` на КОПИИ data/app.db (SC_APP_DB; data/app.db не меняется,
// проверяется sha1). Каркас — scripts/v6_accept_lib.js (тот же, что у приёмок V6/V7). Пароли в браузер не
// вводятся: cookie берётся запросом к api/login.php (dev-учётки, стартовый пароль — только dev-БД).
//
// По тесту (минимум) на каждый пункт ТЗ:
//   п.1  сохранение формы (phoneEl/регэксп `[^\\d]`, обязательные поля, видимые ошибки, молчаливые return),
//   п.2  📅 → Матрица в режиме выбора дат сотрудника → даты в строку участника → форма с прежними полями,
//   п.3  способ проезда: select не заблокирован навсегда (admin/supervisor), у viewer заблокирован,
//   п.4  «+7 » при фокусе, нормализация 8/7/+7/10 цифр, на сервер уходит +7XXXXXXXXXX (и в payload робота),
//   п.5  повтор сотрудника: UI (кнопка «+ Добавить сотрудника», черновик от карточки, матрица, createTripFromSelection)
//        и сервер (api/trips.php POST/PUT → 400 duplicate_participant),
//   п.6  тост «Командировка создана» не показывается при одном открытии формы.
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
const SHOTS = process.env.TRIPSFORM_SHOTS || '';          // каталог для скриншотов (по умолчанию не снимаются)

// V8-T7 (P3-3): год сценариев — год ТЕКУЩЕЙ даты (Матрица открывается в текущем календарном году), а не зашитый 2026.
// TRIPS_FAKE_NOW=2027-03-15T12:00:00Z — подменить «сейчас» и в самом тесте, и в браузере (фиктивный Date до загрузки
// страницы): так проверяется, что сьют зелёный не только в 2026 году (см. reports/V8/T7_REPORT.md).
const FAKE_NOW = process.env.TRIPS_FAKE_NOW ? new Date(process.env.TRIPS_FAKE_NOW) : null;
const NOW = FAKE_NOW || new Date();
const Y = NOW.getFullYear();
// день года для 1 ноября Y минус 1 (в високосный год +1): DOY(n) = n-е ноября
const NOV0 = Math.round((Date.UTC(Y, 10, 1) - Date.UTC(Y, 0, 1)) / 86400000);
const D = (n) => Y + '-11-' + String(n).padStart(2, '0');
const DOY = (n) => NOV0 + n;
// скрипт, подменяющий Date в браузере (ставится до загрузки страницы)
const fakeDateScript = (ts) => '(function(){var R=Date,off=' + (ts - Date.now()) + ';function F(){if(!(this instanceof F))return new R(R.now()+off).toString();if(arguments.length===0)return new R(R.now()+off);return new (Function.prototype.bind.apply(R,[null].concat([].slice.call(arguments))))();}F.prototype=R.prototype;F.now=function(){return R.now()+off;};F.UTC=R.UTC;F.parse=R.parse;window.Date=F;})();';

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
    const viewer = (await L.login(env.base, 'viewer_test')).join('; ');
    const api = (ck, method, url, body) => L.http(env.base, ck, method, url, body);

    const { cdp } = await env.openBrowser();
    if (FAKE_NOW) await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: fakeDateScript(FAKE_NOW.getTime()) });
    const k = L.pageKit(cdp, env.base, SHOTS || process.env.TMPDIR || '/tmp');
    if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
    const shot = async (n) => { if (SHOTS) await k.shot(n); };
    await k.size(1400, 900);
    const ev = (x) => cdp.ev(x);
    const q = (sel) => JSON.stringify(sel);
    // сценарий: исключение внутри (нет элемента и т.п.) фиксируется как FAIL, остальные сценарии продолжаются
    const guard = async (label, fn) => { try { await fn(); } catch (e) { check('Сценарий «' + label + '» выполнен без сбоя теста', false, e && e.message); } };

    // ----------------------------------------------------------------------------------------------
    // помощники страницы
    // ----------------------------------------------------------------------------------------------
    async function load(cookies) {
      await k.setCookies(cookies.split('; '));
      await cdp.send('Page.navigate', { url: env.base + '/index.html' });
      const ok = await k.waitFor('!!(window.Trips && document.querySelectorAll(".day-cell-data").length > 0 && document.getElementById("tabTrips"))', 40000);
      if (!ok) throw new Error('страница не загрузилась');
      await ev('Trips.loadTrips().then(()=>Trips.overlay())');
      await sleep(400);
    }
    const openPanel = async () => { await ev('document.getElementById("vacationPanel").classList.add("open")'); await sleep(300); };
    async function newForm() {
      await openPanel();
      await ev('Trips.closeTripForm && Trips.closeTripForm(); document.getElementById("tabTrips").click()');
      await sleep(200);
      await ev('(document.getElementById("newTripBtn")||{click(){}}).click()');
      const ok = await k.waitFor('!!document.getElementById("tripTitle")', 8000);
      await sleep(300);
      return ok;
    }
    async function openExisting(id) {
      await openPanel();
      await ev('Trips.closeTripForm(); document.getElementById("tabTrips").click(); Trips.openTripModal(' + q(id) + ')');
      const ok = await k.waitFor('!!document.getElementById("tripTitle")', 8000);
      await sleep(300);
      return ok;
    }
    async function typeInto(id, text, clear) {
      await ev('(() => { const e = document.getElementById(' + q(id) + '); e.focus(); ' + (clear ? 'e.select();' : '') + ' })()');
      await cdp.send('Input.insertText', { text });
      await sleep(60);
    }
    // V8-T7 (P1-1): ПОСИМВОЛЬНЫЙ набор, как с клавиатуры: на каждый символ — keyDown с text (браузер шлёт отдельное
    // input-событие) и keyUp. Вставка целиком (insertText) такой набор не воспроизводит.
    async function typeKeys(id, text) {
      await ev('document.getElementById(' + q(id) + ').focus()');
      for (const ch of text) {
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      }
      await sleep(60);
    }
    const resetPhone = () => ev('(() => { const e = document.getElementById("tripPhone"); e.value = ""; e.dispatchEvent(new Event("input",{bubbles:true})); e.focus(); })()');
    const val = (id) => ev('document.getElementById(' + q(id) + ').value');
    const pickBtn = () => ev('[...document.querySelectorAll("#tripFormPanel button")].find(b => /Добавить сотрудника/.test(b.textContent)).click()');
    async function pickEmployees(ids) {
      await pickBtn();
      await sleep(150);
      for (const id of ids) {
        await ev('document.querySelector(\'.employee[data-id="' + String(id) + '"]\').dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,ctrlKey:true}))');
      }
      await ev('document.querySelector(".trip-pick-edge-btn-primary").click()');
      await sleep(250);
    }
    const rows = () => ev('[...document.querySelectorAll("#tripParticipants .trip-participant-row")].map(r => ({emp: String(r.getAttribute("data-emp-id")).replace(/^emp_/, ""), name: r.querySelector(".trip-participant-name").value, s: r.querySelectorAll(".trip-participant-date")[0].value, e: r.querySelectorAll(".trip-participant-date")[1].value}))');
    const setDates = (i, s, e) => ev('(() => { const r = document.querySelectorAll("#tripParticipants .trip-participant-row")[' + i + ']; const d = r.querySelectorAll(".trip-participant-date"); d[0].value = ' + q(s) + '; d[1].value = ' + q(e) + '; })()');
    const toasts = () => ev('[...document.querySelectorAll("#toastContainer .toast")].map(t => t.textContent)');
    const clearToasts = () => ev('(() => { const c = document.getElementById("toastContainer"); if (c) c.innerHTML = ""; })()');
    const listTrips = async () => (await api(admin, 'GET', 'api/trips.php')).json.trips || [];
    const findTrip = async (title) => (await listTrips()).find((t) => t.title === title);
    async function waitTrip(title, ms) {
      const t0 = Date.now();
      while (Date.now() - t0 < (ms || 6000)) { const t = await findTrip(title); if (t) return t; await sleep(200); }
      return null;
    }
    const clickSave = async () => { await clearToasts(); return k.click('#tripFormPanel .trip-panel-actions .trip-btn-primary'); };
    // V10-F: real-coordinate clicks must wait for the animated vacation panel to settle.
    // This is intentionally a bounded geometry/occlusion guard, not a fixed sleep: the
    // target and panel must stop moving for several animation frames and the target
    // center must be topmost immediately before CDP dispatch.
    async function geometryStablePoint(sel, label, idx) {
      const selector = JSON.stringify(sel);
      const index = Number.isInteger(idx) ? idx : 0;
      const result = await ev(`(() => new Promise((resolve) => {
        const started = performance.now();
        const timeoutMs = 5000;
        const targetSelector = ${selector};
        const targetIndex = ${index};
        const samples = [];
        let previous = null;
        let stableFrames = 0;
        const round = (n) => Math.round(n * 100) / 100;
        const rectOf = (e) => {
          if (!e) return null;
          const r = e.getBoundingClientRect();
          return { l: round(r.left), t: round(r.top), r: round(r.right), b: round(r.bottom), w: round(r.width), h: round(r.height) };
        };
        const pointOf = (r) => r ? { x: round(r.l + r.w / 2), y: round(r.t + r.h / 2) } : null;
        const elementOf = (e) => e ? { tag: e.tagName, id: e.id || '', cls: String(e.className || '').slice(0, 180) } : null;
        const sameRect = (a, b) => !!a && !!b && ['l', 't', 'r', 'b', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 0.25);
        const transformState = (value) => {
          if (!value || value === 'none') return { settled: true, value: value || 'none' };
          const m = value.match(/^matrix\\(([^)]+)\\)$/);
          if (m) {
            const n = m[1].split(',').map(Number);
            return { settled: n.length === 6 && Math.abs(n[0] - 1) <= 0.001 && Math.abs(n[1]) <= 0.001 && Math.abs(n[2]) <= 0.001 && Math.abs(n[3] - 1) <= 0.001 && Math.abs(n[4]) <= 0.25 && Math.abs(n[5]) <= 0.25, value };
          }
          const m3 = value.match(/^matrix3d\\(([^)]+)\\)$/);
          if (m3) {
            const n = m3[1].split(',').map(Number);
            return { settled: n.length === 16 && Math.abs(n[0] - 1) <= 0.001 && Math.abs(n[5] - 1) <= 0.001 && Math.abs(n[10] - 1) <= 0.001 && Math.abs(n[15] - 1) <= 0.001 && Math.abs(n[12]) <= 0.25 && Math.abs(n[13]) <= 0.25 && Math.abs(n[14]) <= 0.25, value };
          }
          return { settled: false, value };
        };
        const snapshot = () => {
          const target = document.querySelectorAll(targetSelector)[targetIndex];
          const panel = document.getElementById('vacationPanel');
          const targetRect = rectOf(target);
          const panelRect = rectOf(panel);
          const point = pointOf(targetRect);
          const top = point && point.x >= 0 && point.x <= innerWidth && point.y >= 0 && point.y <= innerHeight ? document.elementFromPoint(point.x, point.y) : null;
          const transform = transformState(panel ? getComputedStyle(panel).transform : null);
          const pick = document.getElementById('tripDatePickBar');
          const pickRect = rectOf(pick);
          const topMatch = !!target && !!top && (top === target || target.contains(top));
          return {
            at: round(performance.now() - started),
            target: elementOf(target), targetRect, point, top: elementOf(top), topMatch,
            panelRect, transform,
            tabs: {
              matrix: document.getElementById('tabMatrix') ? getComputedStyle(document.getElementById('tabMatrix')).display : null,
              trips: document.getElementById('tabTrips') ? getComputedStyle(document.getElementById('tabTrips')).display : null
            },
            pickBar: { present: !!pick, display: pick ? getComputedStyle(pick).display : null, rect: pickRect },
            year: document.getElementById('yearDisplay') ? document.getElementById('yearDisplay').textContent : null
          };
        };
        const finish = (ok, current) => resolve({ ok, point: current && current.point, diagnostics: { last: current || null, samples: samples.slice(-8) } });
        const tick = () => {
          const current = snapshot();
          samples.push(current);
          const valid = !!current.targetRect && current.targetRect.w > 0 && current.targetRect.h > 0 && !!current.panelRect && current.transform.settled && !!current.point && current.point.x >= 0 && current.point.x <= innerWidth && current.point.y >= 0 && current.point.y <= innerHeight;
          if (valid && previous && sameRect(current.targetRect, previous.targetRect) && sameRect(current.panelRect, previous.panelRect)) stableFrames += 1;
          else stableFrames = valid ? 1 : 0;
          previous = current;
          if (valid && stableFrames >= 4 && current.topMatch) return finish(true, current);
          if (performance.now() - started >= timeoutMs) return finish(false, current);
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }))()`, 8000);
      if (!result || !result.ok) {
        const diagnostics = result && result.diagnostics ? result.diagnostics : { last: null, samples: [] };
        console.log('  DIAG geometryStable timeout: ' + JSON.stringify({ label, selector: sel, diagnostics }));
        throw new Error('geometryStable timeout for ' + label);
      }
      return result.point;
    }
    async function clickGeometryStable(sel, label, idx) {
      const point = await geometryStablePoint(sel, label, idx);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
      await sleep(250);
      return point;
    }
    // сообщение «у поля»: .trip-form-error — потомок родителя поля, виден на экране
    const fieldError = (id) => ev('(() => { const f = document.getElementById(' + q(id) + '); if (!f) return null; const e = [...f.parentNode.querySelectorAll("div.trip-form-error")].find(x => x.offsetParent !== null && x.textContent.trim()); return e ? e.textContent.trim() : null; })()');
    async function fillValid(title, opts) {
      opts = opts || {};
      await typeInto('tripTitle', title);
      await typeInto('tripPhone', opts.phone || '89991234567');
      await ev('(() => { const o = document.getElementById("transportOutMode"), b = document.getElementById("transportBackMode"); o.value = "avia"; o.dispatchEvent(new Event("change",{bubbles:true})); b.value = "zd"; b.dispatchEvent(new Event("change",{bubbles:true})); })()');
    }
    const cellRect = (emp, day) => ev('(() => { const c = document.querySelector(\'#matrixBody .day-cell-data[data-emp="' + emp + '"][data-day="' + day + '"]\'); if (!c) return null; const r = c.getBoundingClientRect(); return {x: r.left + r.width/2, y: r.top + r.height/2, w: r.width}; })()');
    // V8-T7 (P3-3/P3-4): ячейка нужного дня должна быть на экране ДО клика/протяжки — иначе при показе другого времени года
    // (Матрица открывается на сегодняшнем дне) клик уходит мимо панели и закрывает её. Прокручиваем именно обёртку Матрицы:
    // scrollIntoView(center) сдвигает ВСЕ прокручиваемые предки (в т.ч. панель с overflow:hidden) и уводит Матрицу за экран.
    const centerCell = (emp, day) => ev('(() => { const w = document.getElementById("matrixWrapper"); const c = document.querySelector(\'#matrixBody .day-cell-data[data-emp="' + emp + '"][data-day="' + day + '"]\'); if (!w || !c) return false; const cr = c.getBoundingClientRect(), wr = w.getBoundingClientRect(); w.scrollLeft += (cr.left - wr.left) - (w.clientWidth - cr.width) / 2; w.scrollTop += (cr.top - wr.top) - (w.clientHeight - cr.height) / 2; return true; })()');
    // V8-T7 (P3-4): протяжка не по «голому sleep»: ждём панель выбора дат, прокручиваем ячейки в видимую область
    // и убеждаемся, что обе ячейки на экране и ничем не перекрыты; по завершении ждём снятия режима.
    const dragDays = async (emp, day1, day2) => {
      if (!(await k.waitFor('!!document.getElementById("tripDatePickBar")', 6000))) return false;
      const lo = Math.min(day1, day2), hi = Math.max(day1, day2);
      // середина диапазона по центру области прокрутки Матрицы (#matrixWrapper): обе крайние ячейки помещаются на экран.
      await centerCell(emp, Math.round((lo + hi) / 2));
      const vis = (day) => '(() => { const c = document.querySelector(\'#matrixBody .day-cell-data[data-emp="' + emp + '"][data-day="' + day + '"]\'); if (!c) return false; const r = c.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && !!e && (e === c || c.contains(e)); })()';
      if (!(await k.waitFor(vis(day1) + ' && ' + vis(day2), 4000))) {
        // диагностика вместо молчаливого отказа (T5 #4): где ячейки и что их перекрывает
        const diag = await ev('(() => { const o = []; for (const d of [' + day1 + ', ' + day2 + ']) { const c = document.querySelector(\'#matrixBody .day-cell-data[data-emp="' + emp + '"][data-day="\' + d + \'"]\'); if (!c) { o.push({ d, cell: null }); continue; } const r = c.getBoundingClientRect(); const e = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2); o.push({ d, l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), top: e ? (e.tagName + "." + e.className) : null }); } return { cells: o, iw: innerWidth, ih: innerHeight, year: document.getElementById("yearDisplay").textContent, matrixDisplay: getComputedStyle(document.getElementById("matrixWrapper")).display, wrap: (() => { const w = document.getElementById("matrixWrapper"), r = w.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), sl: w.scrollLeft }; })(), panel: (() => { const p = document.getElementById("vacationPanel"), r = p.getBoundingClientRect(); return { cls: p.className, l: Math.round(r.left), w: Math.round(r.width), sl: p.scrollLeft, tr: getComputedStyle(p).transform }; })() }; })()');
        console.log('  DIAG dragDays(' + emp + ', ' + day1 + ', ' + day2 + '): ' + JSON.stringify(diag));
        return false;
      }
      const a = await cellRect(emp, day1);
      const b = await cellRect(emp, day2);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x, y: a.y });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: a.x, y: a.y, button: 'left', clickCount: 1 });
      if (day2 !== day1) {
        const steps = Math.abs(day2 - day1);
        for (let i = 1; i <= steps; i++) {
          await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * i / steps, y: a.y, button: 'left', buttons: 1 });
        }
      }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: b.x, y: b.y, button: 'left', clickCount: 1 });
      // режим выбора завершается синхронно по mouseup; ждём условие, а не фиксированную паузу
      return await k.waitFor('!document.getElementById("tripDatePickBar")', 4000);
    };
    const drag = (emp, d1, d2) => dragDays(emp, DOY(d1), DOY(d2));
    const matrixVisible = () => ev('getComputedStyle(document.getElementById("matrixWrapper")).display !== "none"');
    const formVisible = () => ev('getComputedStyle(document.getElementById("tripsListView")).display !== "none" && !!document.getElementById("tripFormPanel")');
    const pickBarPresent = () => ev('!!document.getElementById("tripDatePickBar")');
    const popupShown = () => ev('document.getElementById("cellPopup").classList.contains("show")');

    // ----------------------------------------------------------------------------------------------
    // серверная часть п.4/п.5 (curl-слой): дубль участника, формат телефона, payload робота
    // ----------------------------------------------------------------------------------------------
    console.log('--- сервер: api/trips.php (дубль участника, телефон) ---');
    const p = (emp, s, e) => ({ employeeId: emp, startDate: s || D(23), endDate: e || D(25) });
    const baseBody = (title, parts, extra) => Object.assign({ title, location: '', comment: '', status: 'forecast', participants: parts, phone: '+79991234567', transportOutRequired: 1, transportOutMode: 'avia', transportBackRequired: 1, transportBackMode: 'zd' }, extra || {});

    let r = await api(admin, 'POST', 'api/trips.php', baseBody('SRV dup', [p('emp_2'), p('emp_2')]));
    check('П5 сервер: POST с двумя одинаковыми employeeId → 400 duplicate_participant (а не 500)', r.status === 400 && r.json.error === 'duplicate_participant', r.status + ' ' + JSON.stringify(r.json));
    check('П5 сервер: в ответе понятное сообщение и employeeId', /уже в командировке/i.test(r.json.message || '') && r.json.employeeId === 'emp_2', JSON.stringify(r.json));
    check('П5 сервер: после отклонённого POST командировка не создана', !(await findTrip('SRV dup')));

    r = await api(admin, 'POST', 'api/trips.php', baseBody('SRV ok', [p('emp_2'), p('emp_3', D(24), D(26))], { location: 'Казань' })); // V8-T2: confirm требует место назначения
    check('П5 сервер: два разных участника — создаётся (200/201)', (r.status === 200 || r.status === 201) && r.json.success === true, r.status + ' ' + JSON.stringify(r.json).slice(0, 200));
    const srvTrip = r.json.trip || {};
    check('П4 сервер: телефон +79991234567 принят и возвращается без изменений', srvTrip.phone === '+79991234567', JSON.stringify(srvTrip.phone));

    r = await api(admin, 'PUT', 'api/trips.php?id=' + srvTrip.id, { participants: [p('emp_2'), p('emp_3'), p('emp_2', D(26), D(27))], entryVersion: srvTrip.version });
    check('П5 сервер: PUT с повтором employeeId → 400 duplicate_participant', r.status === 400 && r.json.error === 'duplicate_participant', r.status + ' ' + JSON.stringify(r.json));
    const after = await findTrip('SRV ok');
    check('П5 сервер: после отклонённого PUT состав не изменился (2 участника)', after && after.participants.length === 2, JSON.stringify(after && after.participants));

    r = await api(admin, 'PUT', 'api/trips.php?id=' + srvTrip.id + '&action=confirm');
    const reqRow = L.sql(env.tmpDb, "select payload from trip_requests where trip_id='" + srvTrip.id + "' order by request_id limit 1;").trim();
    let payload = null; try { payload = JSON.parse(reqRow); } catch (e) { /* */ }
    check('П4 сервер: payload для робота несёт employee.phone = +79991234567', payload && payload.employee && payload.employee.phone === '+79991234567', reqRow.slice(0, 200));

    r = await api(sup0, 'POST', 'api/trips.php', baseBody('SRV sup dup', [p('emp_2'), p('emp_2')]));
    check('П5 сервер: supervisor — тот же отказ на дубль (400)', r.status === 400 && r.json.error === 'duplicate_participant', r.status + ' ' + JSON.stringify(r.json));
    r = await api(sup0, 'POST', 'api/trips.php', baseBody('SRV sup ok', [p('emp_2'), p('emp_4')]));
    check('П5 сервер: supervisor своего отдела — два разных участника создаются', (r.status === 200 || r.status === 201) && r.json.success === true, r.status + ' ' + JSON.stringify(r.json).slice(0, 200));

    // прежняя запись с «старым» форматом телефона и выключенным плечом — нужна для проверок формы (п.3/п.4)
    const legacy = (await api(admin, 'POST', 'api/trips.php', baseBody('LEGACY', [p('emp_4', D(10), D(12))], { phone: '+7 (999) 000-00-00', transportOutRequired: 0, transportOutMode: null, transportBackRequired: 1, transportBackMode: 'avia' }))).json.trip;
    check('П4 сервер: прежний формат телефона «+7 (999) 000-00-00» по-прежнему принимается', legacy && legacy.phone === '+7 (999) 000-00-00', JSON.stringify(legacy && legacy.phone));

    // ----------------------------------------------------------------------------------------------
    // браузер, admin
    // ----------------------------------------------------------------------------------------------
    console.log('--- браузер: admin ---');
    await load(admin);
    cdp.exceptions.length = 0;

    // ---- п.4: телефон ----
    await guard('п.4 телефон', async () => {
    await newForm();
    await ev('document.getElementById("tripPhone").focus()');
    await sleep(100);
    check('П4 при фокусе на пустом поле стоит «+7 »', (await val('tripPhone')) === '+7 ', JSON.stringify(await val('tripPhone')));
    for (let i = 0; i < 5; i++) {
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
    }
    await sleep(80);
    check('П4 префикс «+7 » удалить нельзя (5×Backspace)', (await val('tripPhone')) === '+7 ', JSON.stringify(await val('tripPhone')));
    const forms = { '89991234567': 'с 8', '79991234567': 'с 7', '+79991234567': 'с +7', '9991234567': '10 цифр' };
    for (const raw of Object.keys(forms)) {
      await ev('(() => { const e = document.getElementById("tripPhone"); e.value = ""; e.dispatchEvent(new Event("input",{bubbles:true})); e.focus(); })()');
      await cdp.send('Input.insertText', { text: raw });
      await sleep(80);
      check('П4 вставка ' + forms[raw] + ' (' + raw + ') → «+7 (999) 123-45-67»', (await val('tripPhone')) === '+7 (999) 123-45-67', JSON.stringify(await val('tripPhone')));
    }
    await ev('(() => { const e = document.getElementById("tripPhone"); e.value = ""; e.dispatchEvent(new Event("input",{bubbles:true})); e.focus(); })()');
    for (const ch of '999') { await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
    await sleep(80);
    check('П4 посимвольный набор «999» после «+7 » → «+7 (999»', (await val('tripPhone')) === '+7 (999', JSON.stringify(await val('tripPhone')));
    // V8-T7 P1-1: все формы набора ПО ОДНОМУ СИМВОЛУ дают «+7 (999) 123-45-67»; «8»/«7» сразу после «+7 » — код страны
    const typedForms = [['89991234567', 'с 8'], ['79991234567', 'с 7'], ['+7' + '9991234567', 'с +7'], ['9991234567', '10 цифр']];
    for (const [raw, label] of typedForms) {
      await resetPhone();
      await typeKeys('tripPhone', raw);
      const got = await val('tripPhone');
      check('П1-1 посимвольный набор ' + label + ' (' + raw + ') → «+7 (999) 123-45-67»', got === '+7 (999) 123-45-67', JSON.stringify(got));
      check('П1-1 ... и на сервер уйдёт полный номер +7 + 10 цифр (canonicalPhone)', (await ev('Trips.canonicalPhone(document.getElementById("tripPhone").value)')) === '+7' + '9991234567', JSON.stringify(await ev('Trips.canonicalPhone(document.getElementById("tripPhone").value)')));
    }
    await resetPhone();
    await typeKeys('tripPhone', '8');
    check('П1-1 первая «8» после «+7 » — код страны: поле остаётся «+7 », цифры номера нет', (await val('tripPhone')) === '+7 ', JSON.stringify(await val('tripPhone')));
    await typeKeys('tripPhone', '812');
    check('П1-1 после кода страны «8» номер с «8» (812…) вводится как обычные цифры → «+7 (812»', (await val('tripPhone')) === '+7 (812', JSON.stringify(await val('tripPhone')));
    await ev('document.getElementById("tripPhone").value = "+7 (999) 123-45-67"; document.getElementById("tripPhone").select()');
    await typeKeys('tripPhone', '8');
    check('П1-1 выделили весь номер и набрали «8» — снова код страны (поле «+7 »)', (await val('tripPhone')) === '+7 ', JSON.stringify(await val('tripPhone')));
    await typeKeys('tripPhone', '9991234567');
    check('П1-1 ... и дальнейший набор 9991234567 даёт «+7 (999) 123-45-67»', (await val('tripPhone')) === '+7 (999) 123-45-67', JSON.stringify(await val('tripPhone')));
    await shot('T1_phone_prefix');
    await ev('(() => { const e = document.getElementById("tripPhone"); e.value = ""; e.dispatchEvent(new Event("input",{bubbles:true})); e.blur(); })()');
    await sleep(60);
    });

    // ---- п.3: способ проезда ----
    await guard('п.3 способ проезда', async () => {
    check('П3 admin: select «Выезд» не заблокирован при включённом чекбоксе', await ev('!document.getElementById("transportOutMode").disabled'));
    check('П3 admin: select «Возврат» не заблокирован при включённом чекбоксе', await ev('!document.getElementById("transportBackMode").disabled'));
    await ev('(() => { const s = document.getElementById("transportOutMode"); s.value = "zd"; s.dispatchEvent(new Event("change",{bubbles:true})); })()');
    check('П3 admin: способ «ЖД» выбирается', (await val('transportOutMode')) === 'zd');
    await ev('document.getElementById("transportOutRequired").click()');
    check('П3 «не требуется» блокирует выбор и сбрасывает значение', await ev('document.getElementById("transportOutMode").disabled && document.getElementById("transportOutMode").value === ""'));
    await ev('document.getElementById("transportOutRequired").click()');
    check('П3 повторное включение возвращает выбор (select снова доступен)', await ev('!document.getElementById("transportOutMode").disabled'));
    await shot('T1_transport_enabled');
    });

    // ---- п.5 (UI): повторный выбор сотрудника ----
    await guard('п.5 повторный выбор', async () => {
    await newForm();
    await pickEmployees([2]);
    check('П5 «+ Добавить сотрудника»: выбран emp_2 — одна строка', (await rows()).length === 1);
    await clearToasts();
    await pickEmployees([2]);
    const rs2 = await rows();
    check('П5 повторный выбор того же сотрудника не создаёт вторую строку', rs2.length === 1, JSON.stringify(rs2));
    check('П5 повторный выбор — сообщение «уже в командировке»', (await toasts()).some((t) => /уже в командировке/i.test(t)), JSON.stringify(await toasts()));
    await clearToasts();
    await pickEmployees([2, 3]);
    const rs3 = await rows();
    check('П5 выбор {emp_2, emp_3} при существующем emp_2 добавляет только emp_3', rs3.length === 2 && rs3.map((x) => x.emp).sort().join() === '2,3', JSON.stringify(rs3));
    check('П5 то же — сообщение называет уже добавленного', (await toasts()).some((t) => /уже в командировке/i.test(t)), JSON.stringify(await toasts()));
    await shot('T1_duplicate_participant');

    // черновик от карточки сотрудника (в него заранее положен сам сотрудник — главный путь появления дубля)
    await ev('Trips.closeTripForm()');
    await ev('document.getElementById("tabTrips").click()');
    await clearToasts();
    await ev('Trips.startEmployeePick({ employeeId: "emp_2", name: "Ivanov Ivan", participants: [{ employeeId: "emp_2", name: "Ivanov Ivan", startDate: "", endDate: "" }] })');
    await ev('["2","3"].forEach(id => document.querySelector(".employee[data-id=\\"" + id + "\\"]").dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,ctrlKey:true})))');
    await ev('document.querySelector(".trip-pick-edge-btn-primary").click()');
    await sleep(400);
    const rs4 = await rows();
    check('П5 черновик от карточки сотрудника: повторный выбор того же сотрудника → 2 строки (не 3)', rs4.length === 2 && rs4.map((x) => x.emp).sort().join() === '2,3', JSON.stringify(rs4));
    check('П5 черновик от карточки: сообщение «уже в командировке»', (await toasts()).some((t) => /уже в командировке/i.test(t)), JSON.stringify(await toasts()));

    // выбор в Матрице: форма из popup с повторяющимися строками (getSelectedEmployeeIds + текущий)
    await ev('Trips.renderTripFormInPanel({ title: "Командировка", location: "", comment: "", status: "forecast", participants: [{employeeId: 2, startDate: "' + D(23) + '", endDate: "' + D(25) + '"}, {employeeId: "emp_2", startDate: "' + D(23) + '", endDate: "' + D(25) + '"}, {employeeId: 3, startDate: "' + D(23) + '", endDate: "' + D(25) + '"}] })');
    await sleep(300);
    const rs5 = await rows();
    check('П5 форма от выбора в Матрице: дубль сотрудника (2 и emp_2) схлопывается в одну строку', rs5.length === 2, JSON.stringify(rs5));

    // сохранение с дублем, обойдя UI: строка вставлена вручную
    await newForm();
    await fillValid('FORM dup');
    await pickEmployees([2]);
    await setDates(0, D(23), D(25));
    await ev('(() => { Trips.addParticipantRow(); const r = document.querySelectorAll("#tripParticipants .trip-participant-row"); const n = r[r.length - 1]; n.setAttribute("data-emp-id", "emp_2"); n.querySelector(".trip-participant-name").value = "Ivanov Ivan"; const d = n.querySelectorAll(".trip-participant-date"); d[0].value = "' + D(23) + '"; d[1].value = "' + D(25) + '"; })()');
    await clearToasts();
    await clickSave();
    await sleep(900);
    check('П5 save с дублем строк: на сервер не уходит (командировки нет)', !(await findTrip('FORM dup')));
    check('П5 save с дублем строк: видимое сообщение «уже в командировке»', (await toasts()).some((t) => /уже в командировке/i.test(t)) || /уже в командировке/i.test(await ev('document.getElementById("tripParticipants").parentNode.textContent')), JSON.stringify(await toasts()));
    });

    // ---- п.6: тост при одном лишь открытии формы ----
    await guard('п.6 тост', async () => {
    await ev('Trips.closeTripForm()');
    await clearToasts();
    await ev('window.createTripFromSelection(2, ' + DOY(23) + ', ' + DOY(25) + ')');
    await sleep(500);
    check('П6 createTripFromSelection открывает форму с одним участником', await ev('!!document.getElementById("tripFormPanel")') && (await rows()).length === 1);
    check('П6 при открытии формы нет тоста «Командировка создана»', !(await toasts()).some((t) => /Командировка создана/.test(t)), JSON.stringify(await toasts()));
    check('П6 участник из выбора в Матрице: даты подставлены', (await rows())[0].s === D(23) && (await rows())[0].e === D(25), JSON.stringify(await rows()));
    const idx = fs.readFileSync(path.join(L.ROOT, 'index.html'), 'utf8');
    check("П6 в index.html нет showToast('Командировка создана'…)", !/showToast\(\s*['"]Командировка создана['"]/.test(idx));
    });

    // ---- п.1: сохранение формы ----
    await guard('п.1 сохранение', async () => {
    await newForm();
    cdp.exceptions.length = 0;
    await fillValid('FORM A');
    await pickEmployees([2, 3]);
    await setDates(0, D(23), D(25));
    await setDates(1, D(24), D(26));
    await clearToasts();
    await shot('T1_form_filled');
    await clickSave();
    let tripA = await waitTrip('FORM A');
    const tripAMissing = !tripA;
    if (!tripA) tripA = (await api(admin, 'POST', 'api/trips.php', baseBody('FORM A', [p('emp_2'), p('emp_3')]))).json.trip;
    check('П1 заполненная форма сохраняется (командировка на сервере)', !tripAMissing);
    check('П1 сохранены оба участника с их датами', !tripAMissing && tripA.participants.length === 2 && tripA.participants.some((x) => x.employeeId === 'emp_2' && x.startDate === D(23) && x.endDate === D(25)) && tripA.participants.some((x) => x.employeeId === 'emp_3' && x.startDate === D(24) && x.endDate === D(26)), JSON.stringify(tripA && tripA.participants));
    check('П4 телефон «89991234567» ушёл на сервер как +79991234567', !tripAMissing && tripA.phone === '+79991234567', JSON.stringify(tripA && tripA.phone));
    check('П3 выбранные способы проезда «туда: Авиа», «обратно: ЖД» сохранены', !tripAMissing && tripA.transportOutMode === 'avia' && tripA.transportBackMode === 'zd', JSON.stringify(tripA && [tripA.transportOutMode, tripA.transportBackMode]));
    await sleep(500);
    check('П1 после сохранения форма закрыта, виден список', await ev('!document.getElementById("tripFormPanel") && !!document.getElementById("tripsList")'));
    check('П1 командировка появилась в списке', (await ev('(document.getElementById("tripsList")||{textContent:""}).textContent')).includes('FORM A'));
    check('П1/П6 тост об успехе показан после сохранения', (await toasts()).some((t) => /Заведена новая командировка|создана|сохранена/i.test(t)), JSON.stringify(await toasts()));
    await shot('T1_saved_list');
    await ev('document.getElementById("tabMatrix").click()');
    await sleep(300);
    const mx = await ev('(() => { const c = (e, d) => document.querySelector(\'#matrixBody .day-cell-data[data-emp="\' + e + \'"][data-day="\' + d + \'"]\'); return { a: /type-trip-/.test(c(2, ' + DOY(23) + ').className), b: /type-trip-/.test(c(3, ' + DOY(26) + ').className), out: /type-trip-/.test(c(2, ' + DOY(27) + ').className) }; })()');
    check('П1 командировка видна в Матрице (обе строки участников, только в их датах)', mx.a && mx.b && !mx.out, JSON.stringify(mx));
    await shot('T1_matrix_trip');
    check('П1 при сохранении нет исключений JS (ReferenceError/TypeError)', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));

    // правка существующей командировки сохраняется (PUT) и не затирает неотображаемые поля
    await api(admin, 'PUT', 'api/trips.php?id=' + tripA.id, { location: 'Тюмень', comment: 'КОММЕНТАРИЙ', entryVersion: tripA.version });
    await load(admin);
    await openExisting(tripA.id);
    await typeInto('tripTitle', 'FORM A2', true);
    await clickSave();
    await sleep(1200);
    const tripA2 = await findTrip('FORM A2');
    check('П1 правка существующей командировки сохраняется (PUT)', !!tripA2 && tripA2.id === tripA.id);
    check('П1 правка: место и комментарий (нет в форме) не затёрты', tripA2 && tripA2.location === 'Тюмень' && tripA2.comment === 'КОММЕНТАРИЙ', JSON.stringify(tripA2 && [tripA2.location, tripA2.comment]));
    });

    // ---- п.1: валидация видимая ----
    await guard('п.1 валидация', async () => {
    const before = (await listTrips()).length;
    await newForm();
    await typeInto('tripTitle', 'FORM V');
    await pickEmployees([2]);
    await setDates(0, D(23), D(25));
    await ev('(() => { const o = document.getElementById("transportOutMode"); o.value = "avia"; const b = document.getElementById("transportBackMode"); b.value = "zd"; })()');
    await typeInto('tripLocation', 'Казань');
    await clearToasts();
    // V8-T7 P3-5: телефон обязателен только для «Подтвердить»; для «На подтверждение»/«Сохранить» пустой допустим
    await k.click('#tripConfirmBtn');
    await sleep(500);
    check('П1 пустой телефон + «Подтвердить»: сообщение видно у поля телефона', /телефон/i.test((await fieldError('tripPhone')) || ''), JSON.stringify(await fieldError('tripPhone')));
    await shot('T1_validation_phone');
    check('П1 пустой телефон + «Подтвердить»: запрос не ушёл', (await listTrips()).length === before);
    await typeInto('tripPhone', '123');
    await clearToasts();
    await clickSave();
    await sleep(400);
    check('П1 телефон из 3 цифр: сообщение у поля (и для «На подтверждение»)', /Телефон/.test((await fieldError('tripPhone')) || ''), JSON.stringify(await fieldError('tripPhone')));
    await typeInto('tripPhone', '', true);
    await ev('document.getElementById("tripPhone").value = ""');
    await typeInto('tripPhone', '9991234567');
    await ev('document.getElementById("transportBackMode").value = ""');
    await clearToasts();
    await clickSave();
    await sleep(400);
    check('П1 не выбран способ проезда: сообщение у поля «Возврат»', /способ/i.test((await fieldError('transportBackMode')) || ''), JSON.stringify(await fieldError('transportBackMode')));
    await ev('document.getElementById("transportBackMode").value = "zd"; document.getElementById("transportOutMode").value = "avia"');
    await setDates(0, D(26), D(24));
    await clearToasts();
    await clickSave();
    await sleep(400);
    check('П1 дата окончания раньше начала: видимое сообщение', (await toasts()).some((t) => /позже|раньше|окончан/i.test(t)) || /позже|раньше|окончан/i.test(await ev('document.getElementById("tripParticipants").parentNode.textContent')), JSON.stringify(await toasts()));
    await setDates(0, '', '');
    await clearToasts();
    await clickSave();
    await sleep(400);
    check('П1 не указаны даты: видимое сообщение у строки участника', /дат/i.test(await ev('document.getElementById("tripParticipants").parentNode.textContent')) , await ev('document.getElementById("tripParticipants").parentNode.textContent'));
    // ни одной заполненной строки участников — раньше return без сообщения
    await newForm();
    await typeInto('tripTitle', 'FORM V2');
    await typeInto('tripPhone', '9991234567');
    await ev('Trips.addParticipantRow()');
    await clearToasts();
    await clickSave();
    await sleep(400);
    check('П1 только пустая строка участника: видимое сообщение (не молчаливый return)', (await toasts()).some((t) => /участник/i.test(t)) || /участник/i.test(await ev('document.getElementById("tripParticipants").parentNode.textContent')), JSON.stringify(await toasts()));
    check('П1 валидация: командировки с ошибочными данными не созданы', !(await findTrip('FORM V')) && !(await findTrip('FORM V2')));
    });

    // ---- V8-T7 P3-5: телефон обязателен только для «Подтвердить»; P1-1: набранный по символам номер доходит до сервера ----
    await guard('P3-5 прогноз без телефона / P1-1 набор до сервера', async () => {
      const setTransport = () => ev('(() => { const o = document.getElementById("transportOutMode"), b = document.getElementById("transportBackMode"); o.value = "avia"; b.value = "zd"; })()');
      await newForm();
      await typeInto('tripTitle', 'FORM NOPH');
      await pickEmployees([3]);
      await setDates(0, D(8), D(9));
      await setTransport();
      await clickSave();
      const t = await waitTrip('FORM NOPH');
      check('П3-5 «На подтверждение» без телефона: прогноз создан (forecast, телефон пуст)', !!t && t.status === 'forecast' && !t.phone, JSON.stringify(t && [t.status, t.phone]));
      if (t) {
        await openExisting(t.id);
        check('П3-5 форма прогноза без телефона: поле телефона пустое', (await val('tripPhone')) === '', JSON.stringify(await val('tripPhone')));
        await typeInto('tripTitle', 'FORM NOPH 2', true);
        await clickSave();
        const t2 = await waitTrip('FORM NOPH 2');
        check('П3-5 повторное «На подтверждение» прогноза без телефона проходит (правка сохранена)', !!t2 && t2.id === t.id && !t2.phone && t2.status === 'forecast', JSON.stringify(t2 && [t2.id === t.id, t2.phone]));
      }
      // посимвольный набор «8…» → на сервере +7 + 10 цифр
      await newForm();
      await typeInto('tripTitle', 'FORM TYPED');
      await typeKeys('tripPhone', '89991234567');
      await pickEmployees([4]);
      await setDates(0, D(8), D(9));
      await setTransport();
      await clickSave();
      const tt = await waitTrip('FORM TYPED');
      check('П1-1 номер, набранный по символам «89991234567», сохранён на сервере как +7 + 10 цифр', !!tt && tt.phone === '+7' + '9991234567', JSON.stringify(tt && tt.phone));
    });

    // ---- V8-T7 P3-2 + решение владельца: подпись «Участники» всегда; обязательные поля помечены «*» как в форме задачи ----
    await guard('P3-2 подпись «Участники», пометки «*»', async () => {
      await newForm();
      const labels = () => ev('[...document.querySelectorAll("#tripFormPanel .trip-form-row > .trip-form-label")].filter(l => l.offsetParent !== null).map(l => l.textContent.replace(/\\s+/g, " ").trim())');
      const ls = await labels();
      check('П3-2 подпись «Участники» видна в новой форме до добавления первого участника', ls.some((l) => /^Участники/.test(l)), JSON.stringify(ls));
      check('«*»: «Название *» — тот же вид, что «Название *» в форме новой задачи', ls.includes('Название *'), JSON.stringify(ls));
      check('«*»: «Участники *» (хотя бы один участник с датами — для любого сохранения)', ls.some((l) => /^Участники \*$/.test(l)), JSON.stringify(ls));
      check('«*»: «Место назначения *» с пояснением «для подтверждения»', ls.some((l) => /^Место назначения \*\s*для подтверждения$/.test(l)), JSON.stringify(ls));
      check('«*»: «Телефон сотрудника *» с пояснением «для подтверждения»', ls.some((l) => /^Телефон сотрудника \*\s*для подтверждения$/.test(l)), JSON.stringify(ls));
      check('«*»: «Транспорт (билеты) *» с пояснением (способ нужен, если отмечен билет)', ls.some((l) => /^Транспорт \(билеты\) \*\s*способ — если нужен билет$/.test(l)), JSON.stringify(ls));
      const optional = ['Комментарий', 'Место отправления', 'Данные о гостинице', 'Бизнес-процесс (HelpMe)', 'Сумма аванса, руб.'];
      check('«*»: необязательные поля (комментарий, отправление, гостиница, бизнес-процесс, аванс) без «*»', optional.every((o) => ls.includes(o)) && !ls.filter((l) => optional.includes(l)).some((l) => l.indexOf('*') >= 0), JSON.stringify(ls));
      const tasksSrc = fs.readFileSync(path.join(L.ROOT, 'js/tasks.js'), 'utf8');
      check('«*»: в js/tasks.js обязательное помечается тем же « *» в тексте <label> (fieldRow(\'Название *\'…))', /fieldRow\('Название \*'/.test(tasksSrc));
      await pickEmployees([2]);
      await ev('Trips.removeParticipantRow(0)');
      await sleep(150);
      check('П3-2 после удаления последнего участника подпись «Участники» остаётся', (await labels()).some((l) => /^Участники/.test(l)), JSON.stringify(await labels()));
      if (SHOTS) {
        // скриншоты на 1440 и 375 px (форма целиком, с «*» и пояснениями)
        await k.size(1440, 900);
        await sleep(300);
        await k.shotEl('#tripFormPanel', 'T7_required_marks_1440', { maxW: 1440 });
        await k.size(375, 812, true);
        await sleep(400);
        await k.shotEl('#tripFormPanel', 'T7_required_marks_375');
        await k.size(1400, 900);
        await sleep(300);
      }
    });

    // ---- V8-T7 P2-1: смена года Матрицы в режиме выбора дат ----
    await guard('P2-1 смена года в режиме выбора дат', async () => {
      const matrixSettled = (quiet) => ev('new Promise(res => { const b = document.getElementById("matrixBody"); let t = setTimeout(done, ' + quiet + '); const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(done, ' + quiet + '); }); mo.observe(b, { childList: true, subtree: true }); function done() { mo.disconnect(); res(true); } })');
      const yearIs = (y) => k.waitFor('document.getElementById("yearDisplay").textContent === "' + y + '"', 6000);
      const rowHl = () => ev('!!document.querySelector("#matrixBody tr.trip-datepick-row .day-cell-data[data-emp=\\"2\\"]")');
      let moved = false;
      try {
        await newForm();
        await typeInto('tripTitle', 'YEAR pick');
        await pickEmployees([2, 3]);
        await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
        check('П2-1 режим выбора дат включён (год Матрицы ' + Y + ')', (await k.waitFor('!!document.getElementById("tripDatePickBar")', 5000)) && (await ev('document.getElementById("yearDisplay").textContent')) === String(Y));
        await clickGeometryStable('#nextYear', 'nextYear in date-pick mode');
        moved = true;
        check('П2-1 ▶ в режиме выбора переключает год Матрицы на ' + (Y + 1) + ', режим выбора остаётся', (await yearIs(Y + 1)) && await pickBarPresent());
        await matrixSettled(700);   // матрица перерисовывается дважды (сразу и после загрузки производственного календаря)
        check('П2-1 после смены года подсветка строки сотрудника не пропала', await rowHl(), 'tr.trip-datepick-row отсутствует');
        check('П2-1 ... и панель режима выбора на месте', await pickBarPresent());
        await shot('T7_year_change_pick_mode');
        check('П2-1 протяжка по ячейкам 10–12 января нового года выполнена', await dragDays(2, 10, 12));
        const ry = await rows();
        check('П2-1 даты подставлены того года, который показан в Матрице (' + (Y + 1) + '-01-10 .. ' + (Y + 1) + '-01-12)', ry[0] && ry[0].s === (Y + 1) + '-01-10' && ry[0].e === (Y + 1) + '-01-12', JSON.stringify(ry));
        check('П2-1 форма вернулась, остальные поля (название) на месте', (await formVisible()) && (await val('tripTitle')) === 'YEAR pick');
      } finally {
        if (moved) {
          await ev('Trips.closeTripForm && Trips.closeTripForm(); document.getElementById("tabMatrix").click()');
          await clickGeometryStable('#prevYear', 'prevYear after date-pick cleanup');
          await yearIs(Y);
          await matrixSettled(700);
        }
      }
    });

    // ---- п.2: 📅 — выбор дат в Матрице ----
    await guard('п.2 выбор дат', async () => {
    await newForm();
    await typeInto('tripTitle', 'PICK new');
    await typeInto('tripPhone', '9991234567');
    await pickEmployees([2, 3]);
    await clearToasts();
    cdp.exceptions.length = 0;
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
    await sleep(500);
    check('П2 📅 переключает на Матрицу (не остаётся на вкладке «Командировки»)', (await matrixVisible()) && !(await ev('getComputedStyle(document.getElementById("tripsListView")).display !== "none"')));
    check('П2 в Матрице показана панель режима выбора дат', await pickBarPresent());
    check('П2 в панели названо ФИО сотрудника', /Ivanov Ivan/.test(await ev('(document.getElementById("tripDatePickBar")||{textContent:""}).textContent')), await ev('(document.getElementById("tripDatePickBar")||{textContent:""}).textContent'));
    check('П2 строка выбранного сотрудника выделена в Матрице', await ev('!!document.querySelector("#matrixBody tr.trip-datepick-row .day-cell-data[data-emp=\\"2\\"]")'));
    await shot('T1_datepick_mode');
    // клик по ячейке ДРУГОГО сотрудника не завершает выбор
    await centerCell(3, DOY(30));
    const other = await cellRect(3, DOY(30));
    if (other) await k.clickXY(other.x, other.y);
    await sleep(300);
    check('П2 клик по строке другого сотрудника не завершает выбор (режим продолжается)', await pickBarPresent() && await matrixVisible());
    check('П2 клик по ячейке в режиме выбора не открывает меню отпуска/командировки (cellPopup)', !(await popupShown()));
    check('П2 подсказка: сообщение про строку нужного сотрудника', (await toasts()).some((t) => /Ivanov Ivan/.test(t)), JSON.stringify(await toasts()));
    // протяжка 23–25 ноября
    check('П2 выбор протяжкой по строке сотрудника (23–25.11)', await drag(2, 23, 25));
    check('П2 после выбора форма возвращается (вкладка «Командировки», форма на месте)', await formVisible());
    check('П2 режим выбора завершён (панель убрана, Матрица скрыта)', !(await pickBarPresent()) && !(await matrixVisible()));
    const rp = await rows();
    check('П2 выбранный диапазон подставлен в даты участника 1', rp[0] && rp[0].s === D(23) && rp[0].e === D(25), JSON.stringify(rp));
    check('П2 даты второго участника не тронуты', rp[1] && rp[1].s === '' && rp[1].e === '', JSON.stringify(rp));
    check('П2 остальные поля формы сохранены (название, телефон)', (await val('tripTitle')) === 'PICK new' && (await val('tripPhone')) === '+7 (999) 123-45-67', (await val('tripTitle')) + ' / ' + (await val('tripPhone')));
    check('П2 при выборе дат нет исключений JS', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    await shot('T1_datepick_done');
    // одиночный клик = один день, второй участник
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(2) button[title*="календар"]', 'calendar participant 2');
    await sleep(400);
    await drag(3, 26, 26);
    const rp2 = await rows();
    check('П2 одиночный клик по ячейке = один день (26.11) у второго участника', rp2[1] && rp2[1].s === D(26) && rp2[1].e === D(26), JSON.stringify(rp2));
    check('П2 даты первого участника после второго выбора сохранились', rp2[0].s === D(23) && rp2[0].e === D(25), JSON.stringify(rp2));
    // Esc и «Отменить»
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
    await sleep(300);
    await ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))');
    await sleep(300);
    check('П2 Esc отменяет выбор и возвращает форму с прежними датами', await formVisible() && !(await pickBarPresent()) && (await rows())[0].s === D(23));
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
    await sleep(300);
    await ev('(document.querySelector("#tripDatePickBar button")||{click(){}}).click()');
    await sleep(300);
    check('П2 кнопка «Отменить» в панели возвращает форму', await formVisible() && !(await pickBarPresent()));
    // сохранение и результат
    await ev('(() => { const o = document.getElementById("transportOutMode"), b = document.getElementById("transportBackMode"); o.value = "avia"; b.value = "zd"; })()');
    await clickSave();
    let tripP = await waitTrip('PICK new');
    const tripPReal = tripP;
    const tripPToasts = JSON.stringify(await toasts());
    if (!tripP) tripP = (await api(admin, 'POST', 'api/trips.php', baseBody('PICK new', [p('emp_2'), p('emp_3')]))).json.trip;
    check('П2 новая командировка с датами из Матрицы сохранена', tripPReal && tripPReal.participants.find((x) => x.employeeId === 'emp_2' && x.startDate === D(23) && x.endDate === D(25)) && tripPReal.participants.find((x) => x.employeeId === 'emp_3' && x.startDate === D(26) && x.endDate === D(26)), JSON.stringify(tripPReal && tripPReal.participants) + ' toasts=' + tripPToasts);

    // существующая командировка
    await openExisting(tripP.id);
    await typeInto('tripTitle', 'PICK new ed', true);
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
    await sleep(500);
    check('П2 существующая командировка: 📅 открывает Матрицу в режиме выбора', (await matrixVisible()) && (await pickBarPresent()));
    await drag(2, 24, 27);
    const re = await rows();
    check('П2 существующая командировка: даты участника заменены (24–27.11), форма вернулась', await formVisible() && re[0].s === D(24) && re[0].e === D(27), JSON.stringify(re));
    check('П2 существующая командировка: набранное название сохранено при возврате', (await val('tripTitle')) === 'PICK new ed');
    await clickSave();
    await sleep(1200);
    const tripP2 = await findTrip('PICK new ed');
    check('П2 существующая командировка: новые даты сохранены на сервере', tripP2 && tripP2.participants.find((x) => x.employeeId === 'emp_2' && x.startDate === D(24) && x.endDate === D(27)), JSON.stringify(tripP2 && tripP2.participants));
    });

    // ---- п.3: прежняя запись с выключенным плечом ----
    await guard('п.3/п.4 прежняя запись', async () => {
    await openExisting(legacy.id);
    check('П3 прежняя запись: плечо «Выезд» не требуется → чекбокс снят, select отключён', await ev('!document.getElementById("transportOutRequired").checked && document.getElementById("transportOutMode").disabled'));
    check('П3 прежняя запись: плечо «Возврат» требуется → select доступен, значение «Авиа»', await ev('!document.getElementById("transportBackMode").disabled && document.getElementById("transportBackMode").value === "avia"'));
    await ev('document.getElementById("transportOutRequired").click()');
    check('П3 прежняя запись: включение плеча возвращает выбор', await ev('!document.getElementById("transportOutMode").disabled'));
    check('П4 прежняя запись: старый формат телефона показан в едином виде «+7 (999) 000-00-00»', (await val('tripPhone')) === '+7 (999) 000-00-00', await val('tripPhone'));
    await ev('(() => { const o = document.getElementById("transportOutMode"); o.value = "zd"; })()');
    await clickSave();
    await sleep(1200);
    const leg2 = await findTrip('LEGACY');
    check('П4 прежняя запись: после сохранения телефон хранится как +79990000000, ничего не сломано', leg2 && leg2.phone === '+79990000000' && leg2.transportOutMode === 'zd' && leg2.transportBackMode === 'avia', JSON.stringify(leg2 && [leg2.phone, leg2.transportOutMode, leg2.transportBackMode]));

    // прежняя запись с нестандартным (не российским) номером: клик по полю его не портит, сохранение без правки не блокируется
    const foreign = (await api(admin, 'POST', 'api/trips.php', baseBody('LEGACY2', [p('emp_3', D(2), D(3))], { phone: '+44 20 7946 0958' }))).json.trip;
    await ev('Trips.loadTrips().then(() => true)');
    await openExisting(foreign.id);
    await ev('document.getElementById("tripPhone").focus()');
    await sleep(80);
    check('П4 прежний нестандартный номер: фокус по полю не искажает значение', (await val('tripPhone')) === '+44 20 7946 0958', await val('tripPhone'));
    await ev('document.getElementById("tripPhone").blur()');
    await clickSave();
    await sleep(1200);
    const foreign2 = await findTrip('LEGACY2');
    check('П4 прежний нестандартный номер: сохранение без правки номера проходит и номер не меняется', foreign2 && foreign2.phone === '+44 20 7946 0958', JSON.stringify(foreign2 && foreign2.phone));
    });

    // ---- защита от мёртвых кнопок: каждый window.Trips.X( в разметке trips.js имеет экспорт ----
    await guard('мёртвые кнопки', async () => {
    const src = fs.readFileSync(path.join(L.ROOT, 'js/trips.js'), 'utf8');
    const used = [...new Set([...src.matchAll(/window\.Trips\.(\w+)\(/g)].map((m) => m[1]))];
    const missing = await ev('(' + JSON.stringify(used) + ').filter(n => typeof Trips[n] !== "function")');
    check('Каждый onclick/oninput="window.Trips.X(…)" имеет экспорт X в window.Trips (' + used.length + ' шт.)', missing.length === 0, JSON.stringify(missing));
    });

    // ----------------------------------------------------------------------------------------------
    // браузер, supervisor своего отдела
    // ----------------------------------------------------------------------------------------------
    console.log('--- браузер: supervisor_zone0 ---');
    await guard('supervisor', async () => {
    await load(sup0);
    cdp.exceptions.length = 0;
    await newForm();
    check('supervisor: форма новой командировки открывается', await ev('!!document.getElementById("tripTitle")'));
    check('П3 supervisor: select способа проезда доступен', await ev('!document.getElementById("transportOutMode").disabled && !document.getElementById("transportBackMode").disabled'));
    await fillValid('SUP trip', { phone: '+7 999 123 45 67' });
    await pickEmployees([2, 4]);
    await clickGeometryStable('#tripParticipants .trip-participant-row:nth-child(1) button[title*="календар"]', 'calendar participant 1');
    await sleep(500);
    await drag(2, 17, 19);
    await setDates(1, D(18), D(20));
    const sr = await rows();
    check('П2 supervisor: даты участника выбраны через 📅 в Матрице', sr[0].s === D(17) && sr[0].e === D(19), JSON.stringify(sr));
    await pickEmployees([2]);
    check('П5 supervisor: повторный выбор отклонён', (await rows()).length === 2);
    await clickSave();
    const tripS = await waitTrip('SUP trip');
    check('П1 supervisor: командировка своего отдела сохраняется', !!tripS && tripS.participants.length === 2, JSON.stringify(tripS && tripS.participants));
    check('П4 supervisor: телефон «+7 999 123 45 67» нормализован до +79991234567', tripS && tripS.phone === '+79991234567', JSON.stringify(tripS && tripS.phone));
    check('supervisor: нет исключений JS', cdp.exceptions.length === 0, cdp.exceptions.join(' | '));
    });

    // ----------------------------------------------------------------------------------------------
    // браузер, viewer — ограничения не сломаны
    // ----------------------------------------------------------------------------------------------
    console.log('--- браузер: viewer ---');
    await guard('viewer', async () => {
    await load(viewer);
    await ev('Trips.getCurrentUser(); null');
    await k.waitFor('!!Trips.getCurrentUser()', 8000);
    await openExisting(legacy.id);
    const vw = await ev('({ out: document.getElementById("transportOutMode").disabled, back: document.getElementById("transportBackMode").disabled, outC: document.getElementById("transportOutRequired").disabled, save: document.querySelector("#tripFormPanel .trip-panel-actions .trip-btn-primary").disabled, phone: document.getElementById("tripPhone").disabled, title: document.getElementById("tripTitle").disabled, pick: [...document.querySelectorAll("#tripParticipants button[title*=\\"календар\\"]")].every(b => b.disabled) })');
    check('П3 viewer: способ проезда заблокирован (оба select и чекбокс)', vw.out && vw.back && vw.outC, JSON.stringify(vw));
    check('viewer: «Сохранить», телефон, название и 📅 заблокированы', vw.save && vw.phone && vw.title && vw.pick, JSON.stringify(vw));
    check('viewer: кнопка «Новая командировка» скрыта', await ev('getComputedStyle(document.getElementById("newTripBtn")||document.body).display === "none" || !document.getElementById("newTripBtn")'));
    await shot('T1_viewer_form');
    check('viewer: сервер отклоняет создание (403)', (await api(viewer, 'POST', 'api/trips.php', baseBody('VIEW', [p('emp_2')]))).status === 403);
    });

    // ----------------------------------------------------------------------------------------------
    check('data/app.db не изменена прогоном (sha1)', sha1(REAL_DB) === dbBefore);
  } finally {
    env.cleanup();
  }
}

main().then(() => {
  console.log('');
  console.log('RESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
}).catch((e) => {
  console.log('  FAIL  необработанная ошибка сьюта — ' + (e && e.stack || e));
  failed++;
  console.log('');
  console.log('RESULT: ' + passed + ' passed, ' + failed + ' failed');
  process.exit(1);
});
