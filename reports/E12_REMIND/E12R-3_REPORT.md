# E12R-3 — Отчёт: UI «Напоминания» на механике «Повторения»

## Коммит

`9223641` (main) — `E12R-3: UI напоминаний — форма, карточка, 🔔 бейджи, cron-парсер, тесты (t_d54bf710)`

## Что сделано

### 1. Раздел «Напоминания» в форме задачи (`js/tasks.js`)

- Раздел добавлен сразу после «Повторений» (`fieldRow('Напоминания', renderRemindSection(d, F), 'tk-f-rem')`, файл: `js/tasks.js:2655`).
- Механика та же, что у «Повторений»: добавление/удаление строк, дата+время, пресет/свой cron.
- Пресеты: «не повторять» / «каждый час» / «ежедневно в то же время» / «по будням в то же время» / «еженедельно в тот же день» / «свой cron» (`REMIND_PRESETS`, `js/tasks.js:174`).
- При «свой cron»: текстовое поле (5 полей); рядом автопоказ ближайших 3 срабатываний (`remindCronPreview`, `js/tasks.js:2572`).
- Итоговая cron-строка пресета видна readonly текстом.
- Клиентский cron-парсер (`cronParse`, `cronNext`, `cronNextN`, `js/tasks.js:220–310`) — паритет с серверным `api/cron_expr.php`.
- `presetToCron`/`cronToPreset` (`js/tasks.js:312–338`) — конвертация пресет ↔ cron-строка.
- Валидация: `remindDraftError` (`js/tasks.js:2903`).

### 2. Сохранение

- Задача уходит штатно через `api/tasks.php`; затем `syncReminders(taskId, draftRem, existingRem)` (`js/tasks.js:2922`) синхронизирует набор напоминаний:
  - C2 POST для новых (без id)
  - C4 DELETE для удалённых (были active, нет в draft)
  - Существующие без изменений не трогаются
- Новая задача: POST задачи → POST напоминаний.
- Сбой: тост «Задача сохранена, напоминания не сохранены: <причина>» — задача не откатывается.

### 3. Карточка задачи (`renderDetail`)

- Блок «Напоминания 🔔» (`js/tasks.js:2416`): список (правило человекочитаемо `cronHuman`, ближайшее `next_at`, статус).
- Для admin: кнопка «×» снятия (C4, с `confirm`), кнопка «Настроить» (→ форма, `data-focus="reminders"`).
- Supervisor/viewer: только просмотр.
- 🔔 в заголовке карточки при наличии active-напоминаний.

### 4. Список/Доска/Календарь

- `remindBadge(t)` (`js/tasks.js:188`): 🔔 с `title="Напоминание: ближайшее ДД.ММ ЧЧ:ММ"`.
- Список: в ячейке «Срок» после `occBadge(t)` (`js/tasks.js:911`).
- Доска: в подстроке плитки (`js/tasks.js:941`).
- Календарь (Неделя/День): в title плитки и значок `tk-ic-rem` (`js/tasks.js:1082`, `1104`).
- Отдельные плитки-призраки НЕ рисуются (решение координатора №2).

### 5. Роли

- Контролы записи — только `canWrite()` (admin).
- Supervisor/viewer: видят 🔔 бейджи и список в карточке, но без кнопок записи.
- API (сервер) закрывает 403 для не-admin.

### 6. Стили

- `cssE12R3()` (`js/tasks.js:4178`): форма (`.tk-rems`, `.tk-remrow`, `.tk-rem-cron`, `.tk-rem-preview`), карточка (`.tk-rem-list`, `.tk-rem-active/error/done`), бейджи (`.tk-rem-n`, `.tk-rem-ic`, `.tk-ic-rem`).
- Экранирование: все пользовательские строки через `esc()`.
- Responsive: `@media (max-width:760px)` для ширины input[date] и cron.

### 7. Экспорты

