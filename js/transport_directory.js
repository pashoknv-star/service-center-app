/**
 * transport_directory.js — разделы «Справочник» и «Журнал» вкладки «Транспорт» (V10-T11).
 *
 * «Справочник» (все роли видят): базы с ТС, водители (группа «Транспорт» ∪ пул совместителей). Правит только admin:
 * создание/правка баз и ТС (у ТС — с version; конфликт версий → сообщение + перечитывание), добавление/удаление
 * совместителя пула (на driver_in_use — понятное сообщение со списком ТС). Перенос ТС между базами — отдельное действие
 * POST ?action=move (admin и viewer; supervisor управления не видит), с подтверждением «перенос постоянный»;
 * base_id через PUT не меняется.
 * «Журнал» (только admin): GET api/transport_journal.php с фильтрами и пагинацией, ссылка «Скачать CSV» (format=csv).
 *
 * Данные: GET api/transport_vehicles.php, api/transport_journal.php, (admin, лениво) GET api/employees.php — только
 * имена для выбора совместителя. Права кнопок: admin — правка; admin и viewer — перенос (роль из сессии; сервер всё
 * равно проверяет и отвечает 403). Весь вывод — createElement + textContent (innerHTML с данными не используется).
 * Узкий экран (≤ 768 px) — карточки без горизонтального скролла (CSS).
 */
