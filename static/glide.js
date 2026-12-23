// Pin interpolation for /map — phase 1 of the "shadow bus" idea described at
// https://nextstopsg.app/interpolation.html, cut down to what this app's data
// supports.
//
// The problem: DataMall publishes a GPS fix roughly every 20s, so a pin that
// only moves on each fix sits still, then teleports. The idea: LTA also says
// *when* the bus reaches the stop. That arrival time sets a pace, and an
// invisible "shadow bus" drives from the last fix towards the stop at that
// pace. The visible pin eases after the shadow, so it moves continuously and
// arrives roughly when the countdown says it will.
//
// The shadow drives the bus's route, not a straight line: the server sends
// the stops ahead with LTA's road distances (route_path in api/index.py), and
// every distance here is road metres along that path. pointAt() turns metres
// back into a map position. With no route, the path is just fix -> stop.
//
// Still simpler than Next Stop (see README "Map Page → Gliding pins"):
// - Stop-to-stop chords, not a detailed road line, so the pin still trims
//   bends between two stops.
// - No 2.5x pace cap. A flat 60 km/h ceiling covers the case that matters
//   (LTA saying "Arr" for a bus 1 km out).
//
// Pure maths only: no Leaflet, no DOM. That keeps it testable from Node
// (scripts/test_glide.js) and keeps map.html responsible for drawing.

