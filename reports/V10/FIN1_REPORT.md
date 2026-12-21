# V10-FIN-1 — verify_all browser-suite isolation

**Task:** `t_2dfb0b51` · **Implementation commit:** `21c7ba2` (`V10-FIN-1 serialize and isolate browser gate (t_2dfb0b51)`) · branch `v10-fin-gate`.

## Result

The gate is serialized and every `js=` suite now gets a targeted accept-lib orphan scan and a load check (`scripts/verify_all.sh:20-37`, `:41-76`, `:78-86`, `:139-140`). The requested two full runs were completed, but **the gate did not pass twice**: run 1 failed `tasklinksui`, `transportregistry`, and `tripsstatus`; run 2 failed `tasksmx`. The three run-1 failures passed their prescribed isolated reruns; `tasksmx` passed isolated after run 2. This confirms those observed failures did not reproduce in isolation, but does not establish a green full gate ×2. No third full run was made.

## Suite table

`passed / baseline` is from the complete captured gate tables (`FIN1_gate_run1.txt` and `FIN1_gate_run2.txt`).

| suite | run1 | run2 |
|---|---:|---:|
| smoke | PASS 84/84 | PASS 84/84 |
| tasks | PASS 66/66 | PASS 66/66 |
| tasksn8n | PASS 27/27 | PASS 27/27 |
| remindn8n | PASS 59/59 | PASS 59/59 |
| tasksatt | PASS 24/24 | PASS 24/24 |
| tasklinks | PASS 37/37 | PASS 37/37 |
| tasksrem | PASS 80/80 | PASS 80/80 |
| transportdb | PASS 117/117 | PASS 117/117 |
| transport | PASS 157/157 | PASS 157/157 |
| transportboard | PASS 77/77 | PASS 77/77 |
| transportgeo | PASS 430/430 | PASS 430/430 |
| tasksui | PASS 400/400 | PASS 400/400 |
| tasksmx | PASS 79/79 | **FAIL 78/79** |
| taskscal | PASS 242/242 | PASS 242/242 |
| director | PASS 101/101 | PASS 101/101 |
| emptasks | PASS 34/34 | PASS 34/34 |
| tasklinksui | **FAIL 207/211** | PASS 211/211 |
| transportboardui | PASS 134/134 | PASS 134/134 |
| transportform | PASS 192/192 | PASS 192/192 |
| transportregistry | **FAIL 152/183** | PASS 183/183 |
| transportmap | PASS 267/267 | PASS 267/267 |
| transportui | PASS 248/248 | PASS 248/248 |
| e51 | PASS 23/23 | PASS 23/23 |
| e52 | PASS 41/41 | PASS 41/41 |
| hygiene | PASS 19/19 | PASS 19/19 |
| trips | PASS 7/7 | PASS 7/7 |
| tripsform | PASS 131/131 | PASS 131/131 |
| tripsstatus | **FAIL 141/147** | PASS 147/147 |
| syntax | PASS | PASS |
| phplint | PASS 53 | PASS 53 |
| pii | PASS | PASS |
| refs | PASS 28/28 | PASS 28/28 |
| tasklink | PASS 43/43 | PASS 43/43 |
| clean | PASS | PASS |
| **GATE** | **FAIL (3)** | **FAIL (1)** |

### `wait_quiet` load before each JS suite

Threshold per coordinator correction: **`nproc*2` = 4.0 on this host**, max wait 60 seconds, poll 5 seconds. Values below are the initial load printed by the gate in JS-suite order; `WARN` means the 60-second wait elapsed.

| JS suite (run order) | run1 load | run2 load |
|---|---:|---:|
| remindn8n | 4.29 (WARN final 4.25) | 1.84 |
| tasksui | 3.95 | 2.17 |
| tasksmx | 5.03 (WARN final 4.25) | 1.95 |
| taskscal | 4.06 (WARN final 4.66) | 3.34 |
| director | 4.94 (WARN final 4.45) | 3.19 |
| emptasks | 6.53 (WARN final 5.18) | 3.02 |
| tasklinksui | 5.01 (WARN final 4.76) | 2.94 |
| transportboardui | 6.15 (WARN final 4.35) | 3.96 |
| transportform | 6.15 | 2.44 |
| transportregistry | 4.28 | 3.88 |
| transportmap | 3.91 | 3.13 |
| transportui | 4.52 (WARN final 4.35) | 3.52 |
| e51 | 3.75 | 2.73 |
| e52 | 3.69 | 2.59 |
| hygiene | 3.69 | 2.59 |
| tripsform | 3.35 | 2.42 |
| tripsstatus | 2.72 | 2.11 |

Both full-run logs reported `ORPHAN: нет` at every JS-suite cleanup point. No matched process was signalled.

## Red suites and isolated reruns

