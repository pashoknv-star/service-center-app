# E12R-5 — правка AGENTS.md для координатора

`AGENTS.md` не менялся. В разделе Verification замените `С E12R-2: remindn8n 59 (входит в ALL_SUITES)` на `С E12R-5: remindn8n 69 (входит в ALL_SUITES)` (сохранить форматирование `ALL_SUITES`). Строку таблицы `| remindn8n (E12R-2) | … |` заменить на:

```markdown
| remindn8n (E12R-5) | `bash scripts/verify_all.sh remindn8n` (= `node scripts/test_remind_n8n.js`; локальные моки C5–C7, SMTP и Data Table, без сети/БД/реального n8n) | `RESULT: 69 passed, 0 failed`; один C6/C7 на напоминание после записи `reminder_delivery`, повтор только недоставленным, распознавание серии (+05) при штатном C7 и потере ack, пятый C7 → `error`; симуляция исполняет Code-узлы и связи экспорта; статика и воспроизводимость JSON, привязка таблиц и fallback credential ID через локальный state, запрет deploy с `MISSING` |
```
