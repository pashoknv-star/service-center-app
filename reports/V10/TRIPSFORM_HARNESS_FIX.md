# V10-F — tripsform calendar geometry harness stabilization

- **Kanban:** `t_130904dd`
- **Date:** 2026-12-12
- **Owner:** `sd_worker_02`
- **Scope:** harness/report only; no production application changes
- **Baseline HEAD before work:** `e7ff99d0b90b8100ed516482fb9a01bade5f0bcb`
- **Final implementation commit:** `ec8bc2c`; **report/progress commit:** `a1e66c4`; this report has one later docs-only wording correction (all local commits; no deployment or push)

## Outcome

Implemented a bounded geometry/occlusion guard in `scripts/test_trips_v8_form.js`. Calendar-button and year-control clicks now wait for four consecutive animation-frame samples with stable target and vacation-panel rectangles, an identity/settled panel transform, and `document.elementFromPoint(center)` resolving to the target or a descendant immediately before CDP mouse dispatch.

The required targeted runs passed:

- `bash scripts/verify_all.sh tripsform` — `tripsform PASS 131/131`, `clean PASS`, `GATE: PASS (1 suites)`, exit 0.
- `TRIPS_FAKE_NOW=2027-03-15T12:00:00Z bash scripts/verify_all.sh tripsform` — `tripsform PASS 131/131`, `clean PASS`, `GATE: PASS (1 suites)`, exit 0.

The first complete-gate run was retained as red evidence and was **not treated as acceptance**. It failed only in the two browser suites below; `tripsform` reached all calendar/date-selection checks, including the supervisor date selection, but then its existing immediate supervisor save returned `null`:

- `tripsform`: 129 passed, 2 failed — supervisor save and phone checks.
- `tripsstatus`: 139 passed, 4 failed — unrelated existing UI path (`#tripSaveBtn`/phone validation).
- Gate result: `GATE: FAIL (2)`.

A second full-gate process was started before coordinator intervention, with no source change or new discriminating hypothesis. It was stopped on instruction and is not a result. No further full-gate reruns were made.

## Implementation details

Changed file: `scripts/test_trips_v8_form.js`

- `scripts/test_trips_v8_form.js:134-223` — added `geometryStablePoint()` and `clickGeometryStable()`.
  - Bounded timeout: 5 seconds inside the page evaluation, 8-second CDP evaluation timeout.
  - Four consecutive `requestAnimationFrame` samples.
  - Stable target and `#vacationPanel` rectangles within 0.25 px.
  - Settled transform requires `none`, identity `matrix(...)`, or identity `matrix3d(...)` translation/rotation values.
  - Immediate center occlusion check accepts only target/descendant from `elementFromPoint`.
  - Timeout emits one structured `DIAG geometryStable timeout` object containing label/selector, last and recent samples, transform, target/panel rectangles, top element, tab displays, date-pick bar display/rectangle, and displayed year, then throws so the surrounding scenario records a failure.
- `scripts/test_trips_v8_form.js:603,634,660,667,672,686,747` — replaced all real-coordinate calendar-button activation calls.
- `scripts/test_trips_v8_form.js:605,619` — guarded `#nextYear` and `#prevYear` interactions.
- `scripts/v6_accept_lib.js` — unchanged.
- Production paths (`js/`, `index.html`, `api/`, `data/app.db`) — unchanged.

No timeout diagnostic was emitted in either targeted green run or the retained full-gate `tripsform` log; the corrected path completed the date-selection checks. The full-gate red log is retained at `/home/hermes/.hermes/profiles/sd_worker_02/cache/scratch/verify_all.7KTVTN/tripsform.log`.

## Verification evidence

### Syntax and diff checks

```text
node --check scripts/test_trips_v8_form.js                  PASS
 git diff --check                                           PASS
```

### Targeted real-date run

Command:

```text
bash scripts/verify_all.sh tripsform
```

Receipt:

```text
verify_all: e7ff99d 2026-12-12 23:17:19 suites: tripsform

SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsform PASS    131    131    93s
clean    PASS

GATE: PASS (1 suites)
```

Exit code: `0`.

### Targeted fake-date run

Command:

```text
TRIPS_FAKE_NOW=2027-03-15T12:00:00Z bash scripts/verify_all.sh tripsform
```

Receipt:

