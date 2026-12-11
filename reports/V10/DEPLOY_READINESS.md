# V10 «Транспорт» — отчёт готовности к деплою

**Деплой не выполнялся; команда владельца «Деплой» не получена.**

Задачи Kanban: `t_bfc52808`, уточнение `t_4eef1cfe`.

---

## 1. Что входит в выкладку

### Файлы

| Категория | Файлы |
|---|---|
| PHP API (8 файлов) | `api/transport_lib.php`, `api/transport_vehicles.php`, `api/transport_requests.php`, `api/transport_assignments.php`, `api/transport_warnings.php`, `api/transport_board.php`, `api/transport_journal.php`, `api/transport_geo.php` |
| JS фронтенд (6 файлов) | `js/transport.js`, `js/transport_form.js`, `js/transport_map.js`, `js/transport_geo_round.js`, `js/transport_registry.js`, `js/transport_directory.js` |
| Leaflet 1.9.4 | `js/vendor/leaflet/leaflet.js`, `leaflet.css`, `LICENSE`, `images/*.png` (5 шт.) |
| E12 (новые) | `api/cron_expr.php`, `api/tasks_reminders.php` |
| Существующие файлы (обновлены) | `api/db.php` (миграция v14→v15→v16), `api/schema.sql`, `api/tasks.php`, `js/tasks.js`, `index.html` (вкладка, подключение скриптов) |

### Схема v15 (модуль «Транспорт»)

9 таблиц, 11 индексов, 3 триггера — создаются при явном вызове `Database::migrate()`
из веб-эндпоинта (например, `api/holidays.php:32`; ранний выход до вызова схему не меняет).
Подробности — `DEPLOY_HOSTLAND.md` §13.1, DDL — `reports/V10/T1_REPORT.md` §4.

### Схема v16 (напоминания по задачам)

Таблица `task_reminders` + 2 индекса. Часть коммита E12R-1, слита в main.

### Конфиг (не в пакете)

`data/transport_geo.config.php` — создаёт вручную **владелец** на сервере (§13.3 `DEPLOY_HOSTLAND.md`).
В git и пакет не входит (`.gitignore`). Образец: `reports/V10/T7_transport_geo.config.example.php`.

---

## 2. Чек-лист «до деплоя»

### Владелец

- [ ] Прогнать `scripts/spike/v10_t4_egress_check.php` на Hostland и сообщить результат
      (работает ли исходящий HTTPS из web-PHP; `DEPLOY_HOSTLAND.md` §13.4)
- [ ] Создать `data/transport_geo.config.php` на сервере с настоящим `contact_email`
      (`DEPLOY_HOSTLAND.md` §13.3)
- [ ] Команда «Деплой»

### Разработчик (координатор)

- [x] T1–T12, T9b и E12R-1–3 уже в `main` (`reports/V10/RESUME.md`, история Git).
- [ ] Слить T14 и T15 после приёмки.
- [ ] Прогнать `bash scripts/verify_all.sh` на main → `GATE: PASS`
- [ ] Прогнать `bash scripts/check_no_pii.sh` → `OK`
- [ ] Собрать пакет обновлённой командой (`DEPLOY_HOSTLAND.md` §2)
- [ ] Проверить `tar -tzf` — все файлы на месте, запрещённых нет

---

## 3. Приёмка задач фазы D

| Задача | Статус |
|---|---|
| T13 — независимая приёмка ядра | |
| T14 — независимая приёмка карты и журнала | |
| T15 — документация и ROLES | текущая задача |

---

## 4. Риски

### R1. Исходящий HTTP на Hostland не проверен

Неизвестно, разрешает ли web-PHP 8.1 на Hostland исходящие HTTPS-соединения к Nominatim/OSRM.
Проверка — `v10_t4_egress_check.php` (`DEPLOY_HOSTLAND.md` §13.4).

**Последствия при закрытом 443:** карта в режиме деградации. Заявки, назначения, доска работают
вручную (без автоподстановки маршрута). Форма полностью функциональна без карты.

**Митигация:** код корректно деградирует (сьют `transportgeo`, группа H, 16 сценариев).
При необходимости — попросить Hostland открыть 443 или вынести прокси на VPS.

### R2. Лимиты и «некоммерческое» OSRM

OSRM `routing.openstreetmap.de` — демо-сервер FOSSGIS. Вики OSRM описывает его как
«non-commercial». Модуль «Транспорт» — внутренний инструмент планирования, не публичный сервис.
Серая зона: при возражениях FOSSGIS — переключение на ORS (ключ из конфига, без правки кода)
или собственный OSRM (VPS). Решение — в бэклоге BL-11.

Nominatim: политика — ≤ 1 запрос/с, `User-Agent` с e-mail (реализовано, сьют `transportgeo` B/K).
Запрет «tracking / fleet management»: наш модуль не трекает ТС (только маршруты по запросу),
см. решение владельца в разделе 5.

### R3. SQLite под параллельной записью

Выводы `ADR_DB.md` (T3):
- Без транзакции (`none`) — гонки: 31–42 нарушения (пересечения ТС) при N=2–8.
- С `PDO::beginTransaction()` (`deferred`) — 61–85 % `SQLITE_BUSY` при N=2–8.
- С `BEGIN IMMEDIATE` (`immediate`) — **0 нарушений, 0 BUSY** во всех ячейках.

Решение: модуль «Транспорт» использует `transport_write($pdo, callable)` (`api/transport_lib.php`):
`exec('BEGIN IMMEDIATE')`, повтор ≤ 3 только на самом `BEGIN IMMEDIATE`, не взяли блокировку → 503 `busy`.
Тело транзакции не перезапускается (проверки — до `BEGIN IMMEDIATE`, внутри — перепроверка и запись).

**Неудобство `BEGIN IMMEDIATE`:** `PDO::inTransaction()` не видит ручной `exec('BEGIN IMMEDIATE')`
(PHP 8.3.6, `ADR_DB.md` §2.3). Завершение — `exec('COMMIT')`/`exec('ROLLBACK')`, не `PDO::commit()`.
Это задокументировано в `AGENTS.md` (решение владельца V10) и соблюдается кодом T5.

**Длинный писатель `save.php`:** при 150 сотрудниках × год — до 9,9 с (> `busy_timeout` 5 с);
при реальном размере (4–50 сотрудников) — десятки мс. Реальный размер прод-БД не известен
(команда для замера — `ADR_DB.md` §3.4).

### R4. Флейк `tripsform` под нагрузкой

Браузерный сьют `tripsform` плавающе падает при параллельных `verify_all.sh` в нескольких worktree
(нагрузка CPU). Причина — чувствительность headless Chromium к нагрузке хоста.
Мои изменения (только документы) сьют не затрагивают. При красном — перезапуск отдельно.
Задокументировано в `AGENTS.md` (Pitfall V10-T9).

---

## 5. Решено и открыто

### Решено

- Владелец принял условия OSM/Nominatim/OSRM. Резервный провайдер — BL-11 в бэклоге
  (`RESUME.md:67–69`), ключ ORS не блокирует текущую выкладку.

### Открыто

- Исходящий HTTPS из web-PHP на Hostland не проверен (§13.4).
- SHA и версия схемы прода свежей сверкой не подтверждены. `1616e8d`/v14 — последнее
  задокументированное состояние V9, не новая проверка.

---

**Деплой не выполнялся; команда владельца «Деплой» не получена.**
