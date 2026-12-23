# E12R-5 — `tasks-remind`: один итог C6/C7 на напоминание

Задача `t_ce44ed74`. Фактический старт — `main` `8daae99` (спека поверх `55a8b07`); аддендум принят в работу на `92844c4`. Код бэкенда, UI и два других workflow не менялись. На живом n8n ничего не запускалось, не редактировалось и не выкладывалось; push не выполнялся.

## Граф (ребро → назначение)

По `scripts/n8n_deploy.py:130–239`, собранный `n8n/tasks-remind.json`:

- `Every 5 minutes → Get Due → Address Book → Delivery State → Plan`.
- `Plan → Explode Letters → Send Email`; параллельно `Plan → Collect Results[0]` (планы, в том числе без писем).
- `Send Email[success] → Tag Sent → Collect Results[1]`; `Send Email[error] → Tag Failed → Collect Results[2]`.
- `Collect Results → Summarize → Save State → Saved Results → Route`.
- `Route[err пуст] → Mark Sent → Collect Acks[0]`; `Route[иначе] → Mark Failed → Collect Acks[1]`.
- `Collect Acks → Check Ack`.

## Реализация

- `n8n/code/tasks_remind.js:97–180`: разбор локальной стены +05, самая свежая валидная строка на id, `exact` (точный ключ), `repeat` (те же `due` и `attempts`), `advance` (`att+1` и включительное окно), дедупликация получателей, исключение ранее доставленных. `Summarize` проверяет, что на каждое запланированное письмо есть ровно один итог SMTP, затем возвращает одну строку на id. По `reminder_id` сохраняется `ok`; `err` — неповторяющиеся сообщения об ошибках. Пустой список получателей → `no_recipients`.
- `n8n/code/tasks_remind.js:182–227,239–277`: строка upsert с текущими `due` и `att` формируется до HTTP-вызова. Ошибка upsert останавливает ветку, C6/C7 не вызываются. Окно для C7 — `+10…+20` минут от момента агрегации. `Saved Results` маршрутизирует по фактически сохранённому `err`, устраняет повторные выходы upsert для старых дубликатов. В `Check Ack` только 2xx с `success:true` и 409 `not_active` считаются штатными; 401/403, неожиданный ответ и ошибки транспорта дают красный запуск. Оба маршрута ack сходятся до проверки, поэтому ошибка одного ответа не отменяет HTTP-вызовы другого маршрута.
- `scripts/n8n_deploy.py:130–239,258–273,301–317,369–417`: HTTP URL — литерал, override `SCAPP_BASE_URL` только при сборке; креды в экспорте только по имени. При не-200 списка credentials берутся только два remind-id из локального state. Деплой `tasks-remind` запрашивает неактивное состояние. Проверка `MISSING:` срабатывает до обращения к API; экспорт и API используют один снимок конфигурации таблиц. При создании webhook credential запись общего state сохраняет существующие remind-поля (`scripts/n8n_deploy.py:274–286`), JSON других workflow не изменён.

## Сверка с исходниками n8n и действия координатора

Сверка по тегу `n8n@1.122.5`, не запросы к рабочему инстансу:

- `packages/nodes-base/nodes/HttpRequest/V3/HttpRequestV3.node.ts:295–318,349–355` читает `options.response.response.neverError` и `options.response.response.fullResponse` — два уровня `response` обязательны. Нестандартный статус передаётся в `Check Ack`, а не скрывается.
- `packages/nodes-base/nodes/Merge/v3/actions/versionDescription.ts:14–18` задаёт один обязательный вход для `append`; `packages/core/src/execution-engine/workflow-execute.ts:1964–2059` подставляет пустые массивы в отсутствующие входы после выполнения доступных веток. На инстансе проверить все три варианта: только планы, все SMTP fail, смешанный батч. `EmailSend/v2/send.operation.ts:247–263` возвращает `pairedItem` на успехе и per-item fail; `workflow-execute.ts:2346–2375` подмешивает исходный JSON при связанном error-item. `Tag Sent`/`Tag Failed` восстанавливают id из локального индекса письма; для error в тесте есть запасной путь через сохранённые поля JSON. Если нет ни ссылки, ни полей, выполнение падает без ложного C6. Фактический вид `pairedItem` на установленном раннере **не проверялся**.
- Data Table v1 принимает только режимы `list` и `id` (`packages/nodes-base/nodes/DataTable/actions/row/Row.resource.ts:69–96`); `packages/nodes-base/nodes/DataTable/common/utils.ts:27–41` извлекает `value` как ID таблицы. `packages/workflow/src/interfaces.ts:1249–1256` (`INodeParameterResourceLocator`) подтверждает `{__rl: true, mode, value, cachedResultName?}`. Экспорт использует `mode: list`, `value: <id>`, `cachedResultName: <имя>` (имя для отображения). В коммитируемом экспорте — `MISSING:<имя>`; таблицы должны быть доступны тому же n8n-проекту.

