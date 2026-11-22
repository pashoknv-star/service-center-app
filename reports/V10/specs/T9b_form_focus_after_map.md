# V10-T9b — Транспорт: вернуть фокус в форме после «Применить к точке» (дефект D1 из T12)

Сначала прочитай `reports/V10/specs/00_COMMON.md`, `CONTRACT_UI.md`, и в worktree T12 (ветка `v10-t12-ui`, только чтение: `git -C /home/hermes/wt/v10-t12 show a141a4b:reports/V10/T12_REPORT.md`, раздел D1, и `…:reports/V10/T12_fix_experiment_D1.sh`) — описание дефекта и проверенная на копии правка. Также `reports/V10/T9_REPORT.md`, `reports/V10/T10_REPORT.md` §4/§8 п.8 («форма T9 должна вернуть фокус сама»).

Workspace: worktree `/home/hermes/wt/v10-t9b` (ветка `v10-t9b-focus`, от main). Работай и коммить только там; main и чужие worktree не трогай. Исполнитель: sd_worker_02 (автор формы). Не пушить, не деплоить, `AGENTS.md` не править.

## Дефект (P3, доступность)

После «Применить к точке» в окне «На карте» форма перерисовывает блок (`js/transport_form.js` `applyMap` → `rerenderBlock`, ~стр. 757–776), кнопка «📍 На карте», открывшая окно, откреплена от DOM, окно карты не может вернуть на неё фокус (`js/transport_map.js:688`). Фокус уходит на `<body>`: `Esc` не закрывает форму, `Tab` выводит фокус из модальной формы на `#tabMatrix`.

## Объём

1. Минимальная правка в `js/transport_form.js`: после `rerenderBlock(b)` в `applyMap` вернуть фокус на кнопку `[data-tf-act="map"]` **той же строки** маршрута (если строки/кнопки нет — на ближайший фокусируемый элемент формы, не на `body`). Проверь и другой путь окна карты, который тоже перерисовывает строку («Подставить в маршрут» без закрытия, если он есть) — там фокус должен остаться в окне/форме, а не на `body`.
2. Регрессионная проверка в сьюте `transportform` (`scripts/test_transport_form.js`): красная до правки (после «Применить» `document.activeElement` — `body`; `Esc` не закрывает форму), зелёная после; поднять `BASELINE[transportform]` на число добавленных проверок. Красный прогон — `reports/V10/T9b_RED_run_before_fix.txt`.
3. Не менять `js/transport_map.js` (контракт T10: возврат фокуса — на форме).

## Границы

Твои файлы: `js/transport_form.js` (только `applyMap` и при необходимости соседняя вспомогательная функция), `scripts/test_transport_form.js`, `BASELINE[transportform]` в `scripts/verify_all.sh`, `reports/V10/T9b_*`. Не трогать остальной код, `index.html`, `api/`, `AGENTS.md`, `data/app.db`.

## Приёмка

- `bash scripts/verify_all.sh transportform transportmap transportregistry transportboardui` зелёные; полный `bash scripts/verify_all.sh` → `GATE: PASS` (браузерные сьюты под нагрузкой могут краснеть — перезапуск отдельно, оба прогона в отчёт); `node scripts/check_syntax.js`, `check_no_pii.sh`; `data/app.db` не тронут.
- Отчёт `reports/V10/T9b_REPORT.md`: что изменено (`file:line`), красный/зелёный прогон, GATE-таблица.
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
