# V10 «Транспорт» — выкладка на Hostland (квитанция)

| Параметр | Значение |
|---|---|
| Дата | 2026-12-22, 20:55–21:35 MSK (сервер), координатор `software_development_coordinator` |
| Команда | «Деплой» (владелец, 22.12 00:55); доступ восстановлен владельцем 22.12 ~20:50 (панель → ключ `hermes_hostland`) |
| База (до) | V9 `main` = `1616e8d`, `schema_version` = 14, deployment 2026-11-19 — `reports/V9/V9_DEPLOY.md` |
| Релиз (после) | V10: пакет из `f6d25f7` (код = `03250bd`, далее только docs); на момент выкладки `main` = `9f1e3d5`; `schema_version` = 16 |
| Состав | E12R-1–3 (напоминания) + V10 «Транспорт»; миграция 14→16 |
| Docroot | **`~/domenforjob.ru/htdocs/scapp`** (домен `scapp.domenforjob.ru`, с 2026-11-28) — `DEPLOY_HOSTLAND.md` «Каталог сайта» |
| Пакет | `/home/hermes/sc-hostland-deploy.tar.gz`, 66 файлов, md5 `4357012f2f3b1ea958c84c6b43579849`, 474 009 Б; собран по §2 (allowlist), `check_no_pii` OK; состав = V9 (42) + 24 новых = дельта Git `A` 24/24, удалённых 0 |

## 1. Доступ (инцидент до выкладки)

- 00:55 `ssh hostland` → `This account is currently not available.` (аутентификация по ключу проходила, shell аккаунта `/sbin/nologin`). Различающий тест: неверный пароль → `Permission denied`; верный пароль (по документации `hostland-server` того времени) → та же nologin-строка. Вывод: «Доступ по SSH» выключен в панели. Выкладка не начиналась.
- ~20:50 владелец включил доступ в панели → переключатель **стёр `authorized_keys`** (остался только RSA веб-терминала) и сбросил пароль → `Permission denied`. Владелец восстановил строку ключа через веб-терминал панели с опциями `from="138.124.68.206",no-port-forwarding,no-agent-forwarding,no-X11-forwarding,pty,user-rc`; обновлён навык `devops/hostland-server` (п.9–13) и `DEPLOY_HOSTLAND.md` §0.
- Итог: вход только по ключу через алиас `hostland`; `uid=7188(host1882970)`, `/bin/bash`.

## 2. Инцидент: пакет попал в недействительный каталог

Причина — устаревший путь `~/host1882970.hostland.pro/htdocs/www` во всех процедурах `DEPLOY_HOSTLAND.md` (домен перенесён 28.11, путь не обновлён). Проба-гейт §13.7 в старом каталоге дала **ложный PASS** (там нетронутая копия V9 с БД по 28.11: md5 6/6, `schema_version`=14, `audit_log`=155).

Выполнено по порядку: бэкапы старого каталога (`STAMP 2026-12-22-2101`) → репетиция на копии (OK) → scp → §4 шаги 2–6 в старый каталог → триггер `holidays.php` → **миграция не выполнилась** (schema 14 → 14). Диагностика: сайт отдаёт V9 (`/` md5 `9d53af4d…` = `1616e8d`), новых файлов нет (404) → обслуживается другой docroot. Найден: `~/domenforjob.ru/htdocs/scapp` (копия приложения с активной БД: `tasks`=98 против 52 в старой). Владелец подтвердил.

Последствия для живого сайта: **нет** — запросы шли в старый код + старую копию БД, миграция не запускалась. Старый каталог возвращён в V9 по §13.7: код-бэкап `code-2026-12-22-2101.tar.gz` развёрнут обратно, 24 добавленных пути удалены, `js/vendor/` удалён; md5 6/6 = V9 `1616e8d`, БД не тронута (14 / `audit_log`=155). Процедура исправлена: во все блоки внесён настоящий docroot, в пробу-гейт добавлена проверка «md5 отдаваемого `/` = md5 `index.html` в `$WWW`» (§4 шаг −1, §13.7).

## 3. Проба-гейт (§13.7) на настоящем docroot

`~/domenforjob.ru/htdocs/scapp`, 21:06 MSK: md5 6/6 (`index.html` `9d53af4d…`, `js/tasks.js` `f74d763b…`, `api/tasks.php` `3608d691…`, `api/tasks_links.php` `d3e37f72…`, `api/db.php` `e116df2f…`, `api/schema.sql` `2a17c569…`) = `git show 1616e8d:<путь>`; `schema_version`=14; `integrity_check`=ok; FK 0; WAL 0. Счётчики до: `audit_log`=181 `employees`=41 `groups`=8 `positions`=53 `schedule_entries`=1651 `sync_log`=10010 `task_assignees`=134 `task_attachments`=4 `task_checklist`=61 `task_links`=15 `task_occurrences`=48 `tasks`=98 `trip_participants`=5 `trip_requests`=4 `trips`=3 `users`=3. Последняя audit-запись 22.12 19:48 MSK (приложение активно). → **PASS**.

