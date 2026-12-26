# E12 — CONTRACT: API напоминаний (binding; меняет только координатор)

Подтверждён владельцем стартом 2026-11-28. Основание: `reports/E12_REMIND/PLAN.md` §3.

## Модель данных (схема v16)

```sql
CREATE TABLE IF NOT EXISTS task_reminders (
    id           TEXT PRIMARY KEY,            -- genId('rem_')
    task_id      TEXT NOT NULL,
    fire_at      TEXT NOT NULL,               -- первое срабатывание, локальное +05, 'YYYY-MM-DDTHH:MM'
    rule         TEXT,                        -- cron 5 полей "m h dom mon dow"; NULL = разовое
    next_at      TEXT NOT NULL,               -- ближайшее срабатывание (вычисляемое сервером)
    status       TEXT NOT NULL DEFAULT 'active'
                 CHECK(status IN ('active','done','cancelled','error')),
    attempts     INTEGER NOT NULL DEFAULT 0,  -- подряд неуспешных отправок
    last_sent_at TEXT,
    last_error   TEXT,
    created_by   TEXT,
    created_at   TEXT,
    updated_at   TEXT,
    version      INTEGER NOT NULL DEFAULT 1,
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_task_reminders_due ON task_reminders(status, next_at);
CREATE INDEX IF NOT EXISTS idx_task_reminders_task ON task_reminders(task_id);
```

Время везде — локальное +05, ISO без смещения (`YYYY-MM-DDTHH:MM`), как `tasks.start_at`. Поля в JSON — snake_case (как в `api/tasks.php`).

## Объект reminder в ответах

`{id, task_id, fire_at, rule, next_at, status, attempts, last_sent_at, last_error, created_by, created_at, updated_at, version}`

`cancelled` не отдаётся НИГДЕ (мягкое удаление; след — в audit_log).

## Cron-правило (`api/cron_expr.php`)

- 5 полей: минута 0–59, час 0–23, день месяца 1–31, месяц 1–12, день недели 0–7 (0 и 7 = воскресенье).
- Синтаксис: `*`, число, список `1,2,3`, диапазон `1-5`, шаг `*/15` и `1-5/2`. Без имён месяцев/дней, без `@daily`, без секунд.
- dom/dow оба ограничены (не `*`) → OR (стандарт cron).
- `cron_next(string $rule, string $afterLocal): string` — ближайшее срабатывание СТРОГО после `$afterLocal`, минутная гранулярность, формат `YYYY-MM-DDTHH:MM`. Предел поиска — 4 года; недостижимо (напр. «31 февраля») или синтаксическая ошибка → исключение/ошибка `invalid_rule`.
- Разовое напоминание: `rule = NULL`, после отправки `status = 'done'`.

## Эндпоинты (`api/tasks_reminders.php`)

| # | Метод/URL | Кто | Вход | Выход | Ошибки |
|---|---|---|---|---|---|
| C1 | GET `?task_id=` | любая роль (auth) | — | `{success, reminders:[…]}` задачи, по `next_at` | 401, 404 `task_not_found` |
| C2 | POST | admin | `{task_id, fire_at, rule?}` | `{success, reminder}` (version=1) | 401/403, 400 `invalid_task`/`invalid_fire_at`/`invalid_rule`, 404 `task_not_found` |
| C3 | PUT `?id=` | admin | `{fire_at?, rule?}, version` ОБЯЗАТЕЛЕН | `{success, reminder}` | 401/403/404, 409 `VERSION_CONFLICT` |
| C4 | DELETE `?id=` | admin | — | `{success}` (status→cancelled) | 401/403/404 |
| C5 | GET `?due=1&limit=` | **Bearer** `TASKS_REMIND_TOKEN` | limit ≤ 500, def 100 | `{success, due:[{id, task_id, rule, next_at, attempts, task:{id,title,description,start_at,end_at,priority,status,checklist:[{text,done}]}, assignees:[{employee_id, full_name}]}]}` — только `status='active' AND next_at <= now`, по `next_at`. С E12R-7 (26.12.2026): `description` — текст как в БД, `priority` 1/2/3, `checklist` по `sort_order`, `done` bool; при отсутствии задачи — те же ключи с пустыми значениями (`priority:null`, `checklist:[]`). Потребитель (n8n `tasks-remind`) обязан терпеть отсутствие этих полей (старый API) | 401 `unauthorized`, 403 `disabled` (токен не задан в env) |
| C6 | POST `?action=sent` | Bearer | `{id}` | разовое → `done`; повтор → `next_at=cron_next(rule, now)`, `attempts=0`, `last_sent_at=now`; `{success, reminder}` | 401/403, 404 `reminder_not_found`, 409 `not_active` (уже done/cancelled/error) |
| C7 | POST `?action=failed` | Bearer | `{id, error?}` | `attempts+1`, `last_error=error`, `next_at=now+15 мин`; при `attempts>=5` → `status='error'` | как C6 |

