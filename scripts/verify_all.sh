#!/usr/bin/env bash
# verify_all.sh — единая точка входа Verification gate service-center-app.
#
#   bash scripts/verify_all.sh            # все сьюты (перед закрытием фазы и перед деплоем)
#   bash scripts/verify_all.sh e51 e52    # только перечисленные (во время итераций)
#   bash scripts/verify_all.sh transport  # V10-T2: сьют вне общего gate (ожидаемо красный до V10-T5)
#
# Exit 0 — только если ВСЕ выбранные сьюты зелёные, число тестов не меньше эталона
# и после прогона в рабочем дереве не появилось новых изменений и артефактов.
# Exit 1 — провал gate. Exit 2 — прогон не начат (предусловия).
#
# Эталон (BASELINE) — единственный источник ожидаемого числа тестов. Если тесты
# добавлены, поднять число здесь в том же коммите. Уменьшение = FAIL.

set -u
cd "$(dirname "$0")/.." || exit 2
ROOT=$(pwd)

# Serialize all gate invocations across worktrees before any suite can start.
VERIFY_LOCK=/tmp/scapp_verify_all.lock
exec 9>>"$VERIFY_LOCK"
if ! flock -n 9; then
  waited=0
  holder=$(cat "$VERIFY_LOCK" 2>/dev/null || true)
  echo "жду другой verify_all.sh (pid ${holder:-?})"
  while [ "$waited" -lt 1800 ]; do
    sleep 10
    waited=$((waited + 10))
    if flock -n 9; then break; fi
    holder=$(cat "$VERIFY_LOCK" 2>/dev/null || true)
  done
  if [ "$waited" -ge 1800 ] && ! flock -n 9; then
    echo "PRECHECK FAIL: ожидание другого verify_all.sh превысило 30 минут (pid ${holder:-?})"
    exit 2
  fi
fi
printf '%s\n' "$$" >"$VERIFY_LOCK"

# Remove only orphaned accept-lib processes, identified by their exact cwd,
# argv and temporary profile/database markers. Never use broad pkill patterns.
cleanup_accept_orphans() {
  local pid cmd cwd arg is_php is_chrome exe tmp_root found=0 udd
  local -a argv
  local root_real; root_real=$(readlink -f "$ROOT")
  tmp_root=$(readlink -f "${TMPDIR:-/tmp}" 2>/dev/null || printf '%s' /tmp)
  for proc in /proc/[0-9]*; do
    [ -r "$proc/cmdline" ] || continue
    pid=${proc##*/}; [ "$pid" != "$$" ] || continue
    cmd=$(tr '\0' ' ' <"$proc/cmdline" 2>/dev/null || true)
    [ -n "$cmd" ] || continue
    argv=(); while IFS= read -r -d '' arg; do argv+=("$arg"); done <"$proc/cmdline" 2>/dev/null || true
    [ "${#argv[@]}" -gt 0 ] || continue
    exe=${argv[0]##*/}
    cwd=$(readlink -f "$proc/cwd" 2>/dev/null || true)
    is_php=0; is_chrome=0
    if [ "$cwd" = "$root_real" ] && [ "$exe" = php ] && [ "${argv[1]:-}" = -S ] && [[ "${argv[2]:-}" =~ ^127\.0\.0\.1:[0-9]+$ ]] && [ "${argv[3]:-}" = -t ] && [ "${argv[4]:-}" = "$root_real" ]; then
      while IFS= read -r -d '' arg; do
        case "$arg" in SC_APP_DB="$tmp_root"/v64_*.db|SC_APP_DB="$tmp_root"/sc_cal_browser_*.db|SC_APP_DB=/tmp/v64_*.db|SC_APP_DB=/tmp/sc_cal_browser_*.db) is_php=1;; esac
      done <"$proc/environ" 2>/dev/null || true
    fi
    if [[ "$cmd" == *"--user-data-dir="* ]]; then
      udd=''
      for arg in "${argv[@]}"; do case "$arg" in --user-data-dir=*) udd=${arg#*=};; esac; done
      case "$udd" in "$tmp_root"/v64_chrome_*|"$tmp_root"/cal_chrome_*|/tmp/v64_chrome_*|/tmp/cal_chrome_*)
        if [[ "$cmd" == *"chrome-headless-shell"* || "$cmd" == *"--headless"* ]]; then is_chrome=1; fi;;
      esac
    fi
    if [ "$is_php" -eq 1 ] || [ "$is_chrome" -eq 1 ]; then
      found=1
      echo "ORPHAN: pid=$pid cmd=$cmd"
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  [ "$found" -eq 1 ] || echo "ORPHAN: нет"
}

