# V10-T15 / T15b — документация выкладки и локальные проверки

Карточки `t_bfc52808`, `t_4eef1cfe`. Ветка `v10-t15-docs`. Проверенный коммит документации: `b08eeb655f90deb484cd2e019247cbecc8ccd933`.

## Изменения

- `DEPLOY_HOSTLAND.md:68–109`: allowlist §2 для Leaflet JS/CSS, пяти картинок и лицензии; исключены тесты. `:112–123`: §3 только для первой выкладки без БД; обновления, разделение бэкапов и ACL — §4/§13.7.
- `DEPLOY_HOSTLAND.md:359–384`: миграция v14→v16 запускается вызовом `migrate()` из веб-эндпоинта. `api/db.php:62–79,118–157` (исходник): открытие соединения само миграцию не запускает; `api/holidays.php:29–42` (исходник): вызов до проверки роли.
- `DEPLOY_HOSTLAND.md:433–517`: закрытый конфиг, проверка исходящего HTTP и ручной режим. `api/transport_geo.php:109–164,685–705,815–860` (исходник): пустые списки оставляют defaults; обратный геокод использует Nominatim независимо от списка поиска. Пять URL на loopback предотвращают обращения геопрокси за пределы хоста при незанятом порте и исключении loopback из прокси. `js/transport_map.js:28` (исходник): браузерные тайлы этим не отключаются.
- `DEPLOY_HOSTLAND.md:552–633`: отдельные бэкапы; список 24 добавленных файлов включает оба PHP-файла E12. `reports/V10/T15_ROLLBACK_REHEARSAL.md:3–9` и `T15_ROLLBACK_REHEARSAL.txt`: повторная репетиция и вывод.
- `docs/ROLES.md:62–104`: матрица прав, делегирование, перенос ТС для viewer. `reports/V10/DEPLOY_READINESS.md:48–65,121–132`: состояние интеграции, решения владельца и открытые предпроверки. Статусы T13/T14 оставлены координатору.

## Пакет Hostland

В scratch извлечён чистый `git archive` коммита `93c1d9ca27b5dfabd6b7e586ae8cdd2ceffa474e`. Прогнан Bash-блок §2 из документа; заменены только рабочий каталог и пути двух выходных файлов. Между этим SHA и снимком `main` `e0ee60e` нет разницы в `api`, `js`, `index.html`, `upload.php`, `data/holidays`. Проверили уникальность, наличие всех 24 новых прод-путей и отсутствие БД, живых конфигов и тестов. `tar -tzf … | sort` (66 записей):

```text
api/.htaccess
api/audit_export.php
api/auth.php
api/change_password.php
api/cron_expr.php
api/db.php
api/employees.php
api/entries.php
api/export.php
api/groups.php
api/helpers.php
api/holidays.php
api/holidays_provider.php
api/import.php
api/load.php
api/login.php
api/logout.php
api/positions.php
api/reset.php
api/save.php
api/schema.sql
api/session.php
api/sync.php
api/task_files.php
api/task_files_lib.php
api/tasks.php
api/tasks_links.php
api/tasks_reminders.php
api/tasks_rules.php
api/transport_assignments.php
api/transport_board.php
api/transport_geo.php
api/transport_journal.php
api/transport_lib.php
api/transport_requests.php
api/transport_vehicles.php
api/transport_warnings.php
api/trip_relay.php
api/trips.php
api/upload.php
api/vacation_import.php
data/.htaccess
data/holidays/2026.json
data/holidays/2027.json
data/holidays/2028.json
images/.htaccess
index.html
js/storage.js
js/tasks.js
js/tasks_matrix.js
js/transport.js
js/transport_directory.js
js/transport_form.js
js/transport_geo_round.js
js/transport_map.js
js/transport_registry.js
js/trips.js
js/vendor/leaflet/LICENSE
js/vendor/leaflet/images/layers-2x.png
js/vendor/leaflet/images/layers.png
js/vendor/leaflet/images/marker-icon-2x.png
js/vendor/leaflet/images/marker-icon.png
js/vendor/leaflet/images/marker-shadow.png
js/vendor/leaflet/leaflet.css
js/vendor/leaflet/leaflet.js
upload.php
```

## Миграция и ручной режим

