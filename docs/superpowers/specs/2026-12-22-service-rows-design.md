# One row per bus service, with a shorter map

Short design, 22 Dec 2026. Status: approved 22 Dec 2026.

## Why

A rider asks "when is my 143?". The list answers a different question: "which
bus is next, of all buses?". Each bus is its own row, so stop 14141 showed 41
rows for 14 services, and at 375 x 812 the first row sat at the bottom of the
screen, under the map. The idea of one row per service comes from JioTransit.
No code or artwork is taken from it.

## Goals

- One row per service: the next bus large, the following two small.
- At least four full rows visible at 375 x 812 on `/map?stop=14141` without
  scrolling (the app's own viewport, without browser bars).
- Every bus that has a pin today keeps it, and can be reached by tap.

## Non-goals

- Seconds in the countdown, a stop timeline, a nearby list, alerts, directions.
- Any change to `/arrivals.json` or to the glide and scoring rules.

## Anti-goals

- Merging two directions of one service into one row.
- Hiding the live map. It is the best part of the app.

## Approaches

- **A. Short map above stacked rows; the map grows on tap.** Picked. Keeps
  distance and crowding in the row. Trade-off: fewer rows on screen than B or C.
- B. List first, map behind a button. Rejected: hides the live map.
- C. Departure board with tight columns. Rejected: distance and crowding move
  behind a tap, and favourites need taller rows for the stop name.

## Decided

**Grouping is a display step.** The server keeps its flat list of buses. A new
`group_services()` in `api/index.py` gathers them into rows by stop, service
and destination, ordered by each row's next bus. One bus is still one record.

**The pin key gains the destination.** Today it is `stop|service|rank`. LTA
sends some services once per direction (123 at 14381 goes to both Bt Merah Int
and Beach Stn Ter), so two buses share a key and one overwrites the other in
the page's marker list. The key becomes `stop|service|destination|rank`, with
rank counted inside that group. This also fixes that existing bug. The page
already matches pins to buses by position within a group, so pins still follow
vehicles and the "LTA vs actual" score keeps working.

**Each bus in a row carries its own data.** The large bus and the small times
are separate elements inside the row, each with the `data-*` attributes the map
reads today. They are siblings, not buttons inside a button, so a keyboard and
a screen reader can reach each one.

**Rows**

- Large part: plate, destination, the small grey line, and the countdown.
  Tapping it selects the next bus.
- Small times: tap area at least 44 px wide. Tapping one selects that bus.
  The whole row and the tapped time are highlighted.
- Whole minutes, same rounding and buffer. Each time has its own colour: red
  for "Arr", amber within 5 min, grey later.
- No live position: dashed plate for the next bus (as today), dashed underline
  for a small time. Neither can be tapped.

**Favourites view**

- A row appears when its next bus is due within `MAP_WINDOW_MINUTES`, and
  names its stop, as today.
- Its later times show even when they are outside the window, but only as text:
  no pin and no tap until they enter the window. The map stays limited to
  buses worth leaving for.
- "After that" lists only services that do not already have a row.

**Map**

- Height about 26% of the screen (at least 200 px), down from 55%.
- Selecting a bus grows it to today's height to show the route and card.
  Closing the card shrinks it again. No animation.
- If the map is not fully visible when a bus is tapped, the page scrolls to it.
- The first view frames your stop and the red and amber buses. With none of
  those, it frames the soonest bus with a live position. Framing all 41 would
  squeeze the island into a short strip. The other pins are still there when
  you zoom out.
- The colour key moves below the list.
- In the stop view, the line over the map reads "14 services · 41 buses".

## Known limit

About 28 service and stop pairs are loops that pass the same stop twice (98 at
21069). In the live sample, LTA sent these as one entry with both passes
reading "Loop", so they share a row. The list cannot tell the passes apart
today either. Splitting them needs a label that says which pass is which, so
it is left for later.

## Left to the builder

Exact spacing, class names, and the wording of screen reader labels.

## How to check

- `scripts/test_map_views.py`, new asserts: three buses make one row; two
  destinations make two rows; the same service at two stops makes two rows;
  all keys on a page are unique; every tracked bus in the view keeps its
  position data; a favourite's later bus outside the window has no pin data;
  "After that" does not repeat a service that has a row.
- `scripts/test_arrivals_json.py`, `test_glide.js`, `test_accuracy.js`,
  `test_favourites.js` and `test_route_path.py` still pass unchanged.
- In the browser at 375 x 812, both views: count visible rows, tap a large and
  a small time, watch the selection survive a 20-second refresh, close the
  card, and confirm pin count equals tracked buses at 14381 after several
  refreshes.
- README: update Reading the Page, Map Page, A bus's route, Favourites and
  Testing.

## Git

New branch from `origin/main` (the `/stops.tsv` commit is already merged
there). `docs/recreation-spec.md` stays out of it.
