# V10 — точка возобновления (Транспорт)

Статус: фаза V10-A запущена по «Старт» владельца 2026-11-21. «Деплой» НЕ получен — перезапуск никогда не деплоит. Фазы B–D — только по новому «Старт». Владелец (2026-11-21): при rate limit возобновить работу в 05:00 (+05). Правило для supervisor_zone0 (правит свои заявки и заявки supervisor_zone1) подтверждено владельцем 2026-11-21.

## Карточки и worktree

| Задача | Kanban | Воркер | Worktree / ветка |
|---|---|---|---|
| V10-T1 схема v15, ТС, базы, пул, перенос, журнал | t_6dec04ad | sd_worker_01 | /home/hermes/wt/v10-t1 · v10-t1-schema |
| V10-T2 сьют transport | t_b5a12b80 | sd_worker_02 | /home/hermes/wt/v10-t2 · v10-t2-tests |
| V10-T3 ADR_DB | t_0a20de21 | sd_worker_03 | /home/hermes/wt/v10-t3 · v10-t3-adr |
| V10-T4 SPIKE_MAP | t_b43cd4e8 | sd_worker_04 | /home/hermes/wt/v10-t4 · v10-t4-map |

Спеки: `reports/V10/specs/` (00_COMMON, CONTRACT, T1..T4). Main при старте: 30af063.

## Состояние на 2026-11-21 (фаза A принята, фаза B запущена)

Фаза A принята: T1–T4 + T1b влиты, полный гейт на main PASS (23 сьюта, 89e3171), main запушен. «Старт» на фазу B получен владельцем (условие: после T1b, гейта, push). Деплой НЕ запрошен.

Фаза B (спеки `reports/V10/specs/T5..T8_*.md`, worktree от 89e3171):

| Задача | Kanban | Воркер | Worktree / ветка |
|---|---|---|---|
| V10-T5 API заявок/назначений/предупреждений | t_a8604210 | sd_worker_03 | /home/hermes/wt/v10-t5 · v10-t5-api |
| V10-T6 API доски + журнал (чтение) | t_9ee15e9a | sd_worker_01 | /home/hermes/wt/v10-t6 · v10-t6-board |
| V10-T7 геопрокси + Leaflet | t_6cef1438 | sd_worker_04 | /home/hermes/wt/v10-t7 · v10-t7-geo |
| V10-T8 вкладка/доска UI (после T6, parent) | t_c626702a | sd_worker_02 | /home/hermes/wt/v10-t8 · v10-t8-ui |

Приёмка T5: сьют `transport` зелёный (157) БЕЗ правки api/transport_test.php; координатор переносит `transport` из OPT_SUITES в ALL_SUITES. T8 стартует после принятия T6 (при слиянии T6 — обновить ветку v10-t8-ui: `git -C /home/hermes/wt/v10-t8 merge main`). После приёмки всех четырёх — полный гейт на main, push, ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу C. Открыто для владельца до деплоя: реальный e-mail для User-Agent геопрокси (заглушка OWNER_EMAIL_TO_BE_SET), проверка исходящего HTTP на Hostland (SPIKE_MAP §7).

## Фаза B закрыта (2026-11-21 18:40)

T5, T6, T7, T8 приняты и влиты; полный гейт на main (0c75511) — `GATE: PASS (27 suites)`, tripsform 131/131; main запушен. Проба журнала на schema.sql main: REPLACE/REPLACE INTO/OR IGNORE/upsert/UPDATE/DELETE — отказ. ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу C (T9–T12). Деплой НЕ запрошен. Открыто для владельца до деплоя: e-mail для User-Agent геопрокси (OWNER_EMAIL_TO_BE_SET), проверка исходящего HTTP на Hostland, согласие с условиями OSM/Nominatim/OSRM.

## Фаза C запущена («Старт» владельца 2026-11-21, после закрытия B)

Спеки: `reports/V10/specs/T9..T11_*.md` + `CONTRACT_UI.md`; worktree от cf9dc1d.

| Задача | Kanban | Воркер | Worktree / ветка |
|---|---|---|---|
| V10-T9 форма (transportform) | t_41a42d31 | sd_worker_02 | /home/hermes/wt/v10-t9 · v10-t9-form |
| V10-T10 окно «На карте» (transportmap) | t_a219c13b | sd_worker_04 | /home/hermes/wt/v10-t10 · v10-t10-map |
| V10-T11 реестр/справочник/журнал (transportregistry) | t_91d2f9fc | sd_worker_01 | /home/hermes/wt/v10-t11 · v10-t11-registry |

