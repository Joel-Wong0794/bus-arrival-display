# Live countdown with seconds, on LTA's own time

Short design, 22 Dec 2026. Status: approved.

## Why

The list shows whole minutes, and the number only changes when the page
refreshes every 20 seconds. The owner wants a countdown that ticks every
second, like JioTransit's `4m 30s`, and that matches LTA's time. No code or
artwork is taken from JioTransit.

## Goals

- The next bus of every service ticks in seconds when it has a live position.
- Every time on the page is LTA's estimate, with nothing taken off.
- The number stays right after the phone sleeps, and with a wrong phone clock.
- The page never keeps counting on old data without saying so.

## Non-goals

- A better forecast than LTA's.
- Any change to `/arrivals.json`, the Android widget, or the rules for gliding
  pins and "LTA vs actual".

## Approaches

1. Seconds only within 5 minutes, keeping the 30 s safety margin. Recommended
   first, because it errs towards leaving early. Not picked.
2. Seconds on every next bus, keeping the margin. Not picked.
3. **Seconds on every next bus, on LTA's own time.** Picked by the owner, to
   follow LTA. Trade-off: the page reads 30 s longer than before, so it no
   longer gives a head start. Someone who leaves at the last second can miss
   the bus.

## The main idea

The server sends a target time. Four times a second the browser works out
`target - now` and redraws only what changed. It never subtracts one from the
last number, because phones pause timers in the background and that count would
fall behind.

## Decided

**What each time shows**

| Time | Shown as |
| --- | --- |
| Next bus, live position | `12m 05s`, `4m 30s`, down to `1m 01s`, then "Arr" |
| Next bus, no live position | Whole minutes, as today, dashed plate |
| The two later times | Whole minutes |
| Map card | Seconds for a next bus, whole minutes for a later one |
| Status line and "After that" | Whole minutes, updated at each refresh |

Buses with no live position stay in minutes because their time comes from the
timetable. In a 5 minute sample at two stops, 97% of those times never moved.

**The 30 s margin goes from the whole page, not only the ticking number.**
Otherwise one row could mix two kinds of time. Minutes are still rounded down.
`BUFFER_SECONDS` stays, but only `/arrivals.json` uses it. This shifts three
things 30 s later than today: when a bus turns amber, when it turns red, and
when it enters the favourites view.

**Colours follow the number.** Red from 1 minute down, amber from 1m 01s to
5m 59s, grey from 6 minutes. The browser updates the row, its map pin and the
card together, so they cannot disagree between refreshes. "Arr" shows from
1 minute down for every bus, so it starts together with red.

Changed 23 Dec 2026, after the first build: a bus with a live position used to
tick `59s` to `0s` in red and show "Arr" only at LTA's time. The owner asked for
"Arr" from 1 minute. Trade-off: it nudges people to be at the stop and hides the
least reliable seconds, but they cannot see if the bus is 50 or 5 seconds away.
Corrected the same day: the last countdown is `1m 01s`, and "Arr" takes the
place of `1m 00s`. `/debug` and the favourites window still count whole minutes.

**Rows sort by exact arrival time.** Today they sort by whole minutes, which
could put `4m 50s` above `4m 10s`. Order changes only at a refresh, so rows do
not move under a finger.

**Each refresh takes LTA's new time as it is.** The mockup ignored delays of up
to 10 s. That is dropped here, because it would drift from LTA. When a bus's
time moves by more than 10 s, the row's grey line reads "Now 40 s later" or
"Now 40 s sooner" for 5 seconds. The old and new times are compared through the
bus's map pin, which already follows one vehicle when "second bus" becomes
"next bus".

**Phone clock.** Each reply carries the server's time, stamped as the page is
drawn. The browser uses the difference between the two clocks. It measures from
when the reply began to arrive, so a slow page load does not add time.

**Coming back to the page.** The first tick is already right. The refresh that
already runs on return then fetches new times.

**No new data.** Two cases, one behaviour:

- The phone loses its connection, or LTA fails for every stop in view. For the
  second case `/map-list` answers 502, which htmx does not swap in, so the rows
  stay and keep counting.
- After 60 s without a good refresh, seconds drop to whole minutes and
  "Live · 23:31:42" becomes "No update for 1 min". The next good refresh
  restores both.

If LTA fails on the first page load, the page says "Arrivals are unavailable
right now". Today it says "Nothing running here right now", which is wrong. If
only some favourites fail, the others show as normal and a note names the stops
that did not answer.

**Screen readers** get whole minutes. The ticking digits are hidden from them,
because the map card is a live region and would announce every second.

**Digits do not move.** They have equal widths, seconds always have two digits
after a minute figure, and the column has a fixed minimum width.

**Code.** The rules go in a new `static/countdown.js`: time left to text and
colour, the clock difference, and the change note. They are plain functions
that Node can test, like `static/glide.js`. The existing 250 ms timer in
`templates/map.html` calls them, so there is no second timer.

## Known limits

- **The widget will read 30 s shorter than the website** for the same bus,
  because it takes off its own margin. Changing it is a separate decision.
- LTA's estimate moves. In the same sample, 22% of refreshes moved a close
  bus by more than 10 s. Seconds show LTA's estimate precisely; they do not
  make it more accurate.
- Pins still pace themselves by the phone's own clock, as today.

## Left to the builder

Exact sizes and spacing, attribute names, and the wording of screen reader
labels.

## How to check

- New `scripts/test_countdown.js`: the text and colour either side of 6 min
  and 1m 01s, and at 0; buses without a live position; a wrong phone clock; the change
  note at 10 s and 11 s; stale data dropping the seconds.
- `scripts/test_upstream.py`: minutes no longer take off the margin.
- `scripts/test_map_views.py`: every bus carries its target time; rows are in
  exact order; a failed LTA call gives 502 on a refresh and the right words on
  a first load; one failed favourite is named.
- `scripts/test_arrivals_json.py` passes unchanged, which protects the widget.
  The other `scripts/test_*` checks still pass.
- In the browser at 375 x 812, both views: watch a bus turn amber, red and
  "Arr" in step with its pin; compare a row with `/debug`; go offline for a
  minute and come back; return from a hidden tab; check nothing shifts sideways.
- README: How the ETA is Computed, Reading the Page, the `BUFFER_SECONDS` row,
  the failure notes and Testing. The `REFRESH_SECONDS` row already claims a
  one-second tick, which is not true today and becomes true.

## Git

Branch `feat/live-countdown`, from `origin/main`. `docs/recreation-spec.md`
stays out of it.
