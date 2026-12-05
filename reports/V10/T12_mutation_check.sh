#!/usr/bin/env bash
# V10-T12: мутационная проверка сьюта transportui — каждая «поломка» КОДА ПРИЛОЖЕНИЯ должна давать КРАСНЫЙ прогон.
# Работает на КОПИИ рабочего дерева (rsync без .git, reports, node_modules) — исходные файлы не трогаются, рабочее дерево остаётся чистым.
#   bash reports/V10/T12_mutation_check.sh [номер_мутации ...]     (по умолчанию — все)
# Переменные: FULL=1 — каждая мутация проверяется ПОЛНЫМ сьютом (по умолчанию — только сценарии, которые должны её поймать: TRANSPORTUI_ONLY);
#             DRY=1  — только проверить, что шаблоны мутаций встречаются в файлах ровно один раз; OUT=<каталог логов>.
# Вывод: «Mxx <описание>: RED (N FAIL) | НЕ ПОЙМАНА | ОШИБКА МУТАЦИИ»; полный лог каждой — $OUT/Mxx.log.
set -u
cd "$(dirname "$0")/../.." || exit 2
SRC=$(pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/t12_mut.XXXXXX")
OUT=${OUT:-$WORK/logs}; mkdir -p "$OUT"
rsync -a --exclude .git --exclude reports --exclude node_modules "$SRC/" "$WORK/tree/"
TREE="$WORK/tree"

# mut <id> <сценарии> <описание> <файл> <старое> <новое> [<файл2> <старое2> <новое2>]
mut() {
  local id=$1 only=$2 desc=$3 f1=$4 o1=$5 n1=$6 f2=${7:-} o2=${8:-} n2=${9:-}
  if [ -n "${DRY:-}" ]; then
    MUT_F1="$f1" MUT_O1="$o1" MUT_F2="$f2" MUT_O2="$o2" node "$SRC/reports/V10/T12_mutation_apply.js" count "$SRC" "$id" 
    return
  fi
  # восстановить файлы из исходного дерева
  for f in "$f1" ${f2:+"$f2"}; do cp "$SRC/$f" "$TREE/$f"; done
  MUT_F1="$f1" MUT_O1="$o1" MUT_N1="$n1" MUT_F2="$f2" MUT_O2="$o2" MUT_N2="$n2" node "$SRC/reports/V10/T12_mutation_apply.js" apply "$TREE" "$id" || { echo "$id $desc: ОШИБКА МУТАЦИИ (шаблон не найден или не уникален)"; return; }
  local only_env=""; [ -z "${FULL:-}" ] && only_env="$only"
  (cd "$TREE" && TRANSPORTUI_ONLY="$only_env" timeout 1500 node scripts/test_transport_ui.js >"$OUT/$id.log" 2>&1)
  local res nf nbase; res=$(grep -E '^RESULT:' "$OUT/$id.log" | tail -1)
  nbase=$(grep '^  FAIL' "$OUT/$id.log" | grep -c 'ДЕФЕКТ D')            # известные дефекты приложения (красные и на чистом коде) — не считаются «поимкой»
  nf=$(grep '^  FAIL' "$OUT/$id.log" | grep -vc 'ДЕФЕКТ D')
  if [ "$nf" -gt 0 ]; then echo "$id $desc: RED ($nf FAIL сверх известных дефектов) — $res"; else echo "$id $desc: НЕ ПОЙМАНА — $res (известных дефектов в логе: $nbase)"; fi
  for f in "$f1" ${f2:+"$f2"}; do cp "$SRC/$f" "$TREE/$f"; done
}
WANT=" $* "
run() { local id=$1; shift; case "$WANT" in "  ") mut "$id" "$@";; *" ${id#M} "*|*" $id "*) mut "$id" "$@";; esac; }

