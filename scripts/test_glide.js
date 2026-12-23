// Self-check for static/glide.js. Run: node scripts/test_glide.js
// No framework on purpose — the app has no JS toolchain, and plain asserts are
// enough to pin down the pacing rules.
const assert = require("node:assert/strict");
const Glide = require("../static/glide.js");

const T0 = 1_000_000; // arbitrary epoch ms
const s = (seconds) => T0 + seconds * 1000;

// Paced by LTA: 600m to go in 120s -> 5 m/s -> 300m after 60s.
assert.equal(Glide.shadowTravelled(600, T0, s(120), s(60)), 300);

// Nothing travelled before the fix was anchored.
assert.equal(Glide.shadowTravelled(600, T0, s(120), s(-5)), 0);

// Before LTA's arrival time: hold 80 m short of the stop.
assert.equal(Glide.shadowTravelled(600, T0, s(120), s(119)), 600 - Glide.HOLD_M);
// From LTA's arrival time on, the bus is assumed in: drive onto the stop.
assert.equal(Glide.shadowTravelled(600, T0, s(120), s(120)), 600);
assert.equal(Glide.shadowTravelled(600, T0, s(120), s(500)), 600);
// ETA already due at the fix: reaches the stop, but only at 60 km/h.
assert.equal(Glide.shadowTravelled(1000, T0, s(-5), s(10)), Glide.MAX_SPEED_MPS * 10);
assert.equal(Glide.shadowTravelled(1000, T0, s(-5), s(100)), 1000);

// A fix already inside 80m is the bus pulling in: let it reach the stop.
assert.equal(Glide.shadowTravelled(50, T0, s(10), s(60)), 50);

// "Arr" for a bus 1km out: capped at 60 km/h, not teleported.
const capped = Glide.shadowTravelled(1000, T0, s(0), s(10));
assert.ok(Math.abs(capped - Glide.MAX_SPEED_MPS * 10) < 1e-9, `got ${capped}`);

// Fresh-fix rules: revise to the new estimate, but never twitch backwards a few metres.
assert.equal(Glide.onNewFix(100), "revise"); // pin behind: catch up now
assert.equal(Glide.onNewFix(5), "revise");
assert.equal(Glide.onNewFix(0), "hold");
assert.equal(Glide.onNewFix(-30), "hold"); // a little ahead: wait for it
assert.equal(Glide.onNewFix(-Glide.HOLD_AHEAD_M), "hold");
assert.equal(Glide.HOLD_AHEAD_M, 100);
assert.equal(Glide.onNewFix(-100), "hold"); // the leash's full length: still wait
assert.equal(Glide.onNewFix(-101), "revise"); // well ahead: slide back
assert.equal(Glide.onNewFix(-700), "snap"); // e.g. rank shift to the next bus
assert.equal(Glide.onNewFix(2000), "snap"); // e.g. phone slept through polls

// reviseStep: an even share of the gap per tick, landing by the deadline.
assert.equal(Glide.reviseStep(100, 250, 1000), 25);
assert.equal(Glide.reviseStep(-80, 250, 1000), -20);
assert.equal(Glide.reviseStep(100, 250, 250), 100);
assert.equal(Glide.reviseStep(100, 250, 0), 100); // overdue: land on it

// A revision on a moving target still lands: the pin starts 300 m behind a
// bus doing 10 m/s, ticks every 250 ms, and must be on the aim at the deadline.
{
  const d0 = 2000, tA = s(200);
  const aimAt = (now) => Glide.aimTravelled(d0, T0, tA, now);
  let pin = aimAt(s(0)) - 300;
  const deadline = s(0) + Glide.REVISE_S * 1000;
  for (let now = s(0); now < deadline; now += 250) {
    const tickEnd = now + 250;
    pin += Glide.reviseStep(aimAt(tickEnd) - pin, 250, deadline - now);
  }
  const off = Math.abs(aimAt(deadline) - pin);
  assert.ok(off < 1, `pin ${off} m off the aim at the deadline`);
}

// pointAt walks a [lat, lon, metres] path: one point behind the fix, the fix
// at 0, then two stops. Halfway along each leg lands halfway between points.
const path = [[0, 0, -100], [1, 0, 0], [1, 2, 200], [3, 2, 300]];
assert.deepEqual(Glide.pointAt(path, -50), [0.5, 0]); // pin lagging the fix
assert.deepEqual(Glide.pointAt(path, 100), [1, 1]);
assert.deepEqual(Glide.pointAt(path, 250), [2, 2]);
assert.deepEqual(Glide.pointAt(path, 999), [3, 2]); // clamped: never past the stop
assert.deepEqual(Glide.pointAt(path, -999), [0, 0]); // or before the path
// Two points at the same distance (LTA rounds to 0.1 km) must not divide by 0.
assert.deepEqual(Glide.pointAt([[0, 0, 0], [5, 5, 0], [6, 6, 10]], 0), [0, 0]);

