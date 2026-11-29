# FastAPI Step 4: Static Files from the CDN, Server-Timing, Re-measure — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** JS, CSS and icons are served by Vercel's CDN instead of the Python function. `/map` and `/map-list` tell the browser where their time went. The spec's Step 0 numbers are measured again and written into the spec.

**Architecture:**
- **CDN (Task 1):** `vercel.json` gains a second build that publishes `static/**` as plain files, and a route that sends `/static/...` to those files with `Cache-Control: public, max-age=3600`. The route sits before the catch-all, which still sends everything else to `api/index.py`.
- **Server-Timing (Task 2):** `/map` and `/map-list` time their upstream parts and add a `Server-Timing` header. The header holds durations only.
- **Measurement (Task 3):** done on the preview with a few sequential requests, compared with production at the same time. No code.

**Tech Stack:** Vercel legacy `builds`/`routes` (`@vercel/python`, `@vercel/static`), FastAPI 0.165 / Starlette 1.10, Python 3.12.

**Spec:** `docs/superpowers/specs/2026-11-27-fastapi-backend-design.md`. This plan covers Step 4, Goal 5 and the "Main success measure".

## How it fits together

How a phone loads `/map?stop=84009`, before and after:

```
Before:  GET /map ──────────► Python function ── LTA + NEA ──► HTML
         GET /static/glide.js ► Python function ── reads file ─► JS    (no-cache: asked again every load)

After:   GET /map ──────────► Python function ── LTA + NEA ──► HTML + Server-Timing
         GET /static/glide.js ► Vercel CDN (edge, Singapore) ────────► JS    (max-age=3600: phone keeps it 1 h)
```

- **The page itself still comes from Python.** Only the four assets on every page load (three JS, one CSS) and the weather icons move. These are the requests that today wake the function for nothing.
- **Fewer function invocations:** a page load goes from 5 function invocations to 1.
- **Faster repeat visits:** for an hour, a repeat visit doesn't fetch the assets at all.
- **Server-Timing:** in DevTools → Network → the request → *Timing*, the browser shows the header's numbers as bars:
  - `arrivals`: the LTA calls, including the Step 3 cache
  - `weather`: NEA, capped at 1.5 s
  - `total`: the whole request, rendering included

  Next time a load feels slow, you can see which part was slow without guessing.

## Global Constraints

