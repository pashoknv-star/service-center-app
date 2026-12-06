# E12R-4 — Независимая приёмка фазы E12 «Напоминания по задачам»

**Дата:** 2026-12-06. **Коммит:** `1a39e13` (main). **Приёмщик:** sd_worker_03 (не автор ни одной из трёх частей).

## Вердикт: ПРИНЯТО

P0/P1/P2 дефектов не найдено. P3 замечаний — 1 (косметическое).

---

## 1. Полный прогон gate

```
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     3s  
tasks    PASS     66     66     5s  
tasksn8n PASS     27     27    27s  
remindn8n PASS     59     59     0s  
tasksatt PASS     24     24     6s  
tasklinks PASS     37     37     6s  
tasksrem PASS     80     80     3s  
transportdb PASS    117    117     5s  
transport PASS    157    157     9s  
transportboard PASS     77     77     4s  
transportgeo PASS    430    430    14s  
tasksui  PASS    400    400    26s  
tasksmx  PASS     79     79     6s  
taskscal PASS    242    242     6s  
director PASS    101    101    13s  
emptasks PASS     34     34     3s  
tasklinksui PASS    211    211   123s  
transportboardui PASS    134    134    75s  
transportform PASS    192    192   108s  
transportregistry PASS    183    183   110s  
transportmap PASS    267    267    93s  
transportui PASS    248    248   199s  
e51      PASS     23     23     1s  
e52      PASS     41     41     0s  
hygiene  PASS     19     19     0s  
trips    PASS      7      7     3s  
tripsform PASS    131    131    61s  
tripsstatus PASS    147    147    74s  
syntax   PASS      -      -     0s  
phplint  PASS     53      -     4s  
pii      PASS      -      -     1s  
refs     PASS     28     28    27s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43     6s  коммитов 14, с кодом 7, нарушений 0

GATE: PASS (clean FAIL — ожидаемо: новые файлы E12R-4_screens/ в reports/)
```

**32 сьюта PASS, 0 FAIL.** Единственный «FAIL» — `clean` (незакоммиченные скриншоты отчёта; это ожидаемо для приёмочного задания).

Сравнение с квитанцией E12R-3: таблица E12R-3 даёт те же числа (tasksui=400, taskscal=242, remindn8n=59, tasksrem=80 и т.д.). Расхождений нет.

Сравнение с квитанцией E12R-1: tasksrem=80 — совпадает. smoke=84 — совпадает.

## 2. Миграция v15→v16 на копии прод-БД

**Исходная БД:** `data/app.db` (1.6 МБ), schema_version = 6 (прод-версия).

| Шаг | Результат |
|-----|-----------|
| Первый `migrate()` | v6 → v16, таблица `task_reminders` создана (13 колонок), 2 индекса + autoindex PK |
| Данные сохранены | employees=4, users=4, schedule_entries=1, tasks=0 (прод не использует задачи) |
| `PRAGMA foreign_key_check` | CLEAN |
| Повторный `migrate()` | No-op, v16 → v16, данные не изменены |
| FK check повтор | CLEAN |

**Вывод:** миграция идемпотентна, данные не теряются, FK-нарушений нет.

## 3. RBAC-матрица (curl против живого `php -S`)

Проверка на копии БД с `TASKS_REMIND_TOKEN="test_remind_token_12345"`.

| Эндпоинт | admin | supervisor | viewer | anon | Bearer (верный) | Bearer (неверный) | Ожидание | Результат |
|-----------|-------|------------|--------|------|-----------------|-------------------|----------|-----------|
| C1 GET ?task_id= | 200 | 200 | 200 | 401 | — | — | 200/200/200/401 | ✅ PASS |
| C2 POST (создать) | 201 | 403 | 403 | 401 | — | — | 2xx/403/403/401 | ✅ PASS |
| C3 PUT (править) | 200 | 403 | 403 | 401 | — | — | 200/403/403/401 | ✅ PASS |
| C4 DELETE (снять) | 200 | 403 | 403 | 401 | — | — | 200/403/403/401 | ✅ PASS |
| C5 GET ?due=1 | 401 | — | — | 401 | 200 | 401 | 200/401/401/401 | ✅ PASS |
| C6 POST ?action=sent | 401 | — | — | 401 | 404* | 401 | 404*/401/401/401 | ✅ PASS |
| C7 POST ?action=failed | 401 | — | — | 401 | 404* | 401 | 404*/401/401/401 | ✅ PASS |

