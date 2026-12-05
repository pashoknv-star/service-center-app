# E12R-1 — Отчёт: Backend напоминаний по задачам

Задача: `t_9721cf4e`. Ветка: `e12r-1`, коммит: `e75c6d2`.

## Что сделано

### 1. Схема v16 (`api/db.php:38`, `api/schema.sql:319–343`)
- `SCHEMA_VERSION` 15 → 16 (`api/db.php:38`).
- Таблица `task_reminders` + 2 индекса (`idx_task_reminders_due`, `idx_task_reminders_task`) — DDL дословно из CONTRACT.md §Модель данных (`api/schema.sql:319–343`).
- Инкрементальная миграция `$current < 16` в `applyIncrementalMigrations` (`api/db.php:421–445`), паттерн — как существующие ветки.
- DDL идентичность `schema.sql ↔ db.php` подтверждена тестом M3.
- Идемпотентность миграции: `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`.

### 2. Cron-парсер (`api/cron_expr.php`, 181 строка)
- `cron_next(string $rule, string $afterLocal): string` — ближайшее срабатывание СТРОГО после `$afterLocal`, минутная гранулярность, формат `Y-m-d\TH:i`.
- 5 полей: минута/час/dom/месяц/dow. Синтаксис: `*`, число, список, диапазон, шаг. dom/dow оба не-`*` → OR.
- Предел поиска 4 года; недостижимое правило → `CronInvalidRuleException`.
- Без внешних зависимостей, `declare(strict_types=1)`.
- Покрытие: 41 кейс (эталонная таблица) + 15 невалидных правил = 56 тестов.

### 3. Эндпоинты C1–C7 (`api/tasks_reminders.php`, ~330 строк)
- C1 GET `?task_id=` — любая авторизованная роль; не-cancelled, по `next_at`.
- C2 POST — admin; `genId('rem_')`, пересчёт `next_at` по CONTRACT.md §C2/C3.
- C3 PUT `?id=` — admin; `version` обязателен, `VERSION_CONFLICT`, пересчёт `next_at`.
- C4 DELETE `?id=` — admin; `status → cancelled`, аудит `task.reminder_cancel`.
- C5 GET `?due=1&limit=` — Bearer `TASKS_REMIND_TOKEN`; active + `next_at ≤ now`; task + assignees (только `assignee`, без watcher); `full_name` из `task_assignees.full_name_snapshot` → fallback `employees.full_name`. Без телефонов/фото.
- C6 POST `?action=sent` — Bearer; разовое → `done`; повторяющееся → `next_at = cron_next(rule, now)`, `attempts = 0`.
- C7 POST `?action=failed` — Bearer; `attempts+1`, `next_at = now+15 мин`; `attempts ≥ 5` → `status = 'error'`.
- Bearer: по образцу `api/vacation_import.php:43–63`, но токен из `getenv('TASKS_REMIND_TOKEN')`. Пустой env → 403 `disabled`.
- Аудит: `task.reminder_create/update/cancel/sent/failed`. Actor для sent/failed — `n8n` (role `service`).
- `task_closed` (409) при создании/правке на закрытую/архивную задачу.

### 4. Интеграция в `api/tasks.php`
- `reminders` поле в `tasks_build()` (`api/tasks.php:351`) — `tasks_load_reminders()` (`api/tasks.php:893–919`): active/error/done, без cancelled, по `next_at`.
- `tasks_cancel_reminders()` (`api/tasks.php:922–929`): `UPDATE status='cancelled' WHERE status IN ('active','error')`.
- Вызывается при `action=close` (`api/tasks.php:1407–1409`) и DELETE (архив) (`api/tasks.php:1455–1456`).
- `reopen` напоминания НЕ воскрешает (нет вызова при `action=reopen`).

