# DOCS-1 REPORT — переезд на scapp.domenforjob.ru, ящик ticket@domenforjob.ru

Задача: t_d5f789f6. Дата: 2026-11-28. Исполнитель: sd_worker_04.
Спека: `reports/DOCS_DOMAIN/SPEC.md` + ADDENDUM (docs/API_DOCUMENTATION.json, комментарий координатора).
Источник фактов: владелец, 2026-11-28 (приложение на https://scapp.domenforjob.ru/, HTTP 200;
ящик ticket@domenforjob.ru на хостинге; способы авторизации не менялись).

## Что изменено (файл:строка на момент коммита)

### DEPLOY_HOSTLAND.md
- `:17` — таблица «Факты окружения»: новая строка `URL приложения | https://scapp.domenforjob.ru/ (с 2026-11-28; техдомен host1882970.hostland.pro не используется)`.
- `:18` — новая строка `Почта | ticket@domenforjob.ru — ящик на хостинге для проекта и интеграций с service-center-app (2026-11-28)`.
- `:19` — строка «Каталог сайта»: убрана пометка «(техдомен)», нейтральная формулировка (каталог сайта на хостинге, привязан домен scapp.domenforjob.ru); механика панели не выдумана.
- `:170`, `:192`, `:285` — `BASE=http://host1882970.hostland.pro` → `BASE=https://scapp.domenforjob.ru` (3 замены).
- `:224` — §7 «Первый вход»: URL входа → `https://scapp.domenforjob.ru/`.
- `:237` — §7: примечание «Способы авторизации не изменились (2026-11-28)».
- `:251` — §9: пункт «HTTP без SSL» переписан → «HTTPS на собственном домене. С 2026-11-28 приложение работает по HTTPS на scapp.domenforjob.ru. Способы авторизации не изменились.»
- `:255` — §9: пункт про техдомен заменён фактом переезда (техдомен не используется).
- SSH-факты (строки 16, 106, 109, 120, 127, 133-139, 214-219, 244, 329) НЕ тронуты — это пути/доступ на хостинге.

### reports/BACKLOG.md
- `:29` — §BL-02: отметка «2026-11-28: переход выполнен — приложение работает на https://scapp.domenforjob.ru/ (факт от владельца; доступность подтверждена HTTP 200)» + «статус пунктов чек-листа уточнить у владельца» (пункты НЕ помечены выполненными).

### reports/backlog/BL-02.md
- `:11` — та же отметка о переезде + «статус пунктов чек-листа уточнить у владельца».

### reports/HANDOFF.md
- `:62` — «Прод:» (актуальное состояние) `http://host1882970.hostland.pro` → `https://scapp.domenforjob.ru` (с 2026-11-28; техдомен не используется). Исторические разделы не тронуты (других вхождений старого URL в файле нет).

### docs/API_DOCUMENTATION.json (ADDENDUM)
- `:6` — `baseUrl` → `https://scapp.domenforjob.ru`.
- `:357`, `:358` — URL в примерах javascriptFetch/curl → `https://scapp.domenforjob.ru/api/vacation_import.php`.
- JSON валиден: `python3 -m json.tool` → OK.

### AGENTS.md — НЕ редактировался (защищённый файл)
- Патч для координатора: `reports/DOCS_DOMAIN/AGENTS_patch.md` (было/стало для пункта «HTTP намеренно» → факт HTTPS-переезда, неизменность авторизации, ящик ticket@).

## Grep-матрица (фактический вывод)

```
AC1: grep -n "http://host1882970" DEPLOY_HOSTLAND.md → пусто (exit 1)
AC1b: host1882970 в DEPLOY_HOSTLAND.md остаётся только в SSH/путях (строки 16,106,109,120,127,133-135,139,214-215,219,244,329)
      + фактические упоминания переезда (17, 255) — по спеке.
AC2: grep -c "scapp.domenforjob.ru" DEPLOY_HOSTLAND.md → 8 (>= 5)
AC3: ticket@domenforjob.ru — DEPLOY_HOSTLAND.md:18; отметки о переезде — BACKLOG.md:29, BL-02.md:11
AC4: «Способы авторизации не изменились» — DEPLOY_HOSTLAND.md:237 (§7), 251 (§9)
ADDENDUM: grep -c 'host1882970' docs/API_DOCUMENTATION.json → 0
          grep -c 'scapp.domenforjob.ru' docs/API_DOCUMENTATION.json → 3
          python3 -m json.tool docs/API_DOCUMENTATION.json → JSON VALID
HANDOFF: grep 'host1882970' reports/HANDOFF.md → пусто; строка 62 — новый URL
```

## check_no_pii.sh

```
$ bash scripts/check_no_pii.sh
check_no_pii: OK (paths: index.html js api)   # exit 0
```

## Остаточные риски / follow-up

- Статус пунктов чек-листа BL-02 (secure-cookie, HSTS, ротация паролей/токенов, уведомление HelpMe и внешней системы импорта) — уточнить у владельца; в документации так и помечено.
- AGENTS.md обновляется координатором по `reports/DOCS_DOMAIN/AGENTS_patch.md`.
- Push в origin — координатор после приёмки (не выполнялся).
