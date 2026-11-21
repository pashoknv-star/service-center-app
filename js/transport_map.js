/**
 * transport_map.js — окно «На карте» модуля «Транспорт» (V10-T10, фаза C). window.TransportMap.
 *
 * Контракт — reports/V10/specs/CONTRACT_UI.md §2:
 *   TransportMap.isAvailable(): boolean   — Leaflet загружен и модуль готов;
 *   TransportMap.open({point:{place,lat,lon}, prev:{place,lat,lon}|null, title?, onApply(result)}) → {close()};
 *   result = {point:{place,lat,lon}|null,                       — «Применить к точке»;
 *            leg:{leg_km, leg_min_map, leg_min}|null}           — «Подставить в маршрут» (округление вверх до 15 мин).
 *   Кнопки независимы (каждая — свой вызов onApply). Закрытие без применения (Esc, ×, подложка, «Отмена», close()) onApply не вызывает.
 *   Прогноз длительности назначения окно НЕ меняет: оно не получает его и не возвращает.
 *
 * Что уходит из браузера (reports/V10/T10_REPORT.md §2):
 *   • POST api/transport_geo.php?action=search  {q}                    — только по Enter / кнопке «Найти» (автодополнения нет: политика Nominatim);
 *   • POST api/transport_geo.php?action=reverse {lat, lon}             — после клика / перетаскивания пина;
 *   • POST api/transport_geo.php?action=route   {lat1, lon1, lat2, lon2} — перегон от предыдущей точки до пина;
 *   • GET https://tile.openstreetmap.org/{z}/{x}/{y}.png               — тайлы (Leaflet, только то, что на экране).
 *   Больше ничего: заголовок окна, адреса и данные заявки в запросы не попадают (окно их не получает).
 *
 * Вывод — только createElement + textContent (названия приходят от внешнего сервиса). Leaflet — локальный js/vendor/leaflet/.
 * Деградация (degraded / rate_limited / 4xx / 5xx / таймаут / сеть) — «Нет связи с картой — введите значения вручную»,
 * «Подставить в маршрут» скрыта, окно, пин и ручное название точки работают.
 * Без сборки и зависимостей (кроме Leaflet и js/transport_geo_round.js).
 */