# Wait only for external load; the gate's own browser workload is expected.
wait_quiet() {
  local load threshold waited=0 cpus
  cpus=$(nproc 2>/dev/null || echo 1)
  threshold=$(awk -v n="$cpus" 'BEGIN { x=n*2; printf "%.1f", (x < 1.5 ? 1.5 : x) }')
  load=$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo 0)
  echo "wait_quiet: load=$load threshold=nproc*2 ($threshold)"
  while awk -v l="$load" -v t="$threshold" 'BEGIN { exit !(l > t) }'; do
    if [ "$waited" -ge 60 ]; then echo "WARN: load=$load, продолжаем"; return 0; fi
    sleep 5; waited=$((waited + 5))
    load=$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo 0)
  done
}

declare -A BASELINE=( [smoke]=84 [e51]=23 [e52]=41 [hygiene]=19 [trips]=7 [tasks]=66 [tasksui]=400 [tasksmx]=79 [tasksn8n]=27 [taskscal]=242 [director]=101 [tasksatt]=24 [refs]=28 [tasklink]=43 [tripsform]=131 [emptasks]=34 [tripsstatus]=147 [tasklinks]=37 [tasklinksui]=211 [transportdb]=117 [transportboard]=77 [transport]=157 [transportgeo]=430 [transportboardui]=134 [transportregistry]=183 [transportform]=192 [transportmap]=267 [transportui]=248 [tasksrem]=80 [remindn8n]=69 )
ALL_SUITES=(smoke tasks tasksn8n remindn8n tasksatt tasklinks tasksrem transportdb transport transportboard transportgeo tasksui tasksmx taskscal director emptasks tasklinksui transportboardui transportform transportregistry transportmap transportui e51 e52 hygiene trips tripsform tripsstatus syntax phplint pii refs tasklink)
# Сьюты вне общего gate: запускаются ТОЛЬКО явно (bash scripts/verify_all.sh <имя>) и в «пустой» прогон не входят.
#   (сейчас пусто: transport перенесён в ALL_SUITES при приёмке V10-T5). Образец записи — transport (V10-T2), был красным до V10-T5: тесты API заявок/назначений написаны до реализации
#   (api/transport_requests.php, api/transport_assignments.php) и требуют схему v15 (V10-T1). BASELINE[transport] — число
#   проверок в зелёном состоянии (после T5). Координатор переносит transport в ALL_SUITES при приёмке T5.
OPT_SUITES=()
SUITE_TIMEOUT=600

if [ $# -gt 0 ]; then SUITES=("$@"); else SUITES=("${ALL_SUITES[@]}"); fi
for s in "${SUITES[@]}"; do
  case " ${ALL_SUITES[*]} ${OPT_SUITES[*]} " in *" $s "*) ;; *) echo "Неизвестный сьют: $s. Доступны: ${ALL_SUITES[*]}; только явно: ${OPT_SUITES[*]}"; exit 2;; esac
done

# --- предусловия --------------------------------------------------------------
for bin in php node git timeout; do
  command -v "$bin" >/dev/null || { echo "PRECHECK FAIL: нет $bin"; exit 2; }
done
if ! git diff --quiet -- data/app.db; then
  echo "PRECHECK FAIL: data/app.db изменена и не закоммичена."
  echo "Gate сам выполняет 'git checkout -- data/app.db' и уничтожил бы эти изменения. Разберитесь с файлом и повторите."
  exit 2
fi
STATUS_BEFORE=$(git status --porcelain --untracked-files=all)
LOGDIR=$(mktemp -d "${TMPDIR:-/tmp}/verify_all.XXXXXX")

# --- запуск одного сьюта ------------------------------------------------------
# Каждый сьют заполняет: RES (PASS|FAIL), CNT (сколько прошло, или '-'), NOTE.
restore_db() { git checkout -q -- data/app.db; }

