// Self-check for static/countdown.js. Run: node scripts/test_countdown.js
const assert = require("node:assert/strict");
const Countdown = require("../static/countdown.js");

const SOON = 5; // MAP_WINDOW_MINUTES
const s = (seconds) => seconds * 1000;
const text = (left, seconds) =>
  Countdown.show(left, seconds, SOON).parts.map((p) => p.join("")).join(" ");
const tier = (left, seconds) => Countdown.show(left, seconds, SOON).tier;

// A next bus with a live position: seconds at any distance, two digits each
// after a minute figure.
assert.equal(text(s(725), true), "12m 05s");
assert.equal(text(s(270), true), "4m 30s");
assert.equal(text(s(61), true), "1m 01s");
// Rounded down, never up: 4m 30.9s is not yet 4m 31s.
assert.equal(text(270_900, true), "4m 30s");
// 1m 01s is the last countdown: "Arr" takes the place of 1m 00s and stays.
assert.equal(text(60_999, true), "Arr");
assert.equal(text(s(60), true), "Arr");
assert.equal(text(s(59), true), "Arr");
assert.equal(text(0, true), "Arr");
assert.equal(text(s(-90), true), "Arr");

// No live position, a later bus, or stale data: whole minutes, rounded down,
// and "Arr" from the same moment as a live bus.
assert.equal(text(s(359), false), "5min");
assert.equal(text(s(61), false), "1min");
assert.equal(text(60_999, false), "Arr");
assert.equal(text(s(-5), false), "Arr");

// Colours follow the time left, whichever way it is written.
for (const seconds of [true, false]) {
  assert.equal(tier(s(360), seconds), "later");
  assert.equal(tier(359_999, seconds), "soon");
  assert.equal(tier(s(61), seconds), "soon");
  assert.equal(tier(60_999, seconds), "arriving");
  assert.equal(tier(s(60), seconds), "arriving");
  assert.equal(tier(s(59), seconds), "arriving");
  assert.equal(tier(0, seconds), "arriving");
}

// Screen readers never get seconds.
const spoken = (left, seconds) => Countdown.show(left, seconds, SOON).spoken;
assert.equal(spoken(s(270), true), "4 min");
assert.equal(spoken(s(61), true), "1 min");
assert.equal(spoken(60_999, true), "Arriving");
assert.equal(spoken(s(45), false), "Arriving");

// A phone clock 3 min fast or slow counts down the same: the offset is taken
// from when the reply began, so 4 s of loading after that is real time gone.
const SERVER = 1_800_000_000_000;
const ARRIVAL = SERVER + s(270);
for (const wrong of [s(180), s(-180), 0]) {
  const began = SERVER + wrong;
  const offset = Countdown.clockOffset(SERVER, began);
  assert.equal(text(ARRIVAL - (began + s(4) + offset), true), "4m 26s");
}

// The change note: more than 10 s either way, else nothing.
assert.equal(Countdown.changeNote(SERVER, SERVER + s(10)), null);
assert.equal(Countdown.changeNote(SERVER, SERVER - s(10)), null);
assert.equal(Countdown.changeNote(SERVER, SERVER + s(11)), "Now 11 s later");
assert.equal(Countdown.changeNote(SERVER, SERVER - s(40)), "Now 40 s sooner");
assert.equal(Countdown.changeNote(SERVER, SERVER + s(130)), "Now 2 min 10 s later");
assert.equal(Countdown.changeNote(SERVER, SERVER + s(120)), "Now 2 min later");

// Data goes stale 60 s after the last good refresh. 0 means still fresh.
assert.equal(Countdown.staleMinutes(SERVER, SERVER + 59_999), 0);
assert.equal(Countdown.staleMinutes(SERVER, SERVER + s(60)), 1);
assert.equal(Countdown.staleMinutes(SERVER, SERVER + s(150)), 2);
// A phone clock put back is not a negative age.
assert.equal(Countdown.staleMinutes(SERVER, SERVER - s(300)), 0);

console.log("countdown.js: all checks passed");
