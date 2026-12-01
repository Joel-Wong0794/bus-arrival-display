# Peak-hour Head Start Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop /map pins running ahead of the real bus at peak hours by scaling each fresh fix's head start by how fast the bus has actually been moving.

**Architecture:** Today every fresh fix is anchored `FIX_AGE_MS` (~25 s) in the past (`t0 = now - FIX_AGE_MS` in `anchor()`), so the shadow starts ~25 s of *LTA's pace* ahead of the fix. In a jam the bus moves slower than LTA's pace, so the pin starts ahead and the 100 m hold keeps it there. New rule: measure the bus's speed between its previous fix and this one (road metres to the stop, over time between the polls that first saw each fix), and shrink the head start by `measured ÷ shadow pace` when the bus was slower. The glide itself (pace, leash, hold, revise) is untouched — only the anchor time `t0` moves.

**Tech Stack:** Vanilla JS (`static/glide.js`, pure maths, Node-tested), Jinja template `templates/map.html`, plain `node:assert` tests.

**Spec:** No separate spec — design agreed in chat 2026-12-01 ("option 1"): `min(LTA pace, measured speed)` for the stale-fix head start.

## Global Constraints

- Branch `fix/peak-head-start` from `origin/main`. One concern per PR; why-comments in the style of `glide.js`.
- `glide.js` stays pure: no Leaflet, no DOM.
- No change to `LTA_LAG_S`, `HOLD_AHEAD_M`, `GLIDE_LEASH_M`, pace or revise logic.
- Without a usable measurement, behaviour is exactly today's (factor 1).
- No new requests to LTA; measurement uses only data the page already has.

## Review Focus

- First fix for a bus (no previous fix): head start unchanged — the full `FIX_AGE_MS`.
- Rank shift / different vehicle (new fix *further* from the stop than the last): no measurement, head start unchanged.
- Fix seen within 5 s of the previous one (tab-show re-render, double htmx swap): no measurement — too short to divide by.
- Dwelling bus (fix moved 0–5 m): head start shrinks to ~0, pin starts on the fix and glides at LTA pace as before.
- ETA already due (pace = Infinity): compare against `MAX_SPEED_MPS`, not Infinity, so the factor isn't always 0.

---

### Task 1: Pure functions in `glide.js`

**Files:**
- Modify: `static/glide.js` (new constant + two functions near `fixAgeS`, export them)
- Test: `scripts/test_glide.js` (append)

**Interfaces:**
- Produces:
  - `Glide.MIN_MEASURE_MS = 5000`
  - `Glide.measuredSpeedMps(prevLeftM: number, leftM: number, dtMs: number) -> number` — metres/second the bus closed on the stop; `NaN` if `dtMs < MIN_MEASURE_MS` or `prevLeftM - leftM < 0` or either distance isn't finite; capped at `MAX_SPEED_MPS`.
  - `Glide.headStartAgeS(ageS: number, paceMps: number, measuredMps: number) -> number` — `ageS * min(1, measuredMps / min(paceMps, MAX_SPEED_MPS))`; returns `ageS` unchanged when `measuredMps` isn't finite or `paceMps <= 0`.

- [ ] **Step 1: Write the failing tests** (append to `scripts/test_glide.js`)

```js
// Measured speed: road metres closed on the stop between two fixes.
assert.equal(Glide.MIN_MEASURE_MS, 5000);
assert.equal(Glide.measuredSpeedMps(500, 400, 20000), 5);
assert.ok(Number.isNaN(Glide.measuredSpeedMps(500, 400, 4000)));   // too soon to divide by
assert.ok(Number.isNaN(Glide.measuredSpeedMps(400, 450, 20000)));  // moved away: other vehicle
assert.ok(Number.isNaN(Glide.measuredSpeedMps(NaN, 400, 20000)));
assert.equal(Glide.measuredSpeedMps(1400, 400, 20000), Glide.MAX_SPEED_MPS); // capped
assert.equal(Glide.measuredSpeedMps(400, 400, 20000), 0);          // dwelling

// Head start: scaled down only when the bus was slower than the shadow's pace.
assert.equal(Glide.headStartAgeS(25, 7, 3.5), 12.5);
assert.equal(Glide.headStartAgeS(25, 7, 10), 25);    // faster than pace: never more than today
assert.equal(Glide.headStartAgeS(25, 7, 0), 0);      // dwelling: start on the fix
assert.equal(Glide.headStartAgeS(25, 7, NaN), 25);   // no measurement: today's behaviour
assert.equal(Glide.headStartAgeS(25, 0, 3), 25);     // nonsense pace: today's behaviour
assert.equal(Glide.headStartAgeS(25, Infinity, Glide.MAX_SPEED_MPS / 2), 12.5); // due ETA: vs the cap
```

