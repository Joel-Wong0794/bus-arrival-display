# Android home screen arrival widget (Claude widget)

## Intent
Glance at the next buses from one stop on the phone's home screen, without opening the web app.

## Goals
- Stop 28561 (Blk 402, Jurong West St 42), buses 334 and 49.
- Show arrival clock times (next three per bus), with a refresh button.
- Tapping a bus opens `/map?stop=28561`.

## Non-goals
- No map, no favourites sync, no nearest-stop lookup, no notifications.
- No settings screen (widgets have none).

## Constraints
- Automatic reloads are often 10 minutes late; Battery Saver holds them until a tap.
- No key in the widget. The LTA key stays on Vercel.
- Needs Android 12 or later and the latest Claude app. iPhone would need a separate widget on the same endpoint.

## Approaches
1. **New JSON endpoint in the app (chosen).** Reuses fetching, caching and the safety margin. Needs a deploy.
2. Read the `/map-list` HTML. No app change, but breaks when the markup changes, and it gives minutes rather than times.
3. Call LTA from the widget. Rejected: the key would be inside the widget.

## Design
**Endpoint:** `GET /arrivals.json?stop=28561&services=49,334`
- `services` is optional; without it, every service at the stop is returned.
- Reply: stop code and name, then each service with its destination and up to three `arrival_ms` values.
- `arrival_ms` has `BUFFER_SECONDS` subtracted, so the widget's times err early, like the web page.
- Invalid stop code: 400. Upstream failure: 502, so the widget keeps its last times.
- `Cache-Control: no-store`.

**Widget:** stop and bus list are constants at the top of the code. One row per bus with three clock times. A refresh button in the sizes that have room; the small size shows the next time for each bus. A bus drops off once its time has passed. If the data is old, the widget says how old.

**Order of work:** endpoint with tests, deploy, then build and publish the widget (private).

## Changing it later
Ask Claude, in a chat in the Claude app or here. It updates the same widget, so there is nothing to place again.
- Stop, buses, colours, layout: widget change only.
- Data the endpoint does not return (crowding, deck type, weather): endpoint change and deploy first.

## Left to the builder
Visual style and exact layout.
