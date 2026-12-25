# E12R-5b — `reminder_delivery` без `updated_at`: системная `updatedAt`

Задача `t_9d468aec` (surgical fix к E12R-5, `t_ce44ed74`). Спека: `reports/E12_REMIND/specs/E12R-5b.md`.

**Атрибуция.** Реализация — `sd_worker_04` (run 3377: правка 5 файлов, тесты, staging; во время полного гейта run упал на лимите провайдера — `rate_limited`, exit 75). Доделано и принято координатором в живой сессии по указанию владельца (2026-12-24): разбор semantics `build`/`deploy` для ID таблиц (см. ниже), правка теста, полный гейт, коммит. На живом n8n ничего не выполнялось в рамках этой задачи (деплой и ручной прогон — отдельные шаги координатора по «Деплой»).

## Что изменено

- `n8n/code/tasks_remind.js`
  - Серия без пользовательской `due`: ключ серии = `reminder_id|next_at` **текущего** срабатывания (`resolveFiring`, `:148-164`); `exact` (тот же ключ) покрывает и потерю ack в цикле-продолжении, `advance` — применённый C7 (`att+1`, `next_at` внутри окна); правило `repeat` (сравнение `due`) удалено как избыточное. `latestStateById` не требует `due`. Причина: владелец создал `reminder_delivery` с 7 пользовательскими колонками (`due` нет), а на живом инстансе upsert падал: `Validation error with data table request: unknown column name 'due'` (execution 11298).
  - `parseStateTimestamp` (`:111-119`): значение строки состояния → мс; `Date`-объект — как есть; `YYYY-MM-DD HH:MM:SS[.sss]` (сырой SQLite без зоны) читается как UTC (n8n хранит UTC), ISO — через `Date.parse`; иначе `NaN`.
  - `isLaterStateId` (`:121-127`): числовое сравнение `id`, при нечисловых — строковое.
  - `latestStateById` (`:129-146`): упорядочивание по системной `updatedAt`, при её отсутствии/непарсимости — по `createdAt`; обе невалидны — строка пропускается; tie-break по `id`. Пользовательская `updated_at` больше не требуется и не читается.
  - `stateRow` (`:201-209`): 7 полей — `key, reminder_id, ok, err, att, retry_from, retry_to`.
  - Семантика `resolveFiring`/`planReminder`/`summarizeReminder`/`ackCheck` не менялась.
- `scripts/n8n_deploy.py`
  - `columns` (`:181`) и mapping upsert — ровно 7 колонок; в `settings` добавлено `availableInMCP: true` (`:242-243`) — владелец подключил workflow к MCP, экспорт не должен сбрасывать флаг при деплое.
  - `build_remind_workflow(spec, cred_ids=None, table_state=None)` (`:131-137`): `table_state=None` → локальный state-файл (путь деплоя), `{}` → плейсхолдеры `MISSING:<таблица>` (экспорт в репозитории).
  - `main()` `build` (`:428-431`): экспорт всегда с плейсхолдерами, независимо от локального state — дерево репозитория не зависит от машины; тесты статики (плейсхолдеры в `n8n/tasks-remind.json`) остаются зелёными и после заполнения ID.
  - `deploy()` (`:418-422`): в API уходит сборка с реальными ID таблиц и ID credentials из state; файл при этом не меняется (та же сборка с `{}`). Без ID таблиц deploy отказывает (как раньше).
  - Причина изменения относительно аддендума 1 §2 («координатор пересоберёт экспорт с ID»): реальный ID в экспорте ломает статические проверки плейсхолдеров и делает `build` на машине координатора невоспроизводимым относительно коммита; экспорт без ID инстанса соответствует принятому в проекте правилу для credential id.
- `scripts/test_remind_n8n.js`: +8 проверок (`:220-260` области): равная `updatedAt` → больший числовой `id`; нечисловые `id` — как строки; без `updatedAt` → `createdAt`; непарсимая `updatedAt` → `createdAt`; две непарсимые даты → пропуск; SQLite-строка без offset → UTC; `Date`-объект сохраняет миллисекунды; экспорт не содержит `updated_at`; mapping ровно 7 колонок; `availableInMCP` в настройках экспорта. Проверка `:220` переписана: `build` пишет плейсхолдеры даже при ID в state, сборка для deploy (`build_remind_workflow(..., table_state=ids)`) связывает три узла с ID.
- `scripts/verify_all.sh:91`: `BASELINE[remindn8n]=77` (69 → 77).
- `n8n/tasks-remind.json` — пересобран через `build` (плейсхолдеры, как раньше; изменились только mapping и тип узлов Data Table из E12R-5).

## Исходник n8n@1.122.5 (сверка)