- [ ] **Step 2: Run to verify it fails**

Run: `node scripts/test_glide.js`
Expected: FAIL — `AssertionError` on `MIN_MEASURE_MS` (undefined !== 5000).

- [ ] **Step 3: Implement in `static/glide.js`**

Add `MIN_MEASURE_MS`, `measuredSpeedMps`, `headStartAgeS` after `fixAgeS`, with a why-comment: the fixed head start was tuned off-peak (LTA_LAG_S → 15 on 30 Nov); at peak LTA's pace overstates a crawling bus, so riders saw pins ahead (1 Dec 2026). Export all three in the returned object.

- [ ] **Step 4: Run to verify it passes**

Run: `node scripts/test_glide.js`
Expected: exits 0, no output.

- [ ] **Step 5: Commit**

```bash
git add static/glide.js scripts/test_glide.js
git commit -m "Glide: measure bus speed between fixes and scale the head start"
```

---

### Task 2: Use it in `anchor()`

**Files:**
- Modify: `templates/map.html:401-404` (compute `t0`), `templates/map.html:477` (store `seen`), comment block at `:370-373`
- Modify: `README.md` "Map Page → Gliding pins" — one sentence on the scaled head start

**Interfaces:**
- Consumes: `Glide.measuredSpeedMps`, `Glide.headStartAgeS`, `Glide.MAX_SPEED_MPS` (Task 1); existing `FIX_AGE_MS`.
- Produces: `marker._glide.seen` — epoch ms of the poll that first saw this fix (the same-fix early return leaves it alone, so it stays the *first* sighting).

- [ ] **Step 1: Replace `var t0 = now - FIX_AGE_MS;`** with:
  - `measured` = `Glide.measuredSpeedMps(old.d0, d0, now - old.seen)` when `old && old.stop.equals(stop) && old.seen`, else `NaN`. (Same assumed age on both fixes, so poll times difference = fix times difference.)
  - `budgetS = (arrival - (now - FIX_AGE_MS)) / 1000`; `pace = budgetS > 0 ? d0 / budgetS : Infinity` — the pace `shadowTravelled` would use.
  - `t0 = now - Glide.headStartAgeS(FIX_AGE_MS / 1000, pace, measured) * 1000`.
  - Why-comment pointing at `Glide.headStartAgeS`.

- [ ] **Step 2: Add `seen: now`** to the `marker._glide = {...}` object and to the comment describing `_glide`.

- [ ] **Step 3: README** — one sentence under "Gliding pins": the ~25 s head start is shrunk when the bus covered less ground than LTA's pace between its last two fixes.

- [ ] **Step 4: Verify in the browser pane**

Run: `node scripts/test_glide.js` (exit 0), then preview `/map` for a busy stop (e.g. the Clementi Stn stop used in the 30 Nov replay) at the normal 20 s poll.
In the pane, wrap `Glide.headStartAgeS` to `console.log(ageS, paceMps, measuredMps, result)` and wait ~2 minutes.
Expected: no console errors; first fix per bus logs `NaN` measured → result `25`; later fixes log finite measured, result ≤ 25; pins still glide and revise as before.

- [ ] **Step 5: Commit**

```bash
git add templates/map.html README.md
git commit -m "Map: shrink each fix's head start when the bus was moving slower than LTA's pace"
```

Then push and open PR `fix/peak-head-start → main`. Ride check at evening peak: pin vs your "You" dot.