(function () {
  'use strict';

  var API_VEH = 'api/transport_vehicles.php';
  var API_JOURNAL = 'api/transport_journal.php';
  var API_EMP = 'api/employees.php';
  var ERR_TEXT = {
    network: 'Нет связи с сервером. Повторите позже.',
    unauthorized: 'Сессия истекла — войдите заново.',
    forbidden: 'Недостаточно прав для этого действия.',
    not_found: 'Не найдено (возможно, удалено) — данные обновлены.',
    duplicate_name: 'База с таким названием уже есть.',
    duplicate_plate: 'ТС с таким госномером уже есть.',
    invalid_name: 'Укажите название (не пустое, не слишком длинное).',
    invalid_plate: 'Укажите госномер.',
    invalid_sort_order: 'Порядок — целое число.',
    invalid_status: 'Неизвестный статус ТС.',
    unknown_base: 'Такой базы нет — данные обновлены.',
    driver_not_allowed: 'Этот сотрудник не может быть водителем: его нет в группе «Транспорт» и в пуле совместителей.',
    use_move: 'Базу ТС меняет только перенос («Перенести…»).',
    already_in_pool: 'Сотрудник уже в пуле совместителей.',
    unknown_employee: 'Такого сотрудника нет.',
    same_base: 'ТС уже находится в этой базе.',
    version_required: 'Не передана версия записи — обновите раздел.',
    invalid_range: 'Неверный период: дата «с» позже даты «по».'
  };
  var JOURNAL_ENTITIES = ['request', 'assignment', 'vehicle', 'base', 'driver_pool'];
  var JOURNAL_ACTIONS = ['request.create', 'request.update', 'request.status', 'assignment.create', 'assignment.update', 'assignment.delete',
    'vehicle.create', 'vehicle.update', 'vehicle.move', 'base.create', 'base.update', 'driver_pool.add', 'driver_pool.remove'];
  var JOURNAL_PAGE = 50;

  var D = { host: null, user: null, bases: [], vehicles: [], drivers: [], loaded: false, loading: false, seq: 0, error: null, msg: null, dlg: null, employees: null };
  var J = { host: null, f: { from: '', to: '', entity_type: '', entity_id: '', actor: '', action: '' }, offset: 0, total: 0, items: null, loading: false, seq: 0, error: null, listEl: null, pagerEl: null, csvEl: null };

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
    var a = { type: 'button', 'data-td-act': act };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    return el('button', cls || 'tp-btn', text, a);
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  function api(method, url, body) {
    var opt = { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined && body !== null) opt.body = JSON.stringify(body);
    return fetch(url, opt).then(function (resp) {
      return resp.text().then(function (txt) {
        var data = null;
        try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
        return { ok: resp.ok, status: resp.status, data: data || {} };
      });
    }).catch(function () { return { ok: false, status: 0, data: { error: 'network' } }; });
  }
  function errCode(r) {
    var code = r && r.data && r.data.error;
    if (!code && r && r.status === 0) code = 'network';
    if (r && r.status === 401) code = 'unauthorized';
    if (r && r.status === 403) code = 'forbidden';
    return code || '';
  }
  function errText(r) {
    var code = errCode(r);
    return ERR_TEXT[code] || ('Ошибка сервера' + (code ? ' (' + code + ')' : '') + '.');
  }
  function role() { return D.user && D.user.role || (J.user && J.user.role) || ''; }
  function isAdmin() { return role() === 'admin'; }
  function canMove() { return role() === 'admin' || role() === 'viewer'; }
  function baseById(id) { for (var i = 0; i < D.bases.length; i++) if (D.bases[i].id === id) return D.bases[i]; return null; }
  function vehById(id) { for (var i = 0; i < D.vehicles.length; i++) if (D.vehicles[i].id === id) return D.vehicles[i]; return null; }
  function driverName(id) {
    if (!id) return null;
    for (var i = 0; i < D.drivers.length; i++) if (D.drivers[i].employee_id === id) return D.drivers[i].name;
    return null;
  }
  function setMsg(type, text) { D.msg = { type: type, text: text }; }

  // ------------------------------------------------------------------------------------------ данные справочника
  function reload() {
    var seq = ++D.seq;
    D.loading = true;
    return api('GET', API_VEH).then(function (r) {
      if (seq !== D.seq) return;
      D.loading = false;
      if (r.ok && r.data && r.data.success) {
        D.bases = r.data.bases || [];
        D.vehicles = r.data.vehicles || [];
        D.drivers = r.data.drivers || [];
        D.loaded = true;
        D.error = null;
      } else {
        D.error = errText(r);
      }
      draw();
    });
  }

  // ------------------------------------------------------------------------------------------ рендер справочника
  function draw() {
    var host = D.host;
    if (!host) return;
    clear(host);
    var wrap = el('div', 'td-wrap');
    if (D.msg) wrap.appendChild(el('div', 'tp-msg tp-msg-' + D.msg.type, D.msg.text, { role: 'status', 'data-td-msg': '1' }));
    if (D.error) {
      add(wrap, el('div', 'tp-msg tp-msg-error', D.error, { role: 'alert' }), btn('refresh', 'Повторить'));
      host.appendChild(wrap);
      return;
    }
    if (!D.loaded) {
      wrap.appendChild(el('div', 'tp-empty', 'Загрузка…'));
      host.appendChild(wrap);
      return;
    }
    var tools = el('div', 'td-tools');
    add(tools, el('b', 'td-h', 'Справочник: базы и ТС'));
    if (isAdmin()) add(tools, btn('newBase', '+ База', 'tp-btn tp-primary'), btn('newVeh', '+ ТС', 'tp-btn tp-primary'));
    wrap.appendChild(tools);
    if (!isAdmin()) wrap.appendChild(el('div', 'td-note', canMove() ? 'Справочник правит администратор. Вы можете переносить ТС между базами.' : 'Справочник правит администратор.'));
    if (!D.bases.length) wrap.appendChild(el('div', 'tp-empty', 'Баз пока нет — справочник баз ведёт администратор.'));
    D.bases.forEach(function (b) { wrap.appendChild(renderBase(b)); });
    wrap.appendChild(renderPool());
    host.appendChild(wrap);
  }
  function renderBase(b) {
    var vs = D.vehicles.filter(function (v) { return v.base_id === b.id; });
    var box = el('div', 'td-base', null, { 'data-base-id': b.id });
    var h = el('div', 'td-base-h');
    add(h, el('b', 'td-bn', b.name), el('span', 'tp-muted', ' · ' + vs.length + ' ТС · порядок ' + b.sort_order));
    if (isAdmin()) add(h, btn('editBase', 'Изменить', 'tp-btn tp-small', { 'data-base-id': b.id }));
    box.appendChild(h);
    if (!vs.length) box.appendChild(el('div', 'tp-empty td-empty', 'нет ТС'));
    vs.forEach(function (v) { box.appendChild(renderVeh(v)); });
    return box;
  }
  function renderVeh(v) {
    var c = el('div', 'td-veh' + (v.status === 'repair' ? ' td-repair' : ''), null, { 'data-vehicle-id': v.id, 'data-status': v.status });
    var main = el('div', 'td-vmain');
    var l1 = el('div', 'td-v1');
    add(l1, el('b', 'td-vn', v.name), el('span', 'td-plate', v.plate));
    if (v.status === 'repair') l1.appendChild(el('span', 'tp-badge', 'ремонт'));
    main.appendChild(l1);
    var dn = driverName(v.default_driver_id);
    main.appendChild(el('div', 'td-v2', 'Водитель по умолчанию: ' + (v.default_driver_id ? (dn || 'не из списка водителей') : '—')));
    c.appendChild(main);
    var bar = el('div', 'td-vbar');
    if (isAdmin()) bar.appendChild(btn('editVeh', 'Изменить', 'tp-btn tp-small', { 'data-vehicle-id': v.id }));
    if (canMove()) bar.appendChild(btn('moveVeh', '⇄ Перенести…', 'tp-btn tp-small', { 'data-vehicle-id': v.id }));
    if (bar.firstChild) c.appendChild(bar);
    return c;
  }
  function renderPool() {
    var box = el('div', 'td-pool', null, { 'data-td-pool': '1' });
    var h = el('div', 'td-base-h');
    add(h, el('b', 'td-bn', 'Водители'), el('span', 'tp-muted', ' · ' + D.drivers.length));
    if (isAdmin()) add(h, btn('addPool', '+ Добавить совместителя', 'tp-btn tp-small'));
    box.appendChild(h);
    if (!D.drivers.length) box.appendChild(el('div', 'tp-empty td-empty', 'Водителей нет.'));
    D.drivers.forEach(function (d) {
      var row = el('div', 'td-drv', null, { 'data-employee-id': d.employee_id, 'data-source': d.source });
      add(row, el('b', 'td-dn', d.name), el('span', 'tp-muted', d.source === 'pool' ? ' · совместитель (пул)' : ' · группа «Транспорт»'));
      if (isAdmin() && d.source === 'pool') row.appendChild(btn('removePool', 'Убрать из пула', 'tp-btn tp-small', { 'data-employee-id': d.employee_id }));
      box.appendChild(row);
    });
    return box;
  }

  // ------------------------------------------------------------------------------------------ диалоги
  function closeDlg() {
    if (D.dlg) { if (D.dlg.parentNode) D.dlg.parentNode.removeChild(D.dlg); D.dlg = null; }
  }
  /** Модальное окно: возвращает {ov, form, err, ok} — form содержит поля, err — строка ошибки, ok — кнопка отправки */
  function openDlg(id, title, okText, onSubmit) {
    closeDlg();
    var ov = el('div', 'tp-ov', null, { id: id });
    var d = el('div', 'tp-dlg td-dlg', null, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id + 'H' });
    add(d, el('h3', null, title, { id: id + 'H' }));
    var form = el('form', 'td-form', null, { novalidate: 'novalidate' });
    var err = el('div', 'td-err', null, { role: 'alert' });
    var bar = el('div', 'tp-dlg-bar');
    var ok = el('button', 'tp-btn tp-primary', okText, { type: 'submit', 'data-td-act': 'dlgOk' });
    add(bar, btn('dlgCancel', 'Отмена'), ok);
    add(d, form);
    ov.appendChild(d);
    form.appendChild(err);
    form._bar = bar;
    form.addEventListener('submit', function (ev) { ev.preventDefault(); if (!ok.disabled) onSubmit(form, err, ok); });
    ov.addEventListener('click', function (ev) {
      ev.stopPropagation();                               // окно — в body, вне панели: глобальный «клик вне панели» его закрывать не должен
      if (ev.target === ov) { closeDlg(); return; }
      var t = ev.target.closest ? ev.target.closest('[data-td-act="dlgCancel"]') : null;
      if (t) closeDlg();
    });
    D.dlg = ov;
    return { ov: ov, form: form, err: err, ok: ok, bar: bar, dlg: d };
  }
  function finishDlg(o, firstSel) {
    o.form.appendChild(o.bar);
    document.body.appendChild(o.ov);
    var f = o.form.querySelector(firstSel || 'input,select,button');
    if (f && f.focus) f.focus();
  }
  function field(label, node, hint) {
    var l = el('label', 'td-field');
    add(l, el('span', 'td-fl', label), node);
    if (hint) l.appendChild(el('span', 'td-fh', hint));
    return l;
  }
  function input(name, value, attrs) {
    var a = { type: 'text', name: name, autocomplete: 'off' };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    var i = el('input', 'td-in', null, a);
    i.value = value === null || value === undefined ? '' : String(value);
    return i;
  }
  function fail(o, text) { o.err.textContent = text; o.ok.disabled = false; }
  function parseSort(str) {
    str = String(str).trim();
    if (str === '') return { v: undefined };
    if (!/^-?\d+$/.test(str)) return { bad: true };
    return { v: parseInt(str, 10) };
  }

  // --- база
  function openBaseForm(id) {
    if (!isAdmin()) return;
    var b = id ? baseById(id) : null;
    if (id && !b) return;
    var o = openDlg('transportDirDlg', b ? 'База: изменить' : 'Новая база', b ? 'Сохранить' : 'Создать', function (form, err, ok) {
      var name = form.elements.name.value.trim(), so = parseSort(form.elements.sort_order.value);
      if (!name) { fail(o, ERR_TEXT.invalid_name); return; }
      if (so.bad) { fail(o, ERR_TEXT.invalid_sort_order); return; }
      var body = { name: name };
      if (so.v !== undefined) body.sort_order = so.v;
      err.textContent = ''; ok.disabled = true;
      api(b ? 'PUT' : 'POST', API_VEH + '?entity=base' + (b ? '&id=' + encodeURIComponent(b.id) : ''), body).then(function (r) {
        if (r.ok && r.data && r.data.success) {
          closeDlg(); setMsg('ok', b ? 'База «' + name + '» сохранена.' : 'База «' + name + '» создана.');
          return reload();
        }
        fail(o, errText(r));
      });
    });
    o.form.insertBefore(field('Название', input('name', b ? b.name : '', { maxlength: '120' })), o.err);
    o.form.insertBefore(field('Порядок в списке', input('sort_order', b ? b.sort_order : '', { inputmode: 'numeric' }), 'Целое число; меньше — выше.'), o.err);
    finishDlg(o, 'input[name="name"]');
  }

  // --- ТС
  function driverSelect(cur) {
    var s = el('select', 'td-in', null, { name: 'default_driver_id' });
    s.appendChild(el('option', null, '— не назначен —', { value: '' }));
    var found = false;
    D.drivers.forEach(function (d) { s.appendChild(el('option', null, d.name, { value: d.employee_id })); if (d.employee_id === cur) found = true; });
    if (cur && !found) s.appendChild(el('option', null, 'не из списка водителей', { value: cur }));
    s.value = cur || '';
    return s;
  }
  function openVehForm(id) {
    if (!isAdmin()) return;
    var v = id ? vehById(id) : null;
    if (id && !v) return;
    if (!v && !D.bases.length) { setMsg('error', 'Сначала создайте базу.'); draw(); return; }
    var o = openDlg('transportDirDlg', v ? 'ТС: изменить' : 'Новое ТС', v ? 'Сохранить' : 'Создать', function (form, err, ok) {
      var name = form.elements.name.value.trim(), plate = form.elements.plate.value.trim(), so = parseSort(form.elements.sort_order.value);
      if (!name) { fail(o, ERR_TEXT.invalid_name); return; }
      if (!plate) { fail(o, ERR_TEXT.invalid_plate); return; }
      if (so.bad) { fail(o, ERR_TEXT.invalid_sort_order); return; }
      var body = { name: name, plate: plate, status: form.elements.status.value };
      if (so.v !== undefined) body.sort_order = so.v;
      var drv = form.elements.default_driver_id.value;
      if (v) { body.version = v.version; body.default_driver_id = drv; }
      else { body.base_id = form.elements.base_id.value; if (drv) body.default_driver_id = drv; }
      err.textContent = ''; ok.disabled = true;
      api(v ? 'PUT' : 'POST', API_VEH + '?entity=vehicle' + (v ? '&id=' + encodeURIComponent(v.id) : ''), body).then(function (r) {
        if (r.ok && r.data && r.data.success) {
          closeDlg(); setMsg('ok', v ? 'ТС «' + name + '» сохранено.' : 'ТС «' + name + '» создано.');
          return reload();
        }
        if (r.status === 409 && errCode(r) === 'VERSION_CONFLICT') {
          closeDlg(); setMsg('error', 'ТС «' + (v ? v.name : name) + '» уже изменено другим пользователем — данные обновлены. Проверьте значения и повторите правку.');
          return reload();
        }
        fail(o, errText(r));
      });
    });
    o.form.insertBefore(field('Название', input('name', v ? v.name : '', { maxlength: '120' })), o.err);
    o.form.insertBefore(field('Госномер', input('plate', v ? v.plate : '', { maxlength: '32' })), o.err);
    if (v) {
      var bs = baseById(v.base_id);
      o.form.insertBefore(field('База', el('div', 'td-ro', bs ? bs.name : '—'), 'База меняется только действием «Перенести…».'), o.err);
    } else {
      var sb = el('select', 'td-in', null, { name: 'base_id' });
      D.bases.forEach(function (b) { sb.appendChild(el('option', null, b.name, { value: b.id })); });
      o.form.insertBefore(field('База', sb), o.err);
    }
    var st = el('select', 'td-in', null, { name: 'status' });
    st.appendChild(el('option', null, 'в работе', { value: 'in_service' }));
    st.appendChild(el('option', null, 'ремонт', { value: 'repair' }));
    st.value = v ? v.status : 'in_service';
    o.form.insertBefore(field('Состояние', st), o.err);
    o.form.insertBefore(field('Водитель по умолчанию', driverSelect(v ? v.default_driver_id : null)), o.err);
    o.form.insertBefore(field('Порядок в списке', input('sort_order', v ? v.sort_order : '', { inputmode: 'numeric' }), 'Целое число; меньше — выше.'), o.err);
    finishDlg(o, 'input[name="name"]');
  }

  // --- перенос
  function openMove(id) {
    if (!canMove()) return;
    var v = vehById(id), from = v && baseById(v.base_id);
    if (!v) return;
    var others = D.bases.filter(function (b) { return b.id !== v.base_id; });
    var o = openDlg('transportDirDlg', 'Перенести ТС в другую базу?', 'Переместить', function (form, err, ok) {
      var to = form.elements.base_id && form.elements.base_id.value;
      if (!to) { fail(o, 'Выберите базу.'); return; }
      err.textContent = ''; ok.disabled = true;
      var target = baseById(to);
      api('POST', API_VEH + '?action=move&id=' + encodeURIComponent(v.id), { base_id: to, version: v.version }).then(function (r) {
        closeDlg();
        if (r.ok && r.data && r.data.success) {
          setMsg('ok', 'ТС «' + v.name + '» перенесено в базу «' + (target ? target.name : '') + '». Перенос постоянный.');
        } else if (r.status === 409 && errCode(r) === 'VERSION_CONFLICT') {
          setMsg('error', 'ТС «' + v.name + '» уже изменено другим пользователем — данные обновлены. Проверьте базу и повторите перенос.');
        } else {
          setMsg('error', errText(r));
        }
        return reload();
      });
    });
    var p = el('p');
    add(p, el('b', null, '«' + v.name + '»'), document.createTextNode(' (' + v.plate + '): «' + (from ? from.name : '—') + '» → '));
    o.form.insertBefore(p, o.err);
    if (!others.length) {
      o.form.insertBefore(el('p', 'td-fh', 'Других баз нет.'), o.err);
      o.ok.disabled = true;
    } else {
      var sel = el('select', 'td-in', null, { name: 'base_id', 'aria-label': 'База назначения' });
      others.forEach(function (b) { sel.appendChild(el('option', null, b.name, { value: b.id })); });
      p.appendChild(sel);
    }
    o.form.insertBefore(el('p', 'tp-dlg-n', 'Перенос постоянный: ТС останется в новой базе, пока его снова не перенесут. Уже созданные назначения не меняются.'), o.err);
    finishDlg(o, 'select');
  }

  // --- пул совместителей
  function openPoolAdd() {
    if (!isAdmin()) return;
    var o = openDlg('transportDirDlg', 'Добавить совместителя в пул водителей', 'Добавить', function (form, err, ok) {
      var eid = form.elements.employee_id && form.elements.employee_id.value;
      if (!eid) { fail(o, 'Выберите сотрудника.'); return; }
      err.textContent = ''; ok.disabled = true;
      api('POST', API_VEH + '?entity=pool', { employee_id: eid }).then(function (r) {
        if (r.ok && r.data && r.data.success) {
          var n = r.data.entry && r.data.entry.name;
          closeDlg(); setMsg('ok', 'Сотрудник' + (n ? ' «' + n + '»' : '') + ' добавлен в пул водителей.');
          return reload();
        }
        fail(o, errText(r));
      });
    });
    var holder = el('div', 'td-empl');
    holder.appendChild(el('div', 'tp-empty', 'Загрузка списка сотрудников…'));
    o.form.insertBefore(holder, o.err);
    o.ok.disabled = true;
    finishDlg(o, 'button');
    api('GET', API_EMP).then(function (r) {
      if (D.dlg !== o.ov) return;
      clear(holder);
      if (!r.ok || !Array.isArray(r.data)) { holder.appendChild(el('div', 'tp-msg tp-msg-error', errText(r))); return; }
      var have = {};
      D.drivers.forEach(function (d) { have[d.employee_id] = true; });
      var list = r.data.filter(function (e) { return e && e.id && !have[e.id]; }).map(function (e) { return { id: String(e.id), name: String(e.full_name || e.fullName || e.id) }; });
      list.sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
      D.employees = list;
      var q = input('q', '', { type: 'search', placeholder: 'Поиск по ФИО', 'aria-label': 'Поиск по ФИО' });
      var sel = el('select', 'td-in td-list', null, { name: 'employee_id', size: '8', 'aria-label': 'Сотрудник' });
      function fill() {
        clear(sel);
        var s = q.value.trim().toLowerCase();
        list.forEach(function (e) { if (!s || e.name.toLowerCase().indexOf(s) >= 0) sel.appendChild(el('option', null, e.name, { value: e.id })); });
        o.ok.disabled = !sel.options.length;
      }
      q.addEventListener('input', fill);
      sel.addEventListener('change', function () { o.ok.disabled = !sel.value; });
      fill();
      sel.selectedIndex = -1;
      o.ok.disabled = true;
      add(holder, field('Сотрудник', q), sel);
      if (!list.length) holder.appendChild(el('div', 'tp-empty', 'Все сотрудники уже в списке водителей.'));
    });
  }
  function removePool(eid) {
    if (!isAdmin()) return;
    var name = driverName(eid) || eid;
    return api('DELETE', API_VEH + '?entity=pool&id=' + encodeURIComponent(eid)).then(function (r) {
      if (r.ok && r.data && r.data.success) setMsg('ok', '«' + name + '» убран из пула водителей.');
      else if (errCode(r) === 'driver_in_use') {
        var ids = (r.data && r.data.vehicle_ids) || [];
        var names = ids.map(function (id) { var v = vehById(id); return v ? v.name + ' (' + v.plate + ')' : id; });
        setMsg('error', 'Нельзя убрать «' + name + '» из пула: он назначен водителем по умолчанию у ТС: ' + (names.join(', ') || '—') + '. Сначала замените водителя у этих ТС.');
      } else setMsg('error', errText(r));
      return reload();
    });
  }

  // ------------------------------------------------------------------------------------------ события справочника
  function onClickDir(ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-td-act]') : null;
    if (!t) return;
    var act = t.getAttribute('data-td-act');
    switch (act) {
      case 'refresh': D.msg = null; reload(); break;
      case 'newBase': D.msg = null; openBaseForm(null); break;
      case 'editBase': D.msg = null; openBaseForm(t.getAttribute('data-base-id')); break;
      case 'newVeh': D.msg = null; openVehForm(null); break;
      case 'editVeh': D.msg = null; openVehForm(t.getAttribute('data-vehicle-id')); break;
      case 'moveVeh': D.msg = null; openMove(t.getAttribute('data-vehicle-id')); break;
      case 'addPool': D.msg = null; openPoolAdd(); break;
      case 'removePool': D.msg = null; removePool(t.getAttribute('data-employee-id')); break;
      default: break;
    }
  }
  function mountDir(host, ctx) {
    D.host = host;
    D.user = ctx && ctx.user;
    host.addEventListener('click', onClickDir);
    draw();
  }
  function unmountDir() { closeDlg(); D.host = null; }

  // ------------------------------------------------------------------------------------------ журнал (admin)
  function jQuery(withPage) {
    var p = [];
    ['from', 'to', 'entity_type', 'entity_id', 'actor', 'action'].forEach(function (k) { if (J.f[k]) p.push(k + '=' + encodeURIComponent(J.f[k])); });
    if (withPage) { p.push('limit=' + JOURNAL_PAGE); if (J.offset) p.push('offset=' + J.offset); }
    return p;
  }
  function csvHref() { return API_JOURNAL + '?' + ['format=csv'].concat(jQuery(false)).join('&'); }
  function reloadJournal() {
    if (!(J.user && J.user.role === 'admin')) return Promise.resolve();
    if (J.f.from && J.f.to && J.f.from > J.f.to) { J.error = ERR_TEXT.invalid_range; drawJournalList(); return Promise.resolve(); }
    var seq = ++J.seq;
    J.loading = true; J.error = null;
    drawJournalList();
    return api('GET', API_JOURNAL + '?' + jQuery(true).join('&')).then(function (r) {
      if (seq !== J.seq) return;
      J.loading = false;
      if (r.ok && r.data && r.data.success) {
        J.items = r.data.items || [];
        J.total = r.data.total || 0;
        J.error = null;
      } else {
        J.error = errText(r);
      }
      drawJournalList();
    });
  }
  function drawJournal() {
    var host = J.host;
    if (!host) return;
    clear(host);
    var wrap = el('div', 'tj-wrap');
    var bar = el('div', 'tj-filters');
    var fl = function (label, node) { var l = el('label', 'tr-f'); add(l, el('span', 'tr-fl', label), node); return l; };
    var fi = function (name, type, ph) { var i = el('input', 'tp-date', null, { type: type, 'data-tj-field': name, placeholder: ph || null, autocomplete: 'off' }); i.value = J.f[name]; return i; };
    var se = el('select', 'tp-date', null, { 'data-tj-field': 'entity_type', 'aria-label': 'Объект' });
    se.appendChild(el('option', null, 'Все объекты', { value: '' }));
    JOURNAL_ENTITIES.forEach(function (x) { se.appendChild(el('option', null, x, { value: x })); });
    se.value = J.f.entity_type;
    var sa = el('select', 'tp-date', null, { 'data-tj-field': 'action', 'aria-label': 'Действие' });
    sa.appendChild(el('option', null, 'Все действия', { value: '' }));
    JOURNAL_ACTIONS.forEach(function (x) { sa.appendChild(el('option', null, x, { value: x })); });
    sa.value = J.f.action;
    add(bar, fl('С', fi('from', 'date')), fl('По', fi('to', 'date')), fl('Объект', se), fl('Действие', sa),
      fl('ID объекта', fi('entity_id', 'text', 'tr_… / tv_…')), fl('Кто (логин)', fi('actor', 'text', 'admin')));
    add(bar, btn('jApply', 'Применить'), btn('jReset', 'Сбросить'));
    J.csvEl = el('a', 'tp-btn tj-csv', 'Скачать CSV', { href: csvHref(), download: 'transport_journal.csv', 'data-tj-csv': '1' });
    bar.appendChild(J.csvEl);
    wrap.appendChild(bar);
    wrap.appendChild(el('div', 'tr-hint', 'Журнал только для чтения; записи не удаляются и не изменяются. CSV выгружает все записи по выбранным фильтрам.'));
    J.pagerEl = el('div', 'tj-pager');
    J.listEl = el('div', 'tj-list');
    add(wrap, J.pagerEl, J.listEl);
    host.appendChild(wrap);
    drawJournalList();
  }
  function jsonText(v) {
    try { return JSON.stringify(v, null, 1); } catch (e) { return String(v); }
  }
  function drawJournalList() {
    if (!J.host || !J.listEl || !J.listEl.parentNode) return;
    clear(J.listEl); clear(J.pagerEl);
    if (J.csvEl) J.csvEl.setAttribute('href', csvHref());
    if (J.error) {
      add(J.listEl, el('div', 'tp-msg tp-msg-error', J.error, { role: 'alert' }), btn('jRefresh', 'Повторить'));
      return;
    }
    if (J.items === null) { J.listEl.appendChild(el('div', 'tp-empty', 'Загрузка…')); return; }
    var from = J.total ? J.offset + 1 : 0, to = J.offset + J.items.length;
    add(J.pagerEl, el('span', 'tj-range', 'Записей: ' + J.total + (J.total ? ' · показаны ' + from + '–' + to : ''), { role: 'status' }));
    var prev = btn('jNewer', '◀ Новее', 'tp-btn tp-small'), next = btn('jOlder', 'Старше ▶', 'tp-btn tp-small');
    prev.disabled = J.offset <= 0;
    next.disabled = J.offset + J.items.length >= J.total;
    add(J.pagerEl, prev, next);
    if (!J.items.length) { J.listEl.appendChild(el('div', 'tp-empty', 'Записей нет.')); return; }
    J.items.forEach(function (it) {
      var row = el('div', 'tj-item', null, { 'data-journal-id': it.id, 'data-action': it.action });
      var l1 = el('div', 'tj-l1');
      add(l1, el('b', 'tj-act', it.action), el('span', 'tj-ent', it.entity_type + ' ' + (it.entity_id || '')));
      row.appendChild(l1);
      row.appendChild(el('div', 'tj-l2', it.ts + ' · ' + (it.actor || '—') + (it.role ? ' (' + it.role + ')' : '')));
      var parts = [];
      if (it.before !== null && it.before !== undefined) parts.push('было: ' + jsonText(it.before));
      if (it.after !== null && it.after !== undefined) parts.push('стало: ' + jsonText(it.after));
      if (it.warnings !== null && it.warnings !== undefined) parts.push('предупреждения: ' + jsonText(it.warnings));
      if (parts.length) {
        var det = el('details', 'tj-det');
        add(det, el('summary', null, 'Подробности'), el('pre', 'tj-pre', parts.join('\n')));
        row.appendChild(det);
      }
      J.listEl.appendChild(row);
    });
  }
  function onChangeJ(ev) {
    var t = ev.target, k = t && t.getAttribute && t.getAttribute('data-tj-field');
    if (!k) return;
    J.f[k] = t.value.trim ? t.value.trim() : t.value;
    J.offset = 0;
    reloadJournal();
  }
  function onKeyJ(ev) {
    var t = ev.target;
    if (ev.key === 'Enter' && t && t.getAttribute && t.getAttribute('data-tj-field')) {
      ev.preventDefault();
      J.f[t.getAttribute('data-tj-field')] = t.value.trim();
      J.offset = 0;
      reloadJournal();
    }
  }
  function onClickJ(ev) {
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-td-act]') : null;
    if (!t) return;
    switch (t.getAttribute('data-td-act')) {
      case 'jApply': {
        J.host.querySelectorAll('[data-tj-field]').forEach(function (e) { J.f[e.getAttribute('data-tj-field')] = e.value.trim(); });
        J.offset = 0; reloadJournal(); break;
      }
      case 'jReset':
        J.f = { from: '', to: '', entity_type: '', entity_id: '', actor: '', action: '' }; J.offset = 0; drawJournal(); reloadJournal(); break;
      case 'jRefresh': reloadJournal(); break;
      case 'jNewer': J.offset = Math.max(0, J.offset - JOURNAL_PAGE); reloadJournal(); break;
      case 'jOlder': J.offset += JOURNAL_PAGE; reloadJournal(); break;
      default: break;
    }
  }
  function mountJournal(host, ctx) {
    J.host = host;
    J.user = ctx && ctx.user;
    host.addEventListener('click', onClickJ);
    host.addEventListener('change', onChangeJ);
    host.addEventListener('keydown', onKeyJ);
    drawJournal();
  }
  function unmountJournal() { J.host = null; J.listEl = null; J.pagerEl = null; J.csvEl = null; }
  function reloadJournalSection() {
    // user приходит при mount; перед первым mount (reload до отрисовки) роль неизвестна — Transport вызывает reload после render
    return reloadJournal();
  }

  // ------------------------------------------------------------------------------------------ стили
  function css() {
    return '' +
      '.td-wrap,.tj-wrap{min-width:0;max-width:100%}' +
      '.td-tools{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:8px}.td-h{font-size:15px;margin-right:auto}' +
      '.td-note{font-size:12px;color:#6b778c;margin-bottom:8px}' +
      '.td-base,.td-pool{border:1px solid #e4e8f0;border-left:4px solid #7700ff;border-radius:10px;background:#fff;margin-bottom:10px;overflow:hidden}' +
      '.td-base-h{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px 10px;background:#eef0fb;overflow-wrap:anywhere}.td-base-h .tp-small{margin-top:0;margin-left:auto}' +
      '.td-veh,.td-drv{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;padding:6px 10px;border-top:1px solid #eef0f5;overflow-wrap:anywhere}' +
      '.td-vmain{flex:1 1 220px;min-width:0}.td-v1{display:flex;flex-wrap:wrap;gap:6px;align-items:center}.td-plate{color:#6b778c}.td-v2{font-size:12px;color:#5b6678}' +
      '.td-vbar{display:flex;flex-wrap:wrap;gap:6px}.td-vbar .tp-small{margin-top:0}' +
      '.td-repair{background-color:#f6f7fb}.td-empty{padding:6px 10px;font-size:12px}' +
      '.td-drv .tp-small{margin-top:0;margin-left:auto}' +
      '.td-dlg{max-height:90vh;overflow:auto}.td-form{display:flex;flex-direction:column;gap:8px}' +
      '.td-field{display:flex;flex-direction:column;gap:2px}.td-fl{font-size:12px;color:#6b778c}.td-fh{font-size:11px;color:#8a94a6}' +
      '.td-in{font:inherit;border:1px solid #cfd6e4;border-radius:8px;padding:6px 8px;width:100%;box-sizing:border-box;background:#fff;color:var(--text)}.td-list{padding:2px}' +
      '.td-ro{padding:6px 8px;border-radius:8px;background:#f3f6fb}' +
      '.td-err{color:#8a1f17;font-size:12px;min-height:0;overflow-wrap:anywhere}.td-err:empty{display:none}' +
      '.tj-filters{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:6px}.tj-filters .tp-date{max-width:100%;box-sizing:border-box}' +
      '.tj-csv{text-decoration:none;display:inline-block}' +
      '.tj-pager{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:6px;font-size:12px;color:#5b6678}.tj-pager .tp-small{margin-top:0}' +
      '.tj-list{display:flex;flex-direction:column;gap:6px}.tj-item{border:1px solid #e4e8f0;border-radius:8px;background:#fff;padding:6px 10px;overflow-wrap:anywhere}' +
      '.tj-l1{display:flex;flex-wrap:wrap;gap:8px}.tj-ent{color:#5b6678}.tj-l2{font-size:12px;color:#8a94a6}' +
      '.tj-det{margin-top:4px;font-size:12px}.tj-pre{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;background:#f3f6fb;border-radius:6px;padding:6px;max-width:100%;box-sizing:border-box}' +
      '@media (max-width:768px){.td-vbar{flex:1 1 100%}.td-vbar .tp-small{flex:1 1 auto}.tj-filters .tr-f{flex:1 1 140px}.tj-filters .tp-date{width:100%}.tj-filters .tp-btn{flex:1 1 auto;text-align:center}}';
  }
  function injectStyles() {
    if (document.getElementById('transportDirectoryStyles')) return;
    var st = document.createElement('style');
    st.id = 'transportDirectoryStyles';
    st.textContent = css();
    document.head.appendChild(st);
  }
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && D.dlg) closeDlg(); });
  injectStyles();

  var dirSection = { id: 'directory', label: 'Справочник', adminOnly: false, mount: mountDir, unmount: unmountDir, reload: reload };
  var journalSection = { id: 'journal', label: 'Журнал', adminOnly: true, mount: mountJournal, unmount: unmountJournal, reload: reloadJournalSection };
  window.TransportDirectory = {
    section: dirSection,
    journalSection: journalSection,
    // для тестов (scripts/test_transport_registry.js); в UI не используется
    __t: { D: D, J: J, reload: reload, reloadJournal: reloadJournal, csvHref: csvHref, openMove: openMove, openVehForm: openVehForm, openBaseForm: openBaseForm, openPoolAdd: openPoolAdd }
  };
  if (window.Transport && typeof window.Transport.registerSection === 'function') {
    window.Transport.registerSection(dirSection);
    window.Transport.registerSection(journalSection);
  }
})();