- Every URL, HTML fragment and JSON shape stays the same, and so does everything users see (spec Goal 1, Non-goal "any UI change").
- Static `Cache-Control` is **1 hour** (`public, max-age=3600`), as the spec says. A deploy shows up within the hour, and no cache-busting is needed.
- **Keep the existing `builds` block.** Add only what's needed for the static files (spec "My calls").
- **`Server-Timing` holds durations only.** No stop codes, no locations, no descriptions with data.
- Region stays `sin1`.
- No `Server-Timing` on other routes. No README changes (that's Step 5). No lazy data loading (that's in the spec's *Later*).
- Tests use fakes only. **Measuring real LTA or NEA means a few sequential requests, never a burst** (this machine's IP was blocked on 29 Nov).
- PRs go **into `feature/fastapi-migration`, not `main`**. You merge them.

## Decisions this plan makes (please check)

1. **Two PRs, not one.**
   - 4a: the CDN change (`vercel.json`, plus a config check).
   - 4b: `Server-Timing` and the re-measurement.

   These are separate concerns. 4a is pure deploy config and can only be proven on a preview. 4b is code. Measuring in 4b means its preview has both changes, so the numbers cover all of Step 4. Cost if wrong: one extra PR to merge.
2. **`@vercel/static` build plus an explicit `/static/(.*)` route**, instead of the more general `{"handle": "filesystem"}`.
   - In legacy `builds` mode, only build outputs are deployed. So a second build entry is needed for `static/**` to exist as plain files at all. The spec said "add only the static route", but a route alone can't work.
   - The explicit route touches nothing but `/static/...` and carries the cache header in the same place.
   - **Fallback if the preview shows the route doesn't serve the files:** switch to `{"handle": "filesystem"}` before the catch-all, plus a `headers` route with `"continue": true`. This gets ledgered as a ruling.
3. **`static/**` stays in the Python build's `includeFiles`.** `StaticFiles(directory=...)` checks the folder exists when the app starts. Without it, the function would crash at import. The mount also keeps `uvicorn` working locally with no Vercel in front. On Vercel it simply never gets a `/static` request.
4. **Server-Timing names: `arrivals`, `weather`, `total`.**
   - `arrivals` is the `map_context` call, which includes `ensure_positions` on `/map` and the small amount of Python that turns LTA's answer into rows.
   - `weather` is `weather_in_time`. It runs at the same time as `arrivals`, so the two overlap rather than add up.
   - `total` is measured after the template has rendered.
   - Milliseconds with one decimal, the standard `dur` unit.
   - `/map-list` has no `weather` entry.
5. **The header is set on the response after it's built.** Starlette renders the template when the `TemplateResponse` is created, so `total` can include rendering.
6. **Measurement:**
   - Done in the signed-in browser pane, using the browser's own timing API (`PerformanceResourceTiming`). `curl` can't get past the preview's Vercel sign-in.
   - Production (Flask, `https://bus-arrival-display.vercel.app`) and the preview are measured back to back, so both get the same network.
   - Each is 5 sequential warm runs, 1 s apart, with a single cold-ish first hit on a fresh deploy.
   - About 50 requests in all, spread over a few minutes. That is ordinary use, not a load test.

## Known differences (for the PR descriptions)

- **Up to an hour of mixed versions.** For up to an hour after a deploy, a phone that already has the old JS/CSS can use it with the new HTML. That's acceptable while the HTML and JS change together rarely. If a change ever depends on both, rename the file or add `?v=` in that PR.
- **Missing static files get Vercel's 404** instead of FastAPI's. Both are plain 404s.
- **`/static/...` requests no longer appear in the function's logs.**

## Review Focus

The things most likely to hurt a rider that the tests don't already cover, most likely first. Each one is checked in the task that owns it.

- **The weather icons in `static/weather/` must load from the CDN too.** It's a subfolder, and a pattern that only matches one level would miss it, leaving the chip with a broken image (Task 1, Step 4).
- **No route other than `/static/...` may change where it goes.** `/`, `/map`, `/map-list`, `/stops`, `/stops.json`, `/route.json`, `/nearest-stop` (POST) and `/debug` must still reach Python (Task 1, Step 4).
- **No new 404s on the page.** A preview load of `/map?stop=84009` must show no 404 in its requests (Task 1, Step 4).
- **Server-Timing must not slow the page or break when there are no stops.** The start screen `/` still gets the header, with `arrivals` near 0 (Task 2).
- **The header must hold numbers only**, whatever the query string (Task 2).

---

### Task 1 (PR 4a): Serve `static/` from Vercel's CDN

**Files:**
- Modify: `vercel.json`
- Create: `scripts/test_vercel_config.py`

**Interfaces:**
- Produces, in `vercel.json`:
  - A `builds` entry `{"src": "static/**", "use": "@vercel/static"}`, after the existing Python build, which stays unchanged.
  - A `routes` entry before the catch-all: `{"src": "/static/(.*)", "headers": {"Cache-Control": "public, max-age=3600"}, "dest": "/static/$1"}`.
  - The catch-all `{"src": "/(.*)", "dest": "api/index.py"}` stays last and unchanged.
- Consumes: nothing.

- [ ] **Step 1: Write the failing check `scripts/test_vercel_config.py`.** It loads `vercel.json` with `json` and asserts:
  - The Python build is unchanged: `src == "api/index.py"`, and `includeFiles` still holds `templates/**`, `static/**` and `data/**`.
  - Some build has `src == "static/**"` and `use == "@vercel/static"`.
  - The first route whose `src` regex matches `/static/weather/clear-day.svg` has `dest` `/static/$1` and `headers["Cache-Control"] == "public, max-age=3600"`. Matched with `re.fullmatch`, the way Vercel anchors route sources.
  - For each of `/`, `/map`, `/map-list`, `/stops`, `/stops.json`, `/route.json`, `/nearest-stop` and `/debug`, the first matching route's `dest` is `api/index.py`.
  - `regions == ["sin1"]`.

  It prints `vercel config: all checks passed`.
- [ ] **Step 2: Run it.** `.venv/Scripts/python.exe scripts/test_vercel_config.py`. Expected: an `AssertionError` on the missing `@vercel/static` build.
- [ ] **Step 3: Edit `vercel.json`** as in Interfaces. JSON can't hold comments, so the *why* goes into the PR and the check's docstring.
- [ ] **Step 4: Run all tests, push, and check the preview.**
  - **Tests:** every `scripts/test_*.py` and the three JS tests. Expected: all pass.
  - **Push** `fastapi/step-4a-static-cdn`, then in the signed-in browser pane, on the preview, load `/map?stop=84009`. Expected:
    - `performance.getEntriesByType('resource')` shows no 404, and the page has live buses and the weather chip.
    - `fetch('/static/glide.js')` has `cache-control: public, max-age=3600`.
    - `/static/weather/<the icon on the page>.svg` is 200.
    - `x-vercel-id` on a static file shows no function hop: one region segment, not `sin1::sin1::…`. Compare it with the `/map` response's `x-vercel-id`.
  - **Routes:** `/stops.json`, `/stops?q=bedok` and `/route.json?service=10&pattern=0` still answer from Python with their usual status.
  - **`/stops.json` CDN cache:** the spec's Step 0 asks for this check. Fetch it twice and record `x-vercel-cache`. If the second is still `MISS`, the spec's guess (it needs `s-maxage`) stands. Note that under *Later* in the spec, in Task 3. No code change in Step 4: the phone caches the file for a day either way.
  - **If the static files 404:** apply the fallback from Decision 2, add a ruling to the ledger, and re-check.
- [ ] **Step 5: Commit and open PR 4a** into `feature/fastapi-migration`.
  - The commit holds `vercel.json` and `scripts/test_vercel_config.py`, with the message "Serve static files from Vercel's CDN with a 1 h cache".
  - The PR body holds Decisions 1–3, the Known differences, and the preview evidence (headers before and after).

### Task 2 (PR 4b): Server-Timing on `/map` and `/map-list`

**Files:**
- Modify: `api/index.py`. Add `import time`, add two helpers above the routes, and add timing to `bus_map` and `map_list`.
- Modify: `scripts/test_map_views.py`.

**Interfaces (Produces):**
- `async def timed(awaitable) -> tuple[object, float]`: awaits `awaitable` and returns `(result, seconds)`, measured with `time.perf_counter()`.
- `def server_timing(**seconds: float) -> str`: `server_timing(arrivals=0.0123, total=0.02)` returns `"arrivals;dur=12.3, total;dur=20.0"`. The order is the order of the arguments, and each value is in ms with one decimal.
- `bus_map`:
  - starts the clock at its first line
  - wraps `map_context(...)` and `weather_in_time(...)` each in `timed` inside the existing `gather`
  - `ensure_positions` is counted in `arrivals` by timing from just before it to the end of the `map_context` part (`arrivals` = positions + `map_context`)
  - builds the `TemplateResponse` as today, then sets `response.headers["Server-Timing"] = server_timing(arrivals=..., weather=..., total=...)` and returns it
- `map_list`: the same shape, with `arrivals` and `total` only.
- Unchanged: every route's other headers (`Cache-Control: no-store` stays), the template context, and the HTML.

- [ ] **Step 1: Write the failing checks in `scripts/test_map_views.py`.** Place them after the "Arrivals and weather are asked together" block, which already sets `slow_arrival` and `weather_after(0.4)`. Add a small helper `timings(response) -> dict[str, float]` that parses the header into `{name: ms}`. Then check:
  - **`/map?stop=84009`** with `slow_arrival` (0.4 s) and `weather_after(0.4)`:
    - the names are exactly `["arrivals", "weather", "total"]`, in that order
    - `arrivals >= 400` and `weather >= 400`
    - `total >= max(arrivals, weather)`
    - `total < arrivals + weather`, which shows the two overlap and don't add up
  - **`/map-list?stop=84009`:** the names are exactly `["arrivals", "total"]`, and `total >= arrivals`.
  - **The start screen `/`:** the header is present, and `arrivals < 50` (no stops, no LTA).
  - **Numbers only:** for `/map?stop=84009&stops=11119,abc<script>`, the header value matches `^[a-z]+;dur=\d+\.\d(, [a-z]+;dur=\d+\.\d)*$`.
  - **Unit check:** `index.server_timing(arrivals=0.0123, total=0.02) == "arrivals;dur=12.3, total;dur=20.0"`.
- [ ] **Step 2: Run them.** `.venv/Scripts/python.exe scripts/test_map_views.py`. Expected: a failure on the missing header (`KeyError: 'server-timing'`) or on the missing `index.server_timing`.
- [ ] **Step 3: Implement the Interfaces block in `api/index.py`.** Put a short why-comment at `server_timing`: what the header is, where DevTools shows it, that it holds durations only, and that `arrivals` and `weather` overlap. Put another at the place the header is set: why the response is built first.
- [ ] **Step 4: Run all tests.** Every `scripts/test_*.py` with `-W error::DeprecationWarning`, then the three JS tests. Expected: each prints "all checks passed".
- [ ] **Step 5: Show the checks can fail.** On a scratch copy of `index.py`, never the real file, apply each mutation and expect `test_map_views.py` to fail:
  - run arrivals and weather one after the other instead of in `gather`, which breaks the overlap check
  - set the header before rendering, using `headers=` in the constructor, with `total` taken before the `TemplateResponse`. This one only fails if rendering is measurable, so if it passes, ledger it as expected and don't count it as a gap.
  - drop `weather` from the header
- [ ] **Step 6: Commit** `api/index.py` and `scripts/test_map_views.py`, with the message "Add Server-Timing to /map and /map-list: arrivals, weather, total".

### Task 3 (PR 4b): Re-measure, write it into the spec, open the PR

**Files:**
- Modify: `docs/superpowers/specs/2026-11-27-fastapi-backend-design.md`. Add an **"After Step 4"** block directly below the "After moving the function to `sin1`" paragraph. Nothing else in the spec changes.

- [ ] **Step 1: Push `fastapi/step-4b-server-timing`.** Wait for the preview, then record a single first hit on `/map?stop=84009` as "first after deploy" (the closest we can get to a cold start on demand).
- [ ] **Step 2: Measure in the signed-in browser pane.** For production and then the preview, 5 sequential warm runs each, 1 s apart, of:
  - `/map?stop=84009`
  - `/map?stops=84009,84019,84011,84031,84021,84339` (six favourites, all Bedok)
  - `/map-list?stop=84009`
  - `/map-list` with the same six stops
  - `/static/glide.js`

  For each request, record TTFB (`responseStart - requestStart` from `PerformanceResourceTiming`) and, on the preview, the `serverTiming` entries. Report the min–max per row. Expected:
  - the preview is not slower than production on any row
  - `glide.js` on the preview answers from the CDN
  - **No more than these requests. No parallel requests.**
- [ ] **Step 3: Write the block into the spec.**
  - A table with the same rows as Step 0, with Production (Flask) and Preview (FastAPI, Steps 1–4) side by side, and the date.
  - One line on what `Server-Timing` showed: how much of a page load is LTA, weather and Python.
  - One line answering the spec's question of whether the data-file load dominates the cold start. If it does, that becomes the *Later* follow-up, not this PR.
  - **Function invocations per route** need the Vercel dashboard. Ask you to read them, or leave "to be read from the dashboard".
- [ ] **Step 4: Commit the spec change** with the message "Record the Step 4 measurements in the spec". Push, and **open PR 4b** into `feature/fastapi-migration`. The body holds Decisions 4–6, the measurement table, and the mutation results.
- [ ] **Step 5: Final whole-branch review** of 4a and 4b together, as `executing-plans` describes, with this plan's Review Focus passed to the reviewer word for word.
