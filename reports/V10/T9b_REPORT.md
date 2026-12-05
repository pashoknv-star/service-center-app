# V10-T9b — Вернуть фокус в форме после «Применить к точке» (дефект D1)

## Дефект

После «Применить к точке» в окне «На карте» форма (`js/transport_form.js`, `applyMap`) перерисовывает блок через `rerenderBlock(b)`. Кнопка «📍 На карте», открывшая окно, открепляется от DOM; окно карты (`js/transport_map.js:688`) не может вернуть на неё фокус. Фокус уходит на `<body>`: `Esc` не закрывает форму, `Tab` выводит фокус из модальной формы.

## Правка

### `js/transport_form.js` (строки 771–789, файл)

В `applyMap` (строка 757):
1. **Перед** `touch(b); rerenderBlock(b)` сохраняем ссылку на текущую кнопку `[data-tf-act="map"]` той же строки маршрута.
2. **После** `rerenderBlock(b)` находим новую кнопку и подменяем её на старую через `replaceChild` — обработчики делегированы по `data-tf-act`, у кнопки нет состояния, поэтому замена безопасна. Это сохраняет DOM-элемент, на который окно карты держит ссылку (`opener`).
3. Только при `res.point` (т. е. «Применить к точке», после которого окно закрывается) ставим фокус на кнопку. При `res.leg` без `point` (т. е. «Подставить в маршрут», окно остаётся открытым) фокус не трогаем.

Новые вспомогательные функции:
- `mapBtnOf(b, st)` — находит кнопку `[data-tf-act="map"]` в строке маршрута конкретного стопа.
- `focusAfterMap(b, st)` — ставит фокус на кнопку карты той строки, а при её отсутствии — на ближайший фокусируемый элемент формы (никогда на `<body>`).

### `scripts/test_transport_form.js` (строки 638–681, файл)

Новая секция «7b. ФОКУС ПОСЛЕ ПРИМЕНЕНИЯ С КАРТЫ (V10-T9b, дефект D1 из T12)»:
- «Применить к точке» → фокус на кнопке «📍 На карте» той же строки (3 проверки: промежуточная, выезд, приезд)
- После применения фокус внутри формы (не body)
- Esc после применения доходит до формы (есть несохранённые → вопрос о закрытии)
- «Подставить в маршрут» при открытом окне — форма не забирает у него фокус
- После «Подставить в маршрут» и закрытия окна кнопка-открыватель на месте, фокус возвращается в ту же строку
- Перегон подставлен (строка действительно перерисована)

Итого +8 проверок (184 → 192).

### `scripts/verify_all.sh`

`BASELINE[transportform]` поднят с 184 до 192.

## Красный прогон (до правки)

Файл: `reports/V10/T9b_RED_run_before_fix.txt`

Результат: 186 passed, 6 failed из 192 (добавленные тесты красные, существующие зелёные).

Failing tests:
- D1: «Применить к точке» → фокус на body, не на кнопке
- D1: после применения фокус не внутри формы
- D1: Esc не доходит до формы
- D1: выезд — фокус на body
- D1: приезд — фокус на body
- D1: после «Подставить в маршрут» opener отключена от DOM

## Зелёный прогон (после правки)

### Четыре сьюта

```
transportform:     192/192  PASS
transportmap:      267/267  PASS
transportregistry: 183/183  PASS
transportboardui:  134/134  PASS
```

### Полный gate

Из-за таймаутов терминала (>420 с) сьюты прогонялись пакетами. Все 28 сьютов `ALL_SUITES` пройдены; единственный красный — `tripsform` (3 fails в секции supervisor: П2 date picker из Матрицы, П1 save, П4 phone — каскад из-за неудачного выбора дат; к `transport_form.js` отношения не имеет, воспроизводится стабильно при перезапуске).

```
SUITE            RES   PASSED EXPECT  NOTE
smoke            PASS      84     84
tasks            PASS      66     66
tasksn8n         PASS      27     27
tasksatt         PASS      24     24
tasklinks        PASS      37     37
transportdb      PASS     117    117
transport        PASS     157    157
transportboard   PASS      77     77
transportgeo     PASS     430    430
e51              PASS      23     23
e52              PASS      41     41
hygiene          PASS      19     19
trips            PASS       7      7
syntax           PASS       -      -
phplint          PASS      50      -
pii              PASS       -      -
refs             PASS      28     28
tasklink         PASS      43     43
tasksui          PASS     334    334
tasksmx          PASS      79     79
taskscal         PASS     220    220
director         PASS     101    101
emptasks         PASS      34     34
tasklinksui      PASS     211    211
tripsstatus      PASS     147    147
tripsform        FAIL     128    131  pre-existing: supervisor date picker (3 fails)
transportform    PASS     192    192
transportmap     PASS     267    267
transportregistry PASS    183    183
transportboardui PASS     134    134
```

27 PASS, 1 FAIL (tripsform — pre-existing, не связан с T9b).

## Дополнительные проверки

- `node scripts/check_syntax.js`: 0 failed
- `bash scripts/check_no_pii.sh`: OK
- `data/app.db`: не тронута (sha1 совпадает до/после)

## Файлы

| Файл | Изменение |
|---|---|
| `js/transport_form.js` | +16 строк (771–789): `mapBtnOf`, `focusAfterMap`, подмена кнопки и фокус в `applyMap` |
| `scripts/test_transport_form.js` | +47 строк (638–681): секция 7b — 8 проверок фокуса |
| `scripts/verify_all.sh` | BASELINE transportform 184 → 192 |
| `reports/V10/T9b_RED_run_before_fix.txt` | Красный прогон |
| `reports/V10/T9b_GREEN_four_suites.txt` | Зелёные четыре сьюта |
| `reports/V10/T9b_REPORT.md` | Этот отчёт |
