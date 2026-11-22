/**
 * transport_registry.js — раздел «Реестр» вкладки «Транспорт» (V10-T11).
 *
 * Реестр заявок: все статусы (в т.ч. «выполнена» и «отменена»), период, фильтр статуса, поиск по названию / абоненту /
 * адресу / № (на клиенте). У заявки с несколькими ТС назначения — связанные строки внутри одной карточки заявки.
 * Клик по заявке: при can_edit (его считает сервер) — Transport.openForm({mode:'edit', requestId, assignmentId?}),
 * иначе — карточка просмотра. Чужие заявки видны всем ролям.
 *
 * Данные: GET api/transport_requests.php?from=&to=&status= (+ GET api/transport_vehicles.php — названия ТС и баз).
 * Раздел подключается к вкладке через Transport.registerSection (js/transport.js): mount(host) рисует из кэша,
 * reload() перечитывает данные. Весь вывод — createElement + textContent (innerHTML с данными не используется).
 * Узкий экран (≤ 768 px) — список карточек без горизонтального скролла (только CSS).
 */
(function () {
  'use strict';

  var API_REQ = 'api/transport_requests.php';
  var API_VEH = 'api/transport_vehicles.php';
  var STATUS = { new: 'новая', assigned: 'распределена', in_progress: 'в работе', done: 'выполнена', cancelled: 'отменена' };
  var STATUS_ORDER = ['new', 'assigned', 'in_progress', 'done', 'cancelled'];
  var KIND = { departure: 'Выезд', intermediate: 'Остановка', arrival: 'Приезд' };
  var ERR_TEXT = {
    network: 'Нет связи с сервером. Повторите позже.',
    unauthorized: 'Сессия истекла — войдите заново.',
    forbidden: 'Недостаточно прав для этого действия.',
    not_found: 'Не найдено (возможно, удалено).',
    invalid_range: 'Неверный период: дата «с» позже даты «по».',
    invalid_status: 'Неизвестный статус.'
  };

  var M = {
    host: null, user: null, f: { from: '', to: '', status: '', q: '' },
    items: null, truncated: false, vehicles: {}, bases: {},
    loading: false, seq: 0, error: null, dlg: null, listEl: null, countEl: null, msgEl: null
  };

  // ------------------------------------------------------------------------------------------ утилиты
  function el(tag, cls, text, attrs) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    if (attrs) for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k) && attrs[k] !== null && attrs[k] !== undefined) e.setAttribute(k, String(attrs[k]));
    return e;
  }
  function add(parent) {
    for (var i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]);
    return parent;
  }
  function btn(act, text, cls, attrs) {
    var a = { type: 'button', 'data-tr-act': act };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    return el('button', cls || 'tp-btn', text, a);
  }
  function api(method, url) {
    return fetch(url, { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }).then(function (resp) {
      return resp.text().then(function (txt) {
        var data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
        return { ok: resp.ok, status: resp.status, data: data || {} };
      });
    }).catch(function () { return { ok: false, status: 0, data: { error: 'network' } }; });
  }
  function errText(r) {
    var code = r && r.data && r.data.error;
    if (!code && r && r.status === 0) code = 'network';
    if (r && r.status === 401) code = 'unauthorized';
    if (r && r.status === 403) code = 'forbidden';
    return ERR_TEXT[code] || ('Ошибка сервера' + (code ? ' (' + code + ')' : '') + '.');
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtDm(ymd) { return String(ymd).slice(8, 10) + '.' + String(ymd).slice(5, 7); }
  function fmtDur(m) {
    m = Math.round(m);
    if (m < 60) return m + ' мин';
    var h = Math.floor(m / 60), r = m % 60;
    return r ? h + ' ч ' + r + ' мин' : h + ' ч';
  }
  /** «12.03 08:00–11:00» (через полночь — «12.03 22:00 – 13.03 02:00») */
  function fmtSpan(a) {
    var s = String(a.start_at), e = String(a.end_at);
    var sd = s.slice(0, 10), ed = e.slice(0, 10);
    if (sd === ed) return fmtDm(sd) + ' ' + s.slice(11, 16) + '–' + e.slice(11, 16);
    return fmtDm(sd) + ' ' + s.slice(11, 16) + ' – ' + fmtDm(ed) + ' ' + e.slice(11, 16);
  }
  function vehLabel(id) {
    var v = M.vehicles[id];
    if (!v) return 'ТС не найдено';
    var b = M.bases[v.base_id];
    return v.name + ' ' + v.plate + (b ? ' · ' + b.name : '');
  }
  function pill(status) { return el('span', 'tp-pill st-' + status, STATUS[status] || status); }
  function callOpenForm(ctx) {
    if (window.Transport && typeof window.Transport.openForm === 'function') return window.Transport.openForm(ctx);
    return null;
  }

  // ------------------------------------------------------------------------------------------ данные
  function query() {
    var p = [];
    if (M.f.from) p.push('from=' + encodeURIComponent(M.f.from));
    if (M.f.to) p.push('to=' + encodeURIComponent(M.f.to));
    if (M.f.status) p.push('status=' + encodeURIComponent(M.f.status));
    return p.length ? '?' + p.join('&') : '';
  }
  function reload() {
    if (M.f.from && M.f.to && M.f.from > M.f.to) {
      M.error = ERR_TEXT.invalid_range;
      drawList();
      return Promise.resolve();
    }
    var seq = ++M.seq;
    M.loading = true;
    M.error = null;
    drawList();
    return Promise.all([api('GET', API_REQ + query()), api('GET', API_VEH)]).then(function (res) {
      if (seq !== M.seq) return;                          // устарел: пришёл ответ на более поздний запрос
      M.loading = false;
      var r = res[0], v = res[1];
      if (r.ok && r.data && r.data.success) {
        M.items = r.data.requests || [];
        M.truncated = !!r.data.truncated;
        M.error = null;
      } else {
        M.error = errText(r);
      }
      if (v.ok && v.data && v.data.success) {
        M.vehicles = {}; M.bases = {};
        (v.data.vehicles || []).forEach(function (x) { M.vehicles[x.id] = x; });
        (v.data.bases || []).forEach(function (x) { M.bases[x.id] = x; });
      }
      drawList();
    });
  }

  // ------------------------------------------------------------------------------------------ поиск
  function norm(s) { return String(s === null || s === undefined ? '' : s).toLowerCase(); }
  function matches(r, q) {
    q = norm(q).trim();
    if (!q) return true;
    var num = /^[№#]?\s*(\d+)$/.exec(q);
    if (num && String(r.display_no) === num[1]) return true;
    return norm(r.title).indexOf(q) >= 0 || norm(r.subscriber).indexOf(q) >= 0 || norm(r.address).indexOf(q) >= 0;
  }

  // ------------------------------------------------------------------------------------------ рендер
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  function draw() {
    var host = M.host;
    if (!host) return;
    clear(host);
    var wrap = el('div', 'tr-wrap');
    var bar = el('div', 'tr-filters');
    var f1 = el('label', 'tr-f');
    add(f1, el('span', 'tr-fl', 'Период с'), el('input', 'tp-date', null, { type: 'date', 'data-tr-field': 'from', value: M.f.from }));
    var f2 = el('label', 'tr-f');
    add(f2, el('span', 'tr-fl', 'по'), el('input', 'tp-date', null, { type: 'date', 'data-tr-field': 'to', value: M.f.to }));
    var f3 = el('label', 'tr-f');
    var sel = el('select', 'tp-date', null, { 'data-tr-field': 'status', 'aria-label': 'Статус' });
    add(sel, el('option', null, 'Все статусы', { value: '' }));
    STATUS_ORDER.forEach(function (s) { sel.appendChild(el('option', null, STATUS[s], { value: s })); });
    sel.value = M.f.status;
    add(f3, el('span', 'tr-fl', 'Статус'), sel);
    var f4 = el('label', 'tr-f tr-f-q');
    add(f4, el('span', 'tr-fl', 'Поиск'), el('input', 'tp-date', null, { type: 'search', 'data-tr-field': 'q', placeholder: 'Название, абонент, адрес, №', value: M.f.q, autocomplete: 'off' }));
    add(bar, f1, f2, f3, f4, btn('reset', 'Сбросить'));
    ['from', 'to'].forEach(function (k) { bar.querySelector('[data-tr-field="' + k + '"]').value = M.f[k]; });
    bar.querySelector('[data-tr-field="q"]').value = M.f.q;
    add(wrap, bar);
    add(wrap, el('div', 'tr-hint', 'Период отбирает заявки по датам назначений; заявки без назначений видны при пустом периоде.'));
    M.countEl = el('div', 'tr-count', null, { role: 'status' });
    M.listEl = el('div', 'tr-list');
    add(wrap, M.countEl, M.listEl);
    host.appendChild(wrap);
    drawList();
  }
  function drawList() {
    if (!M.host || !M.listEl || !M.listEl.parentNode) return;
    var list = M.listEl;
    clear(list);
    if (M.error) {
      var m = el('div', 'tp-msg tp-msg-error', M.error, { role: 'alert' });
      add(list, m, btn('refresh', 'Повторить'));
      M.countEl.textContent = '';
      return;
    }
    if (M.items === null) {
      list.appendChild(el('div', 'tp-empty', 'Загрузка…'));
      M.countEl.textContent = '';
      return;
    }
    var rows = M.items.filter(function (r) { return matches(r, M.f.q); });
    M.countEl.textContent = (M.loading ? 'Обновление… ' : '') + 'Найдено заявок: ' + rows.length + (rows.length !== M.items.length ? ' из ' + M.items.length : '');
    if (!rows.length) {
      list.appendChild(el('div', 'tp-empty', M.items.length ? 'По запросу ничего не найдено.' : 'Заявок нет.'));
      return;
    }
    rows.forEach(function (r) { list.appendChild(renderReq(r)); });
    if (M.truncated) list.appendChild(el('div', 'tp-muted tr-trunc', 'Показаны не все заявки — сузьте период или статус.'));
  }
  function renderReq(r) {
    var asg = r.assignments || [];
    var c = el('div', 'tr-req st-' + r.status + (asg.length > 1 ? ' tr-multi' : '') + (r.can_edit ? ' tr-editable' : ''), null,
      { 'data-request-id': r.id, 'data-status': r.status, 'data-can-edit': r.can_edit ? '1' : '0', tabindex: '0', role: 'button' });
    var left = el('div', 'tr-left');
    var head = el('div', 'tr-head');
    add(head, el('b', 'tr-no', '№' + r.display_no), el('span', 'tr-title', r.title || ''), pill(r.status));
    add(left, head);
    var meta = [];
    if (r.subscriber) meta.push(r.subscriber);
    if (r.address) meta.push(r.address);
    if (meta.length) left.appendChild(el('div', 'tr-meta', meta.join(' · ')));
    left.appendChild(el('div', 'tr-by', 'создал: ' + (r.created_by_name || r.created_by || '—') + (r.can_edit ? ' · можно изменить' : '')));
    c.appendChild(left);
    var right = el('div', 'tr-asgs');
    if (!asg.length) right.appendChild(el('div', 'tr-none', 'Назначений нет'));
    asg.forEach(function (a, i) {
      var row = el('div', 'tr-asg', null, { 'data-assign-id': a.id });
      var l1 = el('div', 'tr-a1');
      if (asg.length > 1) l1.appendChild(el('span', 'tr-n', 'ТС ' + (i + 1) + ' из ' + asg.length));
      l1.appendChild(el('b', null, vehLabel(a.vehicle_id)));
      row.appendChild(l1);
      var l2 = fmtSpan(a) + ' (' + fmtDur(a.duration_min) + ')';
      row.appendChild(el('div', 'tr-a2', l2));
      var who = 'Водитель: ' + (a.driver_name || '—');
      if ((a.crew || []).length) who += ' · бригада: ' + a.crew.map(function (x) { return x.name; }).join(', ');
      row.appendChild(el('div', 'tr-a3', who));
      right.appendChild(row);
    });
    c.appendChild(right);
    return c;
  }

  // ------------------------------------------------------------------------------------------ карточка просмотра
  function closeDlg() {
    if (M.dlg) { if (M.dlg.parentNode) M.dlg.parentNode.removeChild(M.dlg); M.dlg = null; }
  }
  function row2(label, valueNode) {
    var r = el('div', 'tr-dr');
    add(r, el('span', 'tr-dl', label), valueNode);
    return r;
  }
  function openView(r) {
    closeDlg();
    var ov = el('div', 'tp-ov', null, { id: 'transportRegView' });
    var d = el('div', 'tp-dlg tr-dlg', null, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'transportRegViewH' });
    var h = el('div', 'tr-dh');
    add(h, el('h3', null, 'Заявка №' + r.display_no, { id: 'transportRegViewH' }), pill(r.status));
    add(d, h);
    add(d, el('div', 'tr-dtitle', r.title || ''));
    if (r.subscriber) add(d, row2('Абонент: ', el('span', 'tr-dv', r.subscriber)));
    if (r.address) add(d, row2('Адрес: ', el('span', 'tr-dv', r.address)));
    if (r.comment) add(d, row2('Комментарий: ', el('span', 'tr-dv', r.comment)));
    add(d, row2('Создал: ', el('span', 'tr-dv', r.created_by_name || r.created_by || '—')));
    var asg = r.assignments || [];
    if (!asg.length) add(d, row2('Назначения: ', el('span', 'tr-dv', 'нет')));
    asg.forEach(function (a, i) {
      var box = el('div', 'tr-dasg', null, { 'data-assign-id': a.id });
      add(box, el('b', null, (asg.length > 1 ? 'ТС ' + (i + 1) + ' из ' + asg.length + ': ' : 'ТС: ') + vehLabel(a.vehicle_id)));
      add(box, el('div', null, fmtSpan(a) + ' (' + fmtDur(a.duration_min) + ')'));
      add(box, el('div', null, 'Водитель: ' + (a.driver_name || '—')));
      add(box, el('div', null, 'Бригада: ' + ((a.crew || []).length ? a.crew.map(function (x) { return x.name; }).join(', ') : '—')));
      var st = (a.stops || []).slice().sort(function (x, y) { return x.ord - y.ord; });
      if (st.length) {
        var rt = el('div', 'tr-route');
        st.forEach(function (s, k) {
          var line = (KIND[s.kind] || s.kind) + ': ' + (s.place || '');
          if (k > 0 && (s.leg_min || s.leg_km)) line = '→ ' + (s.leg_min ? fmtDur(s.leg_min) : '') + (s.leg_km ? (s.leg_min ? ', ' : '') + s.leg_km + ' км' : '') + ' · ' + line;
          if (s.stay_min) line += ' · стоянка ' + fmtDur(s.stay_min);
          rt.appendChild(el('div', 'tr-stop', line));
        });
        box.appendChild(rt);
      }
      add(d, box);
    });
    add(d, el('div', 'tp-dlg-n', 'Эту заявку вы можете только просматривать: редактировать её может автор или администратор.'));
    var bar = el('div', 'tp-dlg-bar');
    add(bar, btn('viewClose', 'Закрыть', 'tp-btn tp-primary'));
    add(d, bar);
    ov.appendChild(d);
    ov.addEventListener('click', function (ev) {
      ev.stopPropagation();                               // окно — в body, вне панели: глобальный «клик вне панели» его закрывать не должен
      if (ev.target === ov) closeDlg();
      else {
        var t = ev.target.closest ? ev.target.closest('[data-tr-act="viewClose"]') : null;
        if (t) closeDlg();
      }
    });
    document.body.appendChild(ov);
    M.dlg = ov;
    var cb = ov.querySelector('[data-tr-act="viewClose"]');
    if (cb && cb.focus) cb.focus();
  }

  // ------------------------------------------------------------------------------------------ события
  function findReq(id) {
    var items = M.items || [];
    for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i];
    return null;
  }
  function openReq(node, asgNode) {
    var r = findReq(node.getAttribute('data-request-id'));
    if (!r) return;
    if (r.can_edit) {
      var ctx = { mode: 'edit', requestId: r.id };
      if (asgNode && asgNode.getAttribute('data-assign-id')) ctx.assignmentId = asgNode.getAttribute('data-assign-id');
      callOpenForm(ctx);
    } else {
      openView(r);
    }
  }
  function onClick(ev) {
    var a = ev.target && ev.target.closest ? ev.target.closest('[data-tr-act]') : null;
    if (a) {
      var act = a.getAttribute('data-tr-act');
      if (act === 'reset') { M.f = { from: '', to: '', status: '', q: '' }; draw(); reload(); return; }
      if (act === 'refresh') { reload(); return; }
    }
    var req = ev.target && ev.target.closest ? ev.target.closest('.tr-req') : null;
    if (req) openReq(req, ev.target.closest('.tr-asg'));
  }
  function onKey(ev) {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    var t = ev.target;
    if (t && t.classList && t.classList.contains('tr-req')) { ev.preventDefault(); openReq(t, null); }
  }
  function onChange(ev) {
    var t = ev.target, k = t && t.getAttribute && t.getAttribute('data-tr-field');
    if (k === 'from' || k === 'to' || k === 'status') { M.f[k] = t.value; reload(); }
  }
  function onInput(ev) {
    var t = ev.target;
    if (t && t.getAttribute && t.getAttribute('data-tr-field') === 'q') { M.f.q = t.value; drawList(); }
  }

  function mount(host, ctx) {
    M.host = host;
    M.user = ctx && ctx.user;
    host.addEventListener('click', onClick);
    host.addEventListener('keydown', onKey);
    host.addEventListener('change', onChange);
    host.addEventListener('input', onInput);
    draw();
  }
  function unmount() { closeDlg(); M.host = null; M.listEl = null; M.countEl = null; }

  // ------------------------------------------------------------------------------------------ стили
  function css() {
    return '' +
      '.tr-wrap{min-width:0;max-width:100%}' +
      '.tr-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:6px}' +
      '.tr-f{display:flex;flex-direction:column;gap:2px;min-width:0}.tr-f-q{flex:1 1 220px}.tr-f-q .tp-date{width:100%;box-sizing:border-box}' +
      '.tr-fl{font-size:11px;color:#6b778c}' +
      '.tr-hint{font-size:12px;color:#6b778c;margin-bottom:6px}.tr-count{font-size:12px;color:#5b6678;margin-bottom:6px}' +
      '.tr-list{display:flex;flex-direction:column;gap:8px}' +
      '.tr-req{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:6px 14px;border:1px solid #e4e8f0;border-left:4px solid var(--stc,#8a94a6);border-radius:10px;background:#fff;padding:8px 10px;cursor:pointer;overflow-wrap:anywhere}' +
      '.tr-req:hover{background:#faf8ff}.tr-req:focus{outline:2px solid #7700ff;outline-offset:1px}' +
      '.tr-head{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.tr-title{min-width:0;font-weight:600}' +
      '.tr-meta{font-size:12px;color:#5b6678;margin-top:2px}.tr-by{font-size:11px;color:#8a94a6;margin-top:2px}' +
      '.tr-asgs{display:flex;flex-direction:column;gap:6px;min-width:0}' +
      '.tr-asg{padding:4px 8px;border-radius:8px;background:#f3f6fb;font-size:12px;min-width:0}' +
      '.tr-multi .tr-asg{border-left:3px solid #7700ff}' +
      '.tr-a1{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.tr-n{display:inline-block;padding:0 6px;border-radius:8px;background:#e8dcff;color:#4b0fa8;font-size:11px}' +
      '.tr-a2,.tr-a3{color:#5b6678}.tr-none{color:#a0a9b8;font-size:12px}.tr-trunc{padding:6px}' +
      '.tr-dlg{max-height:90vh;overflow:auto;font-size:13px}.tr-dh{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.tr-dh h3{margin:0}' +
      '.tr-dtitle{font-weight:700;margin:6px 0}.tr-dr{margin:3px 0}.tr-dl{color:#6b778c}' +
      '.tr-dasg{margin:8px 0;padding:6px 8px;border-radius:8px;background:#f3f6fb;font-size:13px}.tr-route{margin-top:4px}.tr-stop{padding:1px 0;font-size:12px}' +
      '@media (max-width:768px){.tr-req{grid-template-columns:minmax(0,1fr)}.tr-filters{align-items:stretch}.tr-f{flex:1 1 140px}.tr-f .tp-date{width:100%;box-sizing:border-box}.tr-filters .tp-btn{flex:1 1 100%}}';
  }
  function injectStyles() {
    if (document.getElementById('transportRegistryStyles')) return;
    var st = document.createElement('style');
    st.id = 'transportRegistryStyles';
    st.textContent = css();
    document.head.appendChild(st);
  }
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && M.dlg) closeDlg(); });
  injectStyles();

  var section = { id: 'registry', label: 'Реестр', adminOnly: false, mount: mount, unmount: unmount, reload: reload };
  window.TransportRegistry = {
    section: section,
    // для тестов (scripts/test_transport_registry.js); в UI не используется
    __t: { M: M, matches: matches, reload: reload }
  };
  if (window.Transport && typeof window.Transport.registerSection === 'function') window.Transport.registerSection(section);
})();
