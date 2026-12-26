# E12R-7 — proposed `AGENTS.md` patch

**Статус: ждёт одобрения владельца.** `AGENTS.md` защищён; файл не изменялся. Применять только после одобрения. Эталонные числа уже обновлены в `scripts/verify_all.sh` (tasksrem 82, remindn8n 77).

## 1. Строка 33 — два точечных текстовых изменения

Заменить:

```text
С E12R-1: tasksrem 80 (схема v16, напоминания по задачам; входит в `ALL_SUITES`). С E12R-5: remindn8n 77 (входит в `ALL_SUITES`).
```

на:

```text
С E12R-1/E12R-7: tasksrem 82 (схема v16, напоминания по задачам; C5 отдаёт описание, приоритет и чек-лист; входит в `ALL_SUITES`). С E12R-5/E12R-7: remindn8n 77 (письмо с человекочитаемым сроком и полями задачи; входит в `ALL_SUITES`).
```

## 2. Строка 57 — заменить описание tasksrem

```markdown
| tasksrem (E12R-1, E12R-7) | `bash scripts/verify_all.sh tasksrem` (= `php api/tasks_reminders_test.php`; временная копия БД через `SC_APP_DB`, `php -S` на двух портах (с токеном и без), `data/app.db` не трогается) | `RESULTS: 82 passed, 0 failed`, `DB intact: YES`; схема v16 (`task_reminders`), cron-парсер, эндпоинты C1–C7 (роли admin/supervisor/viewer/Bearer, валидации, VERSION_CONFLICT, next_at, sent/failed/due, disabled), C5 task summary (description, integer priority, ordered checklist with boolean done), интеграция tasks.php (reminders в карточке/списке, close→cancelled, archive→cancelled, reopen не воскрешает) |
```

## 3. Строка 58 — заменить описание remindn8n

```markdown
| remindn8n (E12R-5, E12R-7) | `bash scripts/verify_all.sh remindn8n` (= `node scripts/test_remind_n8n.js`; node, без внешних зависимостей; локальные моки C5–C7, SMTP и Data Table, без сети/БД/реального n8n) | `RESULT: 77 passed, 0 failed`; письмо plain text: название/описание/срок в формате DD.MM.YYYY[, HH:MM]/приоритет/чек-лист, старый API совместим; один C6/C7 на напоминание после записи `reminder_delivery` (7 колонок, последняя строка по системной `updatedAt`), повтор только недоставленным, распознавание серии (+05) при штатном C7 и потере ack, пятый C7 → `error`; симуляция исполняет Code-узлы и связи экспорта; статика и воспроизводимость JSON, привязка таблиц и fallback credential ID через локальный state, запрет deploy с `MISSING` |
```
