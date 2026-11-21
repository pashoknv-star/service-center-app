# V10-T11b — Транспорт: сьют `transportregistry` после слияния с формой T9

Сначала прочитай `reports/V10/specs/00_COMMON.md`, `reports/V10/specs/CONTRACT_UI.md` (§1, §4), `reports/V10/T11_REPORT.md`, `reports/V10/T9_REPORT.md` (форма `#transportForm`, `Transport.__tf.close(true)`).

Workspace: worktree `/home/hermes/wt/v10-t11` (ветка `v10-t11-registry`, уже содержит слитый `main` с формой T9 — коммит `19c4cb9`). Работай и коммить только там. Исполнитель: sd_worker_01. Не пушить, не деплоить, `AGENTS.md` не править.

## Проблема (воспроизводится детерминированно, 3 прогона из 3)

`bash scripts/verify_all.sh transportregistry` после слияния с T9: `RESULT: 151 passed, 1 failed` (эталон 177). Падает сценарий «вёрстка» (`scripts/test_transport_registry.js:144` `gotoSec`, вызов на `:567`): «раздел «directory» не открылся по клику». Гипотеза координатора (проверить, не принимать на веру): у admin клик по `.tr-head` заявки теперь открывает **настоящую** форму T9 (`#transportForm`, `Transport.openForm({mode:'edit'})`) вместо заглушки T8, форма остаётся поверх и перекрывает вкладки разделов. Тест писался, когда подмены `openForm` не было.

## Объём

1. Найди причину фактом (скриншот/DOM/лог), не гипотезой. Исправь **тест** (и только если причина в коде — минимально код): после открытия карточки/формы закрывать её перед переходом (`Transport.__tf.close(true)` или штатная кнопка закрытия формы). Не ослабляй проверки: «клик по заявке с `can_edit` вызывает `Transport.openForm({mode:'edit', requestId})`» должна оставаться проверкой (допустимо дополнительно проверять, что открылась `#transportForm`).
2. Проверить остальные места теста, где клик по заявке у admin или у `supervisor_zone0` по заявке `supervisor_zone1` мог открыть форму; сьют должен быть устойчив и к заглушке T8 (без T9), и к форме T9.
3. После фикса: `transportregistry` — 177 проверок (или больше, если добавишь; тогда поднять `BASELINE[transportregistry]` одной строкой), затем `transportform` и `transportboardui` зелёные, затем полный `bash scripts/verify_all.sh` → `GATE: PASS` (браузерные `tripsform`/`tripsstatus` флейкают под нагрузкой — при красном перезапусти отдельно и приведи оба прогона).
4. Отчёт `reports/V10/T11b_REPORT.md` (причина с доказательством, что изменено, GATE-таблица). Коммит с `t_…` своей карточки в сообщении.

## Границы

Твои файлы: `scripts/test_transport_registry.js`, при необходимости `js/transport_registry.js`, `scripts/verify_all.sh` (только `BASELINE[transportregistry]`, если изменится), `reports/V10/T11b_*`. Не трогать: `js/transport_form.js`, `js/transport_map.js`, `js/transport.js`, `api/`, `AGENTS.md`, `data/app.db`.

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
