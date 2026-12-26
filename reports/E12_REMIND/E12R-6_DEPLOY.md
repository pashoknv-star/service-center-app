# E12R-6 — выкладка на Hostland (квитанция)

| Параметр | Значение |
|---|---|
| Дата | 2026-12-26, серверный `STAMP 20261226-1151` (11:51 MSK по часам сервера), координатор `software_development_coordinator` |
| Команда | «по завершению гейта Деплой» (владелец, 26.12), затем «продолжай» |
| База (до) | код прода = `f6d25f7` (V10 + E12R-1/3, выкладка 22.12 — `reports/V10/V10_DEPLOY.md`), `schema_version` = 16 |
| Релиз (после) | `main` = `6fd441b` (код = `a85d162`; после — только docs), `schema_version` = 16 (без миграции) |
| Состав | **только `js/tasks.js`** — «свой cron» в формате «ЧЧ:ММ ДД.ММ.ГГГГ» (E12R-6, `t_50ea27f8`); `git diff --stat f6d25f7..a85d162 -- index.html js api upload.php data/holidays` = 1 файл, +77/−13 |
| Docroot | `~/domenforjob.ru/htdocs/scapp` (домен `scapp.domenforjob.ru`) |
| Пакет | `/home/hermes/sc-hostland-deploy-e12r6.tar.gz` → на сервере `~/sc-hostland-deploy.tar.gz` (удалён после распаковки); 66 файлов, 476 209 Б, md5 `61ff7bbb4552b409da21bcd5234e4409`; собран по §2 (allowlist) из чистого дерева `a85d162`, `check_no_pii` OK; **состав идентичен пакету V10** (`diff` списков пуст — code-only релиз) |

## 1. Условие деплоя и гейт

- Первый полный гейт (02:16–02:35, незакоммиченное дерево): 33/34 PASS, `tasksui` 478/478; единственный красный — `clean`, причина: два файла отчёта, записанные в репозиторий во время прогона (сьют сравнивает `git status` до/после). Ни один сьют артефактов не оставил.
- Повторный полный гейт на закоммиченном `a85d162` (02:42–03:01): **`GATE: PASS (33 suites)`, 34/34**, `clean` PASS, `refs` 28/28, `tasklink` 43/43 («коммитов 2, с кодом 1, нарушений 0»). Полные таблицы — `reports/E12_REMIND/E12R-6_REPORT.md`.
- Push выполнен до выкладки: `main` = `origin/main` = `6fd441b`.

## 2. Проба-гейт (только чтение, до выкладки)

`ssh -o BatchMode=yes hostland` → shell `/bin/bash`. Пакетные пути на сервере vs `git show f6d25f7:<путь>`: **65/65 совпало** (`js/vendor/leaflet/LICENSE` не входил в пробу — добавлен в проверку после выкладки). `schema_version`=16, `integrity_check`=ok, FK 0. Отдача: `/` md5 `818d0e0b…` = `index.html` на диске = `f6d25f7`; `/js/tasks.js` `6e2a4b27…` = `f6d25f7` → обслуживается именно `htdocs/scapp`, прод = `f6d25f7` по байтам. Счётчики «до» (проба): `tasks`=105, `task_reminders`=8, `audit_log`=169, `schedule_entries`=1669, `sync_log`=10001 … → **PASS**.

## 3. Бэкапы — `~/backups`, `STAMP 20261226-1151`

| Что | Файл | Контроль |
|---|---|---|
| БД (SQLite `.backup`) | `app-20261226-1151.db`, 1 638 400 Б | `integrity_check`=ok, `schema_version`=16 |
| Код (без данных) | `code-20261226-1151.tar.gz`, 71 запись, 480 389 Б | контроль: нет `data/app.db*`, `task_files`, `images/`, `static/`, `transport_geo.config.php`; `js/tasks.js` внутри = `6e2a4b27…` (pre-E12R-6) |
| Вложения | `task_files-20261226-1151.tar.gz` | — |
| ACL | `~/acl-before.txt` / `~/acl-after.txt` (14 строк, 270 Б) | `diff` пуст — **ACL data/images не изменились** |
| Счётчики | `~/counts-before-20261226-1151.txt` / `~/counts-after-20261226-1151.txt` (29 таблиц) | идентичны |

## 4. Выкладка (§4, код без миграции и шага с данными)