# ---- права (API) ----
run M01 S5,S6 "перенос ТС разрешён и supervisor (убрана проверка роли в transport_can_move_vehicle)" api/transport_lib.php "['admin', 'viewer'], true);" "['admin', 'viewer', 'supervisor'], true);"
run M02 S5 "viewer может править заявки (роль viewer приравнена к admin в transport_can_edit_request)" api/transport_lib.php $'    if ($role === \'admin\') {\n        return true;\n    }\n    if ($role !== \'supervisor\') {' $'    if ($role === \'admin\' || $role === \'viewer\') {\n        return true;\n    }\n    if ($role !== \'supervisor\') {'
run M03 S5 "делегирование наоборот: supervisor_zone1 тоже правит заявки zone0" api/transport_lib.php "    'supervisor_zone0' => ['supervisor_zone1'],
];" "    'supervisor_zone0' => ['supervisor_zone1'],
    'supervisor_zone1' => ['supervisor_zone0'],
];"
run M04 S5,S9 "журнал доступен не только admin (require_admin заменён на require_auth)" api/transport_journal.php "require_admin();   // аноним → 401, не admin → 403 (раньше проверки метода)" "require_auth();"
# ---- форма / карта ----
run M05 S1,S4,S7 "водитель остаётся в бригаде (removeFromCrew не вызывается при выборе водителя)" js/transport_form.js "if (val && removeFromCrew(b, val)) note" "if (val && false && removeFromCrew(b, val)) note"
run M06 S2 "Esc не закрывает окно карты (нет закрытия по Escape)" js/transport_map.js $'      ev.preventDefault();\n      ev.stopPropagation();\n      closeSession(s);\n      return;' $'      ev.preventDefault();\n      ev.stopPropagation();\n      return;'
run M07 S2 "заявка утекает наружу: адрес заявки уходит в заголовок окна и в тело запросов к прокси" js/transport_form.js "point: point, prev: prev, title: stopLabel(b, j)," "point: point, prev: prev, title: stopLabel(b, j) + ' ' + ((S.req && S.req.address) || '')," js/transport_map.js "body: JSON.stringify(body) };" "body: JSON.stringify(Object.assign({ t: s.title }, body)) };"
run M08 S2 "округление времени в пути вниз вместо вверх" js/transport_map.js "function roundSec(sec, minMap) {" "function roundSec(sec, minMap) { return sec > 0 ? Math.floor(sec / 900) * 15 : 0;"
run M09 S2 "подстановка перегона автоматически пересчитывает длительность назначения" js/transport_form.js "if (isNum(lg.leg_min)) st.leg_min = ceil15(Math.max(0, lg.leg_min));" "if (isNum(lg.leg_min)) { st.leg_min = ceil15(Math.max(0, lg.leg_min)); b.duration_min = st.leg_min; }"
run M10 S3 "форма показывает «📍 На карте» даже без Leaflet (mapAvailable всегда true)" js/transport_form.js "  function mapAvailable() {" "  function mapAvailable() { return true;"
run M11 S3 "сообщение «Нет связи с картой» скрыто при сбое внешнего сервиса" js/transport_map.js "    w.hidden = false;" "    w.hidden = true;"
# ---- предупреждения ----
run M12 S4 "нет предупреждения crew_overlap (пересечение бригады не замечается)" api/transport_warnings.php "    if (\$crewBusy !== []) {" "    if (false) {"
run M13 S4 "больничный не считается отсутствием (driver_absent не выдаётся)" api/transport_warnings.php "const TRANSPORT_ABSENCE_SCHEDULE_STATUSES = ['vacation', 'sick', 'trip'];" "const TRANSPORT_ABSENCE_SCHEDULE_STATUSES = ['vacation', 'trip'];"
run M14 S4 "форма записывает назначение без галочки подтверждения" js/transport_form.js "        if (!(b.warns && b.warns.checked && b.warns.fp === fp)) {" "        if (false) {"
run M15 S4 "форма не сверяет набор предупреждений: старое подтверждение действует на новый набор" js/transport_form.js "        if (!(b.warns && b.warns.checked && b.warns.fp === fp)) {" "        if (!(b.warns && b.warns.checked)) {"
# ---- перенос ТС / доска ----
run M16 S6 "версия ТС не растёт при переносе" api/transport_vehicles.php "UPDATE vehicles SET base_id = :b, version = version + 1, updated_at = :ts WHERE id = :id AND version = :v" "UPDATE vehicles SET base_id = :b, version = version, updated_at = :ts WHERE id = :id AND version = :v"
run M17 S5 "ручки переноса ТС показаны всем ролям (canMove() всегда true при отрисовке доски)" js/transport.js "    var mv = canMove();" "    var mv = true;"
run M18 S7 "назначение через полночь не показывается на следующем дне доски" js/transport.js "    if (!(e > s)) return null;
    return { s: s - ds" "    if (!(e > s) || absMin(a.start_at) < ds) return null;
    return { s: s - ds"
# ---- журнал ----
run M19 S9 "журнал: POST/PUT/DELETE не отклоняются 405 (проверка метода убрана)" api/transport_journal.php "if ((\$_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'GET') {" "if (false) {"
run M20 S9 "снят триггер append-only на UPDATE журнала (db.php + schema.sql)" api/db.php "CREATE TRIGGER IF NOT EXISTS trg_transport_journal_no_update BEFORE UPDATE ON transport_journal
BEGIN
    SELECT RAISE(ABORT, 'transport_journal is append-only');" "CREATE TRIGGER IF NOT EXISTS trg_transport_journal_no_update BEFORE UPDATE ON transport_journal
BEGIN
    SELECT 1;" api/schema.sql "CREATE TRIGGER IF NOT EXISTS trg_transport_journal_no_update BEFORE UPDATE ON transport_journal
BEGIN
    SELECT RAISE(ABORT, 'transport_journal is append-only');" "CREATE TRIGGER IF NOT EXISTS trg_transport_journal_no_update BEFORE UPDATE ON transport_journal
BEGIN
    SELECT 1;"
run M21 S9 "очистка audit_log стала «сегодня» вместо 7 дней (удаляет свежие записи)" api/helpers.php "time() - 7*86400" "time()"
# ---- реестр / экранирование ----
run M22 S8,S10 "реестр выводит названия через innerHTML (экранирования нет)" js/transport_registry.js "    if (text !== undefined && text !== null) e.textContent = String(text);" "    if (text !== undefined && text !== null) e.innerHTML = String(text);"
run M23 S8 "реестр прячет выполненные и отменённые заявки" js/transport_registry.js "    var rows = M.items.filter(function (r) { return matches(r, M.f.q); });" "    var rows = M.items.filter(function (r) { return matches(r, M.f.q) && r.status !== 'done' && r.status !== 'cancelled'; });"
echo "логи: $OUT"