var Glide = (function () {
  // Stay this far short of the stop until a real fix says the bus is closer,
  // or until LTA's own arrival time comes. Without it the pin would "arrive"
  // on a guess while the bus is still a junction away. But fixes come only
  // every 12-60 s, so holding until one lands left pins parked short while
  // the real bus pulled in (field test, 26 Nov 2026): once LTA says the bus
  // is due, it is assumed in.
  var HOLD_M = 80;

  // Ceiling on shadow speed: 60 km/h, the top of normal bus driving here.
  // Stops an overdue or "Arr" ETA from flinging the pin across the map.
  var MAX_SPEED_MPS = 60 / 3.6;

  // When a fresh fix lands this far off the pin, glide no further: jump.
  // Behind by 600m+ means the shadow guessed badly (traffic, a long dwell) —
  // or, more often, it is a different vehicle after the rank shift. Ahead by
  // 1.5km+ means the phone slept through several polls.
  var SNAP_BEHIND_M = 600;
  var SNAP_AHEAD_M = 1500;

  // A fix is old before we see it. Measured on DataMall (Nov 2026), a bus's
  // position changes every 12-37 s, occasionally ~60 s, and the page only
  // polls every REFRESH_SECONDS. Treating the fix as "now" started every
  // shadow from where the bus *was*, so pins ran 150-300 m behind the real
  // bus. LTA_LAG_S is how stale a fix already is when LTA publishes it: an
  // estimate, not a measured figure — tune it against buses on the ground.
  // Field test, 26 Nov 2026: at 5 s, pins on production still trailed the
  // bus, so raised to 10 (20 s of shift at 20 s polls).
  // Field test, 30 Nov 2026: real buses were still ahead of their pins, so
  // raised to 15 (25 s of shift). MAX_FIX_AGE_S leaves room for 5 s more.
  var LTA_LAG_S = 15;

  // Ceiling on the age estimate. A slow poll (REFRESH_SECONDS set high) would
  // otherwise start every shadow minutes back and draw pins far ahead of any
  // fix. 30 s is half the slowest gap seen between DataMall fixes (~60 s).
  var MAX_FIX_AGE_S = 30;

  /**
   * Estimated age, in seconds, of a fix first seen on a poll. LTA's own lag,
   * plus half a poll interval: the fix landed at some point since the last
   * poll, on average halfway through. A missing or nonsense interval counts
   * only LTA's part; the total never exceeds MAX_FIX_AGE_S.
   */
  function fixAgeS(refreshS) {
    var poll = refreshS > 0 ? refreshS / 2 : 0;
    return Math.min(MAX_FIX_AGE_S, LTA_LAG_S + poll);
  }

  // That head start is driven at LTA's pace, and LTA_LAG_S was tuned on
  // off-peak rides. At peak a crawling bus covers far less than LTA's pace
  // says, so every fresh fix started the pin well ahead of the real bus
  // (ride report, 1 Dec 2026). The bus's own recent fixes say how fast it
  // has really been going; headStartAgeS shrinks the head start to match.
  //
  // Measured over a window, not one interval: a single 20-40 s interval of a
  // stop-and-go bus is either ~0 (stopped) or 13-15 m/s (driving), never
  // LTA's 3-5 m/s average. Compared against that average, one interval
  // shrank the head start for on-time buses too, and a bus that just stopped
  // dropped its head start to 0, pulling the pin back 150 m+ (review, 1 Dec
  // 2026). Over 45-90 s, stops average out as they do in LTA's pace, and the
  // head start changes gently from one fix to the next.
  var SPEED_WINDOW_MS = 90000;
  var MIN_MEASURE_MS = 45000;

  // A stopped bus's fixes wobble a few metres along the road. Up to this far
  // further from the stop counts as standing still; beyond it, the fix is a
  // different vehicle after LTA's rank shift.
  var JITTER_M = 15;

  /**
   * Metres per second the bus closed on the stop between an earlier fix and
   * this one.
   *
   * prevLeftM, leftM  road metres to the stop at the earlier and new fix
   * dtMs              time between the polls that first saw each fix
   *
   * NaN (no measurement) when the fixes span less than MIN_MEASURE_MS, or the
   * new fix is more than JITTER_M further from the stop. Capped at
   * MAX_SPEED_MPS like the shadow.
   */
  function measuredSpeedMps(prevLeftM, leftM, dtMs) {
    var progress = prevLeftM - leftM;
    if (!(dtMs >= MIN_MEASURE_MS) || !(progress >= -JITTER_M)) return NaN;
    return Math.min(MAX_SPEED_MPS, Math.max(0, progress) / (dtMs / 1000));
  }

  /**
   * Speed over the window: from the oldest fix in `hist` no older than
   * SPEED_WINDOW_MS to this one. hist is [[seenMs, leftM], ...], oldest
   * first. NaN when no fix in the window is old enough to measure from.
   */
  function windowSpeedMps(hist, leftM, now) {
    for (var i = 0; i < hist.length; i++) {
      if (now - hist[i][0] <= SPEED_WINDOW_MS) {
        return measuredSpeedMps(hist[i][1], leftM, now - hist[i][0]);
      }
    }
    return NaN;
  }

  /**
   * Seconds of head start to give a fresh fix: ageS (from fixAgeS), scaled
   * down by how much slower the bus really went than the shadow would drive.
   * Never scaled up. Without a usable measurement, ageS unchanged.
   *
   * paceMps is LTA's pace (Infinity for an ETA already due); the shadow never
   * exceeds MAX_SPEED_MPS, so that is the speed compared against. It is
   * worked out from the unscaled head start, so it reads slightly slow: a
   * rough comparison, not an exact one.
   */
  function headStartAgeS(ageS, paceMps, measuredMps) {
    if (!isFinite(measuredMps) || !(paceMps > 0)) return ageS;
    return ageS * Math.min(1, measuredMps / Math.min(paceMps, MAX_SPEED_MPS));
  }

  // Seconds the visible pin takes to close most of its gap to the shadow, so a
  // corrected fix is a quick slide rather than a jerk.
  var CATCHUP_S = 2;

  /**
   * Metres the shadow has driven from its fix by time `now`.
   *
   * d0  road metres from the fix to the stop
   * t0  epoch ms when the fix was anchored
   * tA  epoch ms LTA says the bus reaches the stop (unbuffered)
   * now epoch ms
   *
   * Pace is LTA's: cover d0 in (tA - t0). Then two limits: never faster than
   * MAX_SPEED_MPS, and never into the last HOLD_M before tA — unless the fix
   * already was inside HOLD_M, in which case the bus really is pulling in.
   * From tA on the hold lifts and the shadow drives onto the stop.
   */
  function shadowTravelled(d0, t0, tA, now) {
    var hold = d0 > HOLD_M && now < tA ? HOLD_M : 0;
    var room = Math.max(0, d0 - hold);
    var elapsedS = Math.max(0, now - t0) / 1000;
    var budgetS = (tA - t0) / 1000;
    // An ETA already due means "go now" — the speed cap decides how fast.
    var paced = budgetS > 0 ? (d0 * elapsedS) / budgetS : Infinity;
    return Math.min(paced, MAX_SPEED_MPS * elapsedS, room);
  }

  // The fix is the truth every ~20 s; gliding only fills the gap between. Easing
  // towards a fresh fix at no more than CATCHUP_MAX_MPS never got there: a
  // watched pin stayed permanently behind (field test, 30 Nov 2026: switching
  // stops put the bus back on its true spot). So a fresh fix revises the pin to
  // where it puts the bus, over REVISE_S, rather than chasing it.
  var REVISE_S = 1;

  // A pin up to this far ahead of the new estimate waits for it instead of
  // reversing: a backwards slide reads as a glitch. Matches GLIDE_LEASH_M, so
  // a pin that glided its full leash past a dwelling bus waits for the bus
  // rather than sliding back. Further ahead than this, the pin really is
  // wrong and slides back.
  var HOLD_AHEAD_M = 100;

  // The pin may glide at most this far past where the latest fix puts the bus.
  // Buses stop and go, and a fix only changes every ~40 s, so a pin gliding
  // blind past a dwelling bus was pulled back by the next fix. Measured live
  // (30 Nov 2026): 39% of fresh fixes slid the pin backwards, 50% within
  // 800 m of the stop, where buses crawl and an already-due ETA runs the glide
  // at the 60 km/h cap. Slowing the pace or using measured speed barely
  // helped; replaying the data with a 100 m leash and a 100 m hold gave 0%
  // back-slides. Cost: a cruising pin falls further behind and jumps ~105 m
  // forward on the next fix (vs ~80 m). Not a hard guarantee: the leash is
  // measured from the previous fix, so rarely, when LTA's ETA lengthens and the
  // new estimate lands behind the old, a short slide back remains.
  var GLIDE_LEASH_M = 100;

  /**
   * What to do with the visible pin when a fresh fix arrives.
   *
   * gap = (pin's distance to stop) - (fix's distance to stop).
   * Positive: the fix is ahead of the pin. Negative: behind it.
   * Returns "snap" (jump to the fix), "hold" (a little ahead: keep still until
   * the estimate catches up) or "revise" (slide to the new estimate over
   * REVISE_S, forwards or back).
   */
  function onNewFix(gap) {
    if (gap > SNAP_AHEAD_M || gap < -SNAP_BEHIND_M) return "snap";
    if (gap <= 0 && gap >= -HOLD_AHEAD_M) return "hold";
    return "revise";
  }

  /**
   * onNewFix for a fix whose head start headStartAgeS shrank.
   *
   * gapScaled  gap to the aim the pin will now follow (shrunk head start)
   * gapFull    gap to the aim with the full head start, as before shrinking
   *
   * Why: onNewFix's hold assumes each fix gets the same head start as the
   * last. When the head start shrinks between fixes, the aim drops back, and
   * judged against it a pin that glided its leash past a slowing bus slid
   * back 100-200 m (live, 1 Dec 2026: 15% of fixes vs 5% on main). So the
   * slide-back decision uses the full aim, exactly as before; a pin ahead of
   * the shrunk aim but not ahead enough to slide back by that rule holds,
   * waiting for the slower bus. A pin behind the shrunk aim catches up as usual.
   */
  function decideOnFix(gapScaled, gapFull) {
    if (gapScaled >= 0) return onNewFix(gapScaled);
    if (gapFull >= 0) return "hold";
    return onNewFix(gapFull);
  }

  /**
   * Signed metres to move the pin forward this tick (negative = back) while
   * revising: an even share of the gap, so the pin lands on its aim by the
   * deadline even though the aim keeps moving. An overdue revision lands on it.
   *
   * gapM        metres from the pin to its aim (positive = pin behind)
   * dtMs        length of this tick
   * remainingMs time left until the revision's deadline, at the tick's start
   */
  function reviseStep(gapM, dtMs, remainingMs) {
    if (remainingMs <= dtMs) return gapM;
    return gapM * (dtMs / remainingMs);
  }

  /**
   * The [lat, lon] that lies `metres` along a path of [lat, lon, metres]
   * points (as built by route_path in api/index.py), interpolating between
   * the two points either side. Clamped to the path's ends, so a pin can never
   * be drawn off the route. Linear in lat/lon between neighbouring points:
   * exact enough over the few hundred metres between two stops.
   */
  function pointAt(path, metres) {
    if (metres <= path[0][2]) return [path[0][0], path[0][1]];
    for (var i = 1; i < path.length; i++) {
      var a = path[i - 1];
      var b = path[i];
      if (metres <= b[2]) {
        var f = b[2] === a[2] ? 1 : (metres - a[2]) / (b[2] - a[2]);
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
    }
    var last = path[path.length - 1];
    return [last[0], last[1]];
  }

  // A pin further than this off a fresh path is not on that road: the same
  // figure as the server's SNAP_RADIUS_M (api/index.py), past which it stops
  // trusting a fix's projection onto the route.
  var PIN_ON_PATH_M = 120;

  /**
   * Where on `path` the point (lat, lon) sits: { m, offM }, the road metre of
   * the nearest point on the path and how far off the path (lat, lon) is.
   *
   * Why: when a fresh fix lands behind the pin, anchor() in map.html must put
   * the pin on the new path at its true road metre. Dropping the road between
   * the fix and the pin and measuring a straight chord instead made backward
   * revisions and the grey trail cut across bends. Projecting keeps every
   * vertex and still measures physically, on the map.
   *
   * Flat-earth local metres around (lat, lon), as local_xy in api/index.py;
   * each segment's projection is clamped to that segment, and metres are
   * interpolated between its endpoints' metres.
   */
  function projectOnPath(path, lat, lon) {
    var kx = 111320 * Math.cos((lat * Math.PI) / 180);
    var ky = 110574;
    function xy(p) { return [(p[1] - lon) * kx, (p[0] - lat) * ky]; }
    var best = { m: path[0][2], offM: Infinity };
    for (var i = 0; i < path.length; i++) {
      var a = xy(path[i]);
      var b = i + 1 < path.length ? xy(path[i + 1]) : a;
      var dx = b[0] - a[0];
      var dy = b[1] - a[1];
      var len2 = dx * dx + dy * dy;
      // The point is at the origin, so project (-a) onto the segment.
      var f = len2 > 0 ? Math.min(1, Math.max(0, -(a[0] * dx + a[1] * dy) / len2)) : 0;
      var off = Math.hypot(a[0] + dx * f, a[1] + dy * f);
      if (off < best.offM) {
        var mb = i + 1 < path.length ? path[i + 1][2] : path[i][2];
        best = { m: path[i][2] + (mb - path[i][2]) * f, offM: off };
      }
    }
    return best;
  }

  /**
   * Metres the pin should aim for by time `now`: where the shadow will be
   * CATCHUP_S from now, not where it is. Same arguments as shadowTravelled.
   *
   * Why: the pin closes its gap to the target at gap / CATCHUP_S per second.
   * Chasing a target that moves at v m/s, it settles v * CATCHUP_S behind —
   * 22 m at 40 km/h, 33 m at 60 km/h, on every bus, all the time (field test,
   * 28 Nov 2026: riders saw their own bus drawn behind them). Aiming CATCHUP_S
   * ahead cancels that exactly, so a cruising pin sits on the shadow. When
   * the shadow stops (the hold short of the stop), the aim stops with it.
   *
   * maxM (optional) caps the result: map.html passes the fix's metres plus
   * GLIDE_LEASH_M, so the pin never glides further than that past the fix.
   */
  function aimTravelled(d0, t0, tA, now, maxM) {
    var m = shadowTravelled(d0, t0, tA, now + CATCHUP_S * 1000);
    return typeof maxM === "number" ? Math.min(m, maxM) : m;
  }

  /** Share of the pin-to-shadow gap to close in a tick lasting dtMs. */
  function easeFactor(dtMs) {
    return Math.min(1, Math.max(0, dtMs) / 1000 / CATCHUP_S);
  }

  // Fastest a pin may close a gap to its shadow: 90 km/h, Next Stop's 1.5x
  // allowance over the 60 km/h cap. Only matters when a fresh fix lands well
  // ahead of the pin — without it a 300 m gap closed in ~2 s, a visible lurch.
  var CATCHUP_MAX_MPS = 1.5 * MAX_SPEED_MPS;

  /** Metres to move the pin forward this tick, for a gap of gapM metres. */
  function easeStep(gapM, dtMs) {
    if (gapM <= 0) return 0;
    return Math.min(gapM * easeFactor(dtMs), (CATCHUP_MAX_MPS * Math.max(0, dtMs)) / 1000);
  }

  // The route card (map.html) counts stops from the pin, not from LTA's last
  // fix: a fix can be 20 s+ old, and the pin has glided on since. Both are
  // in the route line's metres; leftM is the pin's road metres to your stop.

  /** Where the pin is along the route line, kept between its start and your stop. */
  function pinAlong(stopM, leftM) {
    return Math.min(stopM, Math.max(0, stopM - leftM));
  }

  /**
   * A route's stops ([code, name, lat, lon, metres]) in the order the bus
   * reaches them, and `mine`, the index of your stop (-1 if it is not there).
   * A few lines list some stops slightly out of order, so sort by metres. Your
   * stop is matched by metres too: a loop calls at it twice, and only one of
   * those is the pass this bus is heading for.
   */
  function orderStops(stops, stopM, code) {
    function isMine(s) { return s[0] === code && s[4] === stopM; }
    var sorted = stops.slice().sort(function (a, b) {
      return a[4] - b[4] || isMine(b) - isMine(a); // at the same metre, yours first
    });
    return { stops: sorted, mine: sorted.findIndex(isMine) };
  }

  /**
   * "passed", "coming", "yours" or "after" for each stop. The card's count, the
   * map's bright dots and the timeline all read this, so they cannot disagree.
   */
  function stopStates(stopsM, alongM, stopM, mine) {
    return stopsM.map(function (m, i) {
      if (i === mine) return "yours";
      if (m >= stopM) return "after";
      return m > alongM ? "coming" : "passed";
    });
  }

  /** The first stop the timeline shows before unfolding: the last one passed. */
  function firstShown(states) {
    return Math.max(0, states.lastIndexOf("passed"));
  }

  return {
    pinAlong: pinAlong,
    orderStops: orderStops,
    stopStates: stopStates,
    firstShown: firstShown,
    HOLD_M: HOLD_M,
    LTA_LAG_S: LTA_LAG_S,
    MAX_FIX_AGE_S: MAX_FIX_AGE_S,
    fixAgeS: fixAgeS,
    MIN_MEASURE_MS: MIN_MEASURE_MS,
    SPEED_WINDOW_MS: SPEED_WINDOW_MS,
    JITTER_M: JITTER_M,
    measuredSpeedMps: measuredSpeedMps,
    windowSpeedMps: windowSpeedMps,
    headStartAgeS: headStartAgeS,
    MAX_SPEED_MPS: MAX_SPEED_MPS,
    SNAP_BEHIND_M: SNAP_BEHIND_M,
    SNAP_AHEAD_M: SNAP_AHEAD_M,
    shadowTravelled: shadowTravelled,
    aimTravelled: aimTravelled,
    CATCHUP_S: CATCHUP_S,
    onNewFix: onNewFix,
    decideOnFix: decideOnFix,
    REVISE_S: REVISE_S,
    HOLD_AHEAD_M: HOLD_AHEAD_M,
    GLIDE_LEASH_M: GLIDE_LEASH_M,
    reviseStep: reviseStep,
    pointAt: pointAt,
    PIN_ON_PATH_M: PIN_ON_PATH_M,
    projectOnPath: projectOnPath,
    easeFactor: easeFactor,
    easeStep: easeStep,
    CATCHUP_MAX_MPS: CATCHUP_MAX_MPS,
  };
})();

// Lets scripts/test_glide.js require() this file; browsers ignore it.
if (typeof module !== "undefined") module.exports = Glide;
