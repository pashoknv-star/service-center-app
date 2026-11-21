# V10 — UI-контракт фазы C (addendum к `CONTRACT.md`, закреплён координатором)

Общая точка T9 (форма), T10 (окно карты), T11 (реестр/справочник), T12 (UI-сьют). Менять контракт может только координатор; расхождение, мешающее работе, — `kanban block` с цитатой. Всё пишется на ванильном JS без сборки, вывод данных — только через `textContent`/`createElement` (никаких `innerHTML` с данными), время — `YYYY-MM-DDTHH:MM` (+05), шаг 15 минут.

## 1. Точки расширения доски (реализованы в T8, `js/transport.js`, см. `T8_REPORT.md`)

- `window.Transport.openForm(ctx)` — T9 **подменяет присвоением** `window.Transport.openForm = fn` из своего файла (файл `js/transport.js` T9 не правит). Контексты: `{mode:'new', date, view}`, `{mode:'assign', requestId}`, `{mode:'edit', requestId, assignmentId?}`. После сохранения форма вызывает `Transport.reload()`.
- `Transport.open({view, date})`, `Transport.isActive()`, `Transport.deactivate()`, `Transport.reload()`.
- T11 расширяет вкладку «Транспорт» разделами «Реестр» и «Справочник» (и для admin — «Журнал»); минимальные правки в `js/transport.js` для этого — **только у T11** (T9/T10 в `js/transport.js` не пишут).

## 2. Окно карты (T10 реализует, T9 вызывает) — `js/transport_map.js`, `window.TransportMap`

```
TransportMap.isAvailable(): boolean          // Leaflet загружен и модуль готов
TransportMap.open({
  point: { place: string, lat: number|null, lon: number|null },   // редактируемая точка
  prev:  { place: string, lat: number, lon: number } | null,      // предыдущая точка маршрута (для расчёта перегона) или null
  title?: string,                                                  // подпись окна («Остановка 2»)
  onApply: (result) => void                                        // вызывается при «Применить к точке» и/или «Подставить в маршрут»
}): { close(): void }
result = {
  point: { place: string, lat: number, lon: number } | null,       // заполнено при «Применить к точке»
  leg:   { leg_km: number, leg_min_map: number, leg_min: number } | null   // заполнено при «Подставить в маршрут»; leg_min = leg_min_map = округление вверх до 15 мин
}
```
- «Применить к точке» и «Подставить в маршрут» — независимые кнопки; закрытие без применения (Esc, ×, клик по подложке) `onApply` **не** вызывает.
- `leg` считается только если есть `prev` и координаты обеих точек; прогноз длительности назначения **никогда** не меняется автоматически (за это отвечает форма: она подставляет только перегон `leg_min`/`leg_km`/`leg_min_map` выбранного участка).
- Округление времени — `js/transport_geo_round.js` (T7; положительное < 15 мин → 15).
- Сервер — только `POST api/transport_geo.php?action=search|reverse|route` (`T7_REPORT.md`); поиск — только по Enter/кнопке; `degraded:true`/`rate_limited`/ошибка → сообщение «Нет связи с картой — введите значения вручную», кнопка «Подставить» скрыта, окно остаётся рабочим.
- Если `TransportMap` недоступен (Leaflet не загрузился, нет `TransportMap`), форма скрывает кнопку «📍 На карте» и остаётся полностью работоспособной.

## 3. Форма (T9) — `js/transport_form.js`

Поля: заявка (название, абонент, адрес, комментарий — для `mode:'new'`/`'edit'` заявки), ТС (список по базам; в подписи — база и статус `repair`), водитель (**подставляется из `default_driver_id` ТС и заменяется вручную**; список — `drivers` из `GET api/transport_vehicles.php`; выбранный водитель исключается из бригады и наоборот), бригада (чипы, любые сотрудники из `GET api/employees.php`/источника, который использует остальной UI — найти `rg` и указать в отчёте), начало (`start_at`, шаг 15), длительность (`duration_min`, шаг 15, ≤ 10080, ручной ввод; **автоматически не пересчитывается**), маршрут (выезд → остановки → приезд; у каждой строки: место, `stay_min`, `leg_km`, `leg_min_map`, `leg_min` — шаг 15; кнопка «📍 На карте» у каждой точки; «+ остановка»; сумма маршрута и подсказка при расхождении с длительностью). «+ ТС» — несколько назначений одной заявки; «Копировать назначение». Сохранение: `POST/PUT api/transport_assignments.php` с `dry_run:true` → показать `warnings` → пользователь подтверждает → повтор с `confirm_token`; `409 VERSION_CONFLICT`, `422`-коды из `CONTRACT.md` — понятные сообщения по-русски. Предупреждения **не блокируют**. Viewer форму не открывает (кнопок нет, `openForm` для viewer — только просмотр или сообщение).

## 4. Реестр и справочник (T11)

- Реестр — `GET api/transport_requests.php?from=&to=&status=` (список, поиск по названию/абоненту/адресу/№ на клиенте); показывает **все** статусы, включая `done` и `cancelled`; мульти-ТС — связанные строки одной заявки; клик → `Transport.openForm({mode:'edit', requestId})` (если `can_edit`) или карточка просмотра.
- Справочник — `GET api/transport_vehicles.php`; видят все роли; правит только admin (создание/правка баз и ТС, пул совместителей, перенос ТС — отдельным действием `move` (admin и viewer), правка `base_id` через PUT запрещена контрактом).
- Журнал (admin) — `GET api/transport_journal.php` с фильтрами и ссылкой на CSV (`format=csv`).
- Мобильная «повестка» ≤ 768 px; 375 px без горизонтального скролла страницы.

## 5. Общие требования к тестам фазы C

Каждая задача пишет красный прогон до реализации (`reports/V10/<Tn>_RED_run_before_impl.txt`), свой сьют в `scripts/verify_all.sh` (только свои строки), реальный headless Chromium по CDP + `php -S` на копии БД (образец — `scripts/test_transport_board_ui.js`); без Chromium — падать, а не пропускать; `data/app.db` не меняется; данные синтетические; в тестах **никаких обращений к реальным внешним сервисам** (карта — против поддельного сервиса `scripts/spike/v10_t4_fake_upstream.php` через конфиг прокси или заглушки).
