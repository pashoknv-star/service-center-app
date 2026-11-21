# V10-T11b — сьют `transportregistry` после слияния с формой T9

Карточка `t_46cbdc45`, ветка `v10-t11-registry`, исполнитель sd_worker_01. Без push/деплоя, `AGENTS.md` не правился.

## 1. Причина (факт, не гипотеза)

Сценарий «вёрстка» (`scripts/test_transport_registry.js`, блок 375/1280): у admin клик по `.tr-req[...] .tr-head` (R2) в сьюте, в отличие от сценариев с `recOpenForm()` (стр. 162; он подменяет `Transport.openForm` записью контекстов), идёт в **настоящий** `Transport.openForm`. После слияния с T9 (`19c4cb9`) это `js/transport_form.js`: открывается `#transportForm` и остаётся поверх. Следующий `gotoSec('directory')` кликает по вкладке раздела «Справочник» в центр её прямоугольника — клик приходит в форму, раздел не открывается.

Доказательство: прогон копии теста без закрытия формы, с диагностикой в `gotoSec` (элемент под точкой клика, `elementFromPoint`) — `reports/V10/T11b_RED_run_without_close.txt`:

```
PASS  admin 1280 клик по заявке открыл форму #transportForm (T9)
FAIL  admin 1280 форма закрыта (#transportForm удалена из DOM)      (закрытие в копии отключено)
FAIL  … Error: раздел «directory» не открылся по клику: {"formInDom":true,"formVisible":true,"topEl":"tf-in","topInsideForm":true}
```

`topEl:"tf-in"`, `topInsideForm:true` — вкладку перекрывает форма T9. Код (`js/transport_registry.js`) корректен: он вызывает `Transport.openForm({mode:'edit', requestId})` по контракту; менять его не пришлось.

## 2. Что изменено

- `scripts/test_transport_registry.js`:
  - сценарий «вёрстка», ветка admin: после клика по заявке — если есть `Transport.__tf` (форма T9), проверяем, что открылась `#transportForm`, что `.tf-dlg` целиком в окне и без горизонтального скролла, затем закрываем `Transport.__tf.close(true)` и проверяем, что `#transportForm` удалена из DOM; если формы нет (заглушка T8) — проверяем, что окна просмотра и `#transportForm` нет. Устойчив и к заглушке T8, и к форме T9. Проверка «клик по заявке с `can_edit` вызывает `Transport.openForm({mode:'edit', requestId})`» не тронута (сценарии admin/zone0/zone1 со стр. ~279–341 по-прежнему на `recOpenForm`);
  - `gotoSec`: при неудаче в сообщение добавляется диагностика (что лежит поверх вкладки).
- `scripts/verify_all.sh`: `BASELINE[transportregistry]` 177 → 183 (одна строка): +3 проверки × 2 ширины (375 и 1280) = +6.
- Остальные места теста, где клик по заявке мог открыть форму (admin / zone0 по заявке zone1 / zone1 / viewer, стр. 279–350): везде вызван `recOpenForm()`, настоящая форма не открывается; других мест с реальным `openForm` нет (`rg "tr-head"` по тесту — все остальные клики после `recOpenForm`, кроме стр. 565, исправленной выше). Для не-admin в «вёрстке» (zone0 по чужой заявке) открывается карточка просмотра и закрывается штатной кнопкой — без изменений.
- Оговорка: ожидаемое число 183 — для состояния с формой T9 (она в `main`). Без T9 (заглушка) сьют зелёный, но проверок 179.

## 3. Проверки

- `bash scripts/verify_all.sh transportregistry` → `transportregistry PASS 183 183`, `GATE: PASS`.
- `bash scripts/verify_all.sh transportform transportboardui` → `transportform PASS 184 184`, `transportboardui PASS 134 134`, `GATE: PASS`.
- Полный `bash scripts/verify_all.sh` — `GATE: PASS (29 suites)`, с первого раза (в т.ч. `tripsform` 131, `tripsstatus` 147 — без перезапусков). Полный вывод: `reports/V10/T11b_GATE_full.txt`.

```
SUITE    RES  PASSED EXPECT   TIME
smoke    PASS     84     84
tasks    PASS     66     66
tasksn8n PASS     27     27
tasksatt PASS     24     24
tasklinks PASS    37     37
transportdb PASS 117    117
transport PASS   157    157
transportboard PASS 77   77
transportgeo PASS 430   430
tasksui  PASS    334    334
tasksmx  PASS     79     79
taskscal PASS    220    220
director PASS    101    101
emptasks PASS     34     34
tasklinksui PASS 211    211
transportboardui PASS 134 134
transportform PASS 184  184
transportregistry PASS 183 183
e51 23/23  e52 41/41  hygiene 19/19  trips 7/7  tripsform 131/131  tripsstatus 147/147
syntax PASS  phplint PASS (50)  pii PASS  refs PASS 28/28  tasklink PASS 43/43
clean PASS
GATE: PASS (29 suites)
```

## 4. Риски

Нет. Файлы вне границ задачи не менялись.