run_suite() {
  local s=$1 log="$LOGDIR/$1.log" rc out p f
  RES=FAIL; CNT='-'; NOTE=''
  case $s in
    smoke)   timeout $SUITE_TIMEOUT php api/smoke_test.php >"$log" 2>&1; rc=$?; restore_db
             out=$(grep -Eo 'RESULTS: [0-9]+ passed, [0-9]+ failed' "$log" | tail -1)
             p=$(echo "$out" | awk '{print $2}'); f=$(echo "$out" | awk '{print $4}')
             CNT=${p:-'-'}
             if [ $rc -eq 0 ] && [ "${f:-x}" = 0 ] && grep -q 'DB intact: YES' "$log"; then RES=PASS; else NOTE="rc=$rc failed=${f:-?}"; fi ;;
    tasks|tasksn8n|tasksatt|tasklinks|tasksrem|transportdb|transportboard|transportgeo|transport)   # V10-T6 (transportboard — API доски и чтения журнала; api/transport_board_test.php); V10-T1 (transportdb — схема v15 «Транспорт», ТС, базы, пул, перенос, журнал; api/transport_db_test.php); V9 (tasklinks — связанные задачи, schema v14); T1-1 / T1-4 / V7: блок «Задачи» (tasksn8n — интеграция с n8n на mock-webhook, без сети; tasksatt — вложения) — на временной копии БД (SC_APP_DB), data/app.db не трогает. V10-T2: transport — API заявок/назначений «Транспорта» (php -S с 4 обработчиками на копии БД; ожидаемо красный до V10-T5, только явным запуском). V10-T7: transportgeo — геопрокси api/transport_geo.php, Leaflet локально, округление PHP=JS (поддельный внешний сервис, без публичных запросов). E12R-1: tasksrem — напоминания по задачам (schema v16, cron-парсер, api/tasks_reminders.php).
             local php_t=api/tasks_test.php; [ "$s" = tasksn8n ] && php_t=api/tasks_n8n_test.php; [ "$s" = tasksatt ] && php_t=api/task_files_test.php; [ "$s" = tasklinks ] && php_t=api/tasks_links_test.php; [ "$s" = tasksrem ] && php_t=api/tasks_reminders_test.php; [ "$s" = transportdb ] && php_t=api/transport_db_test.php; [ "$s" = transportboard ] && php_t=api/transport_board_test.php; [ "$s" = transportgeo ] && php_t=api/transport_geo_test.php; [ "$s" = transport ] && php_t=api/transport_test.php
             timeout $SUITE_TIMEOUT php "$php_t" >"$log" 2>&1; rc=$?
             out=$(grep -Eo 'RESULTS: [0-9]+ passed, [0-9]+ failed' "$log" | tail -1)
             p=$(echo "$out" | awk '{print $2}'); f=$(echo "$out" | awk '{print $4}')
             CNT=${p:-'-'}
             if [ $rc -eq 0 ] && [ "${f:-x}" = 0 ] && grep -q 'DB intact: YES' "$log"; then RES=PASS; else NOTE="rc=$rc failed=${f:-?}"; [ "$s" = transport ] && NOTE="$NOTE (ожидаемо красный до V10-T5; причины — в логе)"; fi ;;
    e51|e52|hygiene|tasksui|tasksmx|taskscal|director|tripsform|emptasks|tripsstatus|tasklinksui|transportboardui|transportregistry|transportform|transportmap|remindn8n|transportui)
             local js; case $s in e51) js=scripts/test_e51_pick_geometry.js;; e52) js=scripts/test_e52_pick_semantics.js;; hygiene) js=scripts/test_r4_hygiene.js;; tasksui) js=scripts/test_tasks_frontend.js;; tasksmx) js=scripts/test_tasks_matrix.js;; taskscal) js=scripts/test_tasks_calendar.js;; director) js=scripts/test_v6_director.js;; tripsform) js=scripts/test_trips_v8_form.js;; emptasks) js=scripts/test_emp_tasks_btn.js;; tripsstatus) js=scripts/test_trips_v8_status.js;; tasklinksui) js=scripts/test_tasks_links_ui.js;; transportboardui) js=scripts/test_transport_board_ui.js;; transportform) js=scripts/test_transport_form.js;; transportmap) js=scripts/test_transport_map.js;; transportui) js=scripts/test_transport_ui.js;; transportregistry) js=scripts/test_transport_registry.js;; remindn8n) js=scripts/test_remind_n8n.js;; esac
             cleanup_accept_orphans
             wait_quiet
             timeout $SUITE_TIMEOUT node "$js" >"$log" 2>&1; rc=$?
             out=$(grep -Eo 'RESULT: [0-9]+ passed, [0-9]+ failed' "$log" | tail -1)
             p=$(echo "$out" | awk '{print $2}'); f=$(echo "$out" | awk '{print $4}')
             CNT=${p:-'-'}
             if [ $rc -eq 0 ] && [ "${f:-x}" = 0 ]; then RES=PASS; else NOTE="rc=$rc failed=${f:-?}"; fi ;;
    trips)   timeout $SUITE_TIMEOUT bash scripts/test_trips_frontend.sh >"$log" 2>&1; rc=$?; restore_db; rm -f test_cookies.jar
             out=$(grep -Eo 'Pass rate: [0-9]+/[0-9]+' "$log" | tail -1)
             CNT=$(echo "$out" | sed -E 's#.* ([0-9]+)/.*#\1#'); CNT=${CNT:-'-'}
             if [ $rc -eq 0 ] && grep -q 'ALL TESTS PASSED' "$log"; then RES=PASS; else NOTE="rc=$rc"; fi
             grep -q 'Skipping' "$log" && NOTE="$NOTE есть SKIP" ;;
    syntax)  timeout $SUITE_TIMEOUT node scripts/check_syntax.js >"$log" 2>&1; rc=$?
             if [ $rc -eq 0 ] && grep -q 'failed: 0' "$log"; then RES=PASS; else NOTE="rc=$rc"; fi ;;
    phplint) : >"$log"; local bad=0 n=0 file
             for file in api/*.php upload.php router.php; do
               [ -f "$file" ] || continue; n=$((n+1))
               php -l "$file" >>"$log" 2>&1 || bad=$((bad+1))
             done
             CNT=$((n-bad)); if [ $bad -eq 0 ]; then RES=PASS; else NOTE="ошибок: $bad из $n"; fi ;;
    pii)     timeout $SUITE_TIMEOUT bash scripts/check_no_pii.sh >"$log" 2>&1; rc=$?
             if [ $rc -eq 0 ]; then RES=PASS; else NOTE="rc=$rc"; fi ;;
    refs)    # IE-1: самотесты проверки (временная копия в $TMPDIR) + реальная проверка текущего диффа:
             # удалённая/переименованная функция при оставшихся ссылках на старое имя -> FAIL.
             timeout $SUITE_TIMEOUT node scripts/test_removed_refs.js >"$log" 2>&1; rc=$?
             out=$(grep -Eo 'RESULT: [0-9]+ passed, [0-9]+ failed' "$log" | tail -1)
             p=$(echo "$out" | awk '{print $2}'); f=$(echo "$out" | awk '{print $4}')
             CNT=${p:-'-'}
             local rc2 sm
             echo "--- реальная проверка диффа (scripts/check_removed_refs.js) ---" >>"$log"
             timeout $SUITE_TIMEOUT node scripts/check_removed_refs.js >>"$log" 2>&1; rc2=$?
             sm=$(grep -E '^REFS_SUMMARY ' "$log" | tail -1)
             if [ -n "$sm" ]; then
               local n_rem n_ref n_all
               n_rem=$(echo "$sm" | sed -E 's/.*removed=([0-9]+).*/\1/'); n_ref=$(echo "$sm" | sed -E 's/.*withrefs=([0-9]+).*/\1/'); n_all=$(echo "$sm" | sed -E 's/.*allow=([0-9]+).*/\1/')
               NOTE="удалено $n_rem, со ссылками $n_ref, исключений $n_all"
             fi
             if [ $rc -eq 0 ] && [ "${f:-x}" = 0 ] && [ $rc2 -eq 0 ]; then RES=PASS
             else NOTE="${NOTE:+$NOTE; }самотесты rc=$rc failed=${f:-?}, проверка диффа rc=$rc2"; fi ;;
    tasklink) # IE-2: коммит с кодом — только с id существующей Kanban-задачи (хук commit-msg + проверка диапазона).
             : >"$log"; local why='' hp rc2 mode
             hp=$(git config --get core.hooksPath)
             [ "$hp" = scripts/hooks ] || why="$why core.hooksPath='${hp:-<не задан>}' (нужно: git config core.hooksPath scripts/hooks);"
             if [ ! -f scripts/hooks/commit-msg ]; then why="$why нет scripts/hooks/commit-msg;"
             else
               [ -x scripts/hooks/commit-msg ] || why="$why хук не исполняемый в рабочем дереве;"
               mode=$(git ls-files -s scripts/hooks/commit-msg | awk '{print $1}')
               [ "$mode" = 100755 ] || why="$why хук не закоммичен с правом исполнения (индекс: ${mode:-нет});"
             fi
             echo "--- самотесты (scripts/test_commit_msg_hook.sh) ---" >>"$log"
             timeout $SUITE_TIMEOUT bash scripts/test_commit_msg_hook.sh >>"$log" 2>&1; rc=$?
             out=$(grep -Eo 'RESULT: [0-9]+ passed, [0-9]+ failed' "$log" | tail -1)
             p=$(echo "$out" | awk '{print $2}'); f=$(echo "$out" | awk '{print $4}')
             CNT=${p:-'-'}
             { [ $rc -eq 0 ] && [ "${f:-x}" = 0 ]; } || why="$why самотесты rc=$rc failed=${f:-?};"
             echo "--- проверка диапазона origin/main..HEAD (scripts/check_commit_tasks.sh; KANBAN_DB из окружения не используется) ---" >>"$log"
             env -u KANBAN_DB -u KANBAN_SQLITE3 timeout $SUITE_TIMEOUT bash scripts/check_commit_tasks.sh >>"$log" 2>&1; rc2=$?
             [ $rc2 -eq 0 ] || why="$why check_commit_tasks rc=$rc2 (коммиты с кодом без id Kanban — список в логе);"
             if [ -z "$why" ]; then
               RES=PASS; NOTE=$(grep -E '^TASKLINK_SUMMARY ' "$log" | tail -1 | sed -E 's/.*checked=([0-9]+) withcode=([0-9]+) violations=([0-9]+) dbok=([01]).*/коммитов \1, с кодом \2, нарушений \3/')
               grep -q '^TASKLINK_SUMMARY .*dbok=0' "$log" && NOTE="$NOTE; БД Kanban недоступна — только формат id"
             else NOTE="${why# }"; fi ;;
  esac
  # проверка эталона
  if [ -n "${BASELINE[$s]:-}" ] && [ "$RES" = PASS ]; then
    if ! [[ "$CNT" =~ ^[0-9]+$ ]]; then RES=FAIL; NOTE="не удалось прочитать число тестов";
    elif [ "$CNT" -lt "${BASELINE[$s]}" ]; then RES=FAIL; NOTE="тестов меньше эталона (${BASELINE[$s]})";
    elif [ "$CNT" -gt "${BASELINE[$s]}" ]; then NOTE="тестов больше эталона — поднять BASELINE"; fi
  fi
}