- Bearer-проверка — по образцу `api/vacation_import.php:43–63` (header `Authorization: Bearer …`), но токен из окружения `TASKS_REMIND_TOKEN` (НЕ из meta, НЕ `external_api_token`). Пустой env → C5–C7 отвечают 403 `{error:'disabled'}`.
- C5: в выдаче нет телефонов и иных полей сотрудников, кроме `employee_id` + `full_name` (снимок из `task_assignees.full_name_snapshot`, при пустом — актуальное ФИО из `employees`). Только роль `assignee` (наблюдатели НЕ включаются — решение координатора №9).
- C2/C3: при смене `fire_at`/`rule` сервер пересчитывает `next_at` (`rule ? cron_next(rule, now) : fire_at`, но не раньше «сейчас»-минуты; разовое с `fire_at` в прошлом → `next_at = fire_at`, заберётся ближайшим циклом).
- Создание/правка только для задач `status='open'` и `archived=0`; иначе 409 `task_closed`.

## Интеграция в `api/tasks.php`

- GET `?id=` и список `?from&to`: в задаче поле `reminders: […]` — напоминания со статусом `active`/`error`/`done` (НЕ cancelled), по `next_at`. Поле добавляется всегда (пустой массив), форма остальных полей не меняется.
- `action=close` и DELETE (архив): `UPDATE task_reminders SET status='cancelled', updated_at=… WHERE task_id=? AND status IN ('active','error')` в ТОЙ ЖЕ транзакции. `action=reopen` напоминания НЕ воскрешает.
- Существующие коды ошибок, поля и поведение tasks.php не меняются (регрессия — сьюты `tasks`, `tasklinks`, `tasksn8n`, `tasksatt`).

## Аудит (паттерн E5, `audit()` из helpers.php)

`task.reminder_create`, `task.reminder_update`, `task.reminder_cancel`, `task.reminder_sent`, `task.reminder_failed` — entity_type `task`, entity_id = task_id, details: `{reminder_id, …контекст}`. Actor для sent/failed — `n8n` (role `service`).

## Роли

| Действие | viewer | supervisor | admin | n8n (Bearer) |
|---|---|---|---|---|
| C1 чтение | да | да | да | нет |
| C2–C4 запись | 403 | 403 | да | нет |
| C5–C7 сервис | нет | нет | нет | да (иная роль/сессия → 401) |

## Письмо (контракт для n8n-стороны)

Тема: `Напоминание: {task.title}`. Тело (plain text; с E12R-7, 26.12.2026 — по решению владельца «Название, Описание, Срок, Приоритет, Чек-лист; срок в человеческом формате дата, время»): приветствие ФИО исполнителя-получателя; блок «Название:», «Описание:» (опускается при пустом), «Срок:» в формате `DD.MM.YYYY, ЧЧ:ММ` (дата без времени → `DD.MM.YYYY`; без `end_at` — одно значение; одна дата — «24.12.2026, 10:00 – 18:00»; разные даты — оба полностью), «Приоритет:» (1 Высокий / 2 Обычный / 3 Низкий), «Чек-лист (N из M):» со строками `☑`/`☐` (опускается при пустом); ссылка `https://scapp.domenforjob.ru/`; подпись. Поля берутся из C5 `task.{description,priority,checklist}`; при их отсутствии (старый API) соответствующие строки опускаются — шаблон полностью в `reports/E12_REMIND/specs/E12R-7.md` §3 п.8. Отправитель: `ticket@domenforjob.ru` (SMTP `mail.hostland.ru:465`, SSL, авторизация обязательна; креды — n8n credential владельца). Каждому исполнителю — отдельное письмо. Адрес ищется в адресной книге n8n (Data Table `employee_email`: `employee_id` → `email`); адрес не найден → C7 `failed` с `error='no_address:<employee_id>'`.