Для координатора (здесь не выполнялось):

```sh
# SCAPP_N8N_STATE при необходимости переопределяет путь к локальному state
python3 scripts/n8n_deploy.py build
python3 scripts/n8n_deploy.py deploy tasks-remind
```

До запуска: создать `reminder_delivery` с девятью string-колонками `key`, `reminder_id`, `due`, `ok`, `err`, `att`, `retry_from`, `retry_to`, `updated_at`; подготовить `employee_email`. Заполнить `employee_email_table_id`, `reminder_delivery_table_id` и резервные `remind_token_cred_id`, `remind_smtp_cred_id` в `~/.config/service-center-app/n8n_state.json` (или в файле `SCAPP_N8N_STATE`). Не коммитить локальный экспорт с реальными ID. Проверить, что подхватились таблицы и credentials; если credentials не найдены, выбрать их в UI. Выполнить ручной запуск с контролируемыми получателями: успех обоих, частичный SMTP fail, отсутствие адреса + добавление адреса к ретраю, проверка однократности C6/C7 и порядка Save State → HTTP. Проверить 409/401 и затем подтвердить решение об активации. По умолчанию `saveDataSuccessExecution: none`; если его меняли для живой проверки, вернуть после неё. `scripts/n8n_remind_live.php` не менялся и не заменяет двухполучательную приёмку.

## Остаточные риски и границы контракта

1. **Потеря ack после уже применённого C7 — исправлено.** Когда C5 повторяет прежние `due` и `attempts`, `repeat` сохраняет `ok`, даже если новое окно уже заменило старое или очищено после C6. Если C7 применился, но ответ потерян, `advance` узнаёт следующий срок окна. Покрыто (g)–(i) в `scripts/test_remind_n8n.js:386–413`. Старые строки без валидного `due` не считаются состоянием новой схемы.
2. Правка C3 с тем же `next_at` или с `att+1` внутри окна неотличима от повтора по C5. C3 вне окна начинает новую серию; лимит C7 не переопределяется. Окно предполагает близкие часы и отсутствие задержки около пяти минут между сохранением и C7.
3. SMTP и Data Table не образуют транзакцию: прерывание после принятия письма SMTP, но до upsert, может вызвать повтор. Ручной запуск поверх cron и несколько активных копий тоже могут дать дубли; не запускать одновременно. `sent` означает принятие SMTP, а не попадание письма в ящик. Для большого объёма проверить длительность цикла (таймаут 120 с) и рост таблицы; очистки строк в задаче нет.

## Доказательства

- До изменений: штатный `remindn8n` 59/59; новый тест на прежнем коде: 17 passed, 39 failed (`E12R-5_RED.txt`, первые 56 проверок, дополнительные проверки добавлены после первого зелёного прогона).
- `scripts/test_remind_n8n.js:288–342`: локальный DAG-раннер исполняет код и выражения из **собранного** экспорта; C5–C7, SMTP и Data Table — моки, без тестовых запросов в реальную систему. Циклы (a)–(i), пустые таблицы, смешанный батч, дубликаты upsert, неприменённый C7 в первом цикле и правка вне окна покрыты. Фактический эталон — `scripts/verify_all.sh:91`, 69 проверок. Два прогона build выполняются в изолированной копии, тест с fixture state проверяет все 3 locator; отдельный тест с запрещённым вызовом API проверяет отказ deploy (`scripts/test_remind_n8n.js:171–237`).
- `bash scripts/check_no_pii.sh` → `OK`; AGENTS-патч отдельно (`E12R-5_AGENTS_patch.md`). Предсуществующий неотслеживаемый `.xlsx.bak` в защищённом `staff_project/` не изменялся и не включался в коммит.

