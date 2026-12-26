# E12R-7 — отчёт

## Изменения

- `api/tasks_reminders.php:421-448` — C5 task summary теперь возвращает прежние поля плюс `description`, integer `priority`, `checklist` в порядке `sort_order, id` с `done` как boolean; для отсутствующей задачи возвращаются согласованные пустые значения.
- `api/tasks_reminders_test.php:723,737-765` — обновлено ожидание ключей и добавлены проверки описания без обработки, приоритета, сортировки/boolean чек-листа и значений по умолчанию.
- `n8n/code/tasks_remind.js:20-90` — форматирование срока без преобразования часового пояса, подписи приоритета, описание и чек-лист; отсутствующие поля старого API пропускаются. Тема осталась без изменения.
- `n8n/tasks-remind.json` — пересобран через `scripts/n8n_deploy.py build`; вручную не редактировался.
- `scripts/test_remind_n8n.js:27,47-73` — проверки содержимого письма, форматирования дат, старого API, неизвестного приоритета и пустого чек-листа.
- `scripts/verify_all.sh:91` — BASELINE `tasksrem` поднят с 80 до 82; `remindn8n` остаётся 77.
- `reports/E12_REMIND/E12R-7_AGENTS_patch.md` — подготовлено предложение обновить AGENTS.md; ждёт одобрения владельца. Сам `AGENTS.md` не менялся.
- Контракт C5 и §Письмо уже обновлён координатором в исходном HEAD `a1520a5`; в рамках этого изменения контрактный файл не редактировался.

Кодовый коммит: `2358ccb` (`E12R-7: informative task reminder email (t_df5b5e0d)`). Push и деплой не выполнялись.

## Фактический образец `buildBody()`

```text
Здравствуйте, Иван Иванов!

Напоминание по задаче.

Название: Подготовить договор
Описание: Собрать документы
Согласовать с руководителем
Срок: 24.12.2026, 10:00 – 18:00
Приоритет: Высокий
Чек-лист (выполнено 1 из 3):
    ☑ Собрать документы
    ☐ Отправить на согласование
    ☐ Получить подпись

Открыть в приложении: https://scapp.domenforjob.ru/

—
Автоматическое напоминание service-center-app (отправитель: ticket@domenforjob.ru).
```

## Проверки

До правок исходные suites: `tasksrem` 80/80, `remindn8n` 77/77. RED после тестовых изменений подтвердил ожидаемые падения новых контрактных утверждений. После реализации:

- `bash scripts/verify_all.sh tasksrem remindn8n` → `GATE: PASS (2 suites)`; tasksrem 82/82, remindn8n 77/77.
- `python3 scripts/n8n_deploy.py build` два раза после коммита → оба завершились успешно; `git diff --exit-code -- n8n/` → чисто. Автотест remindn8n также подтвердил byte-for-byte воспроизводимость сборки и плейсхолдеры ID в export.
- `node scripts/check_syntax.js` → `failed: 0`; `php -l api/tasks_reminders.php` → синтаксис валиден; `node --check` для n8n source и JS test → успешно.
- `bash scripts/check_no_pii.sh` → OK.
- Полный `bash scripts/verify_all.sh` на закоммиченном кодовом дереве `2358ccb` → `GATE: PASS (33 suites)`, таблица полностью:

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     6s  
tasks    PASS     66     66     9s  
tasksn8n PASS     27     27    28s  
remindn8n PASS     77     77     4s  
tasksatt PASS     24     24     8s  
tasklinks PASS     37     37    15s  
tasksrem PASS     82     82     7s  
transportdb PASS    117    117    10s  
transport PASS    157    157    18s  
transportboard PASS     77     77     7s  
transportgeo PASS    430    430    17s  
tasksui  PASS    478    478    35s  
tasksmx  PASS     79     79    12s  
taskscal PASS    242    242    13s  
director PASS    101    101    26s  
emptasks PASS     34     34     5s  
tasklinksui PASS    211    211   158s  
transportboardui PASS    134    134   101s  
transportform PASS    192    192   175s  
transportregistry PASS    183    183   139s  
transportmap PASS    267    267   143s  
transportui PASS    248    248   260s  
e51      PASS     23     23     4s  
e52      PASS     41     41     2s  
hygiene  PASS     19     19     2s  
trips    PASS      7      7     4s  
tripsform PASS    131    131    78s  
tripsstatus PASS    147    147    92s  
syntax   PASS      -      -     0s  
phplint  PASS     53      -     6s  
pii      PASS      -      -     0s  
refs     PASS     28     28    47s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43    11s  коммитов 3, с кодом 1, нарушений 0
clean    PASS

GATE: PASS (33 suites)
```

## Не проверено / ограничения

- Живой продовый API, активация workflow на n8n и фактическое получение письма не проверялись: команды «Деплой» не было. Совместимость и формат проверены локально.
- В начале работы уже имелся посторонний untracked backup `staff_project/Roadmap доработок (обновлён).xlsx.bak-2026-11-28`; он не изменялся и не включался в коммит. Gate `clean` прошёл.
- `data/app.db` не менялась; тесты backend выполнялись штатным suite на временной копии БД.