md5 пакета на сервере `61ff7bbb…` = локальному → распаковано 66 файлов в `/tmp/scnew` → скопированы `api/`, `index.html`, `js/`, `upload.php`, `data/.htaccess`, `data/holidays/` (`images/.htaccess` не копировался — R1-02) → `/tmp/scnew` и пакет удалены → служебных файлов нет (`api/*_test.php`=0, `docs/` нет) → chmod только кодовых путей (`api`, `data/holidays`, `js`, `index.html`, `upload.php`); `data/app.db` `host1882970` 644, `data/` 755 — не тронуты. Сразу после копирования: отдача `/` `818d0e0b…` = диск (без изменений), отдача `/js/tasks.js` `5978b85a…` = диск = HEAD.

## 5. Проверка после выкладки

| Проверка | Ожидание | Результат |
|---|---|---|
| md5 развёрнутых файлов пакета (66) vs `git HEAD` (`a85d162`) | 66/66 | **66/66** (включая `js/vendor/leaflet/LICENSE`) |
| Отдача = Git: `/js/tasks.js` | `5978b85a…` | совпало; маркер формата `ЧЧ:ММ ДД.ММ.ГГГГ`/`customToCron`/`cronToCustom` — 8 вхождений |
| Отдача `/` | `818d0e0b…` (не менялся) | совпало |
| §4 шаг 6: служебные пути 8/8 | 403/404 | 8/8 OK (`debug_token`, `smoke_test`, `init_db`, `seed_positions`, `E8_SYNC.md` → 403; `tasks_test`, `tasks_n8n_test`, `/docs/…` → 404) |
| §10 анонимная матрица (19 строк + `tasks_reminders.php` 401) | все OK | **20/20 OK** (с машины координатора; IP-ограничений нет: `/` → HTTP/2 200); фото `photo_…webp` → 200; `X-Powered-By` отсутствует; `/` без ПДн (`check_no_pii.sh -` exit 0) |
| Статика | 200 | `tasks.js`, `transport.js`, `leaflet.js` — 3/3 |
| ACL `data/` и `images/` | без изменений | `diff` пуст |
| БД | schema 16, integrity ok, FK 0, счётчики = бэкапу | schema=16 integrity=ok fk=0; все 29 таблиц «до» = «после» (`audit_log` 169 = 169) |
| Остатки на сервере | нет пакета/`/tmp/scnew` | пакет и `/tmp/scnew` удалены |

**Не проверено координатором (нужны учётные данные прода):** ввод «свой cron» в форме на живом сайте (`10:30 25.12.*` → cron-строка `30 10 25 12 *` и превью с годами). Локально это проверено в реальном Chromium 1280/375 с сохранением во временную БД (`reports/E12_REMIND/E12R-6_REPORT.md`).

## 6. Откат (§13.7, код)

Только код, БД не трогалась (миграции нет, счётчики неизменны — восстановление БД не требуется):

```bash
WWW=~/domenforjob.ru/htdocs/scapp
tar -xzOf ~/backups/code-20261226-1151.tar.gz ./js/tasks.js > $WWW/js/tasks.js && chmod 644 $WWW/js/tasks.js
md5sum $WWW/js/tasks.js   # ожидание: 6e2a4b27d09dfd75ee0133b1f019f7fb (f6d25f7)
```

Полный откат по желанию: `sqlite3 $WWW/data/app.db ".restore '/home/host1882970/backups/app-20261226-1151.db'"` — только с остановкой записи и явного одобрения владельца (теряет записи после STAMP).

## 7. Остатки

- Сервер: `~/backups/app-20261226-1151.db`, `code-20261226-1151.tar.gz`, `task_files-20261226-1151.tar.gz` — **сохранены** (путь отката); `~/acl-before.txt`, `~/acl-after.txt`, `~/counts-*-20261226-1151.txt` — служебные, удалить по слову владельца. Старые `www-pre-v6…v9` не трогал.
- Локально: `/home/hermes/sc-hostland-deploy-e12r6.tar.gz` и `.lst` (плюс предыдущий `sc-hostland-deploy.tar.gz`/`.lst` от V10) — удалить по слову владельца.
- `AGENTS.md:33` (tasksui 400→478) — патч `reports/E12_REMIND/E12R-6_AGENTS_patch.md` **ждёт одобрения владельца**: запись в `AGENTS.md` заблокирована таймаутом approval.

## 8. Действия владельца

1. Ctrl+F5 на `https://scapp.domenforjob.ru/` → «Задачи» → форма задачи → «+ Добавить напоминание» → «свой cron»: ввод `10:30 25.12.*` → под полем `30 10 25 12 *` и «Ближайшие: 25.12.2027 10:30, …».
2. Решение по году: сейчас `25.12.2026` ≡ `25.12.*` (ежегодно). Если нужно иначе — отдельная задача.
3. Одобрить патч `AGENTS.md` (или дать «внеси»).
4. Сказать, удалить ли остатки (§7).