T12 (сьют `transportui`, sd_worker_03) — НЕ создана: создаётся вручную после приёмки и слияния T9–T11 (worktree от нового main, `scripts/test_transport_ui.js`, ≥130 проверок, интеграция T9+T10+T11). Конфликты в index.html (соседние `<script>`) и verify_all.sh (BASELINE/ALL_SUITES) при слиянии — механически, сохраняя всё. После T12: полный гейт, push, ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу D. Деплой НЕ запрошен.

## Статус фазы C (обновлено)

T9 принята и влита в main (4b68e52, AGENTS e83cdaf). T11 завершена воркером, но после слияния main→v10-t11-registry (19c4cb9) сьют transportregistry красный 151/152 (клик по заявке у admin открывает форму T9) — доработка **V10-T11b `t_46cbdc45`** (sd_worker_01, тот же worktree v10-t11). После её приёмки: слить v10-t11-registry в main, применить `reports/V10/T11_AGENTS_patch.md`. T10 `t_a219c13b` (sd_worker_04) в работе. Затем T12 (sd_worker_03) на свежем main, полный гейт, push, остановка до «Старт» на фазу D.

## Статус фазы C (2026-11-22 11:15)

T9, T10, T11 (+T11b) приняты и влиты; патчи AGENTS.md применены; полный гейт на main 0de71d1: все 27 сьютов PASS (transportmap 267, transportregistry 183, transportform 184); main запушен (6a31229). Осталась **V10-T12 `t_a75db491`** (sd_worker_03, worktree /home/hermes/wt/v10-t12 · v10-t12-ui, спека specs/T12_ui_integration_suite.md; код приложения не менять, дефекты — красными тестами и kanban block). После приёмки T12: патч AGENTS.md, полный гейт, push, ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу D (T13–T15). Деплой НЕ запрошен.

## T12 заблокирована дефектом (2026-11-22 12:30)

T12 (`t_a75db491`, ветка v10-t12-ui, коммит a141a4b, 248 проверок, мутации 23/23) готова, но 2 проверки красные: дефект D1 (P3) — фокус после «Применить к точке» уходит на body. Решение координатора: чинить в приложении отдельной задачей **V10-T9b `t_9de7936e`** (sd_worker_02, worktree /home/hermes/wt/v10-t9b · v10-t9b-focus). После приёмки T9b: слить в main, обновить v10-t12-ui (`git -C /home/hermes/wt/v10-t12 merge main`), прогнать `transportui` (ожидается 248/248), слить T12, применить `reports/V10/T12_AGENTS_patch.md`, полный гейт, push, закрыть карточку T12, ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу D.

## БЛОК: отказ провайдера у воркеров (2026-11-22 12:42)

T9b `t_9de7936e` (sd_worker_02) упала: `terminal_provider`, exit 78, HTTP 403 «Your account can't receive replies from Claude right now» (Anthropic Verification Portal). Ошибка детерминированная — повторять без исправления учётной записи/ключа нельзя. В worktree /home/hermes/wt/v10-t9b осталась НЕЗАКОММИЧЕННАЯ работа воркера (js/transport_form.js +16, scripts/test_transport_form.js +46, verify_all.sh, T9b_RED/GREEN в reports/V10) — не трогать checkout/reset/stash. T12 `t_a75db491` blocked (D1) ждёт T9b. После исправления доступа владельцем: `hermes kanban unblock t_9de7936e` с комментарием RESUME (продолжить по git diff, закоммитить, отчёт), затем план из раздела «T12 заблокирована дефектом».

## Фаза C закрыта (2026-12-06 14:15)

T9b (D1) и T12 приняты и влиты (4be1372, d3b4ee2), патчи AGENTS.md применены (cdb8b4d). Полный гейт на main 2026-12-06: все сьюты PASS (transportui 248, transportform 192, transportmap 267, transportregistry 183, transportboardui 134), кроме tripsform под нагрузкой (122/131 в полном прогоне, 131/131 отдельно — известный флейк, см. ADR_DB/T3). Карточки T12 и T9b закрыты, worktree V10 удалены. ПОЛНАЯ ОСТАНОВКА до «Старт» на фазу D (T13 приёмка ядра, T14 приёмка карты/журнала, T15 DEPLOY_HOSTLAND.md + docs/ROLES.md + отчёт готовности). Деплой НЕ запрошен. До деплоя нужны от владельца: e-mail для User-Agent геопрокси (OWNER_EMAIL_TO_BE_SET), проверка исходящего HTTP на Hostland, согласие с условиями OSM/Nominatim/OSRM.