### Первый полный прогон (см. `E12R-5_GATE.txt`)

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     5s
tasks    PASS     66     66     8s
tasksn8n PASS     27     27    27s
remindn8n PASS     62     62     4s
tasksatt PASS     24     24     7s
tasklinks PASS     37     37    11s
tasksrem PASS     80     80    12s
transportdb PASS    117    117    10s
transport PASS    157    157    21s
transportboard PASS     77     77     6s
transportgeo PASS    430    430    17s
tasksui  PASS    400    400    37s
tasksmx  PASS     79     79    11s
taskscal PASS    242    242    13s
director PASS    101    101    28s
emptasks PASS     34     34     7s
tasklinksui FAIL    206    211   179s  rc=1 failed=5
transportboardui PASS    134    134   111s
transportform PASS    192    192   139s
transportregistry PASS    183    183   151s
transportmap PASS    267    267   129s
transportui PASS    248    248   255s
e51      PASS     23     23    13s
e52      PASS     41     41     2s
hygiene  PASS     19     19     3s
trips    PASS      7      7     4s
tripsform PASS    131    131    83s
tripsstatus FAIL    141    147   103s  rc=1 failed=6
syntax   PASS      -      -     0s
phplint  PASS     53      -     7s
pii      PASS      -      -     0s
refs     PASS     28     28    44s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43    11s  коммитов 1, с кодом 0, нарушений 0
clean    FAIL
GATE: FAIL (3)
```

`clean` поднял появление двух отчётов во время прогона. Отдельный повтор `tasklinksui tripsstatus`: 211/211 и 146/147, `clean PASS`.

### Второй и третий полные прогоны

Второй:

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     6s
tasks    PASS     66     66    13s
tasksn8n PASS     27     27    28s
remindn8n PASS     62     62     4s
tasksatt PASS     24     24     9s
tasklinks PASS     37     37    13s
tasksrem PASS     80     80     7s
transportdb PASS    117    117    10s
transport PASS    157    157    22s
transportboard PASS     77     77    11s
transportgeo PASS    430    430    18s
tasksui  PASS    400    400    42s
tasksmx  FAIL     78     79    16s  rc=1 failed=1
taskscal PASS    242    242    12s
director PASS    101    101    27s
emptasks PASS     34     34     6s
tasklinksui PASS    211    211   162s
transportboardui PASS    134    134   109s
transportform PASS    192    192   142s
transportregistry PASS    183    183   142s
transportmap PASS    267    267   134s
transportui PASS    248    248   263s
e51      PASS     23     23     3s
e52      PASS     41     41     2s
hygiene  PASS     19     19     3s
trips    PASS      7      7     4s
tripsform FAIL    129    131    95s  rc=1 failed=2
tripsstatus PASS    147    147   105s
syntax   PASS      -      -     0s
phplint  PASS     53      -     8s
pii      PASS      -      -     1s
refs     PASS     28     28    46s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43    11s  коммитов 1, с кодом 0, нарушений 0
clean    PASS

GATE: FAIL (2)
```

Третий:

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     5s
tasks    PASS     66     66    11s
tasksn8n PASS     27     27    27s
remindn8n PASS     62     62     4s
tasksatt PASS     24     24     8s
tasklinks PASS     37     37    13s
tasksrem PASS     80     80     7s
transportdb PASS    117    117    10s
transport PASS    157    157    20s
transportboard PASS     77     77     9s
transportgeo PASS    430    430    18s
tasksui  PASS    400    400    40s
tasksmx  PASS     79     79    13s
taskscal PASS    242    242    12s
director PASS    101    101    29s
emptasks PASS     34     34     7s
tasklinksui PASS    211    211   162s
transportboardui PASS    134    134   104s
transportform PASS    192    192   159s
transportregistry PASS    183    183   149s
transportmap PASS    267    267   118s
transportui PASS    248    248   240s
e51      PASS     23     23     2s
e52      PASS     41     41     2s
hygiene  PASS     19     19     3s
trips    PASS      7      7     3s
tripsform PASS    131    131    78s
tripsstatus FAIL    141    147    93s  rc=1 failed=6
syntax   PASS      -      -     0s
phplint  PASS     53      -     6s
pii      PASS      -      -     0s
refs     PASS     28     28    41s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43    10s  коммитов 1, с кодом 0, нарушений 0
clean    PASS