## 4. Бэкапы (§13.7, раздельные) — `~/backups`, `STAMP 2026-12-22-2112`

| Что | Файл | Контроль |
|---|---|---|
| БД (SQLite `.backup`) | `app-2026-12-22-2112.db`, 1 638 400 Б | `integrity_check`=ok, `schema_version`=14, счётчики = живые |
| Код (без данных) | `code-2026-12-22-2112.tar.gz`, 44 записи, 290 551 Б | контроль: нет `data/app.db*`, `task_files`, `images/`, `static/`, `transport_geo.config.php` |
| Вложения | `task_files-2026-12-22-2112.tar.gz`, 6 записей | — |
| ACL | `~/acl-before.txt` (14 строк: базовые права, записей веб-юзера нет — `data/` и `app.db` принадлежат `host1882970`) | после выкладки `diff` пуст |

Бэкапы старого каталога `STAMP 2026-12-22-2101` (`app-…db`, `code-…tar.gz`, `task_files-…tar.gz`) сохранены — использованы для его возврата в V9.

## 5. Репетиция миграции на копии реального бэкапа

`app-2026-12-22-2112.db` → локальная копия (700/600, `shred` после). `SC_APP_DB=<копия> php -S 127.0.0.1:18112 -t <репо>`: `GET /api/holidays.php` → 401; `load.php` → 401 (auth до migrate); `transport_vehicles.php` → 401. После: `schema_version`=16, `integrity_check`=ok, FK 0, +37 объектов / −0 (таблицы `transport_bases vehicles transport_driver_pool transport_requests transport_assignments assignment_crew assignment_stops geo_cache transport_journal task_reminders`, 3 триггера `trg_transport_journal_*`, 11 индексов + 2 у `task_reminders`); существующие таблицы без изменений, кроме `audit_log` 181 → 106 (retention 7 дней: `cleanupAuditLog` `api/db.php:883-895`, `audit_cleanup` `api/helpers.php:304-312` — записи старше 15.12 удалены); повторный запрос — no-op (md5 файла до/после равен).

## 6. Выкладка

scp пакета → md5 на сервере `4357012f…` (совпал) → §4 шаги 2–6 в `~/domenforjob.ru/htdocs/scapp`: распаковано 66 файлов; скопированы `api/`, `index.html`, `js/`, `upload.php`, `data/.htaccess`, `data/holidays/` (`images/.htaccess` не копировался — R1-02); служебных/тестовых файлов на сервере нет (`api/*_test.php`=0, `docs/` нет); chmod только кодовые пути, ошибок прав 0; **ACL data/images не изменились**; служебные пути 8/8 → 403/404 (`debug_token`, `smoke_test`, `init_db`, `seed_positions`, `E8_SYNC.md` → 403; `tasks_test`, `tasks_n8n_test`, `/docs/API_DOCUMENTATION.json` → 404). `api/`=39 php (29 + 10 новых), `js/`=18 файлов, `js/vendor/leaflet/`=4.

## 7. Миграция (§13.1)

`GET https://scapp.domenforjob.ru/api/holidays.php` (анонимно, с сервера) → **401** `{"error":"unauthorized"}`; `schema_version` **14 → 16**. Проверка §13.1: `transport_assignments transport_bases transport_driver_pool transport_journal transport_requests` + `assignment_crew assignment_stops geo_cache task_reminders vehicles`; триггеры `trg_transport_journal_no_delete/no_replace/no_update`; `integrity_check`=ok; FK 0. Счётчики после = до, кроме `audit_log`=106 (retention, как в репетиции). Все новые таблицы = 0.

Файлы: 65/65 md5 пакета = `git HEAD` (`images/.htaccess` вне проверки по R1-02).

## 8. Проверка после выкладки (с сервера, анонимно)

