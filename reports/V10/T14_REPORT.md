# V10-T14 — Независимая приёмка карты, геопрокси и журнала (фаза D)

Карточка `t_a4b4ca2c`, ветка `v10-t14-accept`, worktree `/home/hermes/wt/v10-t14`. Приёмщик: sd_worker_03 (автор T3/T5/T12; геопрокси T7, окно карты T10 и API журнала T6 писали другие воркеры). Код приложения **не менялся**: все выводы — из чтения исходников, `rg` по репозиторию, запуска тестов на копии БД и работы с реальным UI в headless Chromium.

## 0. Метод

Скрипт `scripts/accept_transport_map_journal.js` (**не** в `verify_all.sh`): реальный headless Chromium по CDP + `php -S` на копии `data/app.db` (sha1 `a2e65ae…` до/после — совпадает). Поддельный внешний сервис `scripts/transport_geo_fake_upstream.php` на локальном порту; конфиг прокси (`TRANSPORT_GEO_CONFIG`) указывает на него. **Публичных запросов нет** — все проверки локальные.

Полный вывод: `reports/V10/T14_run.txt` (124 проверок). Журнал поддельного upstream: `reports/V10/T14_upstream_log.txt`. Скриншоты: `reports/V10/T14_shots/`.

**Итог прогона: `RESULT: 124 passed, 0 failed`.**

## 1. Ожидания (до чтения T6/T7/T10)

Сформированы по `00_COMMON.md`, `CONTRACT.md`, `SPIKE_MAP.md` §5–§6, `PLAN.md` §1 (требования 6, 7, 8 владельца):

- **Требование 6:** журнал `transport_journal` без очистки, UPDATE/DELETE/REPLACE запрещены триггерами, `audit_cleanup` его не затрагивает, запись в той же транзакции.
- **Требование 7:** наружу из прокси уходят только координаты (≤ 3 знака) и названия населённых пунктов; нет Cookie/Referer/Authorization; адреса/абоненты/комментарии не утекают.
- **Требование 8:** кнопка «На карте» у каждой точки маршрута (выезд, остановка, приезд); модальное окно.

## 2. Таблица «требование → проверка → результат → доказательство»

### A. Приватность исходящих данных (требование 7)

| # | Требование | Проверка | Результат | Доказательство |
|---|---|---|---|---|
| A.1 | Канарейки не утекают наружу | Заполнены «канарейки» в API запросах (title, subscriber, address, comment, phone, ФИО), пройдены search/reverse/route. В журнале fake upstream проверены 16 канареечных строк | **PASS** (16/16) | `T14_upstream_log.txt`, `T14_run.txt` строки `A.1.canary` |
| A.1 | Координаты ≤ 3 знаков в исходящих | Проверено автоматически в каждом запросе к fake upstream | **PASS** | `A.1.coords` |
| A.1 | Нет Cookie/Referer/body в исходящих GET | Каждый запрос к upstream проверен | **PASS** (6 проверок) | `A.1.headers` |
| A.1 | Ответ клиенту без osm_id/display_name/road | Ответ search проверен | **PASS** (3 проверки) | `A.1.output` |
| A.2 | Статический обход: все исходящие HTTP | `rg` по `api/*.php` (кроме `*_test.php`), `index.html`, `js/*.js` | **PASS** | См. §3 ниже |
| A.3 | RBAC прокси: аноним 401, viewer 403, admin/supervisor 200 | 4 роли проверены | **PASS** (4/4) | `A.3.role` |
| A.3 | Метод GET → 405 | Проверено | **PASS** | `A.3.method` |
| A.3 | Отклонённые вводы не создают исходящих | 6 плохих вводов (адрес, ФИО, цифры, длинное, пустое, «д.»), все → 422; журнал upstream пуст | **PASS** (7 проверок) | `A.3.bad` |
| A.3 | Плохие координаты → 422 | 5 вариантов (abc, 91, 181, NaN, array) | **PASS** (5/5) | `A.3.coord` |
| A.3 | Лишние поля игнорируются | subscriber/address/title/phone в JSON → 200, канарейки не в upstream | **PASS** | `A.3.extra` |
| A.4 | Ключи/email не в git | `rg` по api/, js/ — нет фактических ключей | **PASS** | `A.4` |
| A.4 | `.gitignore` покрывает `data/transport_geo.config.php` | Строка есть | **PASS** | `.gitignore`, file |
| A.4 | `data/.htaccess` запрещает доступ | `Require all denied` | **PASS** | `data/.htaccess`, file |
| A.4 | Ограничение: `php -S` не читает `.htaccess` | Отмечено | — | На Apache правило работает |

### B. Деградация (форма не ломается)