## Фаза D запущена («Старт» владельца 2026-12-06)

Владелец 2026-12-06: условия OSM/Nominatim/OSRM приняты (запасной вариант — BL-11 в бэклоге); e-mail проекта для User-Agent — в комментарии карточки T15 (в git НЕ записывать; владелец вписывает в `data/transport_geo.config.php` на сервере при деплое); адрес приложения `https://scapp.domenforjob.ru` (уже везде актуален).

| Задача | Kanban | Воркер | Worktree / ветка |
|---|---|---|---|
| V10-T13 приёмка ядра | t_9555810d | sd_worker_04 | /home/hermes/wt/v10-t13 · v10-t13-accept |
| V10-T14 приёмка карты/геопрокси/журнала | t_a4b4ca2c | sd_worker_03 | /home/hermes/wt/v10-t14 · v10-t14-accept |
| V10-T15 DEPLOY_HOSTLAND.md, ROLES.md, DEPLOY_READINESS.md | t_bfc52808 | sd_worker_02 | /home/hermes/wt/v10-t15 · v10-t15-docs |

(T14 отдана sd_worker_03 вместо sd_worker_01 из плана: sd_worker_01 автор T6, приёмщик ≠ автор.) Приёмщики код приложения не правят; P0/P1 → `kanban block`. После приёмки: слить ветки, заполнить статусы T13/T14 в DEPLOY_READINESS.md, полный гейт, push, ПОЛНАЯ ОСТАНОВКА. Деплой — только по «Деплой».

## Шаги при перезапуске

1. `hermes kanban list | grep V10`, `git -C ~/service-center-app log --oneline -5`, `git worktree list`, для каждого worktree `git -C <wt> status -sb` и `git -C <wt> log --oneline main..HEAD`.
2. Задача здорова (`running` с новыми heartbeat) или уже `done`/`review` — ничего не перезапускать; `done`/`review` принимать по пункту 5.
3. Задача `blocked`/упала по провайдеру (429/402/400, `gave_up`, в конце `hermes kanban log <id>` — ошибка провайдера): сначала инфраструктура (`hermes gateway status`, dispatcher). Затем сверить worktree с недоделанным (`git diff --stat`, без checkout/reset/stash), оставить комментарий на английском: `RESUME: continue from partial work; NO checkout/reset/stash; start by reading git diff; finish remaining AC + gate + report + commit; on provider failure block, never complete.` и `hermes kanban unblock <id> --reason "scheduled resume 05:00"`. Через ~2 мин убедиться, что есть новый `running` run и свежие heartbeat; не докладывать «возобновлено» только по статусу.
4. Не дублировать карточки; не создавать задачи фаз B–D.
5. Приёмка завершённой задачи — только по `git diff` ветки, `bash scripts/verify_all.sh` в её worktree (`GATE: PASS`, таблица целиком) и отчёту. Проверить, что артефакты существуют: T1 — `reports/V10/T1_REPORT.md`, `T1_RED_run_before_fix.txt`; T2 — `T2_REPORT.md`, `T2_RED_run_before_impl.txt`; T3 — `ADR_DB.md`; T4 — `SPIKE_MAP.md`. Ложный `done` после сбоя провайдера (в диффе одни планы) не принимать — доделывающая задача тому же воркеру. Принятые ветки сливать в main `--no-ff` сразу после приёмки (конфликты `BASELINE`/`ALL_SUITES` — механически, сохраняя все сьюты); после слияния T1 прогнать сьют `transport` T2 против реального API T1 и записать расхождения контракта.
6. Когда все четыре приняты: полный гейт на main, `git status --porcelain` чист, `git worktree remove` и удалить ветки, push main (правило проекта: push после принятой фазы), статус владельцу, ПОЛНАЯ ОСТАНОВКА до «Старт».
7. Статус владельцу — одной строкой в Telegram (`timeout 30 hermes send --to telegram "..."`, отдельным вызовом).

## Запрещено

Деплой; push до приёмки фазы; правка воркерами `AGENTS.md`; правка `staff_project/Roadmap доработок (обновлён).xlsx` без одобрения владельца; запись в `data/app.db`; вопросы владельцу в автономном запуске (вместо вопроса — комментарий в карточке и пометка в отчёте).

## План завершения (2026-12-21) — «Старт» получен 22:46; этап 0 выполнен, этап 1 запущен

