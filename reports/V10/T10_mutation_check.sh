#!/usr/bin/env bash
# V10-T10: мутационная проверка сьюта transportmap — каждая «поломка» js/transport_map.js должна давать КРАСНЫЙ прогон.
# Работает на копии рабочего дерева (rsync без .git и reports) — исходный js/transport_map.js не трогается.
#   bash reports/V10/T10_mutation_check.sh [номер_мутации ...]     (по умолчанию — все)
# Вывод: «Mxx <описание>: RED (N FAIL) | НЕ ПОЙМАНА»; полный лог каждой — $OUT/Mxx.log.
set -u
cd "$(dirname "$0")/../.." || exit 2
SRC=$(pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/t10_mut.XXXXXX")
OUT=${OUT:-$WORK/logs}; mkdir -p "$OUT"
rsync -a --exclude .git --exclude reports --exclude node_modules "$SRC/" "$WORK/tree/"
MAP="$WORK/tree/js/transport_map.js"
cp "$MAP" "$WORK/orig.js"

# mut <id> <описание> <старое> <новое> — замена ровно одного вхождения (node, без зависимости от экранирования sed)
mut() {
  local id=$1 desc=$2 old=$3 new=$4 old2=${5:-} new2=${6:-}
  if [ -n "${DRY:-}" ]; then   # DRY=1: только проверить, что шаблон мутации встречается в файле ровно один раз
    MUT_OLD="$old" MUT_OLD2="$old2" node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8"); const c=(p)=>s.split(p).length-1; console.log(process.argv[2]+" вхождений: "+c(process.env.MUT_OLD)+(process.env.MUT_OLD2?" / "+c(process.env.MUT_OLD2):""));' "$MAP" "$id"; return
  fi
  cp "$WORK/orig.js" "$MAP"
  MUT_OLD="$old" MUT_NEW="$new" MUT_OLD2="$old2" MUT_NEW2="$new2" node -e '
    const fs=require("fs"); const f=process.argv[1]; let s=fs.readFileSync(f,"utf8");
    const rep=(o,n)=>{ const i=s.indexOf(o); if(i<0){console.error("МУТАЦИЯ НЕ ПРИМЕНИЛАСЬ: шаблон не найден"); process.exit(3);} s=s.slice(0,i)+n+s.slice(i+o.length); };
    rep(process.env.MUT_OLD, process.env.MUT_NEW);
    if (process.env.MUT_OLD2) rep(process.env.MUT_OLD2, process.env.MUT_NEW2);
    fs.writeFileSync(f,s);' "$MAP" || { echo "$id $desc: ОШИБКА МУТАЦИИ (шаблон не найден)"; return; }
  (cd "$WORK/tree" && timeout 900 node scripts/test_transport_map.js >"$OUT/$id.log" 2>&1)
  local res; res=$(grep -E '^RESULT:' "$OUT/$id.log" | tail -1)
  local nf; nf=$(grep -c '^  FAIL' "$OUT/$id.log")
  if [ "$nf" -gt 0 ]; then echo "$id $desc: RED ($nf FAIL) — $res"; else echo "$id $desc: НЕ ПОЙМАНА — $res"; fi
}

WANT=" $* "
run() { local id=$1; shift; case "$WANT" in "  ") mut "$id" "$@";; *" ${id#M} "*|*" $id "*) mut "$id" "$@";; esac; }

run M01 "Esc протекает в document (нет stopPropagation на window и на подложке)" $'      ev.preventDefault();\n      ev.stopPropagation();\n      closeSession(s);' $'      ev.preventDefault();\n      closeSession(s);' "['click', 'keydown', 'keyup', 'keypress', 'focusin', 'dblclick', 'contextmenu']" "['click', 'keyup', 'keypress', 'focusin', 'dblclick', 'contextmenu']"
run M02 "автодополнение: поиск на каждый ввод" "    d.form.addEventListener('submit'" "    d.q.addEventListener('input', function () { doSearch(s); });
    d.form.addEventListener('submit'"
run M03 "округление вниз вместо вверх" "function roundSec(sec, minMap) {" "function roundSec(sec, minMap) { return sec > 0 ? Math.floor(sec / 900) * 15 : 0;"
run M04 "подложка закрывает окно при отпускании мыши (нет проверки mousedown)" "if (ev.target === d.ov && startedOnBackdrop)" "if (ev.target === d.ov)"
run M05 "в запрос к прокси уходит title окна" "body: JSON.stringify(body) };" "body: JSON.stringify(Object.assign({ title: s.title }, body)) };"
run M06 "сообщение о деградации не показывается" "    w.hidden = false;" "    w.hidden = true;"
run M07 "«Подставить» остаётся при деградации" "return !!(s.route && s.route.legMin > 0 && !currentFail(s));" "return !!(s.route && s.route.legMin > 0);"
run M08 "фокус не возвращается на кнопку-источник" "try { o.focus(); }" "try { /* нет */ }"
run M09 "нет ловушки Tab" "if (ev.key === 'Tab') {" "if (false) {"
run M10 "клики окна доходят до document" "['click', 'keydown', 'keyup', 'keypress', 'focusin', 'dblclick', 'contextmenu']" "['keydown', 'keyup', 'keypress', 'focusin', 'dblclick', 'contextmenu']"
run M11 "название из ответа выводится через innerHTML" "b.appendChild(el('b', null, oneLine(it.name)));" "var bb = el('b'); bb.innerHTML = it.name; b.appendChild(bb);"
run M12 "нет атрибуции OSM" "attribution: '© <a href=\"' + OSM_COPYRIGHT_URL + '\" target=\"_blank\" rel=\"noopener\">OpenStreetMap</a> contributors'" "attribution: ''"
run M13 "onApply вызывается при закрытии без применения" $'    if (!s || s.closed) return;\n    s.closed = true;' $'    if (!s || s.closed) return;\n    fire(s, { point: null, leg: null });\n    s.closed = true;'
run M14 "нет повтора при rate_limited" "if (!r.rate || s.closed || (skipRetry && skipRetry())) return r;" "return r;"
run M15 "защита от двойного поиска снята" "if (s.closed || s.busy.search) return;
    var qv" "if (s.closed) return;
    var qv"
run M16 "тайлы по http вместо https" "var TILE_URL = 'https://tile.openstreetmap.org" "var TILE_URL = 'http://tile.openstreetmap.org"
run M17 "очередь не схлопывает клики (параллельные обращения)" "if (s.closed || ch.busy || !ch.pending) return;" "if (s.closed || !ch.pending) return;"
run M18 "Enter на карте не ставит точку" "ev.target === d.map && ev.key === 'Enter'" "false"
run M19 "ручное название затирается обратным геокодом" "if (name && !s.nameDirty) setName(s, name, false);" "if (name) setName(s, name, false);"
run M20 "результат «Подставить» отдаёт leg_min без округления (сырые минуты)" "leg_min_map: r.legMin, leg_min: r.legMin }" "leg_min_map: r.legMin, leg_min: Math.round(r.rawSec / 60) }"
run M21 "«Подставить» закрывает окно" $'    s.legDone = true;\n    s.dom.cancel.textContent' $'    closeSession(s); return;\n    s.legDone = true;\n    s.dom.cancel.textContent'
run M22 "запрос без таймаута (UI висит до ответа сервиса)" "var timer = setTimeout(function () { timedOut = true; if (ctrl) ctrl.abort(); }, CFG.timeoutMs);" "var timer = setTimeout(function () { /* нет */ }, CFG.timeoutMs);"
echo "логи: $OUT"
