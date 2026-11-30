# Recalibrate On Each Fix, Grey Trail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On every fresh LTA fix, move a watched bus's pin to where that fix says the bus now is (in about a second), glide from there, and draw the glided-past-the-fix stretch in grey so the guess is visible.

**Architecture:** Pure rules stay in `static/glide.js` (tested from Node); `templates/map.html` applies them in `anchor()` (on each fix) and the 250 ms tick (between fixes). Two PRs, one concern each: Task 1 = recalibration, Task 2 = grey trail (branched from Task 1).

**Tech Stack:** Vanilla JS + Leaflet in `map.html`, plain `node:assert` tests, FastAPI serves unchanged data.

**Spec:** No separate spec. The design was agreed in chat on 2026-11-30 and is summarised here:
- Problem (from the user's ground test): a bus watched from your stop drifts behind the real bus. Opening a stop further along puts the same bus back on its true spot, because a new pin is placed straight from the fix. Two causes in today's code: the shadow's single LTA pace is slower than the bus drives between stops, and a correction may only catch up at 90 km/h (`CATCHUP_MAX_MPS`), so with the bus still moving it takes most of the next 20 s to close a 300 m gap.
- The user wants: "glide after the latest lta data. Then represent as grey. Then revised position once new data comes in", with backtracking kept to a minimum.
- "Where the fix says the bus is now" = the fix moved on by the estimated fix age (`likelyLeft` in `anchor()`, the same spot a newly opened pin gets), **not** the raw fix, which is ~25 s old.

## Global Constraints

- No new dependencies, no build step; `glide.js` stays pure (no Leaflet, no DOM) so `node scripts/test_glide.js` runs it.
- One concern per PR; why-comments in the existing style; README "Gliding pins" table kept true.
- Don't change `LTA_LAG_S`, the pace model, or the server. Real-speed pacing is a later, separate piece.
- Live checks against LTA: the normal page poll only (one tab, 20 s). No bursts.

## Review Focus

1. **Pin a little ahead of the new estimate** (≤ 50 m): it must wait in place, not twitch backwards every 20 s. → Task 1 test `onNewFix(-30) === "hold"`.
2. **Pin far ahead** (> 50 m, < 600 m): slides back over ~1 s along the road, never sideways. → Task 1 `reviseStep` negative-gap test, plus the browser check.
3. **Same fix on a re-poll** (LTA hasn't published a new one): no revision and no trail reset; only the ETA updates. The existing `old.from.equals(fix)` branch must stay first. → Task 1 browser check (pin doesn't hop on polls between fixes).
4. **Tab hidden, then woken**: the revision window expires while hidden. The wake-up poll brings a fix, which starts a new revision. No jump-back. → Task 1 browser check.
5. **Bus removed / pin with no glide** (no ETA or no stop position): its trail and fix ring must go with it. Nothing left on the map. → Task 2 browser check.

---

### Task 1: Recalibrate the pin on each fresh fix

Branch `fix/recalibrate-on-fix` from `main`.

**Files:**
- Modify: `static/glide.js` (`onNewFix`, new `reviseStep`, new constants, fix the stale "straight line" wording in `shadowTravelled`'s doc)
- Modify: `templates/map.html` — `anchor()` (~line 404) and the glide tick (~line 821)
- Modify: `README.md` — "Gliding pins" rules table
- Test: `scripts/test_glide.js`

**Interfaces:**
- Produces (in `Glide`):
  - `REVISE_S = 1`: seconds a revision takes.
  - `HOLD_AHEAD_M = 50`: a pin up to this far ahead of the new estimate waits rather than reversing.
  - `onNewFix(gap: number) -> "snap" | "revise" | "hold"`. `gap` as today = pin's metres left − estimate's metres left (positive = pin behind). `"snap"` beyond `SNAP_AHEAD_M` / `SNAP_BEHIND_M` (unchanged). `"hold"` for `-HOLD_AHEAD_M <= gap <= 0`. `"revise"` otherwise.
  - `reviseStep(gapM: number, dtMs: number, remainingMs: number) -> number`: signed metres to move the pin forward this tick (negative = back) = `gapM * min(1, dtMs / remainingMs)`, and the whole `gapM` when `remainingMs <= dtMs`. Closes a moving gap by the deadline, in either direction.
- Produces (on each marker in `map.html`): `marker._reviseUntil` (epoch ms; 0 or missing = no revision running). Task 2 does not depend on it.

- [ ] **Step 1: Write the failing tests** in `scripts/test_glide.js`, replacing the four `onNewFix` asserts:

```js
// Fresh-fix rules: revise to the new estimate, but never twitch backwards a few metres.
assert.equal(Glide.onNewFix(100), "revise");   // pin behind: catch up now
assert.equal(Glide.onNewFix(5), "revise");
assert.equal(Glide.onNewFix(0), "hold");
assert.equal(Glide.onNewFix(-30), "hold");     // a little ahead: wait for it
assert.equal(Glide.onNewFix(-Glide.HOLD_AHEAD_M), "hold");
assert.equal(Glide.onNewFix(-100), "revise");  // well ahead: slide back
assert.equal(Glide.onNewFix(-700), "snap");    // e.g. rank shift to the next bus
assert.equal(Glide.onNewFix(2000), "snap");    // e.g. phone slept through polls

// reviseStep: an even share of the gap per tick, landing by the deadline.
assert.equal(Glide.reviseStep(100, 250, 1000), 25);
assert.equal(Glide.reviseStep(-80, 250, 1000), -20);
assert.equal(Glide.reviseStep(100, 250, 250), 100);
assert.equal(Glide.reviseStep(100, 250, 0), 100);  // overdue: land on it
```

and a replay like the existing cruising-pin block: d0 = 2000, tA = s(200) (10 m/s), pin starts 300 m behind the aim. Tick every 250 ms with `reviseStep(aim − pin, 250, deadline − tickStart)` for `REVISE_S`. Assert `|aim − pin| < 1` m at the deadline.

- [ ] **Step 2: Run** `node scripts/test_glide.js`. Expected: fails on `onNewFix(100)` (`"ease"` ≠ `"revise"`).

- [ ] **Step 3: Implement** `onNewFix`, `reviseStep`, `REVISE_S`, `HOLD_AHEAD_M` in `static/glide.js` and export them. Comment the why: the fix is the truth every 20 s, and the old 90 km/h catch-up meant a watched pin never caught up (cite the 30 Nov ground test: switching stops put the bus back on its true spot). In `shadowTravelled`'s doc, change "d0 metres from the fix to the stop (straight line)" to road metres.

- [ ] **Step 4: Run** `node scripts/test_glide.js`. Expected: `glide.js: all checks passed`.

- [ ] **Step 5: Wire into `map.html`.**
  - `anchor()`: keep the same-fix branch first, unchanged. Compute `var decision = old ? Glide.onNewFix(gap) : "snap";`. Snap branch as today. For `"revise"` and `"hold"`, run the existing path-threading branch unchanged. For `"revise"` only, also set `marker._reviseUntil = now + Glide.REVISE_S * 1000`. Clear it (`= 0`) on snap.
  - Tick: with `tickStart = now - dt`, if `marker._reviseUntil > tickStart`, step `= Glide.reviseStep(marker._left - aimLeft, dt, marker._reviseUntil - tickStart)`. Otherwise step `= Glide.easeStep(...)` as today. Update the "Never reverse" comment: it now holds only between fixes and for ≤ 50 m.

- [ ] **Step 6: Browser check** (preview `fastapi`, `/map` for a stop with live buses, one tab):
  - Watch a moving bus across ≥ 3 fixes. On each new fix that is ahead, the pin moves to its new spot in ~1 s. Check `marker._reviseUntil` updating via `javascript_tool`.
  - Between fixes (polls with the same fix) there is no hop.
  - Hide the tab for 30 s and show it again: the pin revises forward, with no jump back.
  - No console errors.

- [ ] **Step 7: README.** In the "Gliding pins" table, replace "Never reverse" and "Catch-up" with:
  - | Revise on each fix | ~1 s slide to where the fix puts the bus now | The fix is the truth; gliding only fills the 20 s between fixes |
  - | Hold, don't reverse | pin ≤ 50 m ahead of the new estimate | Waits for it rather than twitching back |

  Keep the Snap row. Keep the 90 km/h figure only in the text about easing between fixes, if anywhere.

- [ ] **Step 8: Commit and open the PR** (`fix/recalibrate-on-fix` → `main`).

```bash
git add static/glide.js scripts/test_glide.js templates/map.html README.md
git commit -m "Revise a watched pin to each fresh fix instead of easing towards it"
```

---

### Task 2: Grey trail from the last fix to the pin

Branch `feat/glide-trail` from `fix/recalibrate-on-fix`. Retarget to `main` after Task 1 merges.

**Files:**
- Modify: `templates/map.html` — new `"trail"` pane, `anchor()`, the tick, the "unclaimed" removal loop in `syncMarkers()`
- Modify: `static/map.css` — `.glide-trail`, `.glide-fix`
- Modify: `README.md` — one paragraph under "Gliding pins"

**Interfaces:**
- Consumes: `marker._glide.path` (`[lat, lon, metres]`, metre 0 = the fix on the road; threading keeps metre 0), `marker._glide.d0`, `marker._left`. Reuse the existing `stretch(line, from, to)` in `map.html`, which already takes this path format. No new helper.
- Produces: `marker._trail` (`L.polyline`, class `glide-trail`) and `marker._fixRing` (`L.circleMarker`, radius 4, class `glide-fix`), both non-interactive, in pane `"trail"` (zIndex 430: over the route line, under stop signs and pins).

- [ ] **Step 1: Create the layers.** Create them in `anchor()` the first time a marker gets a `_glide`. On every new fix, move `_fixRing` to `Glide.pointAt(path, 0)`. If `anchor()` sets `_glide = null`, remove both layers and delete the properties.
- [ ] **Step 2: Update in the tick.** Right after `setLatLng`: `pinM = g.d0 - marker._left`. If `pinM > 1`, `marker._trail.setLatLngs(stretch(g.path, 0, pinM))`. Otherwise set `[]`, because a pin at or behind its fix has nothing guessed to show. Skip the call when `pinM` moved < 1 m since the last tick, like `placeRoute`.
- [ ] **Step 3: Remove with the marker.** In the "unclaimed" loop of `syncMarkers()`, remove `_trail` and `_fixRing` next to `map.removeLayer(spare[g][j])`.
- [ ] **Step 4: CSS.** `.glide-trail`: the grey used by `.route-done`, weight 4, `stroke-dasharray: 4 6`, opacity 0.7. `.glide-fix`: stroke the same grey, white fill, weight 2. Check both read in the dark theme if `map.css` has one.
- [ ] **Step 5: Browser check** (same setup as Task 1):
  - Every gliding pin has a grey dashed line back to a small ring.
  - On each new fix the ring jumps forward, and the trail restarts from it and grows as the pin glides.
  - A bus that leaves the list takes its trail and ring with it.
  - A selected bus's route line still shows under the trail.
  - Screenshot for the PR. No console errors.
- [ ] **Step 6: README.** Under "Gliding pins": "The grey dashed line runs from the ring, where LTA's last GPS fix put the bus, to the pin. That stretch is the glide: a guess. Each new fix moves the ring and revises the pin."
- [ ] **Step 7: Commit and open the PR** (`feat/glide-trail` → `fix/recalibrate-on-fix`).

```bash
git add templates/map.html static/map.css README.md
git commit -m "Draw the glided stretch from the last fix to the pin in grey"
```

---

**After both merge:** ground test by riding a bus. If the pin now jumps forward on most fixes, the pace is too slow. That points to the real-speed pacing follow-up, not another `LTA_LAG_S` bump.