// projectOnPath finds the road metre nearest a point, on an L-shaped path
// near Singapore: 100 m east to a bend, then 100 m north to the stop.
const LAT0 = 1.3;
const LON0 = 103.8;
const toLatLon = (x, y) => [LAT0 + y / 110574, LON0 + x / (111320 * Math.cos((LAT0 * Math.PI) / 180))];
const bend = [toLatLon(0, 0).concat(0), toLatLon(100, 0).concat(100), toLatLon(100, 100).concat(200)];
const near = (got, want) => assert.ok(Math.abs(got - want) < 1, `got ${got}, want ${want}`);
let proj = Glide.projectOnPath(bend, ...toLatLon(40, 0)); // on the first leg
near(proj.m, 40);
near(proj.offM, 0);
proj = Glide.projectOnPath(bend, ...toLatLon(110, -10)); // just off the bend
near(proj.m, 100);
near(proj.offM, Math.hypot(10, 10));
proj = Glide.projectOnPath(bend, ...toLatLon(100, 150)); // past the stop: clamped
near(proj.m, 200);
near(proj.offM, 50);
proj = Glide.projectOnPath(bend, ...toLatLon(-30, 0)); // before the start: clamped
near(proj.m, 0);
near(proj.offM, 30);
// A point behind a straight fix -> stop path clamps to the start's metre with
// its full distance off; anchor() relies on that to spot a pin behind the
// path and give it a negative metre instead.
const straight = [toLatLon(0, 0).concat(0), toLatLon(500, 0).concat(500)];
proj = Glide.projectOnPath(straight, ...toLatLon(-30, 0));
assert.equal(proj.m, straight[0][2]);
near(proj.offM, 30);
// The server's snap radius: a pin further off than this is not on the road.
assert.equal(Glide.PIN_ON_PATH_M, 120);

// Catch-up: a small gap eases, a big one is capped at 90 km/h, and a shadow
// behind the pin (negative gap) never moves it.
assert.equal(Glide.easeStep(8, 250), 1); // 8 m * 0.125
assert.equal(Glide.easeStep(300, 250), Glide.CATCHUP_MAX_MPS * 0.25); // 6.25 m, not 37.5
assert.equal(Glide.easeStep(-40, 250), 0);

// Easing never overshoots and never goes backwards.
assert.equal(Glide.easeFactor(250), 0.125);
assert.equal(Glide.easeFactor(10_000), 1);
assert.equal(Glide.easeFactor(-50), 0);

// Fix age: a fix is already old when LTA publishes it, and older again by the
// time a poll picks it up (on average half a poll interval later).
assert.equal(Glide.fixAgeS(20), Glide.LTA_LAG_S + 10);
assert.equal(Glide.fixAgeS(20), 25); // field-tuned: 20 s of shift still trailed (30 Nov 2026)
assert.equal(Glide.fixAgeS(10), Glide.LTA_LAG_S + 5);
assert.equal(Glide.fixAgeS(NaN), Glide.LTA_LAG_S); // no interval known: LTA's part only
assert.equal(Glide.fixAgeS(0), Glide.LTA_LAG_S);
assert.equal(Glide.fixAgeS(-20), Glide.LTA_LAG_S);
// A slow poll (REFRESH_SECONDS=300) must not push every pin minutes ahead on a guess.
assert.equal(Glide.fixAgeS(300), Glide.MAX_FIX_AGE_S);

// Anchoring at the fix's estimated time, not the poll's, means the shadow has
// already driven on by the moment the fix is seen: 600 m in 120 s from the
// fix is 5 m/s, so a 15 s old fix puts the bus 75 m on — not back at the fix.
const seenAt = s(15);
assert.equal(Glide.shadowTravelled(600, seenAt - 15_000, s(120), seenAt), 75);

