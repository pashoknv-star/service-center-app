# V10-T10 — патч к `AGENTS.md` («было / стало»), применяет координатор

## 1. Verification → абзац про эталон `BASELINE`

Было: «…V10-T7: transportgeo 430, V10-T8: transportboardui 134 (все входят в `ALL_SUITES`)».
Стало: добавить «V10-T10: transportmap 267» (`BASELINE[transportmap]=267`, сьют входит в `ALL_SUITES` сразу после `transportboardui`).

## 2. Verification → таблица сьютов: новая строка после `transportboardui`

```
| transportmap (V10-T10) | `bash scripts/verify_all.sh transportmap` (= `node scripts/test_transport_map.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~105 с; скриншоты — `TRANSPORTMAP_SHOTS=<каталог>`; внешних обращений нет: прокси `api/transport_geo.php` смотрит на поддельный сервис `scripts/transport_geo_fake_upstream.php` через `TRANSPORT_GEO_CONFIG`, тайлы `tile.openstreetmap.org` подменяет заглушкой перехват CDP `Fetch`) | `RESULT: 267 passed, 0 failed`; окно «На карте» (`js/transport_map.js`, `window.TransportMap.isAvailable/open`, Leaflet локально `js/vendor/leaflet/`): `role=dialog`+`aria-modal`, ловушка Tab и возврат фокуса, закрытие Esc/×/подложка без `onApply`, поиск только по Enter/«Найти», пин (клик, перетаскивание), обратный геокод, расчёт и округление вверх до 15 мин (110,3→120; 164,6→165; 368,2→375; <15→15), «Подставить в маршрут» → `leg`, «Применить к точке» → `point`, деградация (500 / не-JSON / таймаут / `rate_limited` с одним повтором / 403 / сбой сети / тайлы недоступны), экранирование (`<img onerror>`), наружу из браузера — только тайлы и `POST api/transport_geo.php?action=search\|reverse\|route` с телами `{q}` / `{lat,lon}` / `{lat1,lon1,lat2,lon2}`, 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
```

## 3. Раздел «Решения владельца 2026-11-21 (V10 «Транспорт», фаза A)» — добавить одной строкой

Было: нет.
Стало: «Окно «На карте» (V10-T10, `js/transport_map.js`): z-index 5000 (выше `.tp-ov` 4000 и меню 4100; форма T9 обязана быть ниже), события окна (`click`, `keydown`, `focusin`) гасятся на подложке, а `Esc`/`Tab` обрабатываются на `window` в фазе перехвата — иначе глобальный «клик вне панели» `index.html` и клавиши форм под окном срабатывают; `mouseup`/`mousemove` глушить нельзя (Leaflet слушает их на `document`). После «Применить» форма сама возвращает фокус, если перерисовала строку (кнопка-источник откреплена). Запросы окна — только `POST api/transport_geo.php?action=…` (поиск — по Enter/кнопке, автодополнения нет) и тайлы; шрифты Google в `index.html` — прежняя зависимость страницы, к окну не относится.»

## 4. Секция «Security and side effects» / `DEPLOY_HOSTLAND.md`

Без новых правил: исходящий HTTP из `api/*.php` по-прежнему только `tasks_rules.php` и `transport_geo.php`. Напоминание для T15 (дублирует `T7_AGENTS_patch.md`): в allowlist выкладки добавить `js/vendor/leaflet/leaflet.css` и `js/vendor/leaflet/images/*` (скрипты `leaflet.js`, `transport_geo_round.js`, `transport_map.js` подтянутся как `<script src>` из `index.html`, но CSS и картинки — нет); `<link rel="stylesheet" href="js/vendor/leaflet/leaflet.css">` — тег стилей, не скрипт. Перед выкладкой проверить на Hostland, что nginx не ставит `Referrer-Policy: no-referrer` (политика тайлов OSM требует Referer).