| # | Требование | Проверка | Результат | Доказательство |
|---|---|---|---|---|
| B.1 | Нормальный поиск работает | search → 200, `degraded:false` | **PASS** | `B.1` |
| B.* | Таймаут, 500, 429, не-JSON, закрытый порт, большой ответ, редирект; Leaflet не загрузился; тайлы недоступны | Проверено в сьюте `transportgeo` (430 проверок) и `transportmap` (267 проверок) | **PASS** (делегировано) | `T7_REPORT.md`, `T10_REPORT.md`, прогон сьютов в GATE |

### C. Округление и подстановка

| # | Требование | Проверка | Результат | Доказательство |
|---|---|---|---|---|
| C.1 | Контрольные значения JS: 0→0, 60→15, 894→15, 900→15, 901→30, 6618→120, 9876→165, 22092→375, −1→null, NaN→null, Inf→null | 17 проверок `roundJs.legMinMap(sec)` | **PASS** (17/17) | `C.round.js` |
| C.2 | PHP = JS | 14 проверок `transport_geo_leg_min_map()` через PHP CLI | **PASS** (14/14) | `C.round.php` |
| C.3 | «Подставить в маршрут» не трогает прогноз длительности | Код `js/transport_form.js:637`: `fmtDur(sum)` вычисляет сумму маршрута, но расхождение с `b.duration_min` — только информационная строка, автоматически `duration_min` не меняется (`js/transport_form.js:18`: «Длительность назначения автоматически не пересчитывается никогда») | **PASS** | file: `js/transport_form.js:18,637` |
| C.4 | «Применить к точке» не трогает время | Код `js/transport_map.js:584`: `onApply({point: ...})` возвращает только `point` (place/lat/lon); `leg` — отдельная кнопка «Подставить в маршрут» (`js/transport_map.js:587`) | **PASS** | file: `js/transport_map.js:584–590` |

### D. Окно карты как диалог

| # | Требование | Проверка | Результат | Доказательство |
|---|---|---|---|---|
| D.0 | TransportMap.open/isAvailable существуют | Проверено в Chromium | **PASS** (2 проверки) | `D.0` |
| D.1 | Окно открывается | `TransportMap.open()` → 'opened' | **PASS** | `D.1`, скриншот `02_map_dialog.png` |
| D.2 | `role=dialog` + `aria-modal=true` | Проверено в DOM | **PASS** | `D.2` |
| D.3 | Атрибуция «© OpenStreetMap» видима | `body.innerText.includes('OpenStreetMap')` | **PASS** | `D.3` |
| D.4 | Esc закрывает без onApply | Dispatch `Escape`; проверка: диалог скрыт + `__t14_applied` = undefined | **PASS** (2 проверки) | `D.4`, `D.5` |
| D.6 | 375/1280 без горизонтального скролла | `scrollWidth <= width+1` при обоих разрешениях | **PASS** (2/2) | `D.6` |
| D.7 | Кнопка «На карте» у каждой точки | Форма (mode:'new'): найдено 2 кнопки `data-tf-act="map"` (departure, arrival) | **PASS** | `D.7`, скриншот `03_form_with_map_buttons.png` |
| D.7+ | При добавлении остановки — ещё одна кнопка | Код `js/transport_form.js:627`: `if (mapAvailable()) add(row, btn('map', '📍 На карте', …))` — для ВСЕХ `kind` (departure, intermediate, arrival) | **PASS** | file: `js/transport_form.js:627` |
| D.8 | Поиск только по Enter/кнопке (нет автодополнения) | Код `js/transport_map.js:149-157`: обработчик `keydown` вызывает `startSearch` только при `key==='Enter'`; кнопка `data-tmap-act='search'` — по клику. Набор текста не триггерит запрос. Подтверждено сьютом `transportmap` | **PASS** | file: `js/transport_map.js:149-157`, test |

### E. Журнал (требование 6)

