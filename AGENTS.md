# AGENTS.md — Project Runtime Instructions

## Scope

These instructions apply to this project. Keep them operational and concise; durable historical knowledge belongs in the Wiki.

## Роадмап доработок: фиксация выполнения

- ТРИГГЕР: явное одобрение владельцем (Pavel) исправлений/результатов работы — например, «исправления приняты».
- ДЕЙСТВИЕ: после одобрения обновить Роадмап доработок — файл `staff_project/Roadmap доработок (обновлён).xlsx` (openpyxl, `/home/hermes/.venv/bin/python3`): отметить статус этапа «выполнен», проставить дату и краткий результат.
- ЦЕЛЬ: фиксация выполнения задач проекта; роадмап — актуальный источник правды о прогрессе.
- БЕЗ одобрения владельца этап в роадмапе НЕ помечается выполненным — даже если деплой уже сделан.

## Build

- Локальный сервер: `php -S 127.0.0.1:8090 router.php` из корня проекта.
- Прод-пакет и порядок выкладки: см. `DEPLOY_HOSTLAND.md` (раздел 4 — обновление кода, никогда не перезаписывать `data/app.db`).

## Session lifecycle (clock-in / clock-out)

- **Clock-in, до правок кода:** прочитать `PROGRESS.md` (текущее состояние), при необходимости `reports/HANDOFF.md` (контекст). Прогнать релевантные сьюты из раздела Verification и убедиться, что базовое состояние зелёное. Если нет — сначала сообщить, а не чинить молча.
- **Clock-out, перед сообщением «готово»:**
  1. `bash scripts/verify_all.sh` → `GATE: PASS` (скрипт сам откатывает `data/app.db`, удаляет `test_cookies.jar` и падает, если после прогона в дереве появились новые изменения);
  2. `git status --porcelain` — только файлы задачи;
  3. обновить раздел Current State в `PROGRESS.md` (коммит и фактические результаты тестов);
  4. закоммитить (если коммит меняет код — в сообщении id Kanban-задачи, см. «Repository rules»).

## Verification (Definition of Done)

- **Одна команда:** `bash scripts/verify_all.sh` (все сьюты) или `bash scripts/verify_all.sh e51 e52` (выборочно). Exit 0 и строка `GATE: PASS` — gate пройден; exit 1 — провал; exit 2 — прогон не начат (например, незакоммиченная `data/app.db`). В квитанцию и ревью прикладывать итоговую таблицу скрипта целиком.
- Задача или фаза считается выполненной **только** при зелёном прогоне: код выхода 0 и итоговая строка без падений (`RESULTS: N passed, 0 failed`, `RESULT: N passed, 0 failed`, `ALL TESTS PASSED`, `OK`). Без вывода прогона статус done / «готово» не ставится, Kanban-задача не закрывается.
- Во время итераций — только релевантный сьют (см. ниже). Перед закрытием фазы и перед деплоем — **все** сьюты из таблицы.
- Эталон числа тестов — массив `BASELINE` в `scripts/verify_all.sh` (единственный источник; на 2026-11-18 (V6-1..V6-6, V6.2, V6.3-1..V6.3-4, V7, V8-T1, V8-T2, V8-T3, V8-T7, V9-T1, V9-T2): smoke 84, e51 23, e52 41, hygiene 19, trips 7, tripsform 131, tripsstatus 147, tasks 66, tasksn8n 27, tasksatt 24, tasklinks 37, tasklinksui 211, tasksui 400, tasksmx 79, taskscal 242, director 101, emptasks 34, refs 28, tasklink 43). Тестов меньше эталона — FAIL. Добавили тесты — поднять `BASELINE` в том же коммите. С V10-T1: transportdb 117 (после T1b), V10-T5: transport 157, V10-T6: transportboard 77, V10-T7: transportgeo 430, V10-T8: transportboardui 134, transportform 192, V10-T10: transportmap 267, V10-T11: transportregistry 183, V10-T9b: transportform 184→192 (фокус после «Применить к точке»), V10-T12: transportui 248 (все входят в `ALL_SUITES`). С E12R-1: tasksrem 80 (схема v16, напоминания по задачам; входит в `ALL_SUITES`). С E12R-2: remindn8n 59 (входит в `ALL_SUITES`). С E12R-3: tasksui 334→400, taskscal 220→242 (UI напоминаний на механике «Повторения»). Сьюты из массива `OPT_SUITES` (на 2026-11-21 пуст; `transport` ушёл в `ALL_SUITES` при приёмке V10-T5) в `ALL_SUITES` не входят и запускаются только явно (`bash scripts/verify_all.sh transport`); они могут быть намеренно красными до реализации (`transport` — до V10-T5), их `BASELINE` — число проверок в зелёном состоянии; координатор переносит такой сьют в `ALL_SUITES` при приёмке реализации.
- Ручные команды по сьютам (для отладки одного падения):