| Проверка | Ожидание | Результат |
|---|---|---|
| §10 анонимная матрица (19 строк: `/` 200, `holidays.php` 401, служебные 403/404, `tasks.php` 401, фото 200, `session.php` 200 без `X-Powered-By`, `/data/app.db` 403, `task_files.php` 401, вложения закрыты) | все OK | **19/19 OK** |
| §13.6 анонимные строки: `transport_vehicles.php`, `transport_geo.php` → 401; `transport_db_test/test/geo_test.php` → 403/404; `/data/transport_geo.config.php` → 403 | все OK | **6/6 OK** |
| V10 эндпоинты: `transport_requests/board/journal.php`, `tasks_reminders.php` → 401 | 401 | 4/4 OK |
| `transport_assignments.php` GET → 405, `transport_warnings.php` → 404 | по коду: 405 `method_not_allowed` (`api/transport_assignments.php:517-519`, чтение через `transport_requests.php`), 404 для библиотеки (`api/transport_warnings.php:7,32-34`) | OK (by design) |
| V10 статика: `transport.js`, `transport_map.js`, `leaflet.js/.css`, `marker-icon.png` | 200 | 5/5 OK |
| `Referrer-Policy` на `/` | пусто/отсутствует — OK (§13.5) | отсутствует — OK |
| Отдача = Git: `/` `818d0e0b…`, `/js/transport.js` `c14415d9…`, `/js/tasks.js` `6e2a4b27…` | = `git show HEAD:` | совпало; 7 transport-тегов в `index.html` |
| ПДн в отдаваемом `/` (`check_no_pii.sh -`) | exit 0 | OK |
| БД: `schema_version`, integrity | 16 / ok | 16 / ok, WAL 0; `app.db` `host1882970` 644, `data/` `host1882970` 755 |

**Не проверено координатором (нужны учётные данные / UI) — за владельцем:** §13.6 ролевые строки (admin: вкладка «Транспорт» → база → ТС → заявка → назначение → «На карте»; supervisor_zone0; viewer), §4 чек-лист п.6 (логин + сохранение — запись веб-юзера в `app.db`), §13.4 egress-check на Hostland, §13.3 `data/transport_geo.config.php` (на сервере **отсутствует** — карта в ручном режиме до создания).

## 9. Откат (§13.7, два независимых)

- Код: удалить 24 пути `A` (`git diff --name-status 1616e8d..f6d25f7 -- index.html upload.php js api data/holidays | grep -v _test`), восстановить 5 `M` (`index.html`, `js/tasks.js`, `api/tasks.php`, `api/db.php`, `api/schema.sql`) из `code-2026-12-22-2112.tar.gz`; `api/tasks_links.php` не трогать.
- БД: только с остановкой записи и явного одобрения владельца — `.restore` из `app-2026-12-22-2112.db` теряет записи после 21:12 MSK 22.12.
- Проба-гейт перед откатом: `schema_version`=16 и md5 отдаваемого `/` = `818d0e0b…`.

## 10. Остатки и находки

- Старый каталог `~/host1882970.hostland.pro/htdocs/www` — копия V9 (восстановлена), с устаревшей БД по 28.11 (ПДн). Не обслуживается. **Решение владельца:** удалить или оставить.
- В `data/` обоих каталогов лежат `app.db.backup.20260822_{164413,170853,172922}` (по 1 163 264 Б, август) — старые бэкапы, не трогал.
- В корне `htdocs/scapp/` — лишние `load.php` (6 738 Б) и `save.php` (28 271 Б), вне пакета, происхождение неизвестно (не запрашивались по HTTP, не трогал). Рядом `htdocs/www/`, `htdocs/test/`. **Решение владельца.**
- `~/backups`: `www-pre-v62…v9` (ноябрь) — сохранены; `~/acl-before.txt`/`acl-after.txt` — от этой выкладки. Служебных файлов в `/tmp` и пакета в `~` не осталось.
- Документация исправлена в этой выкладке: `DEPLOY_HOSTLAND.md` (§0 доступ — владелец; docroot в 9 блоках; проверка docroot в проба-гейте), навык `devops/hostland-server` (раскладка, п.9–13).

## 11. Действия владельца после выкладки

1. Ctrl+F5 на `https://scapp.domenforjob.ru/` → вкладка «Транспорт»; пройти ролевые строки §13.6.
2. `data/transport_geo.config.php` с настоящим `contact_email` (§13.3) — до этого карта в ручном режиме.
3. Egress-check §13.4 (скрипт `scripts/spike/v10_t4_egress_check.php`, токен задать, файл удалить после).
4. E12: credentials n8n и активация workflow `tasks-remind` (не блокировало выкладку).
5. Пароль аккаунта нигде не использовался (доступ по ключу); если вводился в панели/чате ранее — сменить.
6. Одобрение правки `AGENTS.md:158` — патч `reports/V10/FIN_AGENTS_patch.md` (всё ещё ждёт).