Синтетическая БД из V9 в Git лежит с версией 6, поэтому её копия предварительно доведена до v14 реальным `holidays.php` из `1616e8d`. Затем тот же файл передан через `SC_APP_DB` локальному Web PHP (`php -S 127.0.0.1`) новой версии. Для no-op сравнили строки таблиц и SHA-256 при одинаковом состоянии WAL после checkpoint. Геопрокси проверен отдельно на копии dev-БД; `TRANSPORT_GEO_CONFIG` указывал на scratch-конфиг с пятью loopback URL из документа. Страховочный HTTP(S)-прокси тоже направлен на закрытый loopback-порт, а `no_proxy` исключает loopback. Проверены незакэшированные синтетические входы; `strace -f -e trace=connect` подтвердил адреса соединений. Вывод проверок:

```text
V9 DB shipped version: 6
V9 web-PHP fixture preparation: holidays.php HTTP 401, schema_version=14
GET load.php: HTTP 401, schema_version=14
GET holidays.php #1: HTTP 401, schema_version=16
10 new tables (9 transport + reminders), 3 journal triggers, 2 reminders indexes; existing rows unchanged; integrity_check=ok; foreign_key_check empty
GET holidays.php #2: HTTP 401, schema_version=16, SHA-256 after WAL checkpoint and data unchanged (no-op)
search: HTTP 200 {"success": true, "degraded": true, "reason": "connect_error"}
reverse: HTTP 200 {"success": true, "degraded": true, "reason": "connect_error"}
route: HTTP 200 {"success": true, "degraded": true, "reason": "connect_error"}
strace connect: 5 IPv4/IPv6 attempts, all TCP 127.0.0.1:1; 0 non-loopback attempts
Worktree data/app.db: SHA-256 unchanged
```

## Репетиция отката

[Краткая процедура](T15_ROLLBACK_REHEARSAL.md) · [Вывод](T15_ROLLBACK_REHEARSAL.txt). В синтетическом webroot удалены 24/24 новых файлов и восстановлены 6/6 контрольных старых файлов. БД v16, ACL, вложения, конфиг, фото и `static/` не изменены. Откат БД не репетировался: без одобрения владельца его не выполнять.

## Gate и контроль ПДн

`bash scripts/verify_all.sh` на `b08eeb655f90deb484cd2e019247cbecc8ccd933` (exit 0). `PROGRESS.md` оставлен без изменений: вне разрешённых путей этой карточки.

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     3s
tasks    PASS     66     66     7s
tasksn8n PASS     27     27    26s
remindn8n PASS     59     59     1s
tasksatt PASS     24     24     7s
tasklinks PASS     37     37     7s
tasksrem PASS     80     80     4s
transportdb PASS    117    117     6s
transport PASS    157    157    15s
transportboard PASS     77     77     6s
transportgeo PASS    430    430    14s
tasksui  PASS    400    400    28s
tasksmx  PASS     79     79     7s
taskscal PASS    242    242     9s
director PASS    101    101    17s
emptasks PASS     34     34     3s
tasklinksui PASS    211    211   135s
transportboardui PASS    134    134    86s
transportform PASS    192    192   113s
transportregistry PASS    183    183   112s
transportmap PASS    267    267    97s
transportui PASS    248    248   200s
e51      PASS     23     23     1s
e52      PASS     41     41     0s
hygiene  PASS     19     19     0s
trips    PASS      7      7     4s
tripsform PASS    131    131    65s
tripsstatus PASS    147    147    79s
syntax   PASS      -      -     1s
phplint  PASS     53      -     5s
pii      PASS      -      -     0s
refs     PASS     28     28    30s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43     8s  коммитов 1, с кодом 0, нарушений 0
clean    PASS

GATE: PASS (33 suites)
```

Проектная проверка: `check_no_pii: OK (paths: index.html js api)`.

Отдельная проверка документов: все новые файлы, включая этот отчёт, и добавленные строки двух существующих файлов. Шаблоны: адреса e-mail; литералы ключей/паролей/токенов и маркеры приватных ключей; типовые формы ФИО и фамилии с инициалами. Совпадений: e-mail — 0, секреты — 0, ФИО — 0; значения не выводились. Шаблоны дополняют чтение диффа, а не гарантируют распознавание произвольного формата.

**Команды на проде не выполнялись.** Push и действия на Hostland не выполнялись. Свежая сверка SHA/схемы и проверка исходящего HTTPS на Hostland остаются открыты.