(function () {
  'use strict';

  var API_GEO = 'api/transport_geo.php';
  var TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
  var OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';
  var CFG = {
    timeoutMs: 8000,          // клиентский таймаут одного обращения к прокси (прокси ждёт сервис 4–6 с)
    rateRetryMs: 1200,        // пауза перед единственным повтором при rate_limited (глобальный лимит сервиса — 1,1 с)
    tileErrorLimit: 3,        // столько ошибок тайлов подряд (без единой удачи) — серая подложка и сообщение
    center: [60.13, 64.8],    // центр карты, если нет ни точки, ни предыдущей точки (район Урая)
    zoom: 7,
    pinZoom: 11,
    narrowPx: 640
  };
  var MSG = {
    offline: 'Нет связи с картой — введите значения вручную',
    rateHint: 'Сервис занят — повторите через секунду.',
    tiles: 'Подложка карты недоступна',
    needName: 'Введите название населённого пункта (без улицы и дома).',
    badName: 'Введите только название населённого пункта — без улицы, дома и цифр.',
    notFound: 'Ничего не найдено. Уточните название или поставьте точку на карте.',
    emptyQuery: 'Введите название населённого пункта.',
    needPin: 'Поставьте точку: клик по карте или поиск.',
    noPrev: 'Предыдущей точки нет — расчёт перегона недоступен. Введите значения вручную в форме.',
    needPinCalc: 'Поставьте точку на карте — здесь появится расчёт от предыдущей точки.',
    sameSpot: 'точки совпадают',
    loading: 'Запрос к карте…'
  };
  var S = null;   // текущее окно (одно на страницу)

  // ------------------------------------------------------------------------------------------ утилиты
  function el(tag, cls, text, attrs) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== null && text !== undefined) e.textContent = text;
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) e.setAttribute(k, attrs[k]);
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function isNum(x) { return typeof x === 'number' && isFinite(x); }
  function r5(x) { return Math.round(x * 1e5) / 1e5; }
  function oneLine(s) { return String(s === null || s === undefined ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function fmtNum(x) { return String(x).replace('.', ','); }
  function fmtKm(x) { return fmtNum(Math.round(x * 10) / 10) + ' км'; }
  function fmtMin(m) {
    var h = Math.floor(m / 60), r = m % 60;
    if (h === 0) return r + ' мин';
    return r === 0 ? h + ' ч' : h + ' ч ' + r + ' мин';
  }
  function haversineKm(a, b, c, d) {
    var R = 6371, rad = Math.PI / 180, dLat = (c - a) * rad, dLon = (d - b) * rad;
    var x = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(a * rad) * Math.cos(c * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  function hasCoords(p) { return !!p && isNum(p.lat) && isNum(p.lon); }
  function roundSec(sec, minMap) {
    var g = window.TransportGeoRound;
    var m = g && typeof g.legMinMap === 'function' ? g.legMinMap(sec) : null;
    return m === null || m === undefined ? (isNum(minMap) ? minMap : null) : m;
  }

  function isAvailable() {
    return !!(window.L && typeof window.L.map === 'function' && typeof window.L.tileLayer === 'function' && typeof window.L.marker === 'function');
  }

  // ------------------------------------------------------------------------------------------ обращения к прокси
  /** Одно обращение. Всегда резолвится: {ok:true, data} | {ok:false, reason, rate?, invalid?, code?}. */
  function doCall(s, action, body) {
    return new Promise(function (resolve) {
      if (s.closed) { resolve({ ok: false, reason: 'closed' }); return; }
      var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      var timedOut = false;
      var timer = setTimeout(function () { timedOut = true; if (ctrl) ctrl.abort(); }, CFG.timeoutMs);
      var rec = { ctrl: ctrl, timer: timer };
      s.calls.push(rec);
      var done = false;
      function finish(r) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        var i = s.calls.indexOf(rec);
        if (i >= 0) s.calls.splice(i, 1);
        resolve(r);
      }
      var opt = { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(body) };
      if (ctrl) opt.signal = ctrl.signal;
      var p;
      try { p = fetch(API_GEO + '?action=' + action, opt); } catch (e) { finish({ ok: false, reason: 'network' }); return; }
      p.then(function (resp) {
        return resp.text().then(function (txt) {
          var data = null;
          try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
          if (resp.status === 422) { finish({ ok: false, invalid: true, code: data && data.error, reason: 'invalid' }); return; }
          if (resp.status >= 400) { finish({ ok: false, reason: 'http_' + resp.status }); return; }
          if (!data || typeof data !== 'object' || data.success !== true) { finish({ ok: false, reason: 'bad_response' }); return; }
          if (data.degraded) {
            var why = typeof data.reason === 'string' ? data.reason : 'degraded';
            finish({ ok: false, reason: why, rate: why === 'rate_limited' });
            return;
          }
          finish({ ok: true, data: data });
        });
      }).catch(function () {
        finish({ ok: false, reason: s.closed ? 'closed' : (timedOut ? 'timeout' : 'network') });
      });
    });
  }
  /** Обращение с одним повтором при rate_limited (прокси не ждёт глобальный лимит, а отказывает). */
  function callRetry(s, action, body, skipRetry) {
    return doCall(s, action, body).then(function (r) {
      if (!r.rate || s.closed || (skipRetry && skipRetry())) return r;
      return new Promise(function (res) { s.timers.push(setTimeout(res, CFG.rateRetryMs)); }).then(function () {
        return s.closed ? r : doCall(s, action, body);
      });
    });
  }
  function isBusy() {
    if (!S) return false;
    return !!(S.busy.search || S.ch.reverse.busy || S.ch.route.busy || S.ch.reverse.pending || S.ch.route.pending);
  }
  function refreshBusy(s) {
    if (s.closed) return;
    var b = !!(s.busy.search || s.ch.reverse.busy || s.ch.route.busy);
    s.dom.status.textContent = b ? MSG.loading : '';
    s.dom.status.hidden = !b;
    s.dom.dlg.setAttribute('aria-busy', b ? 'true' : 'false');
    if (s.busy.search && document.activeElement === s.dom.search) s.dom.q.focus();   // кнопка гаснет — фокус не должен уйти на body
    s.dom.search.disabled = !!s.busy.search;
  }

  // ------------------------------------------------------------------------------------------ расчёт и пин
  function currentFail(s) {
    var out = null;
    ['search', 'reverse', 'route'].forEach(function (k) {
      var f = s.fails[k];
      if (f && f.gen === s.gen && !out) out = f;
    });
    return out;
  }
  function renderWarn(s) {
    if (s.closed) return;
    var w = s.dom.warn, f = currentFail(s);
    clear(w);
    if (!f) { w.hidden = true; return; }
    var rate = ['search', 'reverse', 'route'].some(function (k) { return s.fails[k] && s.fails[k].gen === s.gen && s.fails[k].rate; });
    w.appendChild(el('div', null, MSG.offline));
    if (rate) w.appendChild(el('div', 'tm-muted', MSG.rateHint));
    w.hidden = false;
  }
  function failed(s, kind, r, gen) {
    s.fails[kind] = { gen: gen, reason: r.reason, rate: !!r.rate };
  }
  function legReady(s) {
    return !!(s.route && s.route.legMin > 0 && !currentFail(s));
  }

  function renderSide(s) {
    if (s.closed) return;
    var focusKey = document.activeElement && s.dom.dlg.contains(document.activeElement) ? document.activeElement.getAttribute('data-tm') : null;
    var d = s.dom;
    // координаты
    d.coords.textContent = s.pin ? 'координаты: ' + fmtNum(s.pin.lat) + ', ' + fmtNum(s.pin.lon) : MSG.needPin;
    d.apply.disabled = !s.pin;
    // название по обратному геокоду
    clear(d.rev);
    if (s.rev) {
      if (s.rev.name) {
        d.rev.appendChild(document.createTextNode(s.rev.src === 'search' ? 'Найденный населённый пункт: ' : 'Ближайший населённый пункт: '));
        d.rev.appendChild(el('b', null, s.rev.name));
        if (s.rev.county && s.rev.src !== 'search') d.rev.appendChild(el('span', 'tm-muted', ' · ' + s.rev.county));
        if (s.rev.src === 'reverse' && oneLine(d.name.value) !== s.rev.name) {
          d.rev.appendChild(document.createTextNode(' '));
          d.rev.appendChild(el('button', 'tm-btn tm-small', 'Взять название', { type: 'button', 'data-tm': 'use-rev' }));
        }
      } else {
        d.rev.appendChild(el('div', null, 'Вне населённых пунктов' + (s.rev.county ? ' (' + s.rev.county + ')' : '')));
        var kn = nearestKnown(s);
        if (kn) {
          var row = el('div', 'tm-known');
          row.appendChild(document.createTextNode('Ближайший известный пункт: '));
          row.appendChild(el('b', null, kn.place));
          row.appendChild(el('span', 'tm-muted', ' (≈ ' + fmtKm(kn.km) + ' по прямой) '));
          row.appendChild(el('button', 'tm-btn tm-small', 'Взять название', { type: 'button', 'data-tm': 'use-known' }));
          d.rev.appendChild(row);
        }
      }
    }
    renderCalc(s);
    renderWarn(s);
    d.name.setAttribute('aria-invalid', 'false');
    if (focusKey && !s.dom.dlg.contains(document.activeElement)) {   // сфокусированный элемент пересоздан/удалён — фокус не теряем
      var again = s.dom.dlg.querySelector('[data-tm="' + focusKey + '"]');
      if (again && !again.disabled) again.focus();
      else (focusKey === 'use-rev' || focusKey === 'use-known' ? d.name : s.dom.dlg).focus();
    }
  }
  function nearestKnown(s) {
    if (!s.pin) return null;
    var best = null;
    s.known.forEach(function (k) {
      var km = haversineKm(s.pin.lat, s.pin.lon, k.lat, k.lon);
      if (!best || km < best.km) best = { place: k.place, km: km };
    });
    return best;
  }
  function rememberKnown(s, place, lat, lon) {
    place = oneLine(place);
    if (!place || !isNum(lat) || !isNum(lon)) return;
    for (var i = 0; i < s.known.length; i++) if (s.known[i].place === place) return;
    s.known.push({ place: place, lat: lat, lon: lon });
  }

  function renderCalc(s) {
    var c = s.dom.calc, hadFocusLeg = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-tm') === 'leg';
    clear(c);
    if (!hasCoords(s.prev)) { c.appendChild(el('div', 'tm-muted', MSG.noPrev)); return; }
    if (!s.pin) { c.appendChild(el('div', 'tm-muted', MSG.needPinCalc)); return; }
    var name = oneLine(s.dom.name.value) || 'точка';
    c.appendChild(el('div', 'tm-calc-h', 'А: ' + (oneLine(s.prev.place) || 'предыдущая точка') + ' → Б: ' + name));
    var air = haversineKm(s.prev.lat, s.prev.lon, s.pin.lat, s.pin.lon);
    c.appendChild(el('div', 'tm-muted', 'по прямой ≈ ' + fmtKm(air)));
    if (s.ch.route.busy || s.ch.route.pending) { c.appendChild(el('div', null, 'Считаем маршрут…')); return; }
    var r = s.route;
    if (!r) return;   // маршрут не получен (деградация) — сообщение в блоке warn
    c.appendChild(el('div', 'tm-calc-r', fmtKm(r.km) + ' · ' + r.rawMin + ' мин (по карте)'));
    if (r.legMin === 0) { c.appendChild(el('div', 'tm-calc-same', MSG.sameSpot)); return; }
    var box = el('div', 'tm-round');
    box.appendChild(document.createTextNode('Округление вверх до 15 мин: '));
    box.appendChild(el('b', null, r.legMin + ' мин'));
    box.appendChild(el('span', 'tm-muted', ' (' + fmtMin(r.legMin) + ')'));
    if (r.rawSec > 0 && r.rawSec < 900) box.appendChild(el('div', 'tm-muted', 'меньше шага: принято 15 мин'));
    c.appendChild(box);
    if (legReady(s)) {
      var b = el('button', 'tm-btn tm-primary', 'Подставить в маршрут', { type: 'button', 'data-tm': 'leg' });
      c.appendChild(b);
      if (s.legDone) c.appendChild(el('div', 'tm-ok', 'Подставлено в маршрут: ' + r.legMin + ' мин, ' + fmtKm(r.km)));
      if (hadFocusLeg) b.focus();
    }
  }

  /** Поставить / перенести пин. o: {name, county, src:'search'|'initial', view:'fit'|'zoom'|'keep'} */
  function placePin(s, lat, lon, o) {
    if (s.closed) return;
    o = o || {};
    s.gen++;
    var gen = s.gen;
    s.pin = { lat: r5(lat), lon: r5(lon) };
    s.route = null;
    s.rev = null;
    s.legDone = false;
    var ll = window.L.latLng(s.pin.lat, s.pin.lon);
    if (s.marker) s.marker.setLatLng(ll);
    else {
      s.marker = window.L.marker(ll, {
        draggable: true, keyboard: true, title: 'Точка маршрута — перетащите, чтобы переставить',
        icon: window.L.divIcon({ className: 'leaflet-marker-icon tm-pin tm-pin-b', html: '<i></i>', iconSize: [30, 40], iconAnchor: [15, 40] })
      }).addTo(s.map);
      var label = s.marker.getElement && s.marker.getElement() && s.marker.getElement().querySelector('i');
      if (label && hasCoords(s.prev)) label.textContent = 'Б';
      s.marker.on('dragend', function () {
        var p = s.marker.getLatLng().wrap();
        placePin(s, p.lat, p.lng, { view: 'keep' });
      });
    }
    drawLine(s);
    if (o.view === 'fit' && hasCoords(s.prev)) s.map.fitBounds(window.L.latLngBounds([[s.prev.lat, s.prev.lon], [s.pin.lat, s.pin.lon]]), { padding: [40, 40], maxZoom: 12, animate: false });
    else if (o.view === 'zoom') s.map.setView(ll, Math.max(s.map.getZoom(), CFG.pinZoom), { animate: false });
    if (o.name) {
      s.rev = { name: oneLine(o.name), county: oneLine(o.county), src: o.src || 'search' };
      rememberKnown(s, o.name, s.pin.lat, s.pin.lon);
      if (o.src === 'search') setName(s, s.rev.name, false);
    } else if (!(o.src === 'initial' && oneLine(s.dom.name.value))) {
      s.ch.reverse.pending = { gen: gen, lat: s.pin.lat, lon: s.pin.lon };
    }
    if (hasCoords(s.prev)) s.ch.route.pending = { gen: gen, lat1: s.prev.lat, lon1: s.prev.lon, lat2: s.pin.lat, lon2: s.pin.lon };
    renderSide(s);
    refreshBusy(s);
    pump(s, 'reverse');
    pump(s, 'route');
  }
  function drawLine(s) {
    if (s.line) { s.map.removeLayer(s.line); s.line = null; }
    if (hasCoords(s.prev) && s.pin) {
      s.line = window.L.polyline([[s.prev.lat, s.prev.lon], [s.pin.lat, s.pin.lon]], { color: '#7700ff', weight: 3, dashArray: '6 6', interactive: false }).addTo(s.map);
    }
  }
  function setName(s, text, dirty) {
    s.dom.name.value = text;
    s.nameDirty = !!dirty;
    s.dom.nameMsg.textContent = '';
  }

  /** Очередь по виду запроса: не более одного обращения в полёте, промежуточные клики схлопываются до последнего. */
  function pump(s, kind) {
    var ch = s.ch[kind];
    if (s.closed || ch.busy || !ch.pending) return;
    var args = ch.pending;
    ch.pending = null;
    ch.busy = true;
    var body = kind === 'reverse' ? { lat: args.lat, lon: args.lon } : { lat1: args.lat1, lon1: args.lon1, lat2: args.lat2, lon2: args.lon2 };
    refreshBusy(s);
    if (kind === 'route') renderCalc(s);
    callRetry(s, kind, body, function () { return !!ch.pending; }).then(function (r) {
      ch.busy = false;
      if (s.closed) return;
      if (args.gen === s.gen) {   // ответ на устаревшую точку отбрасывается: действует последнее движение пина
        if (r.ok) {
          if (kind === 'reverse') applyReverse(s, r.data);
          else applyRoute(s, r.data);
          var good = kind === 'reverse' ? !!s.rev : !!s.route;
          if (good) s.fails[kind] = null;
          else failed(s, kind, { reason: 'bad_response' }, args.gen);
        } else {
          failed(s, kind, r, args.gen);
        }
        renderSide(s);
      }
      refreshBusy(s);
      pump(s, kind);
    });
  }
  function applyReverse(s, data) {
    var p = data && data.place;
    if (!p || typeof p !== 'object') return;
    var name = typeof p.name === 'string' ? oneLine(p.name) : '';
    s.rev = { name: name || null, county: typeof p.county === 'string' ? oneLine(p.county) : '', src: 'reverse' };
    if (name && !s.nameDirty) setName(s, name, false);   // «известными» пунктами названия из обратного геокода не становятся: пин — не центр пункта
  }
  function applyRoute(s, data) {
    var r = data && data.route;
    if (!r || !isNum(r.km) || !isNum(r.sec)) return;
    var legMin = roundSec(r.sec, r.min_map);
    if (legMin === null) return;
    s.route = { km: r.km, rawSec: r.sec, rawMin: fmtNum(Math.round(r.sec / 6) / 10), legMin: legMin };
  }

  // ------------------------------------------------------------------------------------------ поиск
  function doSearch(s) {
    if (s.closed || s.busy.search) return;
    var qv = oneLine(s.dom.q.value);
    if (!qv) {
      renderResults(s, null, MSG.emptyQuery);
      s.dom.q.focus();
      return;
    }
    s.gen++;
    var gen = s.gen;
    s.busy.search = true;
    renderResults(s, null, '');
    renderWarn(s);
    refreshBusy(s);
    callRetry(s, 'search', { q: qv }).then(function (r) {
      s.busy.search = false;
      if (s.closed) return;
      refreshBusy(s);
      if (gen !== s.gen) return;   // пока искали, пользователь поставил точку — его действие главнее
      if (r.invalid) { renderResults(s, null, MSG.badName); return; }
      if (!r.ok) { failed(s, 'search', r, gen); renderWarn(s); renderResults(s, null, ''); return; }
      var items = Array.isArray(r.data.items) ? r.data.items.filter(function (it) { return it && typeof it.name === 'string' && isNum(it.lat) && isNum(it.lon); }) : null;
      if (items === null) { failed(s, 'search', { reason: 'bad_response' }, gen); renderWarn(s); return; }
      s.fails.search = null;
      renderWarn(s);
      items.forEach(function (it) { rememberKnown(s, it.name, it.lat, it.lon); });
      if (items.length === 0) { renderResults(s, null, MSG.notFound); return; }
      renderResults(s, items, '');
      if (items.length === 1) pickResult(s, items[0]);
    });
  }
  function renderResults(s, items, note) {
    var box = s.dom.results;
    clear(box);
    s.items = items || [];
    if (note) box.appendChild(el('div', 'tm-note', note));
    if (items) {
      var ul = el('ul', 'tm-list');
      items.forEach(function (it, i) {
        var li = el('li');
        var b = el('button', 'tm-res', null, { type: 'button', 'data-tm': 'result', 'data-i': String(i) });
        b.appendChild(el('b', null, oneLine(it.name)));
        var sub = [it.county, it.state].map(oneLine).filter(Boolean).join(', ');
        if (sub) b.appendChild(el('span', 'tm-muted', ' — ' + sub));
        li.appendChild(b);
        ul.appendChild(li);
      });
      box.appendChild(ul);
    }
  }
  function pickResult(s, it) {
    if (s.closed || !it) return;
    placePin(s, it.lat, it.lon, { name: it.name, county: it.county, src: 'search', view: hasCoords(s.prev) ? 'fit' : 'zoom' });
    var idx = s.items.indexOf(it), btns = s.dom.results.querySelectorAll('[data-tm="result"]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('tm-res-on', i === idx);
      if (i === idx) btns[i].setAttribute('aria-current', 'true'); else btns[i].removeAttribute('aria-current');
    }
  }

  // ------------------------------------------------------------------------------------------ применение
  function fire(s, result) {
    try { s.onApply(result); } catch (e) { if (window.console && console.error) console.error('TransportMap onApply:', e); }
  }
  function applyPoint(s) {
    if (s.closed || !s.pin) return;
    var place = oneLine(s.dom.name.value).slice(0, 120);
    if (!place) {
      s.dom.nameMsg.textContent = 'Введите название точки.';
      s.dom.name.setAttribute('aria-invalid', 'true');
      s.dom.name.focus();
      return;
    }
    fire(s, { point: { place: place, lat: s.pin.lat, lon: s.pin.lon }, leg: null });
    closeSession(s);
  }
  function applyLeg(s) {
    if (s.closed || !legReady(s)) return;
    var r = s.route;
    fire(s, { point: null, leg: { leg_km: r.km, leg_min_map: r.legMin, leg_min: r.legMin } });
    s.legDone = true;
    s.dom.cancel.textContent = 'Закрыть';
    renderCalc(s);
  }

  // ------------------------------------------------------------------------------------------ окно
  function css() {
    return '' +
      '.tm-ov{position:fixed;left:0;top:0;right:0;bottom:0;z-index:5000;background:rgba(26,43,73,.5);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}' +
      '.tm-dlg{position:relative;display:flex;flex-direction:column;width:1000px;max-width:100%;max-height:100%;box-sizing:border-box;background:#fff;border-radius:12px;box-shadow:0 12px 40px rgba(0,0,0,.35);color:var(--text,#1a2b49);font-size:13px;overflow-wrap:anywhere;outline:0}' +
      '.tm-dlg *{box-sizing:border-box}' +
      '.tm-head{display:flex;align-items:center;gap:8px;padding:12px 16px 4px}.tm-title{margin:0;font-size:16px;flex:1 1 auto;min-width:0}' +
      '.tm-x{flex:none;width:36px;height:36px;border:1px solid #cfd6e4;background:#fff;border-radius:8px;font-size:20px;line-height:1;cursor:pointer;color:var(--text,#1a2b49)}.tm-x:hover{background:#f3f0ff}' +
      '.tm-search{display:flex;gap:8px;padding:4px 16px 0;align-items:center}.tm-q{flex:1 1 auto;min-width:0;height:36px;border:1px solid #cfd6e4;border-radius:8px;padding:0 10px;font:inherit;color:inherit}' +
      '.tm-q:focus,.tm-name:focus{outline:2px solid #7700ff;outline-offset:0}' +
      '.tm-btn{border:1px solid #cfd6e4;background:#fff;color:var(--text,#1a2b49);border-radius:8px;padding:0 14px;min-height:36px;font:inherit;cursor:pointer;line-height:1.2}.tm-btn:hover{background:#f3f0ff}.tm-btn:disabled{opacity:.5;cursor:default}' +
      '.tm-primary{background:#7700ff;border-color:#7700ff;color:#fff}.tm-primary:hover{background:#6200d6}' +
      '.tm-small{min-height:26px;padding:0 8px;font-size:12px}' +
      '.tm-btn:focus-visible,.tm-x:focus-visible,.tm-res:focus-visible{outline:2px solid #7700ff;outline-offset:2px}' +
      '.tm-status{padding:2px 16px 0;color:#5b6678;font-size:12px}.tm-fieldhint{padding:2px 16px 0;color:#6b778c;font-size:12px}' +
      '.tm-results{padding:0 16px}.tm-note{padding:6px 10px;margin-top:6px;border-radius:8px;background:#eef6ff;border:1px solid #b9d8f5}' +
      '.tm-list{list-style:none;margin:6px 0 0;padding:0;display:flex;flex-direction:column;gap:4px}' +
      '.tm-res{display:block;width:100%;text-align:left;border:1px solid #e4e8f0;background:#fafbfe;border-radius:8px;padding:6px 10px;font:inherit;color:inherit;cursor:pointer;min-height:32px}.tm-res:hover{background:#f3f0ff}.tm-res-on{border-color:#7700ff;background:#f3f0ff}' +
      '.tm-main{flex:1 1 auto;min-height:0;overflow:auto;padding:8px 16px}' +
      '.tm-body{display:grid;grid-template-columns:minmax(0,1fr) 300px;gap:12px;align-items:start}' +
      '.tm-mapwrap{position:relative;min-width:0}.tm-map{height:min(52vh,440px);min-height:260px;background:#d9dde3;border-radius:8px;border:1px solid #cfd6e4}' +
      '.tm-tilemsg{position:absolute;left:8px;right:8px;bottom:30px;z-index:1000;padding:6px 10px;border-radius:8px;background:#fff6e5;border:1px solid #f1d49b;font-size:12px}' +
      '.tm-map.tm-tiles-off{background:#d4d7dc}.tm-map.tm-tiles-off .leaflet-tile{visibility:hidden}' +
      '.tm-side{min-width:0;border:1px solid #e4e8f0;border-radius:10px;padding:10px;background:#fafbfe}' +
      '.tm-side h4{margin:0 0 6px;font-size:13px}.tm-sec{margin-bottom:12px}.tm-sec:last-child{margin-bottom:0}' +
      '.tm-lbl{display:block;font-weight:600;margin-bottom:4px}.tm-name{width:100%;height:36px;border:1px solid #cfd6e4;border-radius:8px;padding:0 10px;font:inherit;color:inherit}.tm-name[aria-invalid="true"]{border-color:#d33}' +
      '.tm-nmsg{color:#a3271d;font-size:12px;min-height:0}.tm-nmsg:empty{display:none}' +
      '.tm-coords,.tm-muted{color:#6b778c;font-size:12px}.tm-rev{margin-top:6px}.tm-known{margin-top:4px}' +
      '.tm-calc-h{font-weight:600}.tm-calc-r{font-weight:700;margin:4px 0}.tm-calc-same{padding:6px 10px;background:#eef6ff;border:1px solid #b9d8f5;border-radius:8px}' +
      '.tm-round{margin:6px 0;padding:8px 10px;background:#eef6ff;border:1px solid #b9d8f5;border-radius:8px}.tm-round+.tm-btn{margin-top:2px}' +
      '.tm-ok{margin-top:6px;padding:6px 10px;border-radius:8px;background:#eafaf0;border:1px solid #a6dcb9}' +
      '.tm-warn{margin:8px 16px 0;padding:8px 10px;border-radius:8px;background:#fff6e5;border:1px solid #f1d49b}.tm-warn[hidden],.tm-status[hidden]{display:none}' +
      '.tm-hints{display:flex;flex-wrap:wrap;gap:6px;padding:6px 16px 0}.tm-hint{border:1px solid #e4e8f0;border-radius:10px;padding:2px 10px;font-size:12px;color:#5b6678;background:#fafbfe}' +
      '.tm-foot{display:flex;justify-content:flex-end;gap:8px;padding:10px 16px 14px;flex-wrap:wrap}' +
      '.tm-pin{background:none;border:0}.tm-pin i{display:block;width:28px;height:28px;margin:0 1px;border-radius:50%;background:#7700ff;border:2px solid #fff;box-shadow:0 1px 5px rgba(0,0,0,.5);color:#fff;font:700 13px/24px Arial,sans-serif;text-align:center;font-style:normal}' +
      '.tm-pin i:after{content:"";position:absolute;left:9px;top:27px;border:6px solid transparent;border-top:10px solid #7700ff}' +
      '.tm-pin i:empty:before{content:"";display:inline-block;width:8px;height:8px;margin-top:8px;border-radius:50%;background:#fff}' +
      '.tm-pin-a i{background:#2e9f5b}.tm-pin-a i:after{border-top-color:#2e9f5b}' +
      '@media (max-width:' + CFG.narrowPx + 'px){.tm-ov{padding:0}.tm-dlg{width:100%;height:100%;max-height:100%;border-radius:0}.tm-body{grid-template-columns:minmax(0,1fr)}.tm-map{height:min(42vh,340px);min-height:220px}' +
      '.tm-main{padding:8px 12px}.tm-head,.tm-search,.tm-results,.tm-hints,.tm-foot,.tm-status,.tm-fieldhint{padding-left:12px;padding-right:12px}.tm-foot{padding-bottom:12px}.tm-warn{margin-left:12px;margin-right:12px}.tm-foot .tm-btn,.tm-btn{min-height:40px}.tm-small{min-height:32px}.tm-x{width:40px;height:40px}.tm-q,.tm-name{height:40px}}';
  }
  function injectStyles() {
    if (document.getElementById('transportMapStyles')) return;
    var st = document.createElement('style');
    st.id = 'transportMapStyles';
    st.textContent = css();
    document.head.appendChild(st);
  }

  function focusables(root) {
    var all = root.querySelectorAll('button, input, select, textarea, a[href], [tabindex]');
    var out = [];
    for (var i = 0; i < all.length; i++) {
      var e = all[i];
      if (e.disabled || e.tabIndex < 0) continue;
      if (e.closest('[hidden]') || !e.getClientRects().length) continue;
      out.push(e);
    }
    return out;
  }
  function onWinKeyDown(ev) {
    var s = S;
    if (!s || s.closed) return;
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      ev.preventDefault();
      ev.stopPropagation();
      closeSession(s);
      return;
    }
    if (ev.key === 'Tab') {
      var f = focusables(s.dom.dlg);
      if (!f.length) { ev.preventDefault(); s.dom.dlg.focus(); ev.stopPropagation(); return; }
      var a = document.activeElement, inside = s.dom.dlg.contains(a);
      var i = f.indexOf(a);
      if (!inside || (!ev.shiftKey && i === f.length - 1) || (ev.shiftKey && (i <= 0))) {
        ev.preventDefault();
        ev.stopPropagation();
        (ev.shiftKey ? f[f.length - 1] : f[0]).focus();
      }
    }
  }

  function build(s) {
    var d = s.dom = {};
    d.ov = el('div', 'tm-ov', null, { id: 'transportMapOverlay' });
    d.dlg = el('div', 'tm-dlg', null, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'transportMapTitle', tabindex: '-1' });
    // шапка
    var head = el('div', 'tm-head');
    d.title = el('h3', 'tm-title', oneLine(s.title) || 'Точка маршрута', { id: 'transportMapTitle' });
    d.close = el('button', 'tm-x', '×', { type: 'button', 'data-tm': 'close', 'aria-label': 'Закрыть' });
    add(head, d.title, d.close);
    // поиск
    d.form = el('form', 'tm-search', null, { role: 'search', novalidate: 'novalidate', autocomplete: 'off' });
    d.q = el('input', 'tm-q', null, { type: 'text', 'data-tm': 'q', maxlength: '60', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search',
      'aria-label': 'Населённый пункт — без улицы и дома', placeholder: 'Населённый пункт — без улицы и дома' });
    d.q.value = oneLine(s.point.place).slice(0, 60);
    d.search = el('button', 'tm-btn', 'Найти', { type: 'submit', 'data-tm': 'search', 'aria-label': 'Найти населённый пункт' });
    add(d.form, d.q, d.search);
    d.fieldHint = el('div', 'tm-fieldhint', 'Только название населённого пункта — без улицы и дома. Поиск — по Enter или кнопке «Найти».');
    d.status = el('div', 'tm-status', '', { 'data-tm': 'status', role: 'status', 'aria-live': 'polite' });
    d.status.hidden = true;
    d.results = el('div', 'tm-results', null, { 'data-tm': 'results', 'aria-live': 'polite' });
    // тело: карта + панель
    var main = el('div', 'tm-main'), body = el('div', 'tm-body');
    var mw = el('div', 'tm-mapwrap');
    d.map = el('div', 'tm-map', null, { 'data-tm': 'map', 'aria-label': 'Карта: клик — поставить точку, пин можно перетащить, Enter — точка в центре карты' });
    d.tilemsg = el('div', 'tm-tilemsg', MSG.tiles, { 'data-tm': 'tilemsg', role: 'status' });
    d.tilemsg.hidden = true;
    add(mw, d.map, d.tilemsg);
    var side = el('div', 'tm-side');
    var sec1 = el('div', 'tm-sec');
    add(sec1, el('h4', null, 'Точка'));
    var nameId = 'transportMapName';
    add(sec1, el('label', 'tm-lbl', 'Название точки', { for: nameId }));
    d.name = el('input', 'tm-name', null, { type: 'text', id: nameId, 'data-tm': 'name', maxlength: '120', autocomplete: 'off', spellcheck: 'false', 'aria-describedby': 'transportMapNameMsg' });
    d.name.value = oneLine(s.point.place);
    d.nameMsg = el('div', 'tm-nmsg', '', { id: 'transportMapNameMsg', 'data-tm': 'name-msg', role: 'alert' });
    d.coords = el('div', 'tm-coords', '', { 'data-tm': 'coords' });
    d.rev = el('div', 'tm-rev', null, { 'data-tm': 'rev', 'aria-live': 'polite' });
    add(sec1, d.name, d.nameMsg, d.coords, d.rev);
    var sec2 = el('div', 'tm-sec');
    add(sec2, el('h4', null, 'Расчёт по карте'));
    d.calc = el('div', 'tm-calc', null, { 'data-tm': 'calc', 'aria-live': 'polite' });
    add(sec2, d.calc);
    d.warn = el('div', 'tm-warn', null, { 'data-tm': 'warn', role: 'status', 'aria-live': 'polite' });
    d.warn.hidden = true;
    add(side, sec1, sec2);
    add(body, mw, side);
    add(main, body);
    // подсказки и подвал
    var hints = el('div', 'tm-hints');
    ['клик — поставить точку', 'перетащить пин', 'Enter на карте — точка в центре', 'Esc — закрыть'].forEach(function (h) { hints.appendChild(el('span', 'tm-hint', h)); });
    var foot = el('div', 'tm-foot');
    d.cancel = el('button', 'tm-btn', 'Отмена', { type: 'button', 'data-tm': 'cancel' });
    d.apply = el('button', 'tm-btn tm-primary', 'Применить к точке', { type: 'button', 'data-tm': 'apply' });
    add(foot, d.cancel, d.apply);
    add(d.dlg, head, d.form, d.fieldHint, d.status, d.warn, d.results, main, hints, foot);   // сообщение о деградации — над картой, чтобы быть на виду и на 375 px
    d.ov.appendChild(d.dlg);
  }

  function wire(s) {
    var d = s.dom, down = null;
    d.form.addEventListener('submit', function (ev) { ev.preventDefault(); doSearch(s); });
    d.close.addEventListener('click', function () { closeSession(s); });
    d.cancel.addEventListener('click', function () { closeSession(s); });
    d.apply.addEventListener('click', function () { applyPoint(s); });
    d.name.addEventListener('input', function () {
      s.nameDirty = true;
      d.nameMsg.textContent = '';
      d.name.setAttribute('aria-invalid', 'false');
      if (s.pin && hasCoords(s.prev)) { var h = d.calc.querySelector('.tm-calc-h'); if (h) h.textContent = 'А: ' + (oneLine(s.prev.place) || 'предыдущая точка') + ' → Б: ' + (oneLine(d.name.value) || 'точка'); }
    });
    // делегирование: результаты, «Подставить», «Взять название»
    d.dlg.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('[data-tm]') : null;
      if (!t) return;
      var act = t.getAttribute('data-tm');
      if (act === 'result') pickResult(s, s.items[parseInt(t.getAttribute('data-i'), 10)]);
      else if (act === 'leg') applyLeg(s);
      else if (act === 'use-rev' && s.rev && s.rev.name) { setName(s, s.rev.name, false); renderSide(s); }
      else if (act === 'use-known') { var kn = nearestKnown(s); if (kn) { setName(s, kn.place, true); renderSide(s); } }
    });
    // подложка: закрытие только если и нажали, и отпустили на подложке (протяжка карты за пределы окна не закрывает)
    d.ov.addEventListener('mousedown', function (ev) { down = ev.target; });
    d.ov.addEventListener('click', function (ev) {
      var startedOnBackdrop = down === d.ov;
      down = null;
      if (ev.target === d.ov && startedOnBackdrop) closeSession(s);
    });
    // не пускаем события окна к глобальным обработчикам страницы («клик вне панели», Esc и Tab форм под окном)
    // (mousemove / mouseup нельзя глушить: перетаскивание пина и протяжка карты в Leaflet слушают их на document)
    ['click', 'keydown', 'keyup', 'keypress', 'focusin', 'dblclick', 'contextmenu'].forEach(function (t) {
      d.ov.addEventListener(t, function (ev) { ev.stopPropagation(); });
    });
    s.onKey = onWinKeyDown;
    window.addEventListener('keydown', s.onKey, true);
    s.onResize = function () { if (s.map) s.map.invalidateSize(); };
    window.addEventListener('resize', s.onResize);
  }

  function initMap(s) {
    var L = window.L, d = s.dom;
    var map = s.map = L.map(d.map, { attributionControl: false, zoomControl: false, minZoom: 3, maxZoom: 18, zoomSnap: 1, maxBounds: [[-85, -180], [85, 180]], maxBoundsViscosity: 1, worldCopyJump: false });
    L.control.zoom({ zoomInTitle: 'Приблизить', zoomOutTitle: 'Отдалить' }).addTo(map);
    L.control.attribution({ prefix: '<a href="https://leafletjs.com" target="_blank" rel="noopener">Leaflet</a>' }).addTo(map);
    var tl = L.tileLayer(TILE_URL, {
      maxZoom: 18, keepBuffer: 1, updateWhenIdle: true, updateWhenZooming: false,
      attribution: '© <a href="' + OSM_COPYRIGHT_URL + '" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
    }).addTo(map);
    tl.on('tileerror', function (e) {
      if (s.closed) return;
      s.tileErrors++;
      if (e && e.tile) e.tile.style.visibility = 'hidden';
      if (s.tileErrors >= CFG.tileErrorLimit) { d.tilemsg.hidden = false; d.map.classList.add('tm-tiles-off'); }
    });
    tl.on('tileload', function () {
      if (s.closed) return;
      s.tileErrors = 0;
      if (!d.tilemsg.hidden) { d.tilemsg.hidden = true; d.map.classList.remove('tm-tiles-off'); }
    });
    // предыдущая точка — неинтерактивный маркер «А»
    if (hasCoords(s.prev)) {
      var a = L.marker([s.prev.lat, s.prev.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'leaflet-marker-icon tm-pin tm-pin-a', html: '<i>А</i>', iconSize: [30, 40], iconAnchor: [15, 40] }) }).addTo(map);
      s.prevMarker = a;
    }
    // начальный вид
    if (hasCoords(s.point)) map.setView([s.point.lat, s.point.lon], CFG.pinZoom, { animate: false });
    else if (hasCoords(s.prev)) map.setView([s.prev.lat, s.prev.lon], 9, { animate: false });
    else map.setView(CFG.center, CFG.zoom, { animate: false });
    map.on('click', function (e) {
      var p = e.latlng.wrap();
      placePin(s, p.lat, p.lng, { view: 'keep' });
    });
    d.map.addEventListener('keydown', function (ev) {
      if (ev.target === d.map && ev.key === 'Enter') {
        ev.preventDefault();
        var c = map.getCenter().wrap();
        placePin(s, c.lat, c.lng, { view: 'keep' });
      }
    });
    d.map.setAttribute('role', 'application');
    setTimeout(function () { if (!s.closed && s.map) s.map.invalidateSize(); }, 0);
  }

  function closeSession(s) {
    if (!s || s.closed) return;
    s.closed = true;
    s.calls.forEach(function (c) { clearTimeout(c.timer); if (c.ctrl) { try { c.ctrl.abort(); } catch (e) { /* */ } } });
    s.calls = [];
    s.timers.forEach(function (t) { clearTimeout(t); });
    window.removeEventListener('keydown', s.onKey, true);
    window.removeEventListener('resize', s.onResize);
    try { if (s.map) s.map.remove(); } catch (e) { /* */ }
    s.map = null;
    if (s.dom.ov.parentNode) s.dom.ov.parentNode.removeChild(s.dom.ov);
    if (S === s) S = null;
    var o = s.opener;
    if (o && o !== document.body && o.isConnected !== false && typeof o.focus === 'function') { try { o.focus(); } catch (e) { /* */ } }
  }

  function open(opts) {
    opts = opts || {};
    if (!isAvailable() || !document.body) return { close: function () { /* карта недоступна: окно не создаётся */ } };
    if (S) closeSession(S);
    injectStyles();
    var pt = opts.point || {}, pv = opts.prev || null;
    var s = {
      closed: false, opener: document.activeElement,
      title: opts.title, point: { place: pt.place, lat: isNum(pt.lat) ? pt.lat : null, lon: isNum(pt.lon) ? pt.lon : null },
      prev: pv && hasCoords(pv) ? { place: pv.place, lat: pv.lat, lon: pv.lon } : (pv ? { place: pv.place, lat: null, lon: null } : null),
      onApply: typeof opts.onApply === 'function' ? opts.onApply : function () { /* */ },
      pin: null, marker: null, line: null, route: null, rev: null, items: [], known: [], legDone: false,
      gen: 0, nameDirty: false, tileErrors: 0, fails: { search: null, reverse: null, route: null },
      busy: { search: false }, ch: { reverse: { busy: false, pending: null }, route: { busy: false, pending: null } },
      calls: [], timers: [], dom: null, map: null
    };
    S = s;
    build(s);
    wire(s);
    document.body.appendChild(s.dom.ov);
    initMap(s);
    if (hasCoords(s.prev)) rememberKnown(s, s.prev.place, s.prev.lat, s.prev.lon);
    if (hasCoords(s.point)) rememberKnown(s, s.point.place, s.point.lat, s.point.lon);
    renderSide(s);
    refreshBusy(s);
    if (hasCoords(s.point)) placePin(s, s.point.lat, s.point.lon, { src: 'initial', view: hasCoords(s.prev) ? 'fit' : 'keep' });
    var narrow = window.innerWidth <= CFG.narrowPx;
    (narrow ? s.dom.dlg : s.dom.q).focus();
    return { close: function () { closeSession(s); } };
  }

  window.TransportMap = {
    isAvailable: isAvailable,
    open: open,
    // для тестов (scripts/test_transport_map.js); в UI не используется
    __t: {
      S: function () { return S; },
      cfg: CFG,
      isBusy: isBusy,
      haversineKm: haversineKm,
      fmtMin: fmtMin
    }
  };
})();