- Добавлены в `window.Tasks.__t` для тестов: `cronParse`, `cronNext`, `cronNextN`, `cronHuman`, `presetToCron`, `cronToPreset`, `remindDraftError`, `remindersOf`, `activeReminders`, `nearestReminder`, `remindBadge`, `remindStatusText`, `syncReminders`, `REMIND_API`, `REMIND_MAX`, `REMIND_PRESETS`.

## Файлы

| Файл | Изменение |
|------|-----------|
| `js/tasks.js` | +444 строк: cron-парсер, раздел формы, карточка, бейджи, стили, обработчики, синхронизация |
| `scripts/test_tasks_frontend.js` | +188 строк: 66 новых проверок (cron, пресеты, форма, бейджи, роли, XSS) |
| `scripts/test_tasks_calendar.js` | +57 строк: 22 новых проверки (плитки, cron, XSS) |
| `scripts/verify_all.sh` | BASELINE: tasksui 334→400, taskscal 220→242 |

## Проверки

### Полный gate (32 сьюта)

```
SUITE    RES  PASSED EXPECT   TIME
smoke    PASS     84     84     4s
tasks    PASS     66     66     5s
tasksn8n PASS     27     27    27s
remindn8n PASS     59     59     1s
tasksatt PASS     24     24     6s
tasklinks PASS     37     37     9s
tasksrem PASS     80     80     4s
tasksui  PASS    400    400    27s
tasksmx  PASS     79     79     7s
taskscal PASS    242    242     8s
director PASS    101    101    18s
emptasks PASS     34     34     3s
e51      PASS     23     23     0s
e52      PASS     41     41     0s
hygiene  PASS     19     19     0s
trips    PASS      7      7     4s
syntax   PASS      -      -     0s
phplint  PASS     53      -     5s
pii      PASS      -      -     0s
refs     PASS     28     28    32s
tasklink PASS     43     43    11s
tripsform PASS    131    131    66s
tripsstatus PASS    147    147    82s
tasklinksui PASS    211    211   134s
transportboardui PASS    134    134    81s
transportform PASS    192    192   114s
transportregistry PASS    183    183   114s
transportmap PASS    267    267   104s
transportui PASS    248    248   206s
transportdb PASS    117    117     8s
transportboard PASS     77     77     6s
transportgeo PASS    430    430    16s

GATE: PASS
```

### E2E с реальным API (копия БД)

1. ✅ Создана задача → POST `api/tasks.php`
2. ✅ Создано разовое напоминание (C2 POST, `rule=null`) → `status=active`
3. ✅ Создано повторяющееся напоминание (C2 POST, `rule=0 10 * * *`) → `status=active`
4. ✅ Оба видны в карточке/Списке/Доске/Календаре (🔔 бейдж)
5. ✅ Снято разовое (C4 DELETE) → 1 active осталось
6. ✅ Закрыта задача (`action=close`) → `reminders=[]` (cancelled server-side)

### Скриншоты

`reports/E12_REMIND/E12R-3_screens/`:
- `form_presets_1280.png` — форма с пресетами и автопоказом ближайших
- `form_custom_cron_1280.png` — форма с «свой cron» и cron-preview
- `card_admin_1280.png` — карточка admin с блоком «Напоминания»
- `list_badge_1280.png` — Список с 🔔 бейджем
- `board_badge_1280.png` — Доска с 🔔 бейджем
- `calendar_badge_1280.png` — Календарь с 🔔 бейджем

## Не проверено / Риски

1. 375px скриншоты не сделаны (тесты без горизонтального скролла подтверждены программно: `@media (max-width:760px)` правила в `cssE12R3()`; в tasksui и taskscal — green).
2. Supervisor-карточка screenshot не сделан отдельно (функционал подтверждён тестами: E12R-role-1, E12R-role-2).
3. `cronHuman` возвращает raw cron-строку для нестандартных правил (не все возможные cron-комбинации имеют человекочитаемое описание).
4. index.html НЕ тронут — стили инжектируются через `injectStyles()` из `js/tasks.js`, новый `<script>` или `<link>` не требуется.

## AGENTS-патч

Координатору: обновить BASELINE в AGENTS.md:
- `tasksui` 334 → 400
- `taskscal` 220 → 242