- **Run 1 `tasklinksui` (207 passed, 3 failed):** failed assertions at `scripts/test_tasks_links_ui.js` runtime output lines 158–160 in the preserved per-suite log: closed task A did not appear as a linked closed task for B, expected muted chip was not muted, and the test could not find “Переоткрыть”. Isolated `bash scripts/verify_all.sh tasklinksui`: **PASS 211/211**, 156s (`FIN1_single_tasklinksui.txt`).
- **Run 1 `transportregistry` (152 passed, 3 failed):** click on request did not open `#transportForm`; form viewport assertions failed; directory click did not open the section. Isolated `bash scripts/verify_all.sh transportregistry`: **PASS 183/183**, 126s (`FIN1_single_transportregistry.txt`).
- **Run 1 `tripsstatus` (141 passed, 6 failed):** “На подтверждение” flow produced no request/toast and subsequent forecast/list/matrix assertions failed. Isolated `bash scripts/verify_all.sh tripsstatus`: **PASS 147/147**, 90s (`FIN1_single_tripsstatus.txt`).
- **Run 2 `tasksmx` (78 passed, 1 failed):** E1 (“cached redraw DOM operations bounded; JS in shim < 500 ms”) failed with `ops=13676 t=768.7`; the complete test output is preserved in `FIN1_suite_run2_tasksmx.txt`. Isolated `bash scripts/verify_all.sh tasksmx`: **PASS 79/79**, 11s (`FIN1_single_tasksmx.txt`).

These are observations only; no application/test assertion was changed and no root cause is claimed. No test failures were repaired in this task.

## Timing and checks

- Run 1 started **2026-12-21 22:59:52 +05** and finished **2026-12-21 23:31:59 +05** (about **32m 07s**); output `exit=1`.
- Run 2 started **2026-12-21 23:39:24 +05** and finished **2026-12-22 00:01:00 +05** (about **21m 36s**); output `exit=1`.
- Before each full gate and isolated rerun, `git checkout -- data/app.db` was run and `git status --porcelain` was checked clean.
- `bash -n scripts/verify_all.sh` — OK.
- `git diff main -- scripts/verify_all.sh | grep -E '^[-+](BASELINE|ALL_SUITES|[a-z0-9_]+\\) js=)'` — empty; baseline, suite list, and suite-to-script mapping unchanged.
- `bash scripts/check_no_pii.sh` — **OK**.
- `clean` row passed in both full gate runs.

## Diff against `main`

The diff contains only these added blocks: the lock, accept-lib orphan cleanup, load wait, and their two calls inside the JS-suite branch. No existing line was modified.