```text
verify_all: e7ff99d 2026-12-12 23:18:58 suites: tripsform

SUITE    RES  PASSED EXPECT   TIME  NOTE
tripsform PASS    131    131    83s
clean    PASS

GATE: PASS (1 suites)
```

Exit code: `0`.

### First complete gate (retained red evidence)

Command:

```text
bash scripts/verify_all.sh
```

Started at `2026-12-12 23:27:56` from HEAD `e7ff99d`. Complete per-suite results from `/home/hermes/.hermes/profiles/sd_worker_02/cache/scratch/verify_all.7KTVTN`:

| Suite | Result | Passed | Expected | Failed / note |
|---|---:|---:|---:|---|
| smoke | PASS | 84 | 84 | 0 |
| tasks | PASS | 66 | 66 | 0 |
| tasksn8n | PASS | 27 | 27 | 0 |
| remindn8n | PASS | 59 | 59 | 0 |
| tasksatt | PASS | 24 | 24 | 0 |
| tasklinks | PASS | 37 | 37 | 0 |
| tasksrem | PASS | 80 | 80 | 0 |
| transportdb | PASS | 117 | 117 | 0 |
| transport | PASS | 157 | 157 | 0 |
| transportboard | PASS | 77 | 77 | 0 |
| transportgeo | PASS | 430 | 430 | 0 |
| tasksui | PASS | 400 | 400 | 0 |
| tasksmx | PASS | 79 | 79 | 0 |
| taskscal | PASS | 242 | 242 | 0 |
| director | PASS | 101 | 101 | 0 |
| emptasks | PASS | 34 | 34 | 0 |
| tasklinksui | PASS | 211 | 211 | 0 |
| transportboardui | PASS | 134 | 134 | 0 |
| transportform | PASS | 192 | 192 | 0 |
| transportregistry | PASS | 183 | 183 | 0 |
| transportmap | PASS | 267 | 267 | 0 |
| transportui | PASS | 248 | 248 | 0 |
| e51 | PASS | 23 | 23 | 0 |
| e52 | PASS | 41 | 41 | 0 |
| hygiene | PASS | 19 | 19 | 0 |
| trips | PASS | 7 | 7 | 0 |
| tripsform | **FAIL** | 129 | 131 | 2 supervisor checks (`save`/phone result `null`) |
| tripsstatus | **FAIL** | 139 | 147 | 4 UI checks; unrelated to this harness guard |
| syntax | PASS | 1 | — | `failed: 0` |
| phplint | PASS | 53 | — | 53 PHP files, no syntax errors |
| pii | PASS | — | — | `OK` |
| refs | PASS | 28 | 28 | 0; diff check PASS |
| tasklink | PASS | 43 | 43 | 0; violations 0 |
| clean | PASS | — | — | no new files/changes from gate |

Final receipt:

```text
GATE: FAIL (2)
```

The `tripsform` log shows these preceding checks passed in the same run:

```text
PASS  П2 supervisor: даты участника выбраны через 📅 в Матрице
PASS  П5 supervisor: повторный выбор отклонён
FAIL  П1 supervisor: командировка своего отдела сохраняется — null
FAIL  П4 supervisor: телефон «+7 999 123 45 67» нормализован до +799****4567 — null
PASS  supervisor: нет исключений JS
```

The full-gate process left no server/browser survivors and did not modify the real database. Its final database check was `PASS data/app.db не изменена прогоном (sha1)`.

### Stopped duplicate full-gate attempt

A second `bash scripts/verify_all.sh` started at `2026-12-12 23:52:45` before coordinator intervention, without a code change or new hypothesis. It was killed after approximately 10 minutes per instruction; its only available output was the startup line, so it is not counted as a verification result and must not be used to override the retained red gate.

## Integrity and residual risk

- `data/app.db` SHA-1 before and after work: `a2e65ae47cc76e74ac1cff5247c125553b6d5d6d`.
- Worktree at handoff contains only the task implementation/report/progress edits; no test cookies or generated source artifacts remain.
- No production files, application behavior, deploy configuration, n8n, network services, credentials, or external systems were changed.
- Residual risk: the complete gate is not green because of the retained `tripsform` supervisor save/phone failures and four unrelated `tripsstatus` failures. Targeted real/fake `tripsform` both pass 131/131, and the new guard did not time out. Coordinator review is required to decide whether the existing load-sensitive failures are outside this harness-only fix or require a separately scoped task. Do not accept T15b or deploy from this card.