# --- прогон -------------------------------------------------------------------
echo "verify_all: $(git rev-parse --short HEAD) $(date '+%F %T') suites: ${SUITES[*]}"
FAILED=0; ROWS=()
for s in "${SUITES[@]}"; do
  t0=$(date +%s); run_suite "$s"; dt=$(( $(date +%s) - t0 ))
  exp=${BASELINE[$s]:-'-'}
  ROWS+=("$(printf '%-8s %-4s %6s %6s %5ss  %s' "$s" "$RES" "$CNT" "$exp" "$dt" "$NOTE")")
  [ "$RES" = PASS ] || FAILED=$((FAILED+1))
done

# --- чистое состояние ---------------------------------------------------------
restore_db; rm -f test_cookies.jar
STATUS_AFTER=$(git status --porcelain --untracked-files=all)
CLEAN=PASS; NEW=''
if [ "$STATUS_BEFORE" != "$STATUS_AFTER" ]; then
  CLEAN=FAIL; FAILED=$((FAILED+1))
  NEW=$(diff <(echo "$STATUS_BEFORE") <(echo "$STATUS_AFTER") | grep '^>' | sed 's/^> //')
fi

echo
printf '%-8s %-4s %6s %6s %6s  %s\n' SUITE RES PASSED EXPECT TIME NOTE
printf '%s\n' "${ROWS[@]}"
printf '%-8s %-4s\n' clean "$CLEAN"
[ -n "$NEW" ] && { echo "Новые изменения после прогона:"; echo "$NEW"; }
echo
if [ $FAILED -eq 0 ]; then
  echo "GATE: PASS (${#SUITES[@]} suites)"; rm -rf "$LOGDIR"; exit 0
else
  echo "GATE: FAIL ($FAILED). Логи: $LOGDIR"
  for s in "${SUITES[@]}"; do
    if grep -q "^$s *FAIL" <(printf '%s\n' "${ROWS[@]}"); then echo "--- $s (хвост)"; tail -$([ "$s" = refs ] || [ "$s" = tasklink ] && echo 80 || echo 15) "$LOGDIR/$s.log"; fi
  done
  exit 1
fi