- Системные поля строки: `packages/@n8n/api-types/src/schemas/data-table.schema.ts:35-40` (`DataTable { id, columns, createdAt, updatedAt }`), `packages/cli/src/modules/data-table/data-table-rows.repository.ts:336,382,406-407` (`createdAt`/`updatedAt` проставляются при insert/update), `:62-65` (`select('*')` — строка отдаётся целиком вместе с системными колонками).
- Узел `get` возвращает `{ json: <строка> }` на каждую строку: `packages/nodes-base/nodes/DataTable/common/selectMany.ts:155-206`; версия узла в теге — `1` (`DataTable.node.ts:20`); инстанс — `versionCli 1.122.5` (`/rest/settings`).
- Публичного API для data tables в 1.122.5 нет: `packages/cli/src/public-api/v1/handlers/` (audit, credentials, executions, projects, source-control, tags, users, variables, workflows); внутренний роут `/projects/:projectId/data-tables` (`data-table.controller.ts:43`) требует сессии UI. ID таблиц дал владелец из URL: project `lgk7XXVuy1lMqocR`, `employee_email` → `2jHgUs11sf4ZJ1iQ`, `reminder_delivery` → `LPr3MV2o4keIv3so` (в `~/.config/service-center-app/n8n_state.json`, 0600).

## Доказательства

- До правки: RED по `due`/`updated_at`-сценариям — см. `E12R-5_RED.txt` (E12R-5) и прогон воркера 77/77 после правки (staged).
- Координатор, на финальном дереве (тот же коммит, что в квитанции): `node scripts/test_remind_n8n.js` → `RESULT: 77 passed, 0 failed`; `python3 scripts/n8n_deploy.py build` ×2 → `git diff --exit-code -- n8n/` чисто (sha256 префикс `e62a9d6e0069c809`), в экспорте 3 плейсхолдера `MISSING:`, 0 реальных ID; сборка для deploy с локальным state связывает `Address Book` → `2jHgUs11sf4ZJ1iQ`, `Delivery State`/`Save State` → `LPr3MV2o4keIv3so`; `bash scripts/check_no_pii.sh` → OK; `node scripts/check_syntax.js` → балансовые нули.
- Полный гейт (тихий, единственный `verify_all.sh` на машине): см. таблицу ниже.

### Полный гейт (координатор)

```text
GATE_TABLE_PLACEHOLDER
```

## Живой инстанс (координатор, 2026-12-25, через MCP n8n и public API)

MCP-инструменты сессии: `search_workflows`, `get_workflow_details`, `execute_workflow` (владелец включил `availableInMCP`). `POST /api/v1/executions` ключом недоступен (405) — ручные запуски только через MCP.

1. До замены на инстансе была активна старая версия E12R-2 (красные выполнения каждые 5 мин: `$env.SCAPP_BASE_URL` не задан, credentials не привязаны). `deploy tasks-remind` (неактивно) → PUT, `active=False`.
2. Ручной запуск через MCP (execution 11298): `Get Due` 200 (2 due), `Address Book` — таблица пуста (1 пустой элемент), `Save State` — ошибка `unknown column name 'due'` → удаление `due` из кода (этот коммит).
3. Повторный деплой; владелец добавил `employee_email` строку `emp_4` → `ticket@domenforjob.ru`. Execution 11308 (MCP): `Get Due` 2 (attempts 0) → `Plan` 2 плана (новая серия) → `Send Email` 2 письма приняты SMTP (`250 2.0.0 Ok: queued`), `pairedItem` сохранён, error-выход пуст → `Collect Results` (Merge(3): 2 плана + 2 smtp) → `Summarize` 2 строки `sent` → `Save State` upsert OK (строки `id` 1–2, системные `createdAt/updatedAt` ISO `Z`) → `Mark Sent` (C6) 200 ×2: `status: done` → `Check Ack` success. `lastNodeExecuted: Check Ack`.
4. Execution 11309 (MCP, пустой цикл): `Get Due` → `due: []`, `Delivery State` → 2 сохранённые строки (7 колонок + системные), `Plan` → 0 элементов, цепочка останавливается, статус success.
5. Экспорт обновлён (`availableInMCP: true`), деплой, `activate` → 200 (`activeVersionId` задан). Планировщик: в access-логе прода `GET /api/tasks_reminders.php?due=1` в 22:25:13 и 22:30:17 (+03) — 200, 38 байт (пусто). Успешные выполнения не сохраняются (`saveDataSuccessExecution: none`) — в API их не видно, это ожидаемо; ошибки сохраняются (`all`).
6. Наблюдение execution 11297 (старая активная регистрация после PUT, до деактивации): `Credentials not found` на `Get Due` — credentials активной регистрации загружаются при активации; после повторной активации новой версии планировщик credentials находит (п. 5). Отдельной проблемы области видимости credentials в проекте не подтвердилось.
7. Часовые пояса: прод отдаёт `next_at` стеной +05 (`api/tasks_reminders.php:334-335`), окно `retry_from/to` — тоже +05 (`wall05`), n8n/прод/локальная машина согласованы по UTC (проверено по `Date`-заголовкам); `last_sent_at ...+03:00` — другое поле (серверный TZ PHP), в логике серии не участвует.

## Не проверено

- SMTP-сбой и смешанный батч на живом раннере (в MCP-прогонах все письма приняты) — покрыто симуляцией сьюта; подтвердится первым реальным сбоем доставки.
- Потеря ack C6/C7 на живом инстансе — покрыто симуляцией (сценарии g–i).