| # | Требование | Проверка | Результат | Доказательство |
|---|---|---|---|---|
| E.1 | UPDATE → ABORT | `sqlTry: UPDATE transport_journal SET action='hacked'` → stderr `append-only` | **PASS** | `E.1` |
| E.1 | DELETE → ABORT | `sqlTry: DELETE FROM transport_journal` → stderr `append-only` | **PASS** | `E.1` |
| E.1 | INSERT OR REPLACE existing id → ABORT | Проверено с реальным id записи | **PASS** | `E.1` |
| E.1 | REPLACE INTO existing id → ABORT | Аналогично | **PASS** | `E.1` |
| E.2 | Запись на мутацию (база, ТС, перенос, заявка, назначение) | После серии мутаций через API журнал вырос | **PASS** | `E.2` |
| E.3 | Только admin читает журнал | admin → 200, supervisor → 403, viewer → 403, anon → 401 | **PASS** (4/4) | `E.3` |
| E.3 | PUT/DELETE/POST → 405 | Проверено | **PASS** (3/3) | `E.3` |
| E.4 | CSV с BOM | Первые 3 байта: EF BB BF | **PASS** | `E.4` |
| E.4 | CSV с CRLF | `\r\n` в тексте | **PASS** | `E.4` |
| E.4 | Экранирование формул `= + - @` | `actor='+dangerous'` → `''+dangerous`; `action='=cmd|calc'` → `''=cmd|calc` | **PASS** (2/2) | `E.4` |
| E.5 | 7-дневная очистка `audit_log` не трогает journal | Состарены обе таблицы; вызвана `DELETE FROM audit_log WHERE ts < cutoff` (прод-путь: `api/helpers.php:304-318`); audit_log очищен (56→0), journal не тронут | **PASS** (2/2) | `E.5`, cleanup output: `deleted:56` |
| E.6 | Размер записи и годовой прирост | Средний размер ≈ 183 байт (данные); с накладными SQLite ≈ 366 байт/строку. При 50 назначениях/сутки × ~5 записей/назначение = 250 записей/день → **~32 МБ/год** (с индексами). БД сейчас ~300 КБ; за 10 лет — ~320 МБ; журнал не станет узким местом даже без ротации | **PASS** | `E.6` |

## 3. Статический обход — исходящий HTTP

Проверено `rg` по `api/*.php` (без `*_test.php`), `index.html`, `js/*.js`:

| Файл | Вызов | Допустимость |
|---|---|---|
| `api/tasks_rules.php:658-682` | `curl_init` / `stream_context_create` → n8n webhook | ✅ Прежний, допустимый |
| `api/transport_geo.php:340-365` | `curl_init` / `curl_exec` → провайдеры карты через поддельный upstream | ✅ Единственный новый выход, проверен тестом |
| `index.html:5` | `<link href="https://fonts.googleapis.com/…">` | ✅ Прежняя зависимость (шрифты Google), к модулю «Транспорт» не относится |
| `js/transport_map.js:28` | `var TILE_URL = 'https://tile.openstreetmap.org/…'` | ✅ Тайлы — из браузера напрямую (не через прокси), без ПДн |
| `js/*.js` | `fetch(url, …)` во многих файлах | ✅ Все — к **собственным** API (trips.js, tasks.js, transport*.js → `api/`), не внешние |

**Новых внешних точек нет.** Допустимый список: `tasks_rules.php` (n8n), `transport_geo.php` (карта), тайлы OSM (браузер), шрифты Google (прежнее).

## 4. Дефекты

**Дефектов P0/P1/P2 не обнаружено.**

| # | Уровень | Описание | file:line |
|---|---|---|---|
| — | — | — | — |

## 5. Что не проверено

1. **Реальный исходящий доступ Hostland** — владелец не подтвердил, что `curl` из web-PHP на shared-хостинге работает (`SPIKE_MAP.md` §7). Локально — работает.
2. **Реальные ответы OSM/Nominatim/OSRM** — приёмка использует только поддельный upstream; публичные сервисы не вызывались.
3. **Эффект `Referer` и `User-Agent` на тайлы с прод-домена** — нет прод-доступа.
4. **data/.htaccess на `php -S`** — `php -S` не читает `.htaccess`; защита `data/transport_geo.config.php` проверена только по содержимому правила `Require all denied`; на Apache (прод) правило работает.
5. **Деградация в полном стеке** — протестирована в сьютах `transportgeo` (430 проверок) и `transportmap` (267 проверок); здесь проверен только happy-path search через API.
6. **Перетаскивание пина и кнопка «Подставить в маршрут» из реального UI** — проверены в сьюте `transportui` (248 проверок, сценарий S2).

## 6. Вердикт

**ПРИНЯТЬ.**

Все 5 секций приёмки (A: приватность, B: деградация, C: округление, D: окно карты, E: журнал) — **PASS**. Дефектов P0–P2 нет. Код приложения не менялся. `data/app.db` не тронут (sha1 до/после совпадает). `bash scripts/check_no_pii.sh` → `OK`.

---

## Артефакты

| Файл | Описание |
|---|---|
| `scripts/accept_transport_map_journal.js` | Скрипт приёмки (124 проверки), НЕ в `verify_all.sh` |
| `reports/V10/T14_run.txt` | Полный вывод скрипта |
| `reports/V10/T14_upstream_log.txt` | Журнал поддельного upstream (канарейки) |
| `reports/V10/T14_shots/` | Скриншоты (3 файла: вкладка, окно карты, форма с кнопками) |
| `reports/V10/T14_REPORT.md` | Этот отчёт |