Карточки этапа 1 (спеки `reports/V10/specs/FIN_*.md`, коммит `d1ad64a`): **V10-FIN-1 `t_2dfb0b51`** — sd_worker_02, worktree `/home/hermes/wt/v10-fin1`, ветка `v10-fin-gate` (старт `90305bb`); **V10-FIN-2 `t_f93a54ee`** — sd_worker_01, `/home/hermes/wt/v10-trip-rootfix`, `v10-trip-rootfix` (`4365fd8`); **V10-FIN-3 `t_cda93691`** — sd_worker_04, `/home/hermes/wt/v10-t15`, `v10-t15-docs` (`7668f41`). Этап 0: диагностическая цепочка архивирована (6 карточек), патч tripsform predispatch → `reports/V10/FIN_tripsform_predispatch_patch.diff`, T14 слит в main (`532f8cd`), main = `d1ad64a`.

**Итог 22.12 00:45 — фаза D принята координатором, ждёт «Деплой».** FIN-2 принята (#305; `ec8bc2c` — harness-only fix, P3 ×1 → BL-01), FIN-3 принята (#306; база V9 `1616e8d`/14, релиз E12R+V10, проба-гейт §4 шаг −1, откат 24 A / 5 M), FIN-1 принята (#307; изоляция корректна, гипотеза «зелёный под нагрузкой» опровергнута — вращающийся набор браузерных сютов, каждый зелёный отдельно). Все ветки слиты: `d4fa511`, `e451e1e`, `03250bd`. **Финальный полный гейт на `main` `03250bd` на тихом хосте: GATE: PASS (33 suites), 0 WARN** — `reports/V10/FIN_final_gate_main_03250bd.txt`. Worktrees/ветки V10 удалены, `main` запушен, T15b `t_4eef1cfe` закрыта. Дальше — **только по «Деплой»**: §4 `DEPLOY_HOSTLAND.md` (шаг −1 проба-гейт: md5 6/6 для `1616e8d` + `schema_version` 14, иначе СТОП) → бэкапы → пакет по allowlist → миграция 14→16 → проверки → `V10_DEPLOY.md`. Открыто: патч `AGENTS.md:158` (`reports/V10/FIN_AGENTS_patch.md`) ждёт согласия владельца; перед деплоем от владельца: egress-check на Hostland, `data/transport_geo.config.php` на сервере, SSH; для E12 — credentials n8n и активация `tasks-remind` (не блокирует выкладку). Архивирование карточек фазы — после приёмки релиза владельцем.

**ИТОГ 22.12 21:35 MSK — V10 ВЫЛОЖЕНА НА ПРОД.** `schema_version` 14→16 в `~/domenforjob.ru/htdocs/scapp` (настоящий docroot с 28.11; старый `host1882970.hostland.pro/htdocs/www` недействителен — пакет попал туда по устаревшему пути в документации, живому сайту не навредил и возвращён в V9 по §13.7). Проба-гейт PASS (теперь с проверкой docroot), бэкапы `STAMP 2026-12-22-2112` (`app-…db`, `code-…tar.gz`, `task_files-…`), репетиция на копии OK (retention `audit_log` 181→106 — штатно), §4 шаги 2–6 OK (ACL без изменений), `holidays.php` → 401 и 14→16, md5 65/65 = HEAD, матрица §10 19/19 + §13.6 6/6, ПДн 0. Квитанция `reports/V10/V10_DEPLOY.md`. Документация исправлена (docroot + проверка в пробе-гейте; навык `hostland-server`, п.9–13). **Открыто (владелец):** приёмка релиза — ролевые строки §13.6, egress-check §13.4, `transport_geo.config.php` §13.3, Ctrl+F5; n8n credentials + `tasks-remind`; `AGENTS.md:158` патч; решение по старому каталогу с устаревшей БД и по лишним `load.php`/`save.php` в корне `scapp/`. Координатор: СТОП до «Старт».

**«Деплой» получен 22.12 00:55 — заблокирован на шаге 2 (читающий probe): у аккаунта нет shell.** `ssh hostland` (serv18.hostland.ru:1024, user host1882970): publickey OK, ключ `pty user-rc`, на любую команду сервер отвечает `This account is currently not available.` (оболочка nologin; 19.11 shell работал). Доказано различающим тестом (01:20): документированный способ из навыка `hostland-server` (пароль через `sshpass`, `PubkeyAuthentication=no`) — верный пароль даёт ту же nologin-строку, неверный → `Permission denied`; PTY — то же. Итог: креды в порядке, «Доступ по SSH» выключен в панели Hostland — включить может только владелец. Сайт жив (HTTP/2 200). Без SSH нет `.backup`/код-бэкапа/снимка ACL → нет отката → выкладка не начата, миграция не триггерилась, на прод ничего не менялось. Готово к продолжению: пакет `/home/hermes/sc-hostland-deploy.tar.gz` (66 файлов, md5 `4357012f2f3b1ea958c84c6b43579849`, из `f6d25f7`, ПДн OK, +24 = дельта A 24/24 против V9), список `/home/hermes/sc-hostland-deploy.lst`, probe-скрипт `cache/scratch/v10_deploy_probe.sh` (проба-гейт §13.7 + счётчики), скрипт сборки `cache/scratch/v10_build_package.sh`. **Продолжение после сообщения владельца «SSH включён»:** (1) `ssh hostland bash -s < v10_deploy_probe.sh` → `GATE: PASS V9 1616e8d / 14` иначе СТОП; (2) §13.7 бэкапы (DB `.backup`, код-tar без данных, task_files, ACL-before) + integrity/счётчики бэкапа; (3) репетиция v14→v16 на копии бэкапа (`SC_APP_DB`, `php -S`, curl `holidays.php` → 401, версия 16, счётчики, no-op, `shred`); (4) scp пакета, md5, §4 шаги 2–6; (5) триггер `GET /api/holidays.php` → 401, `schema_version`=16; (6) матрицы §10 + §13.6, md5 отдаваемого, ПДн, ACL, счётчики; (7) `reports/V10/V10_DEPLOY.md`, commit/push, PROGRESS/wiki, TG; Ctrl+F5 владельцу; egress-check §13.4 и `data/transport_geo.config.php` — владелец.

Этап 2 (координатор, после завершения карточек): принять FIN-1/2/3 по diff + своим проверкам ( FIN-1 — гейт-таблицы ×2 в `reports/V10/FIN1_gate_run{1,2}.txt`; FIN-2 — вердикт без P0/P1; FIN-3 — `git diff --name-only main` только разрешённые файлы; `FIN3_RELEASE_DELTA.txt` от `1616e8d` **без** `api/tasks_links.php`, таблица сверки списка отката T15; проба-гейт в `DEPLOY_HOSTLAND.md`; `DEPLOY_READINESS.md` = релиз E12R+V10 от базы `1616e8d`/14 ) → merge в main `--no-ff`: `v10-t15-docs` → `v10-fin-gate` → `v10-trip-rootfix` → статусы T13/T14/T15 в `DEPLOY_READINESS.md` → `PROGRESS.md`, `AGENTS.md:158`, этот файл → **финальный гейт на main** (detached worktree, ×1) → удалить worktrees/ветки V10 → `push` → закрыть T15b `t_4eef1cfe` → СТОП. **«Деплой» НЕ получен** — этапы 3–4 только по команде. Если FIN-1 красный только по `tripsform`/`tripsstatus` (отдельно зелёные) — Q1 = A: принять, риск R4 в `DEPLOY_READINESS.md`, флейк — backlog BL-01 TRIPS-TEST.

Полный план: `reports/V10/COMPLETION_PLAN.md`. T13 слит (`e0ee60e`); T14 принят (`eded134`, 124/0) и слит (`532f8cd`); T15b-документы на `v10-t15-docs` (`ee061f2`: `b08eeb6`, `e7ff99d`, + правка харнесса tripsform `ec8bc2c`); единственное открытое AC — полный гейт (красный только `tripsform`/`tripsstatus` в полном прогоне, отдельно зелёные). Диагностическая цепочка 11–21.12 (`t_a5b1a698` + дети, `t_483789b7`) — архивирована 21.12, первопричина не установлена, доказательства во вложениях 28–45. Порядок: K0 (архив цепочки, патч из `wt/v10-t15` → reports, merge T14) → V10-FIN-1 изоляция браузерных сьютов в `verify_all.sh` (w02) ∥ V10-FIN-2 ревью `ec8bc2c` (w01) ∥ V10-FIN-3 сверка списка отката T15 по дельте `1616e8d..HEAD` + проба-гейт перед выкладкой (w04; редакция спеки 23:10) → K2 merge, статусы T13/T14, PROGRESS/AGENTS, гейт на main, push, закрыть T15b, СТОП. Деплой — по «Деплой»; релиз = **E12R-1–3 + V10** (прод — **V9 `1616e8d`, схема 14 → 16**, `reports/V9/V9_DEPLOY.md`, выкладка 19.11; коррекция 23:10 — исходная посылка «прод = V8 `d24fdd7`/13» была ошибкой координатора, `PROGRESS.md:12` устарел; обновить в K2.5).
