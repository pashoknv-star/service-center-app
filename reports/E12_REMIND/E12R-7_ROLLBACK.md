# E12R-7 — ОТКАТ (квитанция)

| Параметр | Значение |
|---|---|
| Дата | 2026-12-26, 20:30–20:40 (+05), координатор `software_development_coordinator` |
| Команда владельца (дословно) | «Ты ничего не добавил. а наоброт убрал то что было в напоминании... Откати назад, как было и закрой эту задачу!» |
| Что откатывается | E12R-7 «информативное письмо-напоминание» (карточка `t_df5b5e0d`): код `2358ccb`, деплой API (STAMP 20261226-1813) и n8n `tasks-remind` (версия `05dec893`) |
| Целевое состояние | код прода = `a85d162` (E12R-6), n8n = сборка E12R-5b из `a85d162`, `schema_version` 16 (миграции не было) |

## 1. Git

- `036c21b` — `git revert 2358ccb` (код, тесты, `BASELINE[tasksrem]` 82→80, экспорт n8n). `git diff a85d162 036c21b -- api/tasks_reminders.php n8n/code/tasks_remind.js n8n/tasks-remind.json scripts/verify_all.sh scripts/test_remind_n8n.js api/tasks_reminders_test.php` → **0 байт** (код = `a85d162`).
- Мои прогоны после отката: `tasksrem` 80/80, `remindn8n` 77/77, `GATE: PASS (2 suites)`; `n8n_deploy.py build` ×2 → `git diff --exit-code -- n8n/` чисто, `fmtWhen` в экспорте 0.
- `CONTRACT.md` возвращён к версии `a85d162` (C5 `task:{id,title,start_at,end_at,status}`, §Письмо — прежний). Спека `E12R-7.md` и отчёт `E12R-7_REPORT.md` сохранены как история (статус «ОТМЕНЕНО»).

## 2. n8n `tasks-remind` (`NS6ySEd1nyJDvKaW`)

`deploy tasks-remind` (PUT inactive, credentials `tasks-remind-token`/`ticket-smtp` подставлены по id) → `set` settings `availableInMCP: true`, `saveDataSuccessExecution: all` (живое значение владельца) → `activate` → 200, **`activeVersionId ac547b90-bfe3-4057-b323-eeaff70ba6a3`** (15:37:25Z). Плановые выполнения 11552/11553/11554 — success (15:25–15:35Z); `task_reminders` на проде: active 3, error 0.

## 3. API на Hostland

- Целевой файл восстановлен из код-бэкапа `~/backups/code-20261226-1813.tar.gz`: `api/tasks_reminders.php` 17 353 Б, md5 `2a9c9eb7065fc279298386570bb574f6` = `a85d162`. Остальные 65 файлов пакета не менялись (сверка после выкладки E12R-7: 66/66 = HEAD; менялся один файл).
- Проверка: `/api/tasks_reminders.php` → 401, `?due=1` → 401 (Bearer обязателен), `/api/tasks_reminders_test.php` → 404, `/api/session.php` → 200, `/data/app.db` → 403; `schema_version`=16, `integrity_check`=ok; счётчики «до» = «после» (выкладка E12R-7: `OK counts unchanged`).
- **Инцидент при откате (устранён за ~30 с):** первая попытка шла по имени бэкапа `code-20261226-1811` (опечатка в штампе), редирект `>` обрезал `api/tasks_reminders.php` до 0 байт, `tar` упал, а `set -e` не сработал внутри `&&`-списка — файл оставался пустым с ~15:37:55Z до ~15:38:20Z (endpoint отвечал 200 с пустым телом). Ни один плановый цикл n8n в окно не попал (последний 15:35:12Z, следующий 15:40:12Z — уже после восстановления). Правило на будущее: восстановление из бэкапа — сначала во временный файл, проверка `-s`, затем `cp` на место; сверять штамп по `ls ~/backups`.

## 4. Итог

Прод и n8n возвращены к состоянию до E12R-7 (письмо: «Здравствуйте… / Напоминание по задаче: {title} / Срок: {start_at} — {end_at} / ссылка / подпись»). Задача `t_df5b5e0d` закрывается как отменённая владельцем. AGENTS-патч E12R-7 (BASELINE 82) — не применяется (BASELINE снова 80).

## 5. Остатки

`~/backups/*-20261226-1813*` (бэкапы перед E12R-7) — сохранить; локальные пакеты `sc-hostland-deploy-e12r7.tar.gz`/`.lst` — удалить по слову владельца.