```diff
diff --git a/scripts/verify_all.sh b/scripts/verify_all.sh
index 882e34d..3c4ffea 100755
--- a/scripts/verify_all.sh
+++ b/scripts/verify_all.sh
@@ -16,6 +16,78 @@
 set -u
 cd "$(dirname "$0")/.." || exit 2
 ROOT=$(pwd)
 
+# Serialize all gate invocations across worktrees before any suite can start.
+VERIFY_LOCK=/tmp/scapp_verify_all.lock
+exec 9>>"$VERIFY_LOCK"
+if ! flock -n 9; then
+  waited=0
+  holder=$(cat "$VERIFY_LOCK" 2>/dev/null || true)
+  echo "жду другой verify_all.sh (pid ${holder:-?})"
+  while [ "$waited" -lt 1800 ]; do
+    sleep 10
+    waited=$((waited + 10))
+    if flock -n 9; then break; fi
+    holder=$(cat "$VERIFY_LOCK" 2>/dev/null || true)
+  done
+  if [ "$waited" -ge 1800 ] && ! flock -n 9; then
+    echo "PRECHECK FAIL: ожидание другого verify_all.sh превысило 30 минут (pid ${holder:-?})"
+    exit 2
+  fi
+fi
+printf '%s\n' "$$" >"$VERIFY_LOCK"
+
+# Remove only orphaned accept-lib processes, identified by their exact cwd,
+# argv and temporary profile/database markers. Never use broad pkill patterns.
+cleanup_accept_orphans() {
+  local pid cmd cwd arg is_php is_chrome exe tmp_root found=0 udd
+  local -a argv
+  local root_real; root_real=$(readlink -f "$ROOT")
+  tmp_root=$(readlink -f "${TMPDIR:-/tmp}" 2>/dev/null || printf '%s' /tmp)
+  for proc in /proc/[0-9]*; do
+    [ -r "$proc/cmdline" ] || continue
+    pid=${proc##*/}; [ "$pid" != "$$" ] || continue
+    cmd=$(tr '\0' ' ' <"$proc/cmdline" 2>/dev/null || true)
+    [ -n "$cmd" ] || continue
+    argv=(); while IFS= read -r -d '' arg; do argv+=("$arg"); done <"$proc/cmdline" 2>/dev/null || true
+    [ "${#argv[@]}" -gt 0 ] || continue
+    exe=${argv[0]##*/}
+    cwd=$(readlink -f "$proc/cwd" 2>/dev/null || true)
+    is_php=0; is_chrome=0
+    if [ "$cwd" = "$root_real" ] && [ "$exe" = php ] && [ "${argv[1]:-}" = -S ] && [[ "${argv[2]:-}" =~ ^127\.0\.0\.1:[0-9]+$ ]] && [ "${argv[3]:-}" = -t ] && [ "${argv[4]:-}" = "$root_real" ]; then
+      while IFS= read -r -d '' arg; do
+        case "$arg" in SC_APP_DB="$tmp_root"/v64_*.db|SC_APP_DB="$tmp_root"/sc_cal_browser_*.db|SC_APP_DB=/tmp/v64_*.db|SC_APP_DB=/tmp/sc_cal_browser_*.db) is_php=1;; esac
+      done <"$proc/environ" 2>/dev/null || true
+    fi
+    if [[ "$cmd" == *"--user-data-dir="* ]]; then
+      udd=''
+      for arg in "${argv[@]}"; do case "$arg" in --user-data-dir=*) udd=${arg#*=};; esac; done
+      case "$udd" in "$tmp_root"/v64_chrome_*|"$tmp_root"/cal_chrome_*|/tmp/v64_chrome_*|/tmp/cal_chrome_*)
+        if [[ "$cmd" == *"chrome-headless-shell"* || "$cmd" == *"--headless"* ]]; then is_chrome=1; fi;;
+      esac
+    fi
+    if [ "$is_php" -eq 1 ] || [ "$is_chrome" -eq 1 ]; then
+      found=1
+      echo "ORPHAN: pid=$pid cmd=$cmd"
+      kill -TERM "$pid" 2>/dev/null || true
+    fi
+  done
+  [ "$found" -eq 1 ] || echo "ORPHAN: нет"
+}
+
+# Wait only for external load; the gate's own browser workload is expected.
+wait_quiet() {
+  local load threshold waited=0 cpus
+  cpus=$(nproc 2>/dev/null || echo 1)
+  threshold=$(awk -v n="$cpus" 'BEGIN { x=n*2; printf "%.1f", (x < 1.5 ? 1.5 : x) }')
+  load=$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo 0)
+  echo "wait_quiet: load=$load threshold=nproc*2 ($threshold)"
+  while awk -v l="$load" -v t="$threshold" 'BEGIN { exit !(l > t) }'; do
+    if [ "$waited" -ge 60 ]; then echo "WARN: load=$load, продолжаем"; return 0; fi
+    sleep 5; waited=$((waited + 5))
+    load=$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo 0)
+  done
+}
@@ -64,6 +136,8 @@ run_suite() {
              if [ $rc -eq 0 ] && [ "${f:-x}" = 0 ] && grep -q 'DB intact: YES' "$log"; then RES=PASS; else NOTE="rc=$rc failed=${f:-?}"; [ "$s" = transport ] && NOTE="$NOTE (ожидаемо красный до V10-T5; причины — в логе)"; fi ;;
     e51|e52|hygiene|tasksui|tasksmx|taskscal|director|tripsform|emptasks|tripsstatus|tasklinksui|transportboardui|transportregistry|transportform|transportmap|remindn8n|transportui)
              local js; case $s in e51) js=scripts/test_e51_pick_geometry.js;; e52) js=scripts/test_e52_pick_semantics.js;; hygiene) js=scripts/test_r4_hygiene.js;; tasksui) js=scripts/test_tasks_frontend.js;; tasksmx) js=scripts/test_tasks_matrix.js;; taskscal) js=scripts/test_tasks_calendar.js;; director) js=scripts/test_v6_director.js;; tripsform) js=scripts/test_trips_v8_form.js;; emptasks) js=scripts/test_emp_tasks_btn.js;; tripsstatus) js=scripts/test_trips_v8_status.js;; tasklinksui) js=scripts/test_tasks_links_ui.js;; transportboardui) js=scripts/test_transport_board_ui.js;; transportform) js=scripts/test_transport_form.js;; transportmap) js=scripts/test_transport_map.js;; transportui) js=scripts/test_transport_ui.js;; transportregistry) js=scripts/test_transport_registry.js;; remindn8n) js=scripts/test_remind_n8n.js;; esac
+             cleanup_accept_orphans
+             wait_quiet
              timeout $SUITE_TIMEOUT node "$js" >"$log" 2>&1; rc=$?
```

## Risks / open points

- Acceptance criterion “full gate ×2, both PASS” is **not met**; run 1 and run 2 are both nonzero. The four distinct suite failures each passed an isolated rerun, so intermittent behavior remains observable in the full sequence. No additional rerun is authorized by the stated cap.
- The orphan scan intentionally recognizes the accept libraries’ actual temp prefixes (`v64_*`, `v64_chrome_*`, `sc_cal_browser_*`, `cal_chrome_*`) and project-root loopback PHP servers. It logged no matches during either full run. A custom `TMPDIR` is also handled for the configured temp root; `/tmp` is retained for the library default.
- Run 1 reached the 60-second load wait timeout for several JS suites (see telemetry table); run 2 did not. Gate status is based on the actual suite results, not the warning.