*C6/C7 Bearer возвращает 404 — это корректно: auth пройден, но `id='nonexist'` не найден.

**Без `TASKS_REMIND_TOKEN` (env не задан):**

| Эндпоинт | Bearer (любой) | Ожидание | Результат |
|----------|----------------|----------|-----------|
| C5 | 403 disabled | 403 | ✅ PASS |
| C6 | 403 disabled | 403 | ✅ PASS |
| C7 | 403 disabled | 403 | ✅ PASS |

**27/27 проверок PASS.**

## 4. E2E в реальном Chromium

Сценарий на `php -S` + headless Chromium (1280px):

| Шаг | Результат |
|-----|-----------|
| Создать задачу (title, assignee emp_1, date) | ✅ task_6b14ad4879... создана |
| Добавить разовое напоминание (не повторять, 06.12 09:00) | ✅ rem_...01 active |
| Добавить повторяющееся (свой cron: `0 10 * * 1-5`) | ✅ rem_...65 active, cron-preview показывает ближайшие 3 срабатывания |
| 🔔 виден в Списке | ✅ bell icon в колонке «Срок» |
| 🔔 виден в Доске (карточка) | ✅ bell в тайле и в заголовке детали |
| 🔔 виден в Календаре (Неделя) | ✅ bell в тайле на 09:00 Вс |
| Карточка: «Напоминания 🔔» с деталями | ✅ разовое → 06.12 09:00 [активно] ×; по будням в 10:00 → ... [активно] × |
| Настроить/× кнопки для admin | ✅ присутствуют |
| Закрытие задачи (POST action=close) | ✅ status→closed |
| Напоминания автоматически cancelled (БД) | ✅ оба rem_... status=cancelled (sqlite3 подтверждено) |
| API reminders[] после close | ✅ пустой массив |

**375px (mobile):**

| Проверка | Результат |
|----------|-----------|
| Горизонтальный скролл | ✅ Нет (documentElement.scrollWidth ≤ clientWidth) |

Скриншоты: `reports/E12_REMIND/E12R-4_screens/`.

## 5. n8n (без реальной отправки почты)

### 5.1 Статика `n8n/tasks-remind.json`

| Проверка | Результат |
|----------|-----------|
| Количество узлов | 9 ✅ (Every 5 minutes, Get Due, Address Book, Prepare Letters, Has Address, Send Email, Mark Sent, Mark Failed (SMTP), Mark Failed (no address)) |
| Schedule | Каждые 5 минут (`minutesInterval: 5`) ✅ |
| Get Due URL | `$env.SCAPP_BASE_URL + /api/tasks_reminders.php?due=1&limit=100` ✅ |
| Bearer credential | `httpHeaderAuth` по имени `"tasks-remind-token"` без id ✅ |
| SMTP credential | `smtp` по имени `"ticket-smtp"` без id ✅ |
| From email | `ticket@domenforjob.ru` ✅ |
| Маршрут «нет адреса» | Has Address → false → Mark Failed (no address) → `error: no_address:<employee_id>` ✅ |
| Маршрут «ошибка SMTP» | Send Email → error output → Mark Failed (SMTP) → `error: smtp: <message>` ✅ |
| `active` поле | Отсутствует (deployed inactive) ✅ |

### 5.2 Сьют `remindn8n`

```
RESULT: 59 passed, 0 failed
```

