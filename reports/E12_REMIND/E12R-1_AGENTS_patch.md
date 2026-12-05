# E12R-1 — Патч AGENTS.md (вносит координатор)

## 1. BASELINE (строка 19 `scripts/verify_all.sh`)

**Было** (конец строки):
```
[transportmap]=267 )
```

**Стало**:
```
[transportmap]=267 [tasksrem]=80 )
```

## 2. Таблица сьютов (Verification)

Добавить строку в таблицу:

```
| tasksrem (E12R-1) | `bash scripts/verify_all.sh tasksrem` (= `php api/tasks_reminders_test.php`; временная копия БД через `SC_APP_DB`, `php -S` на двух портах (с токеном и без), `data/app.db` не трогается) | `RESULTS: 80 passed, 0 failed`, `DB intact: YES`; схема v16 (task_reminders), cron-парсер, эндпоинты C1–C7 (роли admin/supervisor/viewer/Bearer, валидации, VERSION_CONFLICT, next_at, sent/failed/due, disabled), интеграция tasks.php (reminders в карточке/списке, close→cancelled, archive→cancelled, reopen не воскрешает) |
```

## 3. Комментарий к db.php (строка 22)

**Было**:
```
 * Схема v15 (V10-T1): модуль «Транспорт» — transport_bases, vehicles, ...
```

**Стало** (добавить после строки 23):
```
 * Схема v16 (E12R-1): напоминания по задачам — task_reminders (одноразовые и cron-повторяющиеся).
```

## 4. Эталон BASELINE в AGENTS.md

**Было** (в скобках после перечисления сьютов):
```
на 2026-11-18 (V6-1..V6-6, V6.2, V6.3-1..V6.3-4, V7, V8-T1, V8-T2, V8-T3, V8-T7, V9-T1, V9-T2): ... tasklink 43).
```

**Стало** (добавить `tasksrem 80` перед закрывающей скобкой):
```
..., tasklink 43). С E12R-1: tasksrem 80.
```

## 5. Обновление тестов сьютов tasks/tasksatt/tasklinks

При слиянии E12R-1 в main необходимо обновить:
- `api/tasks_test.php`: `schema_version` ожидание 15 → 16 (тесты M1/M4/M5/M6/M7); набор «новых» полей в O14 — добавить `reminders`.
- `api/task_files_test.php`: `schema_version` ожидание → 16; набор полей.
- `api/tasks_links_test.php`: `schema_version` ожидание → 16; набор полей.
