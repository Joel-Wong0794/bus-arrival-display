# Stop timeline for a tapped bus

Short design, 23 Dec 2026. Status: approved 23 Dec 2026.

## Why

Tapping a bus draws its route and says "5 stops before yours", but not which
stops. A rider who knows the area judges better from names: "it is only at
Blk 48". The idea of a stop timeline comes from JioTransit's route screen. No
code or artwork is taken from it.

## Goals

- Tapping a bus lists its stops down a vertical line, with the bus and your
  stop marked, in both the single-stop and favourites views.
- The list, the "stops before yours" count and the bright map dots always agree.
- Closing returns you to where you were in the bus list.

## Non-goals

- Get-off alerts, a nearby list, directions, the Android widget.
- Any change to `/arrivals.json`, `/route.json`, the gliding-pin rules, the
  countdown or "LTA vs actual". No extra LTA calls.

## Anti-goals

- Showing our guess as if it were LTA's time.
- Covering the map or the bus.

## Approaches

- A. In place of the bus list. Recommended first: one thing to read at a time.
  Not picked. Trade-off: hides the other buses' times.
- **B. Between the map and the bus list.** Picked by the owner. Nothing is
  hidden. Trade-off: the list is pushed down, by about a screen for a bus 5
  stops away.
- C. Inside the card. Not picked: covers most of the map, and puts a scroll area
  inside a scrolling page.

## The main idea

One question, "is this stop passed, coming, yours or after yours?", gets one
answer from one function in `static/glide.js`. The count, the map dots and the
timeline all use it. `placeRoute` already runs as the pin glides and redraws
only when the count changes, so the timeline is updated in that same place.
There is no second timer and no second idea of where the bus is.

## Decided

**What shows first.** The last stop passed, the stops still to come, and your
stop. Two buttons hold the rest: "58 earlier stops" and "1 stop after yours".
Each opens and closes its part. A button with nothing behind it is not shown.

**While you watch.** The bus badge sits between the last stop passed and the
next one, and steps down when the pin passes a stop. That stop turns grey but
stays in place, so rows do not move under a finger. In the rare case that the
pin slides back, the timeline follows, like the count.

**A refresh does not rebuild it.** Opened parts stay open and keyboard focus
stays put. It is rebuilt only if the bus changes to another route line.

**Moving the page.**

- Tapping a bus, in the list or on the map, puts the map at the top of the
  screen, so the map and the timeline show together. Today the page moves only
  when the map is not fully visible.
- Closing (✕, Escape, or tapping empty map) puts the row you tapped back at the
  same height on the screen, even if a refresh has reordered the list. If that
  row has gone, or you tapped a pin, the map goes back to where it was.
- If the bus leaves by itself while you are reading the list below, the list
  stays still.

**Minutes per stop: left out.** LTA gives a time only for your stop, and the
card already shows it. Other minutes would be LTA's time spread evenly over the
distance, which ignores traffic lights and waiting at stops.

**Tapping a stop does nothing.** A stray tap while scrolling would take you away
from the bus you are following. The search box and the map's stop signs already
open any stop. It also avoids up to 105 extra Tab stops.

**Special cases**

| Case | What happens |
| --- | --- |
| Loop that passes your stop twice | "Your stop" goes on the pass this bus is heading for, matched by distance along the line. The other pass is an ordinary stop. |
| Stops slightly out of order in the data (42 of 802 route lines) | Listed by distance along the line, which is how the count works. |
| Bus does not fit its route | Card as today, "Route not available for this bus right now". No timeline. |
| No live position | Cannot be tapped, as today. |
| `/route.json` fails | Card says "Couldn't load the route". No timeline. The next refresh tries again. |

The last row also fixes an existing fault: after a failure, the card can keep the
previous bus's "stops before yours". The note is now cleared for each new bus.

**Screen readers and keyboard.**

- A section named "Stops for bus 65", holding a proper ordered list.
- Words, not only colour: "passed", "Your stop", and "bus 65 gets here next"
  on the next one.
- The timeline is not a live region. The card is one already, and it announces
  the new count when a stop is passed.
- The two buttons are real buttons that say whether they are open. Closing with
  the keyboard returns focus to the row you came from.

## Known limits

- A bus 15 stops away makes a list about 660 px tall, and the bus list starts
  below it. Folding the middle as well is possible later.
- The bus position is the pin's: a best guess for up to about 20 s.

## Left to the builder

Exact spacing, class names, and small wording changes.

## How to check

- `scripts/test_glide.js`, new asserts: each stop's answer before, at and after
  the pin and your stop; the count equals the number of "coming" stops; a loop
  marks the right pass; out-of-order stops are sorted; what is folded at the
  start, middle and end of a route.
- `scripts/test_map_views.py`, new assert: the timeline's place in the page is
  between the map and the list in both views, and absent on the start screen.
- All other `scripts/test_*` files pass unchanged.
- In the browser at 375 x 812 with made-up buses, both views: a bus passes a
  stop, and the count, dots and timeline change together; parts stay open across
  a refresh; closing returns to the row; a loop, a bus that does not fit, and a
  failed route.
- README: Map Page, A bus's route, and Testing.

## Git

Branch `feat/stop-timeline`, from `origin/main`, created when building starts.
`docs/recreation-spec.md` stays out of it. Commit and push only when asked.
