# E12R-2 — AGENTS.md patch (вносит координатор; воркеру AGENTS.md write-blocked)

Задача: t_feb73672. Две правки в разделе «Verification (Definition of Done)».

## 1. Эталон BASELINE — дописать сьют remindn8n

**Было** (конец абзаца про эталон, после V10-перечисления):

```
С V10-T1: transportdb 117 (после T1b), V10-T5: transport 157, V10-T6: transportboard 77, V10-T7: transportgeo 430, V10-T8: transportboardui 134, transportform 184, V10-T10: transportmap 267, V10-T11: transportregistry 183 (все входят в `ALL_SUITES`).
```

**Стало** (добавлено предложение в конец):

```
С V10-T1: transportdb 117 (после T1b), V10-T5: transport 157, V10-T6: transportboard 77, V10-T7: transportgeo 430, V10-T8: transportboardui 134, transportform 184, V10-T10: transportmap 267, V10-T11: transportregistry 183 (все входят в `ALL_SUITES`). С E12R-2: remindn8n 59 (входит в `ALL_SUITES`).
```

## 2. Таблица сьютов — новая строка

**Было** (строка таблицы, последняя из перечисленных — `transport (V10-T2)`; новая строка добавляется ПОСЛЕ неё):

```
| transport (V10-T2) | `bash scripts/verify_all.sh transport` (= `php api/transport_test.php`; копия БД через `SC_APP_DB`, `php -S` с 4 обработчиками, `data/app.db` не трогается) | `RESULTS: 157 passed, 0 failed`, `DB intact: YES`; … |
```

**Стало** (та же строка + новая строка ниже):

```
| transport (V10-T2) | `bash scripts/verify_all.sh transport` (= `php api/transport_test.php`; копия БД через `SC_APP_DB`, `php -S` с 4 обработчиками, `data/app.db` не трогается) | `RESULTS: 157 passed, 0 failed`, `DB intact: YES`; … |
| remindn8n (E12R-2) | `bash scripts/verify_all.sh remindn8n` (= `node scripts/test_remind_n8n.js`; node, без внешних зависимостей; mock-приложение — HTTP-сервер самого скрипта на свободном порту, сеть/БД/реальный n8n не нужны) | `RESULT: 59 passed, 0 failed`; логика workflow «tasks-remind» (`n8n/code/tasks_remind.js`): маппинг `employee_id`→email из Data Table `employee_email`, `no_address:<employee_id>`, шаблон письма по CONTRACT.md §Письмо, SMTP-ошибка → C7 failed; статика собранного `n8n/tasks-remind.json` (Schedule 5 мин, базовый URL из `$env.SCAPP_BASE_URL`, credentials по имени без id/секретов, ветки sent/failed), воспроизводимость `n8n_deploy.py build`; интеграция due→map→(send\|no_address)→sent/failed по контракту C5–C7 с проверкой последовательности вызовов |
```

## 3. (опционально, одной строкой в раздел «Решения владельца 2026-11-21» или новым разделом E12)

```
- E12R-2: workflow n8n «tasks-remind» (cron 5 мин → `GET api/tasks_reminders.php?due=1` Bearer → Data Table `employee_email` → Send Email SMTP `mail.hostland.ru:465` SSL от `ticket@domenforjob.ru` → `action=sent`; нет адреса/ошибка SMTP → `action=failed`). Деплоится НЕАКТИВНЫМ (`python3 scripts/n8n_deploy.py deploy tasks-remind`); активация — владельцем после добавления credential «ticket-smtp», credential httpHeaderAuth «tasks-remind-token», Data Table `employee_email` и env `SCAPP_BASE_URL` в n8n и после деплоя приложения (E12R-1). Пароль SMTP — только в n8n credentials, в репозиторий не писать.
```
