# V10-T11 — патч к `AGENTS.md` («было / стало»), применяет координатор

## 1. Verification → абзац про эталон `BASELINE`

Добавить «V10-T11: transportregistry 177» (в перечень после «V10-T8: transportboardui 134»).

## 2. Verification → таблица сьютов: новая строка после `transportboardui`

```
| transportregistry (V10-T11) | `bash scripts/verify_all.sh transportregistry` (= `node scripts/test_transport_registry.js`; реальный headless Chromium по CDP + `php -S` на копии `data/app.db`, ~100 с; скриншоты — `TRANSPORTREGISTRY_SHOTS=<каталог>`) | `RESULT: 177 passed, 0 failed`; разделы вкладки «Транспорт»: «Реестр» (`js/transport_registry.js`, `window.TransportRegistry`: все статусы, период, фильтр статуса, поиск на клиенте, связанные строки мульти-ТС, клик → `Transport.openForm({mode:'edit',…})` при `can_edit`, иначе карточка просмотра), «Справочник» и «Журнал» (`js/transport_directory.js`, `window.TransportDirectory`: базы/ТС/пул — правит admin, перенос ТС — admin и viewer, журнал и CSV — только admin), подключение через `Transport.registerSection`, экранирование (`<img onerror>`), 375/1280 без горизонтального скролла; без Chromium падает, а не пропускается |
```

## 3. Раздел «Решения владельца 2026-11-21 (V10 «Транспорт»…)» → строка про UI «Транспорт» (V10-T8) дополнить

Было: «…Подмена формы заявки — присвоением `window.Transport.openForm` (T9).»
Стало: добавить в конец: «Разделы вкладки («Реестр», «Справочник», «Журнал» — admin) подключаются модулями через `Transport.registerSection({id,label,adminOnly,mount,reload,unmount})` (V10-T11); в разделе доска не грузится и не опрашивается, данные раздел грузит сам в `reload()`; окна разделов (в `body`) гасят всплытие `click`, как окна переноса T8.»
