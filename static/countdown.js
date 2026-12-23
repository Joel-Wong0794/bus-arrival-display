// Countdown rules for /map: how the time left to LTA's arrival estimate is
// written, coloured and corrected for the phone's own clock.
//
// The main idea: never subtract one from the last number. Phones pause timers
// in the background, so that count falls behind. Every tick instead works out
// target - now from scratch, so the first tick after a sleep is already right.
//
// Pure functions only, testable from Node via scripts/test_countdown.js. The
// 250 ms tick in templates/map.html calls them and touches the page.

var Countdown = (function () {
  // LTA moves its estimate all the time; a smaller change is not worth a word.
  var CHANGE_NOTE_S = 10;
  // A time that moves this far in one refresh is highlighted.
  var MOVED_MS = 60 * 1000;
  // "Arr" from here down, in place of "1m 00s": the last countdown is "1m 01s".
  // The first draw uses the same number: ARRIVING_S in api/index.py.
  var ARRIVING_S = 60;
  // Three missed 20 s refreshes: from here the page says it is out of date.
  var STALE_MS = 60 * 1000;

  /**
   * One time, ready to draw: {parts, spoken, tier}, all from the one number so
   * they cannot disagree.
   *
   * parts   [[figure, unit], ...], e.g. [["4", "m"], ["30", "s"]]
   * spoken  the same for a screen reader, never in seconds
   * tier    "arriving" once 1m 01s has passed, "soon" up to soonMinutes, else "later"
   *
   * Rounded down throughout: "4 min" means at least 4 minutes.
   */
  function show(leftMs, withSeconds, soonMinutes) {
    var left = Math.max(0, Math.floor(leftMs / 1000));
    var minutes = Math.floor(left / 60);
    var arriving = left <= ARRIVING_S;
    var parts;
    if (arriving) {
      parts = [["Arr", ""]];
    } else if (!withSeconds) {
      parts = [[String(minutes), "min"]];
    } else {
      // Two digits after a minute figure, so the width holds from tick to tick.
      parts = [[String(minutes), "m"], [String(left % 60).padStart(2, "0"), "s"]];
    }
    return {
      parts: parts,
      spoken: arriving ? "Arriving" : minutes + " min",
      tier: arriving ? "arriving" : minutes <= soonMinutes ? "soon" : "later",
    };
  }

  /**
   * What to add to this phone's clock to get the server's. beganMs is the
   * phone's time when the reply began to arrive, not when it was read: by then
   * a slow page load has used up real seconds.
   */
  function clockOffset(serverMs, beganMs) {
    return serverMs - beganMs;
  }

  /** "Now 40 s later" when LTA moved a bus by more than 10 s, else null. */
  function changeNote(oldArrivalMs, newArrivalMs) {
    var moved = Math.round((newArrivalMs - oldArrivalMs) / 1000);
    var size = Math.abs(moved);
    if (size <= CHANGE_NOTE_S) return null;
    var words = [];
    if (size >= 60) words.push(Math.floor(size / 60) + " min");
    if (size % 60) words.push((size % 60) + " s");
    return "Now " + words.join(" ") + (moved > 0 ? " later" : " sooner");
  }

  /**
   * Which buses of one service moved by a minute or more since the last
   * refresh, as indexes into `after`. Compares LTA's arrival times, not the
   * minutes left, so a countdown running down is not a move.
   *
   * before, after  [{bus, arrival}, ...]; before is undefined on first load.
   *                bus: the number of the pin following it, null if it has no
   *                live position. arrival: epoch ms.
   *
   * Place in the list says nothing: when the first bus leaves, the rest move
   * up. So buses match by pin. Timetable buses have none and match by time:
   * two are the same bus when each is the other's nearest. When unsure, it
   * says nothing moved.
   */
  function movedTimes(before, after, nowMs) {
    function gap(a, b) { return Math.abs(a.arrival - b.arrival); }
    function nearest(bus, list) {
      return list.reduce(function (best, b) {
        return !best || gap(bus, b) < gap(bus, best) ? b : best;
      }, null);
    }
    function pinned(bus, list) {
      return bus.bus === null ? undefined : list.find(function (b) { return b.bus === bus.bus; });
    }
    before = before || [];
    var newcomers = after.filter(function (b) { return !pinned(b, before); });
    // A bus due within a minute has probably left, so it is nobody's match.
    var unclaimed = before.filter(function (b) {
      return !pinned(b, after) && b.arrival - nowMs > ARRIVING_S * 1000;
    });
    var moved = [];
    after.forEach(function (bus, i) {
      var was = pinned(bus, before);
      if (!was) {
        was = nearest(bus, unclaimed);
        if (!was || nearest(was, newcomers) !== bus) return;
        if (was.bus !== null && bus.bus !== null) return; // two pins, two buses
      }
      if (gap(bus, was) >= MOVED_MS) moved.push(i);
    });
    return moved;
  }

  /** Whole minutes since the last good refresh once it is stale, 0 before. */
  function staleMinutes(lastGoodMs, nowMs) {
    var age = nowMs - lastGoodMs;
    return age < STALE_MS ? 0 : Math.floor(age / 60000);
  }

  return {
    show: show,
    clockOffset: clockOffset,
    changeNote: changeNote,
    movedTimes: movedTimes,
    staleMinutes: staleMinutes,
  };
})();

// Lets scripts/test_countdown.js require() this file; browsers ignore it.
if (typeof module !== "undefined") module.exports = Countdown;