// A cruising pin sits on its shadow, not ~2 s behind it. Replays map.html's
// tick loop: 2 km in 200 s (10 m/s), ticks every 250 ms, pin starts on the fix.
{
  const d0 = 2000, tA = s(200);
  const run = (target) => {
    let travelled = 0;
    for (let now = s(0.25); now <= s(60); now += 250) {
      travelled += Glide.easeStep(target(now) - travelled, 250);
    }
    return Glide.shadowTravelled(d0, T0, tA, s(60)) - travelled; // metres behind
  };
  const chasingShadow = run((now) => Glide.shadowTravelled(d0, T0, tA, now));
  const chasingAim = run((now) => Glide.aimTravelled(d0, T0, tA, now));
  assert.ok(chasingShadow > 15, `old behaviour trailed by ${chasingShadow} m`); // ~20 m
  // Within one tick of driving (2.5 m here, ahead): the loop steps every
  // 250 ms rather than continuously. Shorter than the bus itself.
  assert.ok(Math.abs(chasingAim) <= 2.5 + 1e-6, `pin off its shadow by ${chasingAim} m`);
}
// While the shadow holds short of the stop, the aim holds with it.
assert.equal(Glide.aimTravelled(600, T0, s(120), s(110)), 600 - Glide.HOLD_M);

// The leash: aimTravelled never exceeds maxM when given one.
assert.equal(Glide.GLIDE_LEASH_M, 100);
{
  const uncapped = Glide.aimTravelled(2000, T0, s(200), s(60));
  assert.ok(uncapped > 300, `uncapped aim ${uncapped}`);
  assert.equal(Glide.aimTravelled(2000, T0, s(200), s(60), 250), 250); // over the cap: the cap
  assert.equal(Glide.aimTravelled(2000, T0, s(200), s(60), 5000), uncapped); // under: unchanged
  assert.equal(Glide.aimTravelled(2000, T0, s(200), s(60), undefined), uncapped); // omitted: unchanged
}

// The guarantee: a bus that never moves again. The fix put it L m along at
// anchor; the pace is "due now" so the uncapped aim runs away at 60 km/h.
// With the leash the pin stops GLIDE_LEASH_M past the fix's estimate, so the
// next fix (same spot) finds it at most that far ahead: "hold", not a slide.
{
  const d0 = 3000, tA = s(-5); // ETA already due
  const L = Glide.shadowTravelled(d0, T0, tA, s(0)); // where the fix puts the bus now
  const cap = L + Glide.GLIDE_LEASH_M;
  assert.ok(Glide.aimTravelled(d0, T0, tA, s(60)) > cap + 500, "uncapped aim is far beyond");
  let travelled = L;
  for (let now = s(0.25); now <= s(60); now += 250) {
    travelled += Glide.easeStep(Glide.aimTravelled(d0, T0, tA, now, cap) - travelled, 250);
    assert.ok(travelled <= cap + 1e-9, `pin passed its cap: ${travelled} > ${cap}`);
  }
  assert.ok(travelled > cap - 1, `pin should reach the cap, got ${travelled}`);
  assert.equal(Glide.onNewFix(L - travelled), "hold"); // gap to a bus that did not move
}

// The route card follows the pin, not the last fix. Route metres: your stop
// at 1000, stops on the way at 200, 400, 600, 800.
const stopsM = [0, 200, 400, 600, 800, 1000, 1200];
// The pin with 700 m left is 300 m along the route.
assert.equal(Glide.pinAlong(1000, 700), 300);
// Never before the route's start or past your stop.
assert.equal(Glide.pinAlong(1000, 1500), 0);
assert.equal(Glide.pinAlong(1000, -20), 1000);
// One answer per stop, shared by the card's count, the map's bright dots and
// the timeline. Your stop is index 5, at 1000 m.
const states = (alongM) => Glide.stopStates(stopsM, alongM, 1000, 5);
const coming = (alongM) => states(alongM).filter((s) => s === "coming").length;
assert.deepEqual(states(300), ["passed", "passed", "coming", "coming", "coming", "yours", "after"]);
assert.equal(coming(300), 3); // 400, 600, 800
// A stop is passed the moment the pin reaches it, with no new fix needed.
assert.equal(states(399)[2], "coming");
assert.equal(states(400)[2], "passed");
assert.equal(coming(401), 2);
// Past the last one: your stop is next. Your own stop is never counted, and
// stays yours once the pin is on it.
assert.equal(coming(850), 0);
assert.equal(states(1000)[5], "yours");
assert.equal(states(1000)[6], "after");
// Your stop missing from the line's stops: the count still works.
assert.deepEqual(Glide.stopStates([0, 500, 1000], 100, 1000, -1), ["passed", "coming", "after"]);