GATE: FAIL (1)
```

Во втором прогоне `tasksmx` E1: 501,6 мс при пороге 500 мс; `tripsform` — два сценария сохранения supervisor (известные типы падений, см. `PROGRESS.md:14,41`). В третьем обе проверки зелёные; снова шесть падений `tripsstatus` в цепочке сохранения прогноза через кнопку «На подтверждение». Во втором прогоне этот сьют 147/147. Таким образом, каждый сьют прошёл хотя бы в одном прогоне, но единого `GATE: PASS` нет; критерий приёмки остаётся невыполненным. Исправления командировок и матрицы вне разрешённого объёма. На этом этапе коммит был отложен; последующие условия и проверки описаны ниже.

В конце: два build подряд оставили те же байты всех экспортов; `tasks-validate.json`, `tasks-recheck.json` и восстановленная `data/app.db` не отличаются от HEAD. До аддендума `TZ=America/Los_Angeles node scripts/test_remind_n8n.js` — 62/62.


## Прогоны после аддендума

- RED по `due`: 61 passed, 6 failed; в частности (g) и (h), при этом (i) уже работал. RED по locator/deploy: 51 passed, 18 failed, включая ожидаемые отказы статики/ID/deploy и каскад в DAG-моке. Сводки — в `E12R-5_RED.txt`.
- После изменений: `TZ=America/Los_Angeles node scripts/test_remind_n8n.js` → 69/69, `bash scripts/check_no_pii.sh` → OK. Тихий запуск полного гейта начат без других `verify_all.sh`, PHP-серверов и Chromium. Во время прогона дерево не редактировалось.

### Полный gate

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
smoke    PASS     84     84     5s
tasks    PASS     66     66     7s
tasksn8n PASS     27     27    27s
remindn8n PASS     69     69     4s
tasksatt PASS     24     24     8s
tasklinks PASS     37     37    12s
tasksrem PASS     80     80     7s
transportdb PASS    117    117     8s
transport PASS    157    157    18s
transportboard PASS     77     77     6s
transportgeo PASS    430    430    17s
tasksui  PASS    400    400    38s
tasksmx  PASS     79     79    11s
taskscal PASS    242    242    12s
director PASS    101    101    25s
emptasks PASS     34     34     7s
tasklinksui PASS    211    211   171s
transportboardui PASS    134    134   129s
transportform PASS    192    192   154s
transportregistry PASS    183    183   146s
transportmap PASS    267    267   146s
transportui PASS    248    248   245s
e51      PASS     23     23     2s
e52      PASS     41     41     4s
hygiene  PASS     19     19     3s
trips    PASS      7      7     3s
tripsform PASS    131    131    87s
tripsstatus FAIL    143    147    94s  rc=1 failed=3
syntax   PASS      -      -     1s
phplint  PASS     53      -     7s
pii      PASS      -      -     0s
refs     PASS     28     28    45s  удалено 0, со ссылками 0, исключений 0
tasklink PASS     43     43    10s  коммитов 2, с кодом 0, нарушений 0
clean    PASS

GATE: FAIL (1). Логи: /home/hermes/.hermes/profiles/sd_worker_04/cache/scratch/verify_all.TUysjS
```

### Отдельный tripsstatus

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsstatus FAIL    143    147    94s  rc=1 failed=3
clean    PASS

GATE: FAIL (1). Логи: /home/hermes/.hermes/profiles/sd_worker_04/cache/scratch/verify_all.ltnMrs
```

### A/B — baseline 8daae99 (detached worktree)

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsstatus PASS    147    147    91s
clean    PASS

GATE: PASS (1 suites)
```

### A/B — повтор baseline 8daae99

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsstatus PASS    147    147    93s
clean    PASS

GATE: PASS (1 suites)
```

Полный прогон и первый отдельный повтор дали те же три ошибки в сценарии «сбой confirm после сохранения» (`#tripConfirmBtn` отсутствует). На `8daae99` падение не воспроизвелось в двух прогонах; следующий отдельный прогон рабочего дерева тоже зелёный, без изменений кода. Фиксируем как плавающий результат, **не** как доказанное совпадение красного baseline. Условие отдельного зелёного прогона из аддендума §3 выполнено; полный gate остался красным.

### Итоговый отдельный remindn8n перед коммитом

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
remindn8n PASS     69     69     4s
clean    PASS

GATE: PASS (1 suites)
```

Две последовательные сборки с отсутствующим state-файлом не изменили ни одного файла относительно индекса (`git diff --exit-code -- n8n/` после каждой). `data/app.db` после прогонов идентична HEAD; без изменений и оба остальных workflow.

### Повтор tripsstatus в рабочем дереве

```text
SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsstatus PASS    147    147    91s
clean    PASS

GATE: PASS (1 suites)
```