| Сьют | Команда | Критерий |
|---|---|---|
| Backend smoke | `php api/smoke_test.php` | `RESULTS: N passed, 0 failed`, `DB intact: YES` |
| e51 | `node scripts/test_e51_pick_geometry.js` | `0 failed` |
| e52 | `node scripts/test_e52_pick_semantics.js` | `0 failed` |
| hygiene | `node scripts/test_r4_hygiene.js` | `0 failed` |
| trips frontend | `bash scripts/test_trips_frontend.sh` | `ALL TESTS PASSED` |
| tripsform (V8-T1, V8-T7) | `bash scripts/verify_all.sh tripsform` (= `node scripts/test_trips_v8_form.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~60 с; год сценариев — год текущей даты, для проверки другого года: `TRIPS_FAKE_NOW=2027-03-15T12:00:00Z bash scripts/verify_all.sh tripsform`) | `RESULT: 131 passed, 0 failed`; без Chromium (`CHROME_BIN` или `~/.cache/ms-playwright/chromium_headless_shell-1208/…`) сьют падает, а не пропускается; посимвольный набор телефона (8…/7…/+7…/10 цифр), выбор дат 📅 при смене года Матрицы, пометки «*», подпись «Участники» |
| tripsstatus (V8-T2, V8-T7) | `bash scripts/verify_all.sh tripsstatus` (= `node scripts/test_trips_v8_status.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~60 с; `TRIPS_FAKE_NOW` — как у `tripsform`) | `RESULT: 147 passed, 0 failed`; механика «прогноз → подтверждена»: кнопки «На подтверждение»/«Подтвердить», место назначения и телефон обязательны только для подтверждения (сервер: 400 `location_required` / `phone_required`, в т.ч. для PUT подтверждённой с пустым значением), статус меняется только `PUT …&action=confirm` (POST со `status:'confirmed'` → 400 `invalid_status`, PUT с иным `status` → 400 `status_change_forbidden`), заявки `trip_requests` по одной на участника без дублей и потерь, права admin/supervisor/viewer; без Chromium падает, а не пропускается |
| emptasks (V8-T3) | `bash scripts/verify_all.sh emptasks` (= `node scripts/test_emp_tasks_btn.js`) | `RESULT: 34 passed, 0 failed`; кнопка «Задачи» в карточке сотрудника: admin → форма новой задачи на сотрудника, supervisor → список только для чтения |
| tasklinksui (V9-T2) | `bash scripts/verify_all.sh tasklinksui` (= `node scripts/test_tasks_links_ui.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~2 мин; скриншоты — `TASKLINKSUI_SHOTS=<каталог>`) | `RESULT: 211 passed, 0 failed`; поле «Связанные задачи» (только admin), окно выбора по ключу `(())`, чипы в карточке (перечёркнутая — удалённая задача), «Также связана с:», клик → «Список» связанных (`S.filters.rel`, плашка и «×»), supervisor/viewer — ссылки без записи, 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
| transportboardui (V10-T8) | `bash scripts/verify_all.sh transportboardui` (= `node scripts/test_transport_board_ui.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~75 с; скриншоты — `TRANSPORTBOARDUI_SHOTS=<каталог>`) | `RESULT: 134 passed, 0 failed`; вкладка «Транспорт» (`#tabTransport`, `#transportView`, `js/transport.js`, `window.Transport`), доска «День/Неделя» (группы баз, полосы назначений, очередь нераспределённых, отсутствия, чужие заявки), перенос ТС между базами (admin и viewer: перетаскивание и меню «Переместить в базу…»; остальным недоступен), 375/1280 без горизонтального скролла, экранирование пользовательских строк (`<img onerror>` не исполняется) |
| transportform (V10-T9) | `bash scripts/verify_all.sh transportform` (= `node scripts/test_transport_form.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~2 мин; скриншоты — `TRANSPORTFORM_SHOTS=<каталог>`) | `RESULT: 184 passed, 0 failed`; форма заявки и назначения (`js/transport_form.js`, подмена `window.Transport.openForm`, `#transportForm`, контексты new / assign / edit): водитель из ТС и замена, водитель ⟷ бригада, шаг 15 мин (округление вверх, ±15, отклонение 0 и > 7 суток), `dry_run` → предупреждения (не блокируют) → галочка → `confirm_token`, конфликт версий («взять актуальное» / «сохранить моё поверх»), «+ ТС», «Копировать назначение», удаление и статусы заявки (двухшаговые), кнопка «📍 На карте» (заглушка `window.TransportMap`; без неё кнопок нет), права admin / supervisor_zone0 / supervisor_zone1 / viewer, русские сообщения на 422/404/сеть, экранирование, 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
| transportregistry (V10-T11) | `bash scripts/verify_all.sh transportregistry` (= `node scripts/test_transport_registry.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~100 с; скриншоты — `TRANSPORTREGISTRY_SHOTS=<каталог>`) | `RESULT: 183 passed, 0 failed`; разделы вкладки «Транспорт»: «Реестр» (`js/transport_registry.js`, `window.TransportRegistry`: все статусы, период, фильтр статуса, поиск на клиенте, связанные строки мульти-ТС, клик → `Transport.openForm({mode:'edit',…})` при `can_edit`, иначе карточка просмотра), «Справочник» и «Журнал» (`js/transport_directory.js`, `window.TransportDirectory`: базы/ТС/пул — правит admin, перенос ТС — admin и viewer, журнал и CSV — только admin), подключение через `Transport.registerSection`, экранирование (`<img onerror>`), 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
| transportui (V10-T12) | `bash scripts/verify_all.sh transportui` (= `node scripts/test_transport_ui.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~3,5 мин; поддельный внешний геосервис `scripts/transport_geo_fake_upstream.php` через `TRANSPORT_GEO_CONFIG`, тайлы OSM подменяет CDP `Fetch`, наружу — ничего; `TRANSPORTUI_ONLY=S1,S2…` — только перечисленные сценарии (отладка), `TRANSPORTUI_SHOTS=<каталог>` — скриншоты) | `RESULT: 248 passed, 0 failed`; СКВОЗНЫЕ сценарии на собранном продукте под admin / supervisor_zone0 / supervisor_zone1 / viewer_test: S1 заявка → назначение → доска/реестр/журнал, S2 настоящее окно «На карте» поверх формы (поиск, пин, округление вверх до 15 мин, «Подставить»/«Применить», Esc, длительность не меняется, наружу не уходят название/абонент/адрес заявки), S3 недоступность карты (500, таймаут, тайлы, нет Leaflet), S4 предупреждения (не блокируют, подтверждение, смена набора → новое подтверждение), S5 права (интерфейс И прямой вызов API), S6 перенос ТС (реальное перетаскивание CDP `Input.dispatchDragEvent`, меню, постоянство, другой пользователь, конфликт версий двух сессий), S7 мульти-ТС и назначение через полночь, S8 реестр/справочник/журнал/CSV, S9 журнал неизменяем (UI, API 405/403, триггеры БД, очистка `audit_log`), S10 375/1280 без горизонтального скролла, экранирование `<img onerror>` во всех видах (перехват присваиваний `window.__xss` на каждой странице), нет исключений JS и необработанных отказов промисов за весь прогон (CDP `Runtime.addBinding`), `data/app.db` не изменена; без Chromium падает, а не пропускается. Мутационная проверка: `reports/V10/T12_mutation_check.sh` (23 поломки кода приложения → красный прогон) |
| transportmap (V10-T10) | `bash scripts/verify_all.sh transportmap` (= `node scripts/test_transport_map.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~105 с; скриншоты — `TRANSPORTMAP_SHOTS=<каталог>`; внешних обращений нет: прокси `api/transport_geo.php` смотрит на поддельный сервис `scripts/transport_geo_fake_upstream.php` через `TRANSPORT_GEO_CONFIG`, тайлы `tile.openstreetmap.org` подменяет заглушкой перехват CDP `Fetch`) | `RESULT: 267 passed, 0 failed`; окно «На карте» (`js/transport_map.js`, `window.TransportMap.isAvailable/open`, Leaflet локально `js/vendor/leaflet/`): `role=dialog`+`aria-modal`, ловушка Tab и возврат фокуса, закрытие Esc/×/подложка без `onApply`, поиск только по Enter/«Найти», пин (клик, перетаскивание), обратный геокод, расчёт и округление вверх до 15 мин (110,3→120; 164,6→165; 368,2→375; <15→15), «Подставить в маршрут» → `leg`, «Применить к точке» → `point`, деградация (500 / не-JSON / таймаут / `rate_limited` с одним повтором / 403 / сбой сети / тайлы недоступны), экранирование (`<img onerror>`), наружу из браузера — только тайлы и `POST api/transport_geo.php?action=search\|reverse\|route` с телами `{q}` / `{lat,lon}` / `{lat1,lon1,lat2,lon2}`, 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
| transportdb (V10-T1) | `bash scripts/verify_all.sh transportdb` (= `php api/transport_db_test.php`; временная копия БД через `SC_APP_DB`, `php -S` на ней, `data/app.db` не трогается) | `RESULTS: 112 passed, 0 failed`, `DB intact: YES`; схема v15 «Транспорт» (9 таблиц, индексы, CHECK шага 15), миграция v14→v15 (повтор — no-op), журнал `transport_journal` append-only, `api/transport_lib.php`, `api/transport_vehicles.php` (базы, ТС, пул водителей, перенос ТС admin/viewer), права admin / supervisor_zone0 / supervisor_zone1 / viewer_test / аноним |
| transportboard (V10-T6) | `bash scripts/verify_all.sh transportboard` (= `php api/transport_board_test.php`; копия БД через `SC_APP_DB`, `php -S`, второе PDO-соединение со счётчиком SQL; `data/app.db` не трогается) | `RESULTS: 77 passed, 0 failed`, `DB intact: YES`; `api/transport_board.php` (доска: базы с ТС, назначения периода, очередь нераспределённых, отсутствия, `can_edit`/`can_move_vehicle`; период ≤ 31 дня включительно; число SQL не зависит от числа назначений), `api/transport_journal.php` (только admin: фильтры, пагинация, CSV с защитой от формул; ничего не пишет) |
| transportgeo (V10-T7) | `bash scripts/verify_all.sh transportgeo` (= `php api/transport_geo_test.php`; копия БД через `SC_APP_DB`; три `php -S`: ПОДДЕЛЬНЫЙ внешний сервис `scripts/transport_geo_fake_upstream.php`, настоящий `api/transport_geo.php`, копия-«мутант» для негативного контроля; публичных запросов нет) | `RESULTS: 430 passed, 0 failed`; геопрокси (белые списки входа/выхода, наружу только округлённые координаты и название населённого пункта, кэш `geo_cache`, лимиты, breaker, деградация в HTTP 200), округление вверх до 15 мин PHP=JS (`js/transport_geo_round.js`), контрольные суммы Leaflet 1.9.4 в `js/vendor/leaflet/`, статическая проверка «исходящий HTTP только в `tasks_rules.php` и `transport_geo.php`» |
| transport (V10-T2) | `bash scripts/verify_all.sh transport` (= `php api/transport_test.php`; копия БД через `SC_APP_DB`, `php -S` с 4 обработчиками, `data/app.db` не трогается) | `RESULTS: 157 passed, 0 failed`, `DB intact: YES`; тесты API заявок/назначений/предупреждений по `reports/V10/specs/CONTRACT.md`; реализация — `api/transport_requests.php`, `api/transport_assignments.php`, `api/transport_warnings.php` (V10-T5); зелёный `RESULTS: 157 passed, 0 failed`, входит в `ALL_SUITES` (`OPT_SUITES` сейчас пуст) |
| tasklinks (V9-T1) | `bash scripts/verify_all.sh tasklinks` (= `php api/tasks_links_test.php`; временная копия БД через `SC_APP_DB`, `php -S` на ней, `data/app.db` не трогается) | `RESULTS: 37 passed, 0 failed`, `DB intact: YES`; схема v14 (`tasks.links_text`, `task_links`), миграция v13→v14 на копии, парсер токенов `((ID\|название))`, симметрия/архив/лимиты/права, `?pick=1`, `?related=<id>` |
| tasksrem (E12R-1) | `bash scripts/verify_all.sh tasksrem` (= `php api/tasks_reminders_test.php`; временная копия БД через `SC_APP_DB`, `php -S` на двух портах (с токеном и без), `data/app.db` не трогается) | `RESULTS: 80 passed, 0 failed`, `DB intact: YES`; схема v16 (`task_reminders`), cron-парсер, эндпоинты C1–C7 (роли admin/supervisor/viewer/Bearer, валидации, VERSION_CONFLICT, next_at, sent/failed/due, disabled), интеграция tasks.php (reminders в карточке/списке, close→cancelled, archive→cancelled, reopen не воскрешает) |
| remindn8n (E12R-2) | `bash scripts/verify_all.sh remindn8n` (= `node scripts/test_remind_n8n.js`; node, без внешних зависимостей; mock-приложение — HTTP-сервер самого скрипта на свободном порту, сеть/БД/реальный n8n не нужны) | `RESULT: 59 passed, 0 failed`; логика workflow «tasks-remind» (`n8n/code/tasks_remind.js`): маппинг `employee_id`→email из Data Table `employee_email`, `no_address:<employee_id>`, шаблон письма по CONTRACT.md §Письмо, SMTP-ошибка → C7 failed; статика собранного `n8n/tasks-remind.json` (Schedule 5 мин, базовый URL из `$env.SCAPP_BASE_URL`, credentials по имени без id/секретов, ветки sent/failed), воспроизводимость `n8n_deploy.py build`; интеграция due→map→(send|no_address)→sent/failed по контракту C5–C7 с проверкой последовательности вызовов |
| Синтаксис | `node scripts/check_syntax.js`, `php -l api/<file>.php` | `failed: 0` |
| ПДн | `bash scripts/check_no_pii.sh` | `OK` |
| refs (IE-1) | `bash scripts/verify_all.sh refs` (самотесты `node scripts/test_removed_refs.js` + проверка диффа `node scripts/check_removed_refs.js`) | `RESULT: 28 passed, 0 failed`; проверка диффа — `status=PASS`; база — `VERIFY_BASE` (по умолчанию `merge-base HEAD origin/main`), исключения — `scripts/removed_refs_allow.txt` (`имя  # причина`) |
| tasklink (IE-2) | `bash scripts/verify_all.sh tasklink` (самотесты `bash scripts/test_commit_msg_hook.sh` + проверка диапазона `bash scripts/check_commit_tasks.sh [<диапазон>]`, по умолчанию `origin/main..HEAD`) | `RESULT: 43 passed, 0 failed`; `check_commit_tasks`: `PASS`, `violations=0`; FAIL также при `core.hooksPath` ≠ `scripts/hooks` или хуке без права исполнения |

## Test

- Smoke-набор: `php api/smoke_test.php` из корня проекта (локально, PHP 8.3; на хостинге CLI PHP 5.3 — запускать нельзя). Критерий приёмки: 100% pass.
- Синтаксис: `php -l api/<file>.php`, `node --check js/storage.js`.

### JS-сьюты (frontend) [05.09.2026; 18:08]

Сьюты запускаются ЦЕЛИКОМ одной командой. НЕ разбивать прогон на отдельные вызовы по одному тесту.

- e51 (геометрия пик-панели): `node scripts/test_e51_pick_geometry.js`
- e52 (семантика выбора): `node scripts/test_e52_pick_semantics.js`
- hygiene: `node scripts/test_r4_hygiene.js`
- trips frontend: `bash scripts/test_trips_frontend.sh`
- E2E-харнесс: `/tmp/e5_final.js` (или актуальный `/tmp/e6_final.js`) через headless Chrome CDP. **На 2026-11-02 этих файлов на хосте нет** (`/tmp` очищен) — E2E в gate не входит до возврата харнесса в `scripts/`.
- Backend smoke: `php api/smoke_test.php`

После smoke обязательно возвращать dev-БД: `git checkout -- data/app.db`.

После patch — гонять только релевантный сьют, а не все пять, если изменения локальны (например, только e51 при правке геометрии пик-панели).

### Индекс кода: навигация, не истина (CODEMAP / CodeGraph) [2026-11-14, решение владельца]

Политика: wiki `team/code-index-trust-policy.md`, процедура: skill `coordinator-code-index-trust`. **Индекс кода** — любое вторичное описание кода: `CODEMAP.md`, дампы `rg`, граф CodeGraph (если подключат), сводки субагентов/воркеров, `file:line` из старых отчётов. Индекс даёт кандидатов и номера строк для ориентации; истина — исходники на текущем коммите + тесты.

Файлы большие (`index.html` ~5300 строк, `js/tasks.js`, `js/trips.js`) и без IDE-индекса, поэтому индекс использовать можно и нужно — но по правилам ниже.

1. **Класс задачи определять ДО обращения к индексу** (по цене ошибки; не ясно — классом выше; после «удобного» ответа индекса вниз не переклассифицировать):
   - 🟢 низкий: найти функцию/обработчик, сориентироваться в модуле — индекс основной инструмент;
   - 🟡 средний: правка логики, рефакторинг нескольких модулей, смена API/формата, rename — индекс только ищет кандидатов; перед правкой прочитать реальные строки каждого затронутого символа, `rg` по всему проекту, прогнать релевантный сьют;
   - 🔴 высокий: auth/роли/видимость, `api/db.php` и миграции, `data/app.db`, `save.php`/`sync.php`, ПДн, деплой, n8n, любые выводы «не используется / мёртвый код / безопасно» — индекс не основание решения; исходники + конфиги + тесты.
2. **Запреты.** «Нет в индексе» ≠ «нет в коде». Нельзя удалять, переименовывать, менять сигнатуры и объявлять код мёртвым по индексу: сначала `rg` по всему репозиторию (в т.ч. по строкам, HTML-шаблонам, конфигам) и чтение файлов. Пустой или малый impact — не доказательство безопасности. Индекс — не доказательство приёмки: приёмка только по `git diff`, таблице `verify_all.sh` и тестам. **Механически (IE-1, 2026-11-16):** сьют `refs` в `verify_all.sh` роняет gate, если в диффе относительно базы удалена/переименована именованная функция, а в репозитории остались ссылки на старое имя (список `файл:строка`); ограничения проверки — `reports/IDX_ENFORCE/IE-1_REPORT.md`, исключения — только с причиной в `scripts/removed_refs_allow.txt`.
3. **Где индексу не верить, а читать файл.** Обработчики в HTML-строках (`onclick=...`) и `window.*`-экспорты; функции внутри `index.html`; одноимённые функции (`save`, `load`, `render`, `get`…); связи JS↔PHP по строке URL; SQL, конфиги, миграции; сгенерированный код.
4. **Охват и свежесть CODEMAP.** CODEMAP — regex-дамп строк `function`/стрелок по JS-файлам: **`api/*.php` в нём нет**, рёбер вызовов нет, после каждого merge он устаревает (в `PROGRESS.md` это отмечено при каждой задаче V6.x). Перед использованием сверить: правился ли файл после последнего коммита CODEMAP (`git log -1 -- CODEMAP.md` против `git log -1 -- <файл>`). Устарел или файл не покрыт — читать файл напрямую.
5. **Регенерация.** По необходимости и при закрытии интеграции: `rg --json -n "function |const .*=.*=>" index.html js/storage.js js/tasks.js js/tasks_matrix.js js/trips.js` → результат в `CODEMAP.md` (прежняя команда в этом файле называла несуществующий `js/vacations.js` и не покрывала `tasks*`/`storage`). После patch обновлять релевантную секцию, если менялась сигнатура/расположение функции.
6. **Отчёты и квитанции.** Каждое утверждение о коде — с `file:line`, прочитанным на текущем коммите, и источником (индекс / файл / тест). При трёх расхождениях индекса с файлом в одной задаче — прекратить использовать индекс в ней, сообщить координатору.
7. **CodeGraph** на хосте не установлен. Установка (стороннее npm-пакет, правит конфиги агентов и может дописывать секции в этот файл) — только с одобрения владельца и сначала на копии/ветке. Его собственная инструкция «доверяй, не перепроверяй grep» этой политикой отменена.

### Iteration limit checkpoint [05.09.2026; 18:08]

Если приближаетесь к пределу ходов в рамках turn — НЕ пытаться «успеть доделать всё»: зафиксировать текущий прогресс в todo/progress-файле и явно сообщить, какие пункты остались, вместо того чтобы упереться в hard limit без deliverable.

## Phase & deploy control [2026-08-30, owner-confirmed]

- Деплой на Hostland — ТОЛЬКО по явной команде «Деплой» (механика: `DEPLOY_HOSTLAND.md`).
- Управление фазами: после каждой фазы — полная остановка работы; следующая фаза только по команде «Старт» от Pavel. Правило авто-паузы 300с отменено владельцем.
- Push в `main` после КАЖДОЙ принятой фазы (правило от 2026-08-30: T3–E6 были найдены незапушенными).

## Repository rules

- Защищённые файлы/каталоги: `data/app.db` (живые данные), `static/`, корневой `.htaccess`, `staff_project/` (исходные материалы заказчика).
- Прод: изменения только через бэкап → выкладка изменённых файлов → веб-проверки (grep-маркеры + анонимные HTTP-коды).
- **Коммит с кодом — только с id Kanban-задачи (IE-2, решение владельца 2026-11-16).** Код меняется только через Kanban-задачу. Коммит, затрагивающий хотя бы один путь вне документов (документы: `reports/**`, `staff_project/**`, любые `*.md`; всё остальное — код, включая `scripts/`, `n8n/`, `data/`, конфиги), обязан нести в сообщении id существующей задачи вида `t_` + 8 hex (например `t_941ab009`); строки, начинающиеся с `#`, не считаются. Коммит только с документами id не требует; merge-коммиты проходят без id (id несут вливаемые коммиты). Принуждение — хук `scripts/hooks/commit-msg` (русское сообщение об отказе: причина, файлы кода, пример); существование id проверяется чтением Kanban-БД (`KANBAN_DB`, по умолчанию `~/.hermes/kanban.db`, только `sqlite3 -readonly`; БД/`sqlite3` недоступны — проверяется только формат, предупреждение в stderr).
  - **Включить хук на свежем клоне (один раз на клон; worktree наследуют настройку):** `git config core.hooksPath scripts/hooks`. Без этого gate падает (сьют `tasklink`).
  - **`git commit --no-verify` (и `-c core.hooksPath=…`, правка/удаление хука) агентам ЗАПРЕЩЕНЫ.** Обход обнаруживается: `bash scripts/verify_all.sh` (сьют `tasklink`) → `scripts/check_commit_tasks.sh` проверяет каждый не-merge коммит `origin/main..HEAD`.
  - **Задачи нет — не коммитить код.** Сначала попросить координатора создать Kanban-задачу, потом коммитить с её id. Не придумывать id и не брать чужой.
  - `git commit --amend` и `rebase -i` с `reword`/`edit` проходят хук; `git revert`, `git cherry-pick` и `squash` при `rebase -i` хук НЕ вызывают — id должен быть в сообщении (revert/cherry-pick переносят тему исходного коммита с id; если id в ней нет — после операции `git commit --amend -m "… (t_xxxxxxxx)"`); иначе gate упадёт. Подробности и вывод запусков — `reports/IDX_ENFORCE/IE-2_REPORT.md`.

## Security and side effects

- SSH-пароль хостинга передаётся владельцем в чате; после деплоя напомнить о смене пароля.
- Стартовые пароли учёток (`changeme`) — только в dev-БД; прод-пароли у владельца.
- **Исходящий HTTP из `api/*.php` — только в двух файлах (V10-T7, 2026-11-21):** `api/tasks_rules.php` (n8n) и `api/transport_geo.php` (карта: Nominatim/OSRM, запасные провайдеры). Любой другой `api/*.php` (кроме `*_test.php`) с исходящим HTTP ломает сьют `transportgeo`. Ключи и e-mail геопрокси — только `data/transport_geo.config.php` (в `.gitignore`).

## Решения владельца 2026-10-26 (после аудита AUDIT-2026-10)

- **ПДн в репозитории запрещены.** Реальные ФИО, телефоны, фото, графики сотрудников в git не коммитятся; dev-данные — только синтетические. История переписана 2026-10-26, SHA сменились (`reports/GIT_REWRITE_2026-10-26.md`). Клоны, сделанные до этой даты, не пушить. После HOTFIX-H0 перед коммитом и сборкой прод-пакета выполнять `bash scripts/check_no_pii.sh`.
- **HTTPS на собственном домене (2026-11-28).** С 2026-11-28 приложение работает по HTTPS на `https://scapp.domenforjob.ru/`; техдомен `host1882970.hostland.pro` не используется. Способы авторизации не изменились. На хостинге добавлен ящик `ticket@domenforjob.ru` для проекта и интеграций с service-center-app. Остаток BL-02 (secure-cookie, HSTS, ротация паролей/токенов, уведомление внешних систем) — статус уточнить у владельца (`reports/BACKLOG.md` §BL-02).
- **Командировки отложены.** Сущность пока не применяется в бизнесе: починка формы и долг relay/trips — бэклог BL-01. Безопасность эндпоинтов `trips.php`/`trip_relay.php` при этом закрывается в общих фазах.
- **Юридические вопросы (152-ФЗ) отложены.** Не поднимать и не включать в планы до команды владельца; архив — `reports/AUDIT_2026-10/DEFERRED_LEGAL_152FZ.md`.
- Текущий план: `reports/HOTFIX_H0/PLAN.md` (запуск по «Старт»). Точка входа для новой сессии: `reports/HANDOFF.md`.

## Решения владельца 2026-11-17/18 (V8 «Командировки: юзабилити», релиз принят 2026-11-18)

- **Командировки возобновлены** (снимает пункт «Командировки отложены» от 2026-10-26 в части формы): форма и механика статусов исправлены в V8, прод = `d24fdd7`. Остаток долга BL-01 — `reports/BACKLOG.md`.
- **Статусы:** прогноз → подтверждена только действием «Подтвердить» (`PUT api/trips.php?id=&action=confirm`); обратного перехода нет; подтверждение ставит заявки роботу в очередь `trip_requests`, обработку очереди не трогать (робот HelpMe не работает).
- **Место назначения и телефон сотрудника обязательны только для «Подтвердить»** (и у подтверждённой не могут стать пустыми); прогноз сохраняется без них. Обязательные поля формы помечаются «*».
- **Карточка сотрудника:** кнопка «Задачи» открывает форму новой задачи на этого сотрудника (admin) или его задачи (остальные); создание командировки из карточки убрано.
- **Отложено:** протяжка диапазона в Матрице не открывает меню — BL-09; мелочи V8 (P3) — BL-10. Не запускать без команды владельца.
- Документы фазы: `reports/V8/` (specs, отчёты T1–T8, `V8_DEPLOY.md`); архитектура — `reports/ARCHITECTURE_TRIPS.md` §9.

## Source of truth

When instructions conflict, inspect the repository and current project configuration; do not use Wiki history to override actual code state. Индексы кода (CODEMAP, CodeGraph, дампы `rg`, сводки) — не источник истины о коде: см. «Индекс кода: навигация, не истина».

## Решения владельца 2026-11-21 (V10 «Транспорт», фаза A)

- Перенос ТС между базами доступен admin и viewer (исключение из «viewer только читает»); перенос постоянный. Справочник ТС и баз правит только admin.
- Заявки правят автор и admin; `supervisor_zone0` — ещё и заявки `supervisor_zone1` (карта `TRANSPORT_EDIT_DELEGATION` в `api/transport_lib.php`), обратного права нет; viewer заявки не правит.
- Журнал `transport_journal` — отдельная таблица, не чистится (7-дневная чистка трогает только `audit_log`), правка и удаление запрещены.
- Pitfall: `PDO::inTransaction()` не видит ручной `exec('BEGIN IMMEDIATE')` (PHP 8.3.6) — не защищать `COMMIT/ROLLBACK` этим условием, вести свой флаг транзакции. Записи «проверил пересечение → записал» — только в `BEGIN IMMEDIATE` (`reports/V10/ADR_DB.md` §2.2).
- Запись в модуле «Транспорт» (заявки, назначения) — через `transport_write($pdo, callable)` (`api/transport_lib.php`): `BEGIN IMMEDIATE`, повтор ≤ 3 только на самом `BEGIN IMMEDIATE`, не взяли блокировку — 503 `busy`; тело транзакции не перезапускается. Проверка пересечений, `confirm_token` и запись — в одной транзакции.
- Предупреждения назначений не блокируют: `confirm_token` = `<exp>.<hmac>` (30 мин), привязан к сессии, пользователю, операции и набору предупреждений. Переходы статусов заявки — `TRQ_TRANSITIONS` в `api/transport_requests.php` и `reports/V10/T5_REPORT.md` §2.
- Отсутствия для `driver_absent`/`crew_absent`: `schedule_entries.status IN ('vacation','sick','trip')` и `trip_participants`; `day_off` не считается.
- Журнал: третий триггер `trg_transport_journal_no_replace` (V10-T1b) закрывает обход через `INSERT OR REPLACE`.
- Pitfall: браузерные сьюты (`tripsform`, `tripsstatus`, `tasklinksui`…) плавающе падают при параллельных `verify_all.sh` в нескольких worktree (нагрузка CPU); при красном — перезапустить отдельно в тихий момент.
- Геопрокси: Nominatim (поиск/обратный геокод) + OSRM `routing.openstreetmap.de` (маршрут); запасные — Photon, ORS (ключ из конфига вне git), Valhalla; время в пути — вверх до 15 мин, положительное < 15 → 15; подстановка кнопкой, прогноз длительности вручную; тайлы OSM грузит браузер напрямую. Перед деплоем: реальный e-mail в `data/transport_geo.config.php`, проверка исходящего HTTP на Hostland, allowlist `leaflet.css`/images в `DEPLOY_HOSTLAND.md` (T15).
- UI «Транспорт» (V10-T8): вкладка рядом с «Задачи»; клики в окнах переноса ТС (они в `body`) гасят всплытие `click`, иначе глобальный «клик вне панели» (`index.html`) закрывает панель. Форма заявки подменяется присвоением `window.Transport.openForm` (T9).
- Подробности и контракт: `reports/V10/`.
- Форма «Транспорт» (V10-T9): `js/transport_form.js` подменяет `window.Transport.openForm`; клики внутри `#transportForm` гасят всплытие `click` (иначе глобальный «клик вне панели» в `index.html` закрывает панель); запись назначения — всегда `dry_run` → предупреждения → подтверждение галочкой → `confirm_token`; длительность назначения форма автоматически не пересчитывает (подстановка перегона с карты меняет только `leg_km` / `leg_min_map` / `leg_min` точки). Сотрудников для бригады берёт из `GET api/employees.php` (как `js/tasks.js loadEmployees`) — страница при загрузке стирает через `api/save.php` сотрудников, которых нет в её данных, поэтому в браузерных тестах лишних сотрудников в БД не добавлять, использовать emp_1…emp_4.
- Pitfall (V10-T9): Реальный клик мышью по вкладкам панели сразу после открытия панели (`vacationTrigger.click()`) попадает мимо, пока панель выезжает с анимацией (под нагрузкой — стабильно): ждать, пока `getBoundingClientRect()` кнопки/контейнера перестанет меняться. Исправлено в `transportboardui` (клик по вкладке «Транспорт») и учтено в `transportform` (`openBoard`).
- Окно «На карте» (V10-T10, `js/transport_map.js`): z-index 5000 (выше `.tp-ov` 4000 и меню 4100; форма T9 обязана быть ниже), события окна (`click`, `keydown`, `focusin`) гасятся на подложке, а `Esc`/`Tab` обрабатываются на `window` в фазе перехвата; `mouseup`/`mousemove` глушить нельзя (Leaflet слушает их на `document`). Запросы окна — только `POST api/transport_geo.php?action=…` (поиск по Enter/кнопке, без автодополнения) и тайлы OSM. Подробности: `reports/V10/T10_REPORT.md`.
- Разделы вкладки «Транспорт» («Реестр», «Справочник», «Журнал» — admin) подключаются через `Transport.registerSection({id,label,adminOnly,mount,reload,unmount})` (V10-T11); в разделе доска не грузится и не опрашивается; окна разделов (в `body`) гасят всплытие `click`, как окна переноса T8.
- Сквозной UI-сьют `transportui` (V10-T12) ловит то, что ломается только в связке модулей (форма + окно карты + доска + реестр + права + журнал); окно карты в нём настоящее, внешних обращений нет. Новый UI «Транспорт» принимается только при зелёном `transportui` вместе с сьютами T8–T11. Фокус клавиатуры после «Применить к точке» остаётся в форме (дефект D1, закрыт V10-T9b, `reports/V10/T12_REPORT.md`).