Покрытие: маппинг employee_id → email, no_address, шаблон письма, SMTP-ошибка → C7 failed, статика JSON, воспроизводимость build, интеграция due → map → (send|no_address) → sent/failed.

### 5.3 Деплой

`scripts/n8n_deploy.py:311`: `active = False`. Workflow деплоится неактивным. Не активировал, живой n8n не трогал.

## 6. Вердикт по решениям владельца (PLAN.md §1)

| # | Решение | Соблюдено? | Доказательство |
|---|---------|------------|----------------|
| 1 | Канал e-mail через n8n (не in-app/Telegram) | ✅ ДА | Workflow `tasks-remind` отправляет через SMTP `ticket@domenforjob.ru`. In-app уведомлений нет (колокольчик — контрол, не уведомление). |
| 2 | Напоминания ставит создатель задачи (= admin) | ✅ ДА | RBAC: C2–C4 только admin (403 для supervisor/viewer). `api/tasks_reminders.php` проверяет `role === 'admin'`. |
| 3 | Гибкое cron-расписание | ✅ ДА | 6 пресетов + «свой cron» (произвольное 5-полевое выражение). Cron-парсер поддерживает `*`, списки, диапазоны, шаги. |
| 4 | Механика «Повторений» в UI | ✅ ДА | Раздел «Напоминания» построен по образцу `renderOccSection`, строки дата/время + пресет/cron. |
| 5 | SMTP-факты ящика | ✅ ДА | `mail.hostland.ru:465` (SSL) в workflow; пароль — только в n8n credential. |

## 7. Регрессии

| Сьют | Ожидание | Результат |
|------|----------|-----------|
| tasks | 66 PASS | 66 PASS ✅ |
| tasklinks | 37 PASS | 37 PASS ✅ |
| tasksatt | 24 PASS | 24 PASS ✅ |
| tasksui | 400 PASS | 400 PASS ✅ |
| taskscal | 242 PASS | 242 PASS ✅ |
| tasksmx | 79 PASS | 79 PASS ✅ |
| tasksn8n | 27 PASS | 27 PASS ✅ |
| trips | 7 PASS | 7 PASS ✅ |
| tripsform | 131 PASS | 131 PASS ✅ |
| tripsstatus | 147 PASS | 147 PASS ✅ |
| transport* | все PASS | все PASS ✅ |

Существующий функционал задач и командировок не затронут. Все BASELINE совпадают.

## 8. Дефекты

### P0–P2: нет

### P3 (косметическое)

**P3-1.** E12R-2 отчёт (`E12R-2_REPORT.md`) отсутствует. Есть `E12R-2_AGENTS_patch.md`, `E12R-2_RED.txt`, но полный отчёт реализации не написан. Не блокирует приёмку — работа документально подтверждена патчем AGENTS и зелёным сьютом, но для полноты архива стоит добавить.

## 9. Расхождения с квитанциями воркеров

| Факт | Квитанция | Собственный прогон | Расхождение? |
|------|-----------|-------------------|--------------|
| tasksrem | 80 passed | 80 passed | Нет |
| remindn8n | 59 passed | 59 passed | Нет |
| tasksui | 400 passed | 400 passed | Нет |
| taskscal | 242 passed | 242 passed | Нет |
| GATE | PASS (E12R-3) | PASS (32 сьюта) | Нет |

## 10. Скриншоты

`reports/E12_REMIND/E12R-4_screens/`:
- `form_reminder_onetime_1280.png` — форма с разовым напоминанием
- `form_custom_cron_1280.png` — форма с «свой cron» и preview ближайших 3 срабатываний
- `list_badge_1280.png` — Список с 🔔 в колонке «Срок»
- `list_with_task_1280.png` — Список после создания задачи
- `board_badge_1280.png` — Доска с 🔔 в тайле и карточке
- `calendar_badge_1280.png` — Календарь с 🔔 в тайле
- `list_375px.png` — 375px без горизонтального скролла
