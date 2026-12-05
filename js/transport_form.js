/**
 * transport_form.js — форма заявки и назначения модуля «Транспорт» (V10-T9, CONTRACT_UI.md §3).
 *
 * Подменяет точку расширения доски присвоением window.Transport.openForm = fn (js/transport.js не правится).
 * Контексты: {mode:'new', date, view} | {mode:'assign', requestId, date?} | {mode:'edit', requestId, assignmentId?}.
 * После любой записи на сервере (при закрытии формы) вызывается window.Transport.reload().
 *
 * Данные формы:
 *   GET api/session.php                 — роль текущего пользователя (viewer / не-автор — только просмотр);
 *   GET api/transport_vehicles.php      — базы, ТС (default_driver_id), водители (группа «Транспорт» ∪ пул совместителей);
 *   GET api/employees.php               — сотрудники для бригады (тот же источник, что у «Задач»: js/tasks.js loadEmployees);
 *   GET api/transport_requests.php?id=  — заявка с назначениями и can_edit (вычисляет сервер; форма прав не вычисляет).
 * Запись: POST/PUT api/transport_requests.php (заявка, ?action=status — статус), POST/PUT/DELETE api/transport_assignments.php.
 * Назначение сохраняется в два шага: запрос с dry_run:true → список предупреждений (не блокируют) → подтверждение галочкой →
 * повтор с confirm_token. Длительность назначения автоматически не пересчитывается никогда.
 *
 * Окно карты (T10): window.TransportMap.open({point, prev, title, onApply}) по CONTRACT_UI.md §2; кнопка «📍 На карте» показывается,
 * только если TransportMap есть и isAvailable() !== false; форма без неё полностью работоспособна.
 *
 * Весь вывод строится через createElement + textContent (названия, адреса, имена — пользовательские строки): innerHTML с данными
 * не используется нигде.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || !window.Transport) return;     // модуль расширяет доску T8

  var API_REQ = 'api/transport_requests.php';
  var API_ASG = 'api/transport_assignments.php';
  var API_VEH = 'api/transport_vehicles.php';
  var API_EMP = 'api/employees.php';
  var API_SESSION = 'api/session.php';
  var TZ_OFFSET_MS = 5 * 3600 * 1000;                  // +05
  var STEP = 15, MAX_DUR = 10080, TEXT_MAX = 2000, TITLE_MAX = 300, PLACE_MAX = 200;

  var STATUS = { 'new': 'новая', assigned: 'распределена', in_progress: 'в работе', done: 'выполнена', cancelled: 'отменена' };
  var TRANSITIONS = {                                    // ручные переходы (api/transport_requests.php TRQ_TRANSITIONS); сервер — арбитр
    'new': ['cancelled'], assigned: ['in_progress', 'done', 'cancelled'], in_progress: ['done', 'cancelled'], done: ['new'], cancelled: ['new']
  };
  var ST_ACT = { 'new': 'Вернуть в «новая»', in_progress: 'В работу', done: 'Выполнена', cancelled: 'Отменить' };
  var KIND_LABEL = { departure: 'Выезд', intermediate: 'Остановка', arrival: 'Приезд' };
  var WARN_LABEL = {
    vehicle_overlap: 'ТС занято в это время', driver_overlap: 'Водитель занят в это время', crew_overlap: 'Член бригады занят в это время',
    driver_absent: 'Водитель отсутствует (отпуск, болезнь, командировка)', crew_absent: 'Член бригады отсутствует',
    vehicle_in_repair: 'ТС в ремонте', route_sum_mismatch: 'Сумма маршрута не равна длительности'
  };
  var ERR_TEXT = {
    network: 'Нет связи с сервером. Повторите позже.',
    unauthorized: 'Сессия истекла — войдите заново.',
    forbidden: 'Недостаточно прав для этого действия.',
    not_found: 'Не найдено — возможно, удалено другим пользователем. Закройте форму и обновите доску.',
    busy: 'Сервер занят другой записью — повторите через несколько секунд.',
    server_error: 'Ошибка сервера. Повторите позже.',
    invalid_json: 'Не удалось отправить данные. Обновите страницу.',
    invalid_start: 'Неверные дата или время начала (минуты — кратно 15).',
    invalid_duration: 'Длительность — от 15 минут до 7 суток, кратно 15 минутам.',
    invalid_step: 'Стоянки и время в пути — целые минуты, кратные 15.',
    invalid_stops: 'Маршрут заполнен неверно: у каждой точки нужно место (до 200 символов), числа — корректные.',
    invalid_crew: 'Состав бригады указан неверно.',
    unknown_vehicle: 'ТС не найдено — закройте форму и откройте заново.',
    unknown_employee: 'Сотрудник не найден — закройте форму и откройте заново.',
    driver_not_allowed: 'Этот сотрудник не может быть водителем: его нет в группе «Транспорт» и в списке совместителей. Выберите другого водителя.',
    driver_in_crew: 'Водитель не может одновременно входить в бригаду.',
    request_closed: 'Заявка закрыта (выполнена или отменена) — назначения не меняются. Верните заявку в «новая».',
    request_change_forbidden: 'Назначение нельзя перенести на другую заявку.',
    version_required: 'Данные устарели — закройте форму и откройте заново.',
    invalid_version: 'Данные устарели — закройте форму и откройте заново.',
    invalid_title: 'Название обязательно и не длиннее 300 символов.',
    invalid_subscriber: 'Поле «Абонент» слишком длинное (до 2000 символов).',
    invalid_address: 'Поле «Адрес» слишком длинное (до 2000 символов).',
    invalid_comment: 'Поле «Комментарий» слишком длинное (до 2000 символов).',
    invalid_status: 'Недопустимый статус заявки.',
    invalid_transition: 'Такой переход статуса невозможен из текущего состояния заявки.',
    status_change_forbidden: 'Статус заявки меняется только кнопками статуса.',
    confirmation_required: 'Есть предупреждения — подтвердите их галочкой.',
    VERSION_CONFLICT: 'Данные изменены другим пользователем.'
  };

  var IDLE = { busy: false, ready: false, blocks: [], idle: true };
  var S = null;                                           // состояние открытой формы (или null)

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
    var a = { type: 'button', 'data-tf-act': act };
    if (attrs) for (var k in attrs) a[k] = attrs[k];
    return el('button', cls || 'tf-btn', text, a);
  }
  function opt(value, text) { var o = document.createElement('option'); o.value = value; o.textContent = text; return o; }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function ceil15(n) { return Math.ceil(n / STEP - 1e-9) * STEP; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function enc(s) { return encodeURIComponent(String(s)); }
  function fmtDur(m) {
    m = Math.round(m);
    if (m < 60) return m + ' мин';
    var h = Math.floor(m / 60), r = m % 60;
    return r ? h + ' ч ' + r + ' мин' : h + ' ч';
  }
  function nowLocal() { return new Date(Date.now() + TZ_OFFSET_MS); }
  function todayYmd() { var t = nowLocal(); return t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1) + '-' + p2(t.getUTCDate()); }
  function validYmd(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return false;
    var t = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return t.getUTCFullYear() === +m[1] && t.getUTCMonth() === +m[2] - 1 && t.getUTCDate() === +m[3];
  }
  function fmtDm(ymd) { return ymd.slice(8, 10) + '.' + ymd.slice(5, 7); }
  function toast(text, type) {
    if (typeof window.showToast === 'function') { try { window.showToast(text, type); } catch (e) { /* ignore */ } }
  }

  // ------------------------------------------------------------------------------------------ api
  function api(method, url, body) {
    var opt0 = { method: method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } };
    if (body !== undefined && body !== null) opt0.body = JSON.stringify(body);
    return fetch(url, opt0).then(function (resp) {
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
    if (r && r.status === 403 && code !== 'confirmation_required') code = 'forbidden';
    return code || '';
  }
  function errText(r) {
    var code = errCode(r);
    return ERR_TEXT[code] || ('Ошибка сервера' + (code ? ' (' + code + ')' : '') + '.');
  }

  // ------------------------------------------------------------------------------------------ данные
  function vehicleById(id) { var v = S.data.vehicles; for (var i = 0; i < v.length; i++) if (v[i].id === id) return v[i]; return null; }
  function baseById(id) { var b = S.data.bases; for (var i = 0; i < b.length; i++) if (b[i].id === id) return b[i]; return null; }
  function empName(id, fallback) {
    var n = S.data.empName[id];
    return n || fallback || String(id);
  }
  function driverName(id, fallback) {
    var d = S.data.drivers;
    for (var i = 0; i < d.length; i++) if (d[i].employee_id === id) return d[i].name;
    return empName(id, fallback);
  }
  function isActiveReq() { return !!S.req && S.req.status !== 'done' && S.req.status !== 'cancelled'; }

  function newStops() {
    return [mkStop('departure'), mkStop('arrival')];
  }
  function mkStop(kind) {
    return { kind: kind, place: '', lat: null, lon: null, stay_min: 0, leg_km: null, leg_min_map: null, leg_min: 0 };
  }
  function nextQuarter(ymd) {
    // для сегодняшней даты — ближайшая четверть часа; иначе 09:00
    if (ymd === todayYmd()) {
      var t = nowLocal(), m = t.getUTCHours() * 60 + t.getUTCMinutes();
      m = Math.min(ceil15(m + 1), 23 * 60 + 45);
      return { hh: p2(Math.floor(m / 60)), mm: p2(m % 60) };
    }
    return { hh: '09', mm: '00' };
  }
  function newBlock(proto) {
    var b = {
      key: ++S.seq, id: null, version: null, vehicle_id: '', driver_id: '', driver_name: '', driverAuto: false, crew: [], crewFilter: '',
      date: S.defDate, hh: '09', mm: '00', duration_min: 60, durText: '60', durInvalid: false, stops: newStops(),
      dirty: true, warns: null, conflict: null, err: '', note: '', collapsed: false, delAsk: false, ro: false, el: null
    };
    var t = nextQuarter(b.date);
    b.hh = t.hh; b.mm = t.mm;
    if (proto) {
      b.date = proto.date; b.hh = proto.hh; b.mm = proto.mm; b.duration_min = proto.duration_min; b.durText = String(proto.duration_min);
    }
    return b;
  }
  function blockFromAssignment(a) {
    var st = (a.stops || []).slice().sort(function (x, y) { return x.ord - y.ord; }).map(function (s) {
      return {
        kind: s.kind, place: String(s.place || ''), lat: isNum(s.lat) ? s.lat : null, lon: isNum(s.lon) ? s.lon : null,
        stay_min: +s.stay_min || 0, leg_km: isNum(s.leg_km) ? s.leg_km : null, leg_min_map: isNum(s.leg_min_map) ? s.leg_min_map : null, leg_min: +s.leg_min || 0
      };
    });
    var start = String(a.start_at || '');
    return {
      key: ++S.seq, id: a.id, version: a.version, vehicle_id: a.vehicle_id, driver_id: a.driver_id, driver_name: a.driver_name || '', driverAuto: false,
      crew: (a.crew || []).map(function (c) { S.data.empName[c.employee_id] = S.data.empName[c.employee_id] || c.name; return c.employee_id; }),
      crewFilter: '', date: start.slice(0, 10), hh: start.slice(11, 13), mm: start.slice(14, 16),
      duration_min: a.duration_min, durText: String(a.duration_min), durInvalid: false,
      stops: st.length ? st : newStops(), dirty: false, warns: null, conflict: null, err: '', note: '', collapsed: false, delAsk: false, ro: false, el: null
    };
  }
  function routeUsed(b) {
    for (var i = 0; i < b.stops.length; i++) if (b.stops[i].kind === 'intermediate' || b.stops[i].place.trim() !== '') return true;
    return false;
  }
  function isEmptyBlock(b) {
    return !b.id && !b.vehicle_id && !b.driver_id && b.crew.length === 0 && !routeUsed(b);
  }
  function routeSum(b) {
    var s = 0;
    b.stops.forEach(function (x) { s += (+x.stay_min || 0) + (+x.leg_min || 0); });
    return s;
  }
  function startAt(b) { return b.date + 'T' + b.hh + ':' + b.mm; }

  // ------------------------------------------------------------------------------------------ загрузка
  function newState(ctx) {
    return {
      mode: ctx.mode, ctx: ctx, loading: true, ready: false, busy: false, ro: false, roWhy: '', fatal: '', role: '', req: null,
      reqEdit: { title: '', subscriber: '', address: '', comment: '' }, reqDirty: false, reqConflict: null,
      blocks: [], seq: 0, data: { bases: [], vehicles: [], drivers: [], employees: [], empName: {} }, defDate: ctx.date || null,
      msg: null, dirty: false, changed: false, closeq: false, stAsk: '', mapHandle: null, dom: {}, prevFocus: null
    };
  }
  function boardDate() {
    try { var d = window.Transport && window.Transport.__t && window.Transport.__t.S && window.Transport.__t.S.date; if (validYmd(d)) return d; } catch (e) { /* ignore */ }
    return null;
  }
  function loadData() {
    var ctx = S.ctx, needReq = ctx.mode === 'assign' || ctx.mode === 'edit';
    var jobs = [api('GET', API_SESSION), api('GET', API_VEH), api('GET', API_EMP)];
    if (needReq) jobs.push(api('GET', API_REQ + '?id=' + enc(ctx.requestId)));
    return Promise.all(jobs).then(function (rs) {
      var sess = rs[0], veh = rs[1], emp = rs[2], rq = rs[3];
      if (!(sess.ok && sess.data && sess.data.authenticated && sess.data.user)) { S.fatal = 'Сессия истекла — войдите заново.'; return; }
      S.role = String(sess.data.user.role || '');
      if (!(veh.ok && veh.data && veh.data.success)) { S.fatal = errText(veh); return; }
      S.data.bases = veh.data.bases || [];
      S.data.vehicles = veh.data.vehicles || [];
      S.data.drivers = (veh.data.drivers || []).slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'ru'); });
      var arr = Array.isArray(emp.data) ? emp.data : (emp.data && emp.data.employees) || [];
      if (emp.ok && Array.isArray(arr)) {
        S.data.employees = arr.map(function (e) { return { id: String(e.id), name: String(e.full_name || e.fullName || e.id) }; })
          .sort(function (a, b) { return a.name.localeCompare(b.name, 'ru'); });
      }
      S.data.drivers.forEach(function (d) { S.data.empName[d.employee_id] = d.name; });
      S.data.employees.forEach(function (e) { S.data.empName[e.id] = e.name; });
      if (needReq) {
        if (!(rq.ok && rq.data && rq.data.success && rq.data.request)) { S.fatal = errCode(rq) === 'not_found' ? 'Заявка не найдена — возможно, она удалена.' : errText(rq); return; }
        S.req = rq.data.request;
      }
    });
  }
  function compose() {
    var ctx = S.ctx, writer = S.role === 'admin' || S.role === 'supervisor';
    S.defDate = validYmd(S.defDate) ? S.defDate : (boardDate() || todayYmd());
    if (ctx.mode === 'new') {
      if (!writer) { S.ro = true; S.roWhy = 'Создавать заявки могут только администраторы и супервайзеры. У вашей учётной записи права только на просмотр.'; return; }
      S.blocks = [newBlock()];
      return;
    }
    var canEdit = !!(S.req && S.req.can_edit) && writer;
    S.reqEdit = { title: S.req.title || '', subscriber: S.req.subscriber || '', address: S.req.address || '', comment: S.req.comment || '' };
    S.blocks = (S.req.assignments || []).map(blockFromAssignment);
    if (!canEdit) {
      S.ro = true;
      S.roWhy = writer ? 'Это заявка другого пользователя — у вас нет прав на её редактирование, доступен только просмотр.' : 'У вашей учётной записи права только на просмотр.';
      return;
    }
    if (ctx.mode === 'edit' && ctx.assignmentId) {
      S.blocks.forEach(function (b) { b.collapsed = b.id !== ctx.assignmentId; });
      if (!S.blocks.some(function (b) { return b.id === ctx.assignmentId; })) S.blocks.forEach(function (b) { b.collapsed = false; });
    }
    if (ctx.mode === 'assign') {
      S.blocks.forEach(function (b) { b.collapsed = true; });
      if (isActiveReq()) S.blocks.push(newBlock(S.blocks.length ? lastProto() : null));
      else S.blocks.forEach(function (b) { b.collapsed = false; });
    }
  }
  function lastProto() {
    var b = S.blocks[S.blocks.length - 1];
    return b ? { date: b.date, hh: b.hh, mm: b.mm, duration_min: b.duration_min } : null;
  }

  // ------------------------------------------------------------------------------------------ стили
  function css() {
    return '' +
      '[hidden]{display:none!important}' +
      '.tf-ov{position:fixed;left:0;top:0;right:0;bottom:0;z-index:4200;background:rgba(26,43,73,.5);display:flex;align-items:center;justify-content:center;padding:12px;box-sizing:border-box}' +
      '.tf-dlg{width:900px;max-width:100%;max-height:calc(100vh - 24px);overflow-y:auto;overflow-x:hidden;box-sizing:border-box;background:#fff;border-radius:12px;padding:16px;box-shadow:0 12px 40px rgba(0,0,0,.35);color:var(--text,#1A2B49);font-size:13px;overflow-wrap:anywhere}' +
      '.tf-dlg *{box-sizing:border-box}' +
      '.tf-hrow{display:flex;align-items:center;gap:8px;margin-bottom:8px}.tf-h{margin:0;font-size:18px;flex:1 1 auto;min-width:0}' +
      '.tf-btn{border:1px solid #cfd6e4;background:#fff;color:var(--text,#1A2B49);border-radius:8px;padding:6px 12px;cursor:pointer;line-height:1.2;font-size:13px}' +
      '.tf-btn:hover{background:#f3f0ff}.tf-btn:disabled{opacity:.5;cursor:default}' +
      '.tf-primary{background:#7700ff;border-color:#7700ff;color:#fff}.tf-primary:hover{background:#6200d6}' +
      '.tf-danger{color:#8a1f17;border-color:#f0b8b3}' +
      '.tf-sm{padding:3px 8px;font-size:12px}.tf-x{border:0;background:transparent;cursor:pointer;color:#6b778c;padding:0 4px;font-size:14px}' +
      '.tf-msg{padding:8px 12px;border-radius:8px;margin-bottom:8px}.tf-msg-info{background:#eef6ff;border:1px solid #b9d8f5}.tf-msg-ok{background:#eafaf0;border:1px solid #a6dcb9}' +
      '.tf-msg-error{background:#fff1f0;border:1px solid #f5b5b0;color:#8a1f17}.tf-msg-warn{background:#fff7e6;border:1px solid #f1d49b}' +
      '.tf-sec{border:1px solid #e4e8f0;border-radius:10px;padding:10px;margin-bottom:10px}' +
      '.tf-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px}' +
      '.tf-f{display:block;min-width:0}.tf-lab{display:block;font-size:11px;color:#5b6678;margin:6px 0 2px}' +
      '.tf-in,.tf-dlg select,.tf-dlg textarea,.tf-dlg input[type=text],.tf-dlg input[type=number],.tf-dlg input[type=date]{width:100%;min-width:0;max-width:100%;border:1px solid #cfd6e4;border-radius:8px;padding:6px 8px;font:inherit;background:#fff;color:inherit}' +
      '.tf-dlg textarea{min-height:56px;resize:vertical}' +
      '.tf-dlg [aria-invalid=true]{border-color:#d63a2f;background:#fff6f5}' +
      '.tf-sub{color:#5b6678;font-size:12px;margin:2px 0}.tf-def{display:inline-block;margin-left:6px;padding:0 8px;border-radius:10px;background:#eef6ff;border:1px solid #b9d8f5;font-size:11px}' +
      '.tf-req-ro .tf-r1{font-weight:700;margin-bottom:4px}.tf-status{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-top:8px}' +
      '.tf-pill{display:inline-block;padding:1px 10px;border-radius:10px;background:#7700ff;color:#fff;font-size:11px}' +
      '.tf-asg{border:1px solid #cfd6e4;border-left:4px solid #7700ff;border-radius:10px;padding:8px 10px;margin-bottom:10px;background:#fcfbff}' +
      '.tf-asg.tf-asg-ro{border-left-color:#8a94a6;background:#f7f8fa}' +
      '.tf-asg-h{display:flex;flex-wrap:wrap;align-items:center;gap:6px}.tf-asg-t{flex:1 1 200px;min-width:0;text-align:left;border:0;background:transparent;font-weight:700;cursor:pointer;padding:4px 0;font-size:13px;color:inherit}' +
      '.tf-collapsed .tf-asg-b{display:none}.tf-delq{flex:1 1 100%;display:flex;flex-wrap:wrap;gap:6px;align-items:center;background:#fff1f0;border:1px solid #f5b5b0;border-radius:8px;padding:6px 8px}' +
      '.tf-chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:4px}.tf-chip{display:inline-flex;align-items:center;gap:2px;padding:2px 4px 2px 10px;border:1px solid #d6dbe6;border-radius:12px;background:#fff;max-width:100%}' +
      '.tf-crew-add{display:flex;flex-wrap:wrap;gap:6px}.tf-crew-add input{flex:1 1 120px}.tf-crew-add select{flex:2 1 180px}' +
      '.tf-dur{display:flex;gap:4px;align-items:center}.tf-dur input{text-align:center;flex:1 1 60px}.tf-dur-h{color:#5b6678;font-size:12px;margin-top:2px}' +
      '.tf-time{display:flex;gap:4px;align-items:center}.tf-time select{flex:1 1 60px}' +
      '.tf-route{margin-top:6px}.tf-stop{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-end;padding:6px;border:1px solid #e4e8f0;border-radius:8px;margin-bottom:6px;background:#fff}' +
      '.tf-stop-k{flex:0 0 88px;font-weight:700;font-size:12px;align-self:center}.tf-stop .tf-pl{flex:1 1 200px;min-width:0}.tf-stop .tf-nm{flex:0 1 92px;min-width:0}' +
      '.tf-stop .tf-nm .tf-lab{margin-top:0}.tf-stop .tf-pl .tf-lab{margin-top:0}' +
      '.tf-sum{margin-top:6px;padding:6px 10px;border-radius:8px;background:#f3f6fb;font-size:12px}.tf-sum-warn{background:#fff7e6;border:1px solid #f1d49b}' +
      '.tf-note{color:#5b6678;font-size:12px;margin-top:4px}.tf-note:empty{display:none}.tf-err{color:#8a1f17;font-size:12px;margin-top:4px}.tf-err:empty{display:none}' +
      '.tf-warns{margin-top:8px}.tf-warn{padding:6px 10px;border-radius:8px;background:#fff7e6;border:1px solid #f1d49b;margin-bottom:4px}' +
      '.tf-confirm{display:flex;gap:6px;align-items:flex-start;margin-top:6px;font-weight:600}.tf-confirm input{margin-top:2px}' +
      '.tf-conflict{padding:8px 10px;border-radius:8px;background:#fff1f0;border:1px solid #f5b5b0;margin-bottom:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center}' +
      '.tf-conflict span{flex:1 1 220px}' +
      '.tf-foot{position:sticky;bottom:-16px;background:#fff;margin:8px -16px -16px;padding:10px 16px;border-top:1px solid #e4e8f0;display:flex;flex-wrap:wrap;gap:8px;align-items:center}' +
      '.tf-foot .tf-sp{flex:1 1 auto}.tf-closeq{flex:1 1 100%;display:flex;flex-wrap:wrap;gap:6px;align-items:center;background:#fff7e6;border:1px solid #f1d49b;border-radius:8px;padding:6px 8px}' +
      '.tf-ro{padding:8px 12px;border-radius:8px;background:#eef6ff;border:1px solid #b9d8f5;margin-bottom:8px}' +
      '.tf-closed{color:#5b6678;font-size:12px;margin-bottom:6px}' +
      '@media (max-width:760px){.tf-ov{padding:0;align-items:stretch}.tf-dlg{width:100%;max-height:100vh;height:100%;border-radius:0;padding:12px}' +
      '.tf-foot{margin:8px -12px -12px;padding:10px 12px;bottom:-12px}.tf-h{font-size:16px}.tf-btn{padding:8px 12px}.tf-sm{padding:6px 10px}}';
  }
  function injectStyles() {
    if (document.getElementById('transportFormStyles')) return;
    var st = document.createElement('style');
    st.id = 'transportFormStyles';
    st.textContent = css();
    document.head.appendChild(st);
  }

  // ------------------------------------------------------------------------------------------ рендер
  function headerText() {
    var no = S.req && S.req.display_no ? ' №' + S.req.display_no : '';
    if (S.mode === 'new' && !S.req) return 'Новая заявка';
    if (S.mode === 'assign') return 'Распределение · заявка' + no;
    return 'Заявка' + no;
  }
  function buildOverlay() {
    var ov = el('div', 'tf-ov', null, { id: 'transportForm' });
    var dlg = el('div', 'tf-dlg', null, { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'transportFormH', 'data-mode': S.mode });
    var hrow = el('div', 'tf-hrow');
    var h = el('h3', 'tf-h', 'Загрузка…', { id: 'transportFormH' });
    add(hrow, h, btn('close', '✕', 'tf-btn tf-sm', { 'aria-label': 'Закрыть' }));
    var msg = el('div', 'tf-msg', null, { role: 'status', 'aria-live': 'polite' });
    msg.hidden = true;
    var body = el('div', 'tf-body');
    var foot = el('div', 'tf-foot');
    add(dlg, hrow, msg, body, foot);
    ov.appendChild(dlg);
    S.dom = { ov: ov, dlg: dlg, h: h, msg: msg, body: body, foot: foot };
    ov.addEventListener('click', onClick);
    ov.addEventListener('change', onChange);
    ov.addEventListener('input', onInput);
    ov.addEventListener('keydown', onKeyDown);
    return ov;
  }
  function showMsg(text, type) {
    S.msg = text ? { text: text, type: type || 'error' } : null;
    renderMsg();
  }
  function renderMsg() {
    var m = S.dom.msg;
    if (!m) return;
    m.className = 'tf-msg' + (S.msg ? ' tf-msg-' + S.msg.type : '');
    m.textContent = S.msg ? S.msg.text : '';
    m.hidden = !S.msg;
  }
  function renderAll() {
    if (!S || !S.dom.dlg) return;
    S.dom.h.textContent = S.fatal ? 'Заявка' : headerText();
    renderMsg();
    var body = S.dom.body;
    while (body.firstChild) body.removeChild(body.firstChild);
    if (S.fatal) {
      add(body, el('div', 'tf-msg tf-msg-error', S.fatal));
    } else if (S.loading) {
      add(body, el('div', 'tf-sub', 'Загрузка…'));
    } else if (S.ro) {
      renderRO(body);
    } else {
      body.appendChild(el('div', 'tf-req', null, { 'data-part': 'req' }));
      renderReq();
      body.appendChild(el('div', 'tf-blocks', null, { 'data-part': 'blocks' }));
      renderBlocks();
    }
    renderFoot();
  }

  // ----- заявка
  function fieldWrap(label, control, cls) {
    var w = el('label', 'tf-f' + (cls ? ' ' + cls : ''));
    add(w, el('span', 'tf-lab', label), control);
    return w;
  }
  function renderReq() {
    var box = S.dom.body.querySelector('[data-part="req"]');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    box.className = 'tf-sec tf-req' + (S.mode === 'assign' ? ' tf-req-ro' : '');
    if (S.reqConflict) {
      var c = el('div', 'tf-conflict');
      add(c, el('span', null, 'Заявка уже изменена другим пользователем. Ваши правки не сохранены.'),
        btn('takeServer', 'Взять актуальное', 'tf-btn tf-sm', { 'data-scope': 'req' }), btn('overwrite', 'Сохранить моё поверх', 'tf-btn tf-sm', { 'data-scope': 'req' }));
      box.appendChild(c);
    }
    if (S.mode === 'assign') {
      add(box, el('div', 'tf-r1', (S.req.display_no ? '№' + S.req.display_no + ' · ' : '') + S.req.title));
      if (S.req.subscriber) add(box, el('div', 'tf-sub', 'Абонент: ' + S.req.subscriber));
      if (S.req.address) add(box, el('div', 'tf-sub', 'Адрес: ' + S.req.address));
      if (S.req.comment) add(box, el('div', 'tf-sub', 'Комментарий: ' + S.req.comment));
    } else {
      var title = el('input', 'tf-in', null, { type: 'text', 'data-tf-f': 'title', maxlength: TITLE_MAX, placeholder: 'Название заявки' });
      title.value = S.reqEdit.title;
      var sub = el('input', 'tf-in', null, { type: 'text', 'data-tf-f': 'subscriber', maxlength: TEXT_MAX });
      sub.value = S.reqEdit.subscriber;
      var adr = el('input', 'tf-in', null, { type: 'text', 'data-tf-f': 'address', maxlength: TEXT_MAX });
      adr.value = S.reqEdit.address;
      var com = el('textarea', 'tf-in', null, { 'data-tf-f': 'comment', maxlength: TEXT_MAX });
      com.value = S.reqEdit.comment;
      var g = el('div', 'tf-grid');
      add(g, fieldWrap('Название *', title), fieldWrap('Абонент', sub), fieldWrap('Адрес', adr));
      add(box, g, fieldWrap('Комментарий', com));
    }
    if (S.req) {
      var st = el('div', 'tf-status');
      add(st, el('span', null, 'Статус: '), el('span', 'tf-pill', STATUS[S.req.status] || S.req.status));
      if (S.req.created_by_name) add(st, el('span', 'tf-sub', 'создал: ' + S.req.created_by_name));
      if (S.stAsk) {
        add(st, el('span', null, 'Перевести заявку в «' + (STATUS[S.stAsk] || S.stAsk) + '»?'), btn('stOk', 'Да', 'tf-btn tf-sm tf-primary'), btn('stNo', 'Нет', 'tf-btn tf-sm'));
      } else {
        (TRANSITIONS[S.req.status] || []).forEach(function (to) {
          add(st, btn('stAsk', ST_ACT[to] || to, 'tf-btn tf-sm', { 'data-tf-st': to }));
        });
      }
      box.appendChild(st);
    }
  }

  // ----- назначения
  function renderBlocks() {
    var box = S.dom.body.querySelector('[data-part="blocks"]');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var closed = S.req && !isActiveReq();
    if (closed && S.blocks.length) add(box, el('div', 'tf-closed', 'Заявка закрыта — назначения только для просмотра. Верните заявку в «новая», чтобы менять их.'));
    S.blocks.forEach(function (b, i) { b.ro = !!closed; box.appendChild(renderBlock(b, i, true)); });
  }
  function blockIndex(b) { return S.blocks.indexOf(b); }
  function replaceBlockEl(b) {
    var i = blockIndex(b), old = b.el;
    var n = renderBlock(b, i, true);
    if (old && old.parentNode) old.parentNode.replaceChild(n, old);
  }
  function rerenderBlock(b) { replaceBlockEl(b); }
  function summaryOf(b, i) {
    var v = vehicleById(b.vehicle_id);
    var parts = ['Назначение ' + (i + 1)];
    if (v) parts.push(v.name);
    if (validYmd(b.date)) parts.push(fmtDm(b.date) + ' ' + b.hh + ':' + b.mm + ' · ' + fmtDur(b.duration_min));
    if (!b.id) parts.push('не сохранено');
    return parts.join(' · ');
  }
  function renderBlock(b, i) {
    var root = el('div', 'tf-asg' + (b.collapsed ? ' tf-collapsed' : '') + (b.ro ? ' tf-asg-ro' : ''), null, { 'data-idx': i, 'data-key': b.key });
    if (b.id) root.setAttribute('data-assign-id', b.id);
    b.el = root;
    var head = el('div', 'tf-asg-h');
    add(head, btn('toggle', summaryOf(b, i), 'tf-asg-t', { 'aria-expanded': b.collapsed ? 'false' : 'true' }));
    if (!b.ro) {
      add(head, btn('copy', 'Копировать назначение', 'tf-btn tf-sm'), btn('del', b.id ? 'Удалить назначение' : 'Убрать', 'tf-btn tf-sm tf-danger'));
      if (b.delAsk) {
        var q = el('div', 'tf-delq');
        add(q, el('span', null, 'Удалить назначение на сервере? Это действие нельзя отменить.'), btn('delOk', 'Подтвердить удаление', 'tf-btn tf-sm tf-danger'), btn('delCancel', 'Отмена', 'tf-btn tf-sm'));
        head.appendChild(q);
      }
    }
    root.appendChild(head);
    var body = el('div', 'tf-asg-b');
    if (b.ro) { renderBlockRO(body, b); root.appendChild(body); return root; }
    if (b.conflict) {
      var c = el('div', 'tf-conflict');
      add(c, el('span', null, 'Назначение уже изменено другим пользователем. Ваши правки не сохранены.'),
        btn('takeServer', 'Взять актуальное', 'tf-btn tf-sm'), btn('overwrite', 'Сохранить моё поверх', 'tf-btn tf-sm'));
      body.appendChild(c);
    }
    // ТС и водитель
    var g1 = el('div', 'tf-grid');
    var vs = el('select', null, null, { 'data-tf-f': 'vehicle', 'aria-label': 'ТС' });
    vs.appendChild(opt('', '— выберите ТС —'));
    var used = {};
    S.data.bases.forEach(function (base) {
      var og = el('optgroup', null, null, { label: base.name });
      S.data.vehicles.forEach(function (v) {
        if (v.base_id !== base.id) return;
        used[v.id] = true;
        og.appendChild(opt(v.id, v.name + ' · ' + v.plate + (v.status === 'repair' ? ' — ремонт' : '')));
      });
      if (og.children.length) vs.appendChild(og);
    });
    S.data.vehicles.forEach(function (v) {
      if (used[v.id]) return;
      vs.appendChild(opt(v.id, v.name + ' · ' + v.plate + (v.status === 'repair' ? ' — ремонт' : '')));
    });
    vs.value = b.vehicle_id;
    var veh = vehicleById(b.vehicle_id), baseTxt = veh ? (baseById(veh.base_id) ? baseById(veh.base_id).name : '') : '';
    var vf = fieldWrap('ТС (по базам; «ремонт» — с подтверждением)', vs);
    add(vf, el('div', 'tf-sub tf-base', veh ? 'База: ' + (baseTxt || '—') + (veh.status === 'repair' ? ' · в ремонте' : '') : ''));
    var ds = el('select', null, null, { 'data-tf-f': 'driver', 'aria-label': 'Водитель' });
    ds.appendChild(opt('', '— выберите водителя —'));
    var inList = false;
    S.data.drivers.forEach(function (d) { if (d.employee_id === b.driver_id) inList = true; ds.appendChild(opt(d.employee_id, d.name)); });
    if (b.driver_id && !inList) ds.appendChild(opt(b.driver_id, empName(b.driver_id, b.driver_name) + ' (не в списке водителей)'));
    ds.value = b.driver_id;
    var df = fieldWrap('Водитель (группа «Транспорт» + совместители)', ds);
    var def = el('span', 'tf-def', 'по умолчанию');
    def.hidden = !(veh && b.driver_id && veh.default_driver_id === b.driver_id);
    df.firstChild.appendChild(def);
    add(g1, vf, df);
    body.appendChild(g1);
    // бригада
    var crewBox = el('div', 'tf-f tf-crew');
    renderCrewInto(crewBox, b);
    body.appendChild(crewBox);
    // время
    var g2 = el('div', 'tf-grid');
    var dt = el('input', 'tf-in', null, { type: 'date', 'data-tf-f': 'date', 'aria-label': 'Дата начала' });
    dt.value = b.date;
    var hh = el('select', null, null, { 'data-tf-f': 'hh', 'aria-label': 'Часы' }), mm = el('select', null, null, { 'data-tf-f': 'mm', 'aria-label': 'Минуты' });
    for (var h = 0; h < 24; h++) hh.appendChild(opt(p2(h), p2(h)));
    ['00', '15', '30', '45'].forEach(function (m) { mm.appendChild(opt(m, m)); });
    hh.value = b.hh; mm.value = b.mm;
    var tw = el('div', 'tf-time'); add(tw, hh, el('span', null, ':'), mm);
    var tf = el('div', 'tf-f'); add(tf, el('span', 'tf-lab', 'Время начала (+05, шаг 15 мин)'), tw);
    var du = el('input', 'tf-in', null, { type: 'number', 'data-tf-f': 'duration', min: STEP, max: MAX_DUR, step: STEP, 'aria-label': 'Длительность, мин' });
    du.value = b.durText;
    if (b.durInvalid) du.setAttribute('aria-invalid', 'true');
    var dw = el('div', 'tf-dur'); add(dw, btn('durMinus', '−15', 'tf-btn tf-sm', { 'aria-label': 'Минус 15 минут' }), du, btn('durPlus', '+15', 'tf-btn tf-sm', { 'aria-label': 'Плюс 15 минут' }));
    var dfld = el('div', 'tf-f');
    add(dfld, el('span', 'tf-lab', 'Прогноз длительности, мин (шаг 15, вручную)'), dw, el('div', 'tf-dur-h', durHint(b)));
    add(g2, fieldWrap('Дата начала', dt), tf, dfld);
    body.appendChild(g2);
    // маршрут
    var route = el('div', 'tf-route');
    add(route, el('div', 'tf-lab', 'Маршрут: выезд → остановки → приезд (время и стоянки — шаг 15 мин; маршрут необязателен, но если он указан — нужны выезд и приезд)'));
    b.stops.forEach(function (st, j) { route.appendChild(renderStop(b, st, j)); });
    add(route, btn('stopAdd', '+ остановка', 'tf-btn tf-sm'));
    body.appendChild(route);
    body.appendChild(el('div', 'tf-sum'));
    body.appendChild(el('div', 'tf-note', b.note));
    body.appendChild(el('div', 'tf-err', b.err));
    body.appendChild(el('div', 'tf-warns', null, { 'data-part': 'warns' }));
    root.appendChild(body);
    renderWarnsInto(root, b);
    updateSum(b, root);
    return root;
  }
  function durHint(b) { return b.durInvalid ? 'Укажите длительность от 15 минут до 7 суток, кратно 15.' : '= ' + fmtDur(b.duration_min); }

  function renderCrewInto(box, b) {
    while (box.firstChild) box.removeChild(box.firstChild);
    add(box, el('span', 'tf-lab', 'Бригада (любые сотрудники; водитель исключён)'));
    var chips = el('div', 'tf-chips');
    b.crew.forEach(function (id) {
      var c = el('span', 'tf-chip', null, { 'data-emp-id': id });
      add(c, el('span', null, empName(id)), btn('crewDel', '✕', 'tf-x', { 'aria-label': 'Убрать из бригады' }));
      chips.appendChild(c);
    });
    box.appendChild(chips);
    var ad = el('div', 'tf-crew-add');
    var fl = el('input', 'tf-in', null, { type: 'text', 'data-tf-f': 'crewFilter', placeholder: 'Найти сотрудника…', 'aria-label': 'Найти сотрудника' });
    fl.value = b.crewFilter;
    var sel = el('select', null, null, { 'data-tf-f': 'crewAdd', 'aria-label': 'Добавить в бригаду' });
    fillCrewOptions(sel, b);
    add(ad, fl, sel);
    box.appendChild(ad);
  }
  function fillCrewOptions(sel, b) {
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    sel.appendChild(opt('', '+ добавить в бригаду'));
    var f = (b.crewFilter || '').trim().toLowerCase();
    S.data.employees.forEach(function (e) {
      if (e.id === b.driver_id || b.crew.indexOf(e.id) >= 0) return;
      if (f && e.name.toLowerCase().indexOf(f) < 0) return;
      sel.appendChild(opt(e.id, e.name));
    });
  }
  function stopLabel(b, j) {
    var st = b.stops[j];
    if (st.kind !== 'intermediate') return KIND_LABEL[st.kind] || st.kind;
    var n = 0;
    for (var i = 0; i <= j; i++) if (b.stops[i].kind === 'intermediate') n++;
    return 'Остановка ' + n;
  }
  function numField(label, f, val, extra) {
    var inp = el('input', 'tf-in', null, { type: 'number', 'data-tf-f': f, min: 0, step: extra && extra.step ? extra.step : STEP, 'aria-label': label });
    inp.value = val === null || val === undefined ? '' : String(val);
    var w = el('label', 'tf-nm');
    add(w, el('span', 'tf-lab', label), inp);
    return w;
  }
  function renderStop(b, st, j) {
    var row = el('div', 'tf-stop', null, { 'data-idx': j, 'data-kind': st.kind });
    add(row, el('div', 'tf-stop-k', stopLabel(b, j)));
    var pl = el('input', 'tf-in', null, { type: 'text', 'data-tf-f': 'place', maxlength: PLACE_MAX, placeholder: 'Населённый пункт / место', 'aria-label': stopLabel(b, j) });
    pl.value = st.place;
    var pw = el('label', 'tf-pl'); add(pw, el('span', 'tf-lab', 'Место'), pl);
    row.appendChild(pw);
    if (st.kind === 'intermediate') row.appendChild(numField('Стоянка, мин', 'stay', st.stay_min));
    if (st.kind !== 'departure') {
      row.appendChild(numField('Км', 'legKm', st.leg_km, { step: 'any' }));
      row.appendChild(numField('В пути (карта), мин', 'legMap', st.leg_min_map));
      row.appendChild(numField('В пути, мин', 'leg', st.leg_min));
    }
    if (mapAvailable()) add(row, btn('map', '📍 На карте', 'tf-btn tf-sm'));
    if (st.kind === 'intermediate') add(row, btn('stopDel', '✕', 'tf-x', { 'aria-label': 'Удалить остановку' }));
    return row;
  }
  function updateSum(b, root) {
    root = root || b.el;
    var s = root && root.querySelector('.tf-sum');
    if (!s) return;
    if (!routeUsed(b)) { s.textContent = ''; s.hidden = true; s.className = 'tf-sum'; return; }
    s.hidden = false;
    var sum = routeSum(b), diff = sum - b.duration_min;
    var t = 'Σ маршрута (стоянки + время в пути): ' + fmtDur(sum);
    if (diff !== 0 && !b.durInvalid) t += ' ≠ прогноз ' + fmtDur(b.duration_min) + ' (расхождение ' + fmtDur(Math.abs(diff)) + '). Прогноз не меняется автоматически — поправьте при необходимости.';
    s.textContent = t;
    s.className = 'tf-sum' + (diff !== 0 && !b.durInvalid ? ' tf-sum-warn' : '');
  }
  function renderWarnsInto(root, b) {
    var box = root.querySelector('[data-part="warns"]');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    if (!b.warns || !b.warns.list.length) return;
    b.warns.list.forEach(function (w) {
      var item = el('div', 'tf-warn', null, { 'data-code': w.code, role: 'alert' });
      add(item, el('span', null, '⚠ ' + (w.message || WARN_LABEL[w.code] || w.code)));
      box.appendChild(item);
    });
    var lab = el('label', 'tf-confirm');
    var cb = el('input', null, null, { type: 'checkbox', 'data-tf-f': 'confirm' });
    cb.checked = !!b.warns.checked;
    add(lab, cb, el('span', null, 'Подтверждаю предупреждения (будет записано в журнал: кто, когда, какие)'));
    box.appendChild(lab);
  }
  function setBlockText(b, sel, text) {
    var e = b.el && b.el.querySelector(sel);
    if (e) e.textContent = text || '';
  }

  // ----- только просмотр
  function roLine(label, text) {
    var d = el('div', 'tf-sub');
    add(d, el('b', null, label + ': '), document.createTextNode(text));
    return d;
  }
  function renderBlockRO(body, b) {
    var v = vehicleById(b.vehicle_id), base = v ? baseById(v.base_id) : null;
    body.appendChild(roLine('ТС', v ? v.name + ' · ' + v.plate + (base ? ' (база «' + base.name + '»)' : '') + (v.status === 'repair' ? ' — в ремонте' : '') : '—'));
    body.appendChild(roLine('Водитель', b.driver_id ? driverName(b.driver_id, b.driver_name) : '—'));
    body.appendChild(roLine('Бригада', b.crew.length ? b.crew.map(function (id) { return empName(id); }).join(', ') : '—'));
    body.appendChild(roLine('Начало', validYmd(b.date) ? b.date.slice(8, 10) + '.' + b.date.slice(5, 7) + '.' + b.date.slice(0, 4) + ' ' + b.hh + ':' + b.mm + ' · ' + fmtDur(b.duration_min) : '—'));
    if (routeUsed(b)) {
      var parts = b.stops.map(function (st, j) {
        var t = stopLabel(b, j) + ': ' + st.place;
        if (j > 0 && st.leg_min) t += ' (в пути ' + fmtDur(st.leg_min) + (isNum(st.leg_km) ? ', ' + st.leg_km + ' км' : '') + ')';
        if (st.kind === 'intermediate' && st.stay_min) t += ' (стоянка ' + fmtDur(st.stay_min) + ')';
        return t;
      });
      body.appendChild(roLine('Маршрут', parts.join(' → ')));
    }
  }
  function renderRO(body) {
    add(body, el('div', 'tf-ro', S.roWhy));
    if (S.req) {
      var box = el('div', 'tf-sec tf-req');
      add(box, el('div', 'tf-r1', (S.req.display_no ? '№' + S.req.display_no + ' · ' : '') + S.req.title));
      box.firstChild.style.fontWeight = '700';
      if (S.req.subscriber) add(box, roLine('Абонент', S.req.subscriber));
      if (S.req.address) add(box, roLine('Адрес', S.req.address));
      if (S.req.comment) add(box, roLine('Комментарий', S.req.comment));
      add(box, roLine('Статус', STATUS[S.req.status] || S.req.status));
      if (S.req.created_by_name) add(box, roLine('Создал', S.req.created_by_name));
      body.appendChild(box);
      if (!S.blocks.length) add(body, el('div', 'tf-sub', 'Назначений нет.'));
      S.blocks.forEach(function (b, i) {
        var root = el('div', 'tf-asg tf-asg-ro', null, { 'data-idx': i });
        var head = el('div', 'tf-asg-h');
        add(head, el('div', 'tf-asg-t', summaryOf(b, i)));
        root.appendChild(head);
        var bb = el('div', 'tf-asg-b');
        renderBlockRO(bb, b);
        root.appendChild(bb);
        body.appendChild(root);
      });
    }
  }

  // ----- подвал
  function renderFoot() {
    var f = S.dom.foot;
    while (f.firstChild) f.removeChild(f.firstChild);
    var cq = el('div', 'tf-closeq');
    add(cq, el('span', null, 'Есть несохранённые изменения. Закрыть без сохранения?'), btn('closeYes', 'Закрыть без сохранения', 'tf-btn tf-sm tf-danger'), btn('closeNo', 'Продолжить редактирование', 'tf-btn tf-sm'));
    cq.hidden = !S.closeq;
    f.appendChild(cq);
    if (S.fatal || S.loading || S.ro) {
      add(f, el('span', 'tf-sp'), btn('close', 'Закрыть', 'tf-btn'));
      return;
    }
    if (S.req ? isActiveReq() : true) add(f, btn('addVeh', '+ ТС', 'tf-btn'));
    add(f, el('span', 'tf-sp'), btn('cancel', 'Отмена', 'tf-btn'));
    var warn = S.blocks.some(function (b) { return b.warns && b.warns.list.length; });
    var label = S.busy ? 'Сохранение…' : (S.mode === 'new' && !S.req ? 'Создать' : (warn ? 'Сохранить с предупреждениями' : 'Сохранить'));
    var sv = btn('save', label, 'tf-btn tf-primary');
    if (S.busy) sv.disabled = true;
    f.appendChild(sv);
  }

  // ------------------------------------------------------------------------------------------ карта
  function mapAvailable() {
    var m = window.TransportMap;
    if (!m || typeof m.open !== 'function') return false;
    try { return typeof m.isAvailable !== 'function' || m.isAvailable() !== false; } catch (e) { return false; }
  }
  function openMap(b, st) {
    if (!mapAvailable()) return;
    var j = b.stops.indexOf(st), p = j > 0 ? b.stops[j - 1] : null;
    var prev = p && isNum(p.lat) && isNum(p.lon) ? { place: p.place, lat: p.lat, lon: p.lon } : null;
    var point = { place: st.place, lat: isNum(st.lat) ? st.lat : null, lon: isNum(st.lon) ? st.lon : null };
    closeMap();
    try {
      S.mapHandle = window.TransportMap.open({
        point: point, prev: prev, title: stopLabel(b, j),
        onApply: function (res) { applyMap(b, st, res); }
      }) || null;
    } catch (e) { S.mapHandle = null; showMsg('Не удалось открыть карту. Введите значения вручную.', 'error'); }
  }
  function closeMap() {
    var h = S && S.mapHandle;
    if (S) S.mapHandle = null;
    if (h && typeof h.close === 'function') { try { h.close(); } catch (e) { /* ignore */ } }
  }
  function applyMap(b, st, res) {
    if (!S || S.idle || blockIndex(b) < 0 || b.stops.indexOf(st) < 0 || !res) return;
    if (res.point && typeof res.point === 'object') {
      var pt = res.point;
      st.place = String(pt.place === undefined || pt.place === null ? st.place : pt.place).slice(0, PLACE_MAX);
      st.lat = isNum(pt.lat) ? pt.lat : null;
      st.lon = isNum(pt.lon) ? pt.lon : null;
    }
    if (res.leg && typeof res.leg === 'object') {
      var lg = res.leg;
      if (isNum(lg.leg_km)) st.leg_km = lg.leg_km < 0 ? 0 : lg.leg_km;
      if (isNum(lg.leg_min_map)) st.leg_min_map = ceil15(Math.max(0, lg.leg_min_map));
      if (isNum(lg.leg_min)) st.leg_min = ceil15(Math.max(0, lg.leg_min));
    }
    // D1 (T9b): перерисовка открепляет кнопку «📍 На карте», открывшую окно, — окну карты некуда вернуть фокус (он уходит на body:
    // Esc не закрывает форму, Tab выводит из модальной формы). Поэтому старую кнопку возвращаем в новую строку на то же место
    // (обработчики делегированы по data-tf-act, состояния у кнопки нет), а при «Применить к точке» ещё и ставим на неё фокус.
    var oldBtn = mapBtnOf(b, st);
    touch(b);
    rerenderBlock(b);
    var newBtn = mapBtnOf(b, st);
    if (oldBtn && newBtn && oldBtn !== newBtn) newBtn.parentNode.replaceChild(oldBtn, newBtn);
    // «Применить к точке» закрывает окно карты сразу после onApply, «Подставить в маршрут» — нет (фокус остаётся в окне)
    if (res.point && typeof res.point === 'object') focusAfterMap(b, st);
  }
  function mapBtnOf(b, st) {
    var row = b.el && b.el.querySelectorAll('.tf-stop')[b.stops.indexOf(st)];
    return row ? row.querySelector('[data-tf-act="map"]') : null;
  }
  function focusAfterMap(b, st) {
    var t = mapBtnOf(b, st) || (b.el && b.el.querySelector('input,select,textarea,button')) || (S.dom && S.dom.dlg);
    if (t && typeof t.focus === 'function') { try { t.focus(); } catch (e) { /* ignore */ } }
  }

  // ------------------------------------------------------------------------------------------ изменения
  function touch(b) {
    S.dirty = true;
    if (b) {
      b.dirty = true;
      if (b.warns) { b.warns = null; if (b.el) renderWarnsInto(b.el, b); }
      if (b.err) { b.err = ''; setBlockText(b, '.tf-err', ''); }
    }
    if (S.closeq) { S.closeq = false; renderFoot(); }
  }
  function touchReq() {
    S.dirty = true; S.reqDirty = true;
  }
  function blockOf(t) {
    var e = t.closest ? t.closest('.tf-asg') : null;
    if (!e) return null;
    var i = parseInt(e.getAttribute('data-idx'), 10);
    return S.blocks[i] || null;
  }
  function stopOf(t, b) {
    var e = t.closest ? t.closest('.tf-stop') : null;
    if (!e || !b) return null;
    return b.stops[parseInt(e.getAttribute('data-idx'), 10)] || null;
  }
  function setDuration(b, raw, fromBtn) {
    var n = parseFloat(raw), input = b.el.querySelector('[data-tf-f="duration"]');
    var note = '';
    if (!isFinite(n) || n <= 0) {
      b.durInvalid = true; b.durText = String(raw);
    } else {
      var r = ceil15(n);
      if (r > MAX_DUR) { b.durInvalid = true; b.durText = String(r); }
      else {
        b.durInvalid = false; b.duration_min = r; b.durText = String(r);
        if (r !== n && !fromBtn) note = 'Длительность округлена вверх до шага 15 мин: ' + (Math.round(n * 100) / 100) + ' → ' + r + '.';
      }
    }
    if (input) {
      input.value = b.durText;
      if (b.durInvalid) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    }
    b.note = note; setBlockText(b, '.tf-note', note);
    setBlockText(b, '.tf-dur-h', durHint(b));
    updateSum(b);
  }
  function removeFromCrew(b, id) {
    var i = b.crew.indexOf(id);
    if (i < 0) return false;
    b.crew.splice(i, 1);
    return true;
  }
  function onVehicleChange(b, val) {
    b.vehicle_id = val;
    var v = vehicleById(val), note = '';
    if (!b.driver_id || b.driverAuto) {
      var d = v && v.default_driver_id ? v.default_driver_id : '';
      b.driver_id = d; b.driverAuto = !!d;
      if (d && removeFromCrew(b, d)) note = 'Водитель «' + driverName(d) + '» убран из бригады — он назначен водителем.';
    }
    b.note = note;
    touch(b); rerenderBlock(b);
  }
  function onDriverChange(b, val) {
    b.driver_id = val; b.driverAuto = false; b.driver_name = '';
    var note = '';
    if (val && removeFromCrew(b, val)) note = 'Сотрудник «' + empName(val) + '» убран из бригады — он назначен водителем.';
    b.note = note;
    touch(b); rerenderBlock(b);
  }
  function onCrewAdd(b, val) {
    if (!val || val === b.driver_id || b.crew.indexOf(val) >= 0) { rerenderBlockKeep(b); return; }
    b.crew.push(val); b.note = '';
    touch(b);
    var box = b.el.querySelector('.tf-crew');
    if (box) renderCrewInto(box, b);
    setBlockText(b, '.tf-note', '');
  }
  function rerenderBlockKeep(b) {
    var box = b.el && b.el.querySelector('.tf-crew');
    if (box) renderCrewInto(box, b);
  }
  function onStopNum(b, st, f, raw, input) {
    var note = '', n = parseFloat(raw);
    if (f === 'legKm') {
      st.leg_km = isFinite(n) ? Math.max(0, n) : null;
      input.value = st.leg_km === null ? '' : String(st.leg_km);
    } else {
      var key = f === 'stay' ? 'stay_min' : (f === 'leg' ? 'leg_min' : 'leg_min_map');
      if (f === 'legMap' && (raw === '' || !isFinite(n))) { st[key] = null; input.value = ''; }
      else {
        var v = isFinite(n) ? Math.max(0, n) : 0, r = ceil15(v);
        if (r !== n && isFinite(n) && n > 0) note = 'Округлено вверх до шага 15 мин: ' + n + ' → ' + r + '.';
        st[key] = r; input.value = String(r);
      }
    }
    b.note = note; setBlockText(b, '.tf-note', note);
    updateSum(b);
  }

  // ------------------------------------------------------------------------------------------ события
  function onInput(ev) {
    if (!S || S.busy) return;
    var t = ev.target, f = t && t.getAttribute ? t.getAttribute('data-tf-f') : null;
    if (!f) return;
    if (f === 'title' || f === 'subscriber' || f === 'address' || f === 'comment') {
      S.reqEdit[f] = t.value; touchReq();
      return;
    }
    var b = blockOf(t);
    if (!b) return;
    if (f === 'place') {
      var st = stopOf(t, b);
      if (st) { st.place = t.value; st.lat = null; st.lon = null; touch(b); updateSum(b); }
    } else if (f === 'crewFilter') {
      b.crewFilter = t.value;
      var sel = b.el.querySelector('[data-tf-f="crewAdd"]');
      if (sel) fillCrewOptions(sel, b);
    }
  }
  function onChange(ev) {
    if (!S || S.busy) return;
    var t = ev.target, f = t && t.getAttribute ? t.getAttribute('data-tf-f') : null;
    if (!f) return;
    if (f === 'title' || f === 'subscriber' || f === 'address' || f === 'comment') { S.reqEdit[f] = t.value; touchReq(); return; }
    var b = blockOf(t);
    if (!b) return;
    if (f === 'confirm') {
      if (b.warns) { b.warns.checked = !!t.checked; if (b.warns.checked) b.confirmFp = b.warns.fp; }
      return;
    }
    if (f === 'vehicle') return onVehicleChange(b, t.value);
    if (f === 'driver') return onDriverChange(b, t.value);
    if (f === 'crewAdd') return onCrewAdd(b, t.value);
    if (f === 'date') { b.date = t.value; touch(b); var tt = b.el.querySelector('.tf-asg-t'); if (tt) tt.textContent = summaryOf(b, blockIndex(b)); return; }
    if (f === 'hh') { b.hh = t.value; touch(b); return; }
    if (f === 'mm') { b.mm = t.value; touch(b); return; }
    if (f === 'duration') { touch(b); setDuration(b, t.value, false); return; }
    var st = stopOf(t, b);
    if (st && (f === 'stay' || f === 'leg' || f === 'legMap' || f === 'legKm')) { touch(b); onStopNum(b, st, f, t.value, t); return; }
    if (st && f === 'place') { st.place = t.value; touch(b); updateSum(b); }
  }
  function onClick(ev) {
    if (!S) return;
    ev.stopPropagation();                                   // глобальный «клик вне панели» (index.html) не должен закрывать панель
    var t = ev.target && ev.target.closest ? ev.target.closest('[data-tf-act]') : null;
    if (ev.target === S.dom.ov) { requestClose(false); return; }
    if (!t || !S || t.disabled) return;
    var act = t.getAttribute('data-tf-act');
    if (act === 'close' || act === 'cancel') return requestClose(false);
    if (act === 'closeYes') return doClose();
    if (act === 'closeNo') { S.closeq = false; renderFoot(); return; }
    if (S.busy) return;
    if (act === 'save') return save();
    if (act === 'addVeh') return addVehicle();
    if (act === 'stAsk') { S.stAsk = t.getAttribute('data-tf-st'); renderReq(); return; }
    if (act === 'stNo') { S.stAsk = ''; renderReq(); return; }
    if (act === 'stOk') return changeStatus();
    if (act === 'takeServer' || act === 'overwrite') {
      if (t.getAttribute('data-scope') === 'req') return act === 'takeServer' ? takeServerReq() : overwriteReq();
    }
    var b = blockOf(t);
    if (!b) return;
    var st = stopOf(t, b);
    switch (act) {
      case 'toggle': b.collapsed = !b.collapsed; b.el.classList.toggle('tf-collapsed', b.collapsed); t.setAttribute('aria-expanded', b.collapsed ? 'false' : 'true'); break;
      case 'copy': return copyBlock(b);
      case 'del': return askDelete(b);
      case 'delCancel': b.delAsk = false; rerenderBlock(b); break;
      case 'delOk': return doDelete(b);
      case 'crewDel': {
        var chip = t.closest('.tf-chip'), id = chip && chip.getAttribute('data-emp-id');
        if (id && removeFromCrew(b, id)) { b.note = ''; touch(b); rerenderBlockKeep(b); setBlockText(b, '.tf-note', ''); }
        break;
      }
      case 'durPlus': case 'durMinus': {
        var base = b.durInvalid ? b.duration_min : b.duration_min;
        touch(b);
        setDuration(b, Math.min(MAX_DUR, Math.max(STEP, base + (act === 'durPlus' ? STEP : -STEP))), true);
        break;
      }
      case 'stopAdd': {
        var ns = mkStop('intermediate'), at = b.stops.length;
        for (var i = b.stops.length - 1; i >= 0; i--) if (b.stops[i].kind === 'arrival') { at = i; break; }
        b.stops.splice(at, 0, ns); touch(b); rerenderBlock(b);
        break;
      }
      case 'stopDel':
        if (st) { b.stops.splice(b.stops.indexOf(st), 1); touch(b); rerenderBlock(b); }
        break;
      case 'map': if (st) openMap(b, st); break;
      case 'takeServer': return takeServerBlock(b);
      case 'overwrite': return overwriteBlock(b);
      default: break;
    }
  }
  function onKeyDown(ev) {
    if (!S) return;
    if (ev.key === 'Escape') { ev.stopPropagation(); ev.preventDefault(); requestClose(false); return; }
    if (ev.key === 'Tab') {                               // ловушка фокуса внутри окна
      var list = [].slice.call(S.dom.dlg.querySelectorAll('button,[href],input,select,textarea,[tabindex]:not([tabindex="-1"])')).filter(function (e) { return !e.disabled && e.offsetParent !== null; });
      if (!list.length) return;
      var first = list[0], last = list[list.length - 1], cur = document.activeElement;
      if (ev.shiftKey && (cur === first || !S.dom.dlg.contains(cur))) { ev.preventDefault(); last.focus(); }
      else if (!ev.shiftKey && (cur === last || !S.dom.dlg.contains(cur))) { ev.preventDefault(); first.focus(); }
    }
  }

  // ------------------------------------------------------------------------------------------ действия
  function addVehicle() {
    var b = newBlock(lastProto());
    S.blocks.push(b); S.dirty = true;
    renderBlocks();
    var last = S.blocks[S.blocks.length - 1];
    if (last && last.el && last.el.scrollIntoView) { try { last.el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ } }
  }
  function copyBlock(b) {
    var c = newBlock(null);
    ['vehicle_id', 'driver_id', 'driver_name', 'date', 'hh', 'mm', 'duration_min', 'durText'].forEach(function (k) { c[k] = b[k]; });
    c.crew = b.crew.slice(); c.stops = clone(b.stops); c.driverAuto = b.driverAuto; c.durInvalid = b.durInvalid;
    S.blocks.splice(blockIndex(b) + 1, 0, c); S.dirty = true;
    renderBlocks();
  }
  function askDelete(b) {
    if (!b.id) { S.blocks.splice(blockIndex(b), 1); renderBlocks(); renderFoot(); return; }
    b.delAsk = true; rerenderBlock(b);
  }
  function doDelete(b) {
    if (!b.id || S.busy) return;
    S.busy = true; renderFoot();
    return api('DELETE', API_ASG + '?id=' + enc(b.id)).then(function (r) {
      S.busy = false;
      if (r.ok && r.data && r.data.success) {
        S.changed = true;
        S.blocks.splice(blockIndex(b), 1);
        applyReqBrief(r.data.request);
        showMsg('Назначение удалено.', 'ok');
        renderAll();
      } else {
        b.delAsk = false; b.err = errText(r); rerenderBlock(b); showMsg(errText(r), 'error'); renderFoot();
      }
    });
  }
  function applyReqBrief(br) {
    if (!br || !S.req) return;
    if (br.status) S.req.status = br.status;
    if (br.version !== undefined && br.version !== null) S.req.version = br.version;
  }
  function changeStatus() {
    var to = S.stAsk;
    if (!to || !S.req || S.busy) return;
    S.busy = true; S.stAsk = ''; renderFoot();
    return api('PUT', API_REQ + '?id=' + enc(S.req.id) + '&action=status', { status: to, version: S.req.version }).then(function (r) {
      S.busy = false;
      if (r.ok && r.data && r.data.success) {
        S.changed = true;
        if (r.data.request) { S.req.status = r.data.request.status; S.req.version = r.data.request.version; }
        else S.req.status = to;
        showMsg('Статус заявки: ' + (STATUS[S.req.status] || S.req.status) + '.', 'ok');
        renderAll();
      } else if (r.status === 409 && errCode(r) === 'VERSION_CONFLICT') {
        S.reqConflict = { version: r.data.current_version, request: r.data.request };
        showMsg(ERR_TEXT.VERSION_CONFLICT + ' Статус не изменён.', 'error'); renderAll();
      } else { showMsg(errText(r), 'error'); renderAll(); }
    });
  }
  function takeServerReq() {
    var c = S.reqConflict;
    if (c && c.request) {
      S.req.title = c.request.title; S.req.subscriber = c.request.subscriber; S.req.address = c.request.address; S.req.comment = c.request.comment;
      S.req.status = c.request.status; S.req.version = c.request.version;
      S.reqEdit = { title: c.request.title || '', subscriber: c.request.subscriber || '', address: c.request.address || '', comment: c.request.comment || '' };
    } else if (c) S.req.version = c.version;
    S.reqDirty = false; S.reqConflict = null;
    showMsg('Данные заявки обновлены с сервера.', 'info');
    renderAll();
  }
  function overwriteReq() {
    var c = S.reqConflict;
    if (c && c.version !== undefined && c.version !== null) S.req.version = c.version;
    S.reqConflict = null; renderReq();
    save();
  }
  function takeServerBlock(b) {
    var c = b.conflict, a = c && c.assignment;
    if (!a) { b.conflict = null; b.err = 'Назначение не найдено — возможно, оно удалено другим пользователем.'; rerenderBlock(b); return; }
    var nb = blockFromAssignment(a);
    nb.collapsed = b.collapsed;
    var i = blockIndex(b);
    S.blocks[i] = nb;
    showMsg('Назначение обновлено с сервера.', 'info');
    rerenderBlockAt(b, nb, i);
  }
  function rerenderBlockAt(oldB, nb, i) {
    var n = renderBlock(nb, i);
    if (oldB.el && oldB.el.parentNode) oldB.el.parentNode.replaceChild(n, oldB.el);
  }
  function overwriteBlock(b) {
    var c = b.conflict;
    if (c && c.version !== undefined && c.version !== null) b.version = c.version;
    b.conflict = null; rerenderBlock(b);
    save();
  }

  // ----- проверка формы
  function validateBlock(b, i) {
    var n = 'Назначение ' + (i + 1) + ': ';
    if (!b.vehicle_id) return n + 'выберите ТС.';
    if (!vehicleById(b.vehicle_id)) return n + 'ТС не найдено — закройте форму и откройте заново.';
    if (!b.driver_id) return n + 'выберите водителя.';
    if (!validYmd(b.date)) return n + 'укажите дату начала.';
    if (b.durInvalid || !(b.duration_min >= STEP && b.duration_min <= MAX_DUR)) return n + 'длительность — от 15 минут до 7 суток, кратно 15 минутам.';
    if (routeUsed(b)) {
      for (var j = 0; j < b.stops.length; j++) {
        var st = b.stops[j];
        if (st.place.trim() === '') return n + 'маршрут — укажите место для точки «' + stopLabel(b, j) + '» (или очистите маршрут целиком, или удалите пустую остановку).';
        if (st.place.trim().length > PLACE_MAX) return n + 'место «' + stopLabel(b, j) + '» длиннее 200 символов.';
      }
    }
    return '';
  }
  function validateAll() {
    if (S.mode === 'new' && !S.req || S.reqDirty) {
      var t = (S.reqEdit.title || '').trim();
      if (!t) return 'Введите название заявки.';
      if (t.length > TITLE_MAX) return 'Название заявки — не длиннее 300 символов.';
      var long = ['subscriber', 'address', 'comment'].filter(function (f) { return (S.reqEdit[f] || '').length > TEXT_MAX; })[0];
      if (long) return 'Поле слишком длинное (до 2000 символов).';
    }
    for (var i = 0; i < S.blocks.length; i++) {
      var b = S.blocks[i];
      if (b.ro || !needsSave(b)) continue;
      var e = validateBlock(b, i);
      if (e) { b.err = e; rerenderBlockErr(b); b.collapsed = false; return e; }
      b.err = ''; setBlockText(b, '.tf-err', '');
    }
    return '';
  }
  function rerenderBlockErr(b) { if (b.el) { b.el.classList.remove('tf-collapsed'); setBlockText(b, '.tf-err', b.err); } }
  function needsSave(b) {
    if (b.ro) return false;
    if (S.mode === 'new' && isEmptyBlock(b)) return false;
    return !!b.dirty;
  }

  // ----- сохранение
  function blockBody(b) {
    var stops = [];
    if (routeUsed(b)) {
      stops = b.stops.map(function (s, i) {
        return {
          ord: i + 1, kind: s.kind, place: s.place.trim(), lat: isNum(s.lat) ? s.lat : null, lon: isNum(s.lon) ? s.lon : null,
          stay_min: +s.stay_min || 0, leg_km: isNum(s.leg_km) ? s.leg_km : null, leg_min_map: isNum(s.leg_min_map) ? s.leg_min_map : null, leg_min: +s.leg_min || 0
        };
      });
    }
    return { request_id: S.req.id, vehicle_id: b.vehicle_id, driver_id: b.driver_id, crew: b.crew.slice(), start_at: startAt(b), duration_min: b.duration_min, stops: stops };
  }
  function fingerprint(list) {
    return list.map(function (w) { return w.code + '|' + (w.message || ''); }).sort().join('\n');
  }
  function save() {
    if (!S || S.busy || !S.ready || S.ro) return;
    showMsg(null);
    var needAny = (S.mode === 'new' && !S.req) || S.reqDirty || S.blocks.some(needsSave);
    if (!needAny) { showMsg('Нет изменений для сохранения.', 'info'); return; }
    var err = validateAll();
    if (err) { showMsg(err, 'error'); return; }
    S.busy = true; renderFoot();
    run().then(function (res) {
      if (!S) return;
      S.busy = false;
      if (res === 'ok') finishSuccess();
      else renderFoot();
    }, function () {
      if (!S) return;
      S.busy = false; showMsg('Непредвиденная ошибка при сохранении.', 'error'); renderFoot();
    });
  }
  function run() {
    return saveRequest().then(function (res) {
      if (res !== 'ok') return res;
      var chain = Promise.resolve('ok');
      S.blocks.forEach(function (b) {
        chain = chain.then(function (r) { return r !== 'ok' ? r : (needsSave(b) ? saveBlock(b) : 'ok'); });
      });
      return chain;
    });
  }
  function reqBody() {
    return { title: S.reqEdit.title.trim(), subscriber: S.reqEdit.subscriber.trim(), address: S.reqEdit.address.trim(), comment: S.reqEdit.comment.trim() };
  }
  function saveRequest() {
    if (S.mode === 'new' && !S.req) {
      return api('POST', API_REQ, reqBody()).then(function (r) {
        if (r.ok && r.data && r.data.success && r.data.request) {
          S.req = r.data.request; S.changed = true; S.reqDirty = false;
          S.dom.h.textContent = headerText();
          return 'ok';
        }
        showMsg(errText(r), 'error'); return 'stop';
      });
    }
    if (!S.reqDirty) return Promise.resolve('ok');
    var body = reqBody(); body.version = S.req.version;
    return api('PUT', API_REQ + '?id=' + enc(S.req.id), body).then(function (r) {
      if (r.ok && r.data && r.data.success && r.data.request) {
        S.req.version = r.data.request.version; S.req.title = r.data.request.title; S.reqDirty = false; S.changed = true;
        return 'ok';
      }
      if (r.status === 409 && errCode(r) === 'VERSION_CONFLICT') {
        S.reqConflict = { version: r.data.current_version, request: r.data.request };
        showMsg(ERR_TEXT.VERSION_CONFLICT + ' Заявка не сохранена.', 'error'); renderReq(); return 'stop';
      }
      showMsg(errText(r), 'error'); return 'stop';
    });
  }
  function asgError(b, r) {
    if (r.status === 409 && errCode(r) === 'VERSION_CONFLICT') {
      b.conflict = { version: r.data.current_version, assignment: r.data.assignment || null };
      b.collapsed = false;
      showMsg('Назначение ' + (blockIndex(b) + 1) + ' изменено другим пользователем — выберите, как поступить.', 'error');
      rerenderBlock(b);
      return 'stop';
    }
    var text = errText(r);
    if (r.status === 404 && b.id) text = 'Назначение не найдено — возможно, оно удалено другим пользователем. Закройте форму и обновите доску.';
    b.err = 'Назначение ' + (blockIndex(b) + 1) + ': ' + text;
    b.collapsed = false;
    showMsg(text, 'error');
    rerenderBlock(b);
    return 'stop';
  }
  function saveBlock(b) {
    var method = b.id ? 'PUT' : 'POST', url = b.id ? API_ASG + '?id=' + enc(b.id) : API_ASG;
    var body = blockBody(b);
    if (b.id) body.version = b.version;
    var dry = clone(body); dry.dry_run = true;
    return api(method, url, dry).then(function (r) {
      if (!(r.ok && r.data && r.data.success)) return asgError(b, r);
      var W = r.data.warnings || [];
      if (W.length) {
        var fp = fingerprint(W);
        if (!(b.warns && b.warns.checked && b.warns.fp === fp)) {
          var again = !!(b.warns && !b.warns.checked && b.warns.fp === fp);
          b.warns = { list: W, fp: fp, checked: false };
          b.collapsed = false;
          rerenderBlock(b);
          showMsg(again ? 'Подтвердите предупреждения галочкой, чтобы сохранить назначение.' : 'Есть предупреждения — они не блокируют запись. Проверьте список и подтвердите галочкой, затем нажмите «Сохранить» ещё раз.', 'warn');
          return 'stop';
        }
        body.confirm_token = r.data.confirm_token;
      }
      return api(method, url, body).then(function (r2) {
        if (r2.ok && r2.data && r2.data.success) {
          var a = r2.data.assignment;
          if (a) { b.id = a.id; b.version = a.version; }
          b.dirty = false; b.warns = null; b.conflict = null; b.err = ''; b.note = ''; b.confirmFp = '';
          S.changed = true;
          applyReqBrief(r2.data.request);
          rerenderBlock(b);
          return 'ok';
        }
        if (r2.status === 409 && errCode(r2) === 'confirmation_required') {
          var W2 = r2.data.warnings || [];
          b.warns = { list: W2, fp: fingerprint(W2), checked: false };
          b.collapsed = false; rerenderBlock(b);
          showMsg('Условия изменились, пока вы подтверждали: проверьте обновлённый список предупреждений и подтвердите ещё раз.', 'warn');
          return 'stop';
        }
        return asgError(b, r2);
      });
    });
  }
  function finishSuccess() {
    toast('Сохранено', 'success');
    doClose();
  }

  // ------------------------------------------------------------------------------------------ закрытие
  function requestClose(force) {
    if (!S) return;
    if (!force && S.dirty && !S.ro && !S.fatal && !S.loading) { S.closeq = true; renderFoot(); return; }
    doClose();
  }
  function doClose() {
    if (!S) return;
    var cur = S;
    closeMap();
    if (cur.dom.ov && cur.dom.ov.parentNode) cur.dom.ov.parentNode.removeChild(cur.dom.ov);
    S = null;
    var prev = cur.prevFocus;
    if (prev && prev.focus && document.contains(prev)) { try { prev.focus(); } catch (e) { /* ignore */ } }
    if (cur.changed && window.Transport && typeof window.Transport.reload === 'function') {
      try { window.Transport.reload(); } catch (e) { /* ignore */ }
    }
  }

  // ------------------------------------------------------------------------------------------ вход
  function openForm(ctx) {
    ctx = ctx || {};
    if (S) { try { S.dom.dlg.focus(); } catch (e) { /* ignore */ } return Promise.resolve(ctx); }
    if (['new', 'assign', 'edit'].indexOf(ctx.mode) < 0 || ((ctx.mode === 'assign' || ctx.mode === 'edit') && !ctx.requestId)) {
      toast('Не удалось открыть форму: неверные параметры.', 'error');
      return Promise.resolve(ctx);
    }
    injectStyles();
    S = newState(ctx);
    var mine = S;
    S.prevFocus = document.activeElement;
    S.defDate = validYmd(ctx.date) ? ctx.date : (ctx.mode === 'new' ? null : boardDate());
    document.body.appendChild(buildOverlay());
    renderAll();
    var first = S.dom.dlg.querySelector('button');
    if (first) { try { first.focus(); } catch (e) { /* ignore */ } }
    return loadData().then(function () {
      if (S !== mine) return ctx;                       // форму закрыли, пока шла загрузка
      S.loading = false;
      if (!S.fatal) compose();
      S.ready = true;
      S.dom.dlg.setAttribute('data-ready', '1');
      renderAll();
      var f = S.dom.dlg.querySelector('[data-tf-f="title"]') || S.dom.dlg.querySelector('[data-tf-f="vehicle"]') || S.dom.dlg.querySelector('[data-tf-act="close"]');
      if (f) { try { f.focus(); } catch (e) { /* ignore */ } }
      return ctx;
    });
  }

  window.Transport.openForm = openForm;
  window.Transport.__tf = {
    get S() { return S || IDLE; },
    close: function (force) { requestClose(!!force); },
    renderAll: renderAll,
    routeSum: routeSum
  };
})();