### 5. Сьют `tasksrem` (`api/tasks_reminders_test.php`, 930 строк, 80 тестов)
- Зарегистрирован: `scripts/verify_all.sh` — `BASELINE[tasksrem]=80`, `ALL_SUITES`, case mapping.
- Покрытие:
  - M1–M3: миграция (v6→v16, v15→v16, свежая БД, DDL идентичность, идемпотентность).
  - C01–C41: cron-парсер (41 эталонный кейс).
  - X01–X15: невалидные cron-правила (15 кейсов).
  - H1–H4: RBAC (anon/supervisor/viewer/Bearer-границы/disabled).
  - H5–H8: C2 создание (разовое, повторяющееся, fire_at в прошлом, валидации).
  - H9: C1 чтение.
  - H10–H11: C3 правка (version, VERSION_CONFLICT, пересчёт, task_closed).
  - H12: C4 снятие.
  - H13–H14: C5 due (состав, full_name, limit, без телефонов/watcher).
  - H15–H16: C6 sent (разовое→done, повторяющееся→сдвиг).
  - H17: C7 failed (attempts, error после 5).
  - H18–H20: интеграция tasks.php (reminders в карточке/списке, close→cancelled, archive→cancelled, reopen не воскрешает).
  - H21: регрессия tasks.php (прежние поля + только `reminders`).

### 6. Красный прогон
- Файл: `reports/E12_REMIND/E12R-1_RED.txt` — 80 тестов, 80 FAIL (schema_version=15, нет cron_expr.php, нет tasks_reminders.php).

## Верификация

```
=== RESULTS: 80 passed, 0 failed out of 80 ===
DB intact: YES
```

Регрессия smoke:
```
smoke    PASS     84     84     3s
tasksn8n PASS     27     27    27s
```

### Ожидаемые breakages в существующих сьютах (не трогаемых в scope E12R-1)
- **tasks** (7 fail): M1/M4/M5/M6/M7 проверяют `schema_version = 15` (стало 16); O14 проверяет точный набор полей (добавилось `reminders`); H12 — audit_log: тесты создают задачи через API, миграция v16 добавляет `task_reminders`, побочные audit-записи.
- **tasksatt** (2 fail): аналогичные проверки версии схемы и набора полей.
- **tasklinks** (2 fail): аналогичные проверки версии схемы и набора полей.
- Эти breakages устраняются патчем тестовых файлов (`api/tasks_test.php`, `api/task_files_test.php`, `api/tasks_links_test.php`) при слиянии координатором: `expected 15 → 16` и добавление `reminders` в массив ожидаемых полей.

## Контрактные отклонения

**0** — реализация дословно по CONTRACT.md.

## Риски для прода

1. **Миграция v15→v16** — `CREATE TABLE IF NOT EXISTS` + `CREATE INDEX IF NOT EXISTS`, идемпотентно. Рекомендация: бэкап БД перед первым запуском с новой версией.
2. **Env `TASKS_REMIND_TOKEN`** — без этой переменной C5–C7 отвечают 403 `disabled` (безопасно). Для работы напоминаний n8n должен получить этот токен.
3. **Нет обратной совместимости схемы**: откат на v15 потребует `DROP TABLE task_reminders` и `UPDATE meta SET value='15' WHERE key='schema_version'`.

## Файлы

| Файл | Действие |
|---|---|
| `api/db.php` | M: SCHEMA_VERSION 15→16, миграция v15→v16 |
| `api/schema.sql` | M: DDL task_reminders + индексы |
| `api/cron_expr.php` | A: cron-парсер |
| `api/tasks_reminders.php` | A: эндпоинты C1–C7 |
| `api/tasks_reminders_test.php` | A: сьют tasksrem (80 тестов) |
| `api/tasks.php` | M: reminders[] + cancel при close/archive |
| `scripts/verify_all.sh` | M: BASELINE[tasksrem]=80, регистрация |
| `reports/E12_REMIND/E12R-1_RED.txt` | A: красный прогон |
| `reports/E12_REMIND/E12R-1_REPORT.md` | A: этот отчёт |
| `reports/E12_REMIND/E12R-1_AGENTS_patch.md` | A: патч для AGENTS.md |
