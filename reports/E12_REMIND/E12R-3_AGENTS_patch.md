# E12R-3 — AGENTS.md patch (BASELINE tasksui/taskscal)

## Было

```
tasksui 334
taskscal 220
```

## Стало

```
tasksui 400
taskscal 242
```

Описание для таблицы сьютов (добавить в Verification):

```
| tasksui (E12R-3) | `bash scripts/verify_all.sh tasksui` (= `node scripts/test_tasks_frontend.js`) | `RESULT: 400 passed, 0 failed`; +66 проверок E12R-3: клиентский cron-парсер (cronParse/cronNext/cronNextN — паритет с серверным, ≥15 кейсов включая пресеты), раздел «Напоминания» в форме (добавление/удаление строк, пресеты → cron-строки, кастомный cron, preview ближайших), бейджи 🔔 в Списке/Доске/карточке, роли (supervisor без кнопок записи), экранирование XSS |
| taskscal (E12R-3) | `bash scripts/verify_all.sh taskscal` (= `node scripts/test_tasks_calendar.js`) | `RESULT: 242 passed, 0 failed`; +22 проверки E12R-3: 🔔 на плитках Неделя/День (active-напоминание → значок `tk-ic-rem`, title «Напоминание: ближайшее…»; без напоминаний → нет значка), cronNext/cronHuman/presetToCron через модуль, экранирование XSS на плитках |
```