// Stops arrive as [code, name, lat, lon, metres]. Sorted by metres, because a
// few lines list some slightly out of order.
const stop = (code, m) => [code, "Stop " + code, 1.3, 103.8, m];
const sorted = Glide.orderStops([stop("A", 0), stop("C", 520), stop("B", 500), stop("D", 900)], 900, "D");
assert.deepEqual(sorted.stops.map((s) => s[0]), ["A", "B", "C", "D"]);
assert.equal(sorted.mine, 3);
// A loop calls at "L" twice: yours is the pass this bus is heading for.
const loop = [stop("L", 0), stop("M", 400), stop("L", 900), stop("N", 1300)];
assert.equal(Glide.orderStops(loop, 900, "L").mine, 2);
assert.equal(Glide.orderStops(loop, 0, "L").mine, 0);
assert.deepEqual(loop.map((s) => s[4]), [0, 400, 900, 1300]); // the shared cached list is left alone
// Another stop at the same metre: yours comes first, so the other is "after".
const tied = Glide.orderStops([stop("X", 0), stop("Y", 700), stop("Z", 700)], 700, "Z");
assert.deepEqual(tied.stops.map((s) => s[0]), ["X", "Z", "Y"]);
assert.equal(tied.mine, 1);
assert.equal(Glide.orderStops(loop, 900, "Q").mine, -1);

// What the timeline shows before anything is unfolded: from the last stop passed.
assert.equal(Glide.firstShown(states(300)), 1);
assert.equal(Glide.firstShown(states(0)), 0); // at the route's first stop: nothing to fold
assert.equal(Glide.firstShown(["coming", "yours"]), 0); // none passed yet
assert.equal(Glide.firstShown(states(850)), 4); // next stop is yours

// Measured speed: road metres the bus closed on the stop over a window of fixes.
assert.equal(Glide.MIN_MEASURE_MS, 45000);
assert.equal(Glide.SPEED_WINDOW_MS, 90000);
assert.equal(Glide.JITTER_M, 15);
assert.equal(Glide.measuredSpeedMps(500, 400, 50000), 2);
// One 20-40 s interval is ~0 (stopped) or cruising speed, never LTA's average.
assert.ok(Number.isNaN(Glide.measuredSpeedMps(500, 400, 20000)));
assert.ok(Number.isNaN(Glide.measuredSpeedMps(400, 450, 60000))); // moved away: other vehicle
assert.ok(Number.isNaN(Glide.measuredSpeedMps(NaN, 400, 60000)));
assert.equal(Glide.measuredSpeedMps(5400, 400, 60000), Glide.MAX_SPEED_MPS); // capped
assert.equal(Glide.measuredSpeedMps(400, 400, 60000), 0); // dwelling
assert.equal(Glide.measuredSpeedMps(400, 403, 60000), 0); // GPS wobble on a stopped bus: still stopped

// Over the window: the oldest fix no older than SPEED_WINDOW_MS. hist is
// [[seenMs, leftM], ...], oldest first.
const hist = [[s(-120), 1000], [s(-80), 700], [s(-40), 650]];
assert.equal(Glide.windowSpeedMps(hist, 500, s(0)), 2.5); // from the -80 s fix: 200 m in 80 s
assert.ok(Number.isNaN(Glide.windowSpeedMps([[s(-30), 600]], 500, s(0)))); // too short yet
assert.ok(Number.isNaN(Glide.windowSpeedMps([], 500, s(0))));
assert.ok(Number.isNaN(Glide.windowSpeedMps([[s(-200), 900]], 500, s(0)))); // all too old

// decideOnFix(gapScaled, gapFull): gaps to the aim with the shrunk head start
// and with today's full one (gapFull >= gapScaled). Back-slides happen only
// where today's rule would slide back; otherwise an ahead pin waits.
assert.equal(Glide.decideOnFix(50, 120), "revise"); // behind both: catch up
assert.equal(Glide.decideOnFix(2000, 2100), "snap"); // far behind
assert.equal(Glide.decideOnFix(-50, 30), "hold"); // between the two aims: wait, never slide back
assert.equal(Glide.decideOnFix(-200, -50), "hold"); // ahead, but within today's hold
assert.equal(Glide.decideOnFix(-300, -150), "revise"); // today would slide back too
assert.equal(Glide.decideOnFix(-900, -700), "snap");
assert.equal(Glide.decideOnFix(-40, -40), Glide.onNewFix(-40)); // no shrink: today's rule

// Head start: scaled down only when the bus was slower than the shadow's pace.
assert.equal(Glide.headStartAgeS(25, 7, 3.5), 12.5);
assert.equal(Glide.headStartAgeS(25, 7, 10), 25); // faster than pace: never more than today
assert.equal(Glide.headStartAgeS(25, 7, 0), 0); // dwelling: start on the fix
assert.equal(Glide.headStartAgeS(25, 7, NaN), 25); // no measurement: today's behaviour
assert.equal(Glide.headStartAgeS(25, 0, 3), 25); // nonsense pace: today's behaviour
assert.equal(Glide.headStartAgeS(25, Infinity, Glide.MAX_SPEED_MPS / 2), 12.5); // due ETA: vs the cap

console.log("glide.js: all checks passed");
