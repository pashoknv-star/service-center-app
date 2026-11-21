# V10-T11 — Транспорт: реестр, справочник, журнал (admin) и мобильная «повестка» (фаза C)

Сначала прочитай `reports/V10/specs/00_COMMON.md`, `reports/V10/specs/CONTRACT.md` (справочники, перенос, права), **`reports/V10/specs/CONTRACT_UI.md` (§1, §4, §5)**, `reports/V10/T5_REPORT.md`, `reports/V10/T6_REPORT.md` (журнал, фильтры, CSV), `reports/V10/T8_REPORT.md` (как устроена вкладка и доска, точки расширения).

Workspace: worktree `/home/hermes/wt/v10-t11` (ветка `v10-t11-registry`). Работай и коммить только там; main и чужие worktree не трогай. Исполнитель: sd_worker_01. Не пушить, не деплоить, `AGENTS.md` не править (патч-файлом `reports/V10/T11_AGENTS_patch.md`).

## Объём

1. `js/transport_registry.js`: реестр заявок (`GET api/transport_requests.php?from=&to=&status=`): период, фильтр статуса, поиск (название/абонент/адрес/№), **все статусы, включая `done` и `cancelled`**, связанные строки мульти-ТС одной заявки, клик → `Transport.openForm({mode:'edit', requestId})` при `can_edit`, иначе карточка просмотра; чужие заявки видны всем ролям.
2. `js/transport_directory.js`: справочник ТС и баз и пул совместителей — видят все роли, правит только admin (создание/правка баз и ТС с `version`, добавление/удаление совместителя пула с понятным сообщением на `driver_in_use`), **перенос ТС между базами** отдельным действием `move` для admin и viewer (подтверждение «перенос постоянный»; `base_id` через PUT не менять); журнал для admin — просмотр с фильтрами и ссылка «Скачать CSV» (`api/transport_journal.php`, `format=csv`), остальным роли раздела нет.
3. Встраивание: **в `js/transport.js` — только минимальные правки**, добавляющие разделы «Реестр», «Справочник» и (admin) «Журнал» во вкладку «Транспорт» (по образцу, как уже устроены «День/Неделя/Повестка»); остальной код `transport.js` не менять; по одной строке `<script src>` для каждого нового файла в `index.html` рядом со строкой `js/transport.js`.
4. Мобильная «повестка» ≤ 768 px: реестр и справочник читаются списком карточек; 375 px без горизонтального скролла страницы.
5. Безопасность вывода: только `textContent`/`createElement`; пользовательские строки не исполняются.

## Тесты (сьют `transportregistry`, файл `scripts/test_transport_registry.js`)

Красный прогон до реализации — `reports/V10/T11_RED_run_before_impl.txt`. Реальный headless Chromium по CDP + `php -S` на копии БД. ≥ 90 проверок: реестр показывает `done` и `cancelled`; фильтр/поиск/период; мульти-ТС — связанные строки; чужие заявки видны всем ролям, клик у чужой заявки (admin/supervisor_zone0 → заявка `supervisor_zone1` — правка, остальные — просмотр); справочник виден всем, кнопки правки только у admin; создание/правка базы и ТС, конфликт версий, пул (добавление, удаление, `driver_in_use`); перенос ТС для admin и viewer, у supervisor управления нет, запись попадает в журнал; журнал: виден только admin, фильтры, ссылка CSV; 375/1280 без горизонтального скролла; нет исключений JS; экранирование (`<img onerror>`); `data/app.db` не изменена. Существующий сьют `transportboardui` (доска T8) не должен менять результат. В `scripts/verify_all.sh` — `BASELINE`, `ALL_SUITES`, `run_suite` для `transportregistry` (только эти строки).

## Границы

Твои файлы: `js/transport_registry.js`, `js/transport_directory.js`, минимальные правки `js/transport.js` (только для разделов), по одной строке `<script>` в `index.html`, `scripts/test_transport_registry.js`, строки `transportregistry` в `scripts/verify_all.sh`, `reports/V10/T11_*`, `reports/V10/T11_shots/`. Не трогать: `api/`, `js/transport_form.js`, `js/transport_map.js` (параллельные T9/T10), остальной `index.html`, `AGENTS.md`, `data/app.db`.

## Приёмка

- `bash scripts/verify_all.sh transportregistry` и `transportboardui` зелёные; полный `bash scripts/verify_all.sh` → `GATE: PASS` (`tripsform` — при красном перезапуск отдельно, оба прогона в отчёт); `node scripts/check_syntax.js`, `check_no_pii.sh`; `data/app.db` не тронут.
- Скриншоты 375/1280 по ролям в `reports/V10/T11_shots/`.
- Отчёт `reports/V10/T11_REPORT.md`: что именно изменено в `js/transport.js` (`file:line`), GATE-таблица, отклонения.
- Коммит с `t_…` своей карточки.

## Индекс кода

```
Индекс кода (CodeGraph/CODEMAP/rg) — навигация, не истина. Класс задачи: 🟡.
- Перед правкой читай реальный файл (локальный контекст) и сверяй с rg по проекту.
- «Нет вызовов/не используется/impact пуст» ≠ доказательство; для delete/rename/сигнатур — rg по всему репо.
- Триггеры ручной проверки: динамика, DI/события, HTML-строки/window.*, одноимённые символы, JS↔PHP по URL, конфиги/SQL/миграции.
- Индекс устарел после merge/rebase/смены ветки — не доверяй; CODEMAP не покрывает api/*.php.
- Утверждения в квитанции — с file:line и источником (индекс / файл / тест). При 3 расхождениях индекса с файлом — прекрати его использовать и сообщи.
- Приёмка только по git diff, verify_all.sh (GATE таблица целиком), тестам.
```
