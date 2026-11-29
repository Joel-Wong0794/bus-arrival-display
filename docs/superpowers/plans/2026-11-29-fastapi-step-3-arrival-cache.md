# FastAPI Step 3: Cache Each Stop's LTA Answer for 10 Seconds — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Requests for the same stop within 10 s share one LTA call, including requests that arrive at the same moment, and countdowns stay exactly as accurate as today.

**Architecture:**
- `get_bus_arrival` keeps its signature. Only its first three lines, the HTTP call, are swapped for `await arrival_services(...)`.
- `arrival_services(api_key, stop_code, now)` is new. It returns the stop's raw `Services` list from LTA, from the cache when it can.
- The cache, `_arrival_cache`, maps each stop code to `(fetched_at, task)`. The task is the asyncio task doing, or done doing, that stop's one LTA call:
  - a request that finds a fresh entry waits on the same task instead of starting its own
  - a failed task is never served from the cache
  - expired entries are dropped whenever a new one is added
- The countdown maths in `get_bus_arrival`'s loop doesn't move. It runs against the current `now` on every request, as it does today.

**Tech Stack:** Python 3.12 `asyncio` (`Task`, `shield`), FastAPI 0.165, `httpx2` 2.16.

**Spec:** `docs/superpowers/specs/2026-11-27-fastapi-backend-design.md` (Step 3, Goal 3, Anti-goal "More LTA calls than today")

## How it fits together

Take one request for `/map-list?stops=84009,11119` and follow it through the code. Everything above `get_bus_arrival` is unchanged by this step:

```
map_list → map_context → favourites_context
  → fetch_stops: gather(one(84009), one(11119))       ← Step 2: stops side by side
      → one → get_bus_arrival(key, code, now)          ← signature unchanged
          → arrival_services(key, code, now)           ← NEW: the cache
              fresh entry?  → await shield(its task)     (no LTA call)
              otherwise     → start a task for the HTTP call, store it, await it
          → loop over the raw Services, using now      ← unchanged: countdowns use this request's clock
      ← any failure is caught here as "Unavailable"    ← unchanged
  → collect_map_buses → template
```

Three properties follow from caching the **task**, not just the finished answer:

1. **Sequential requests share.** A request at 12:00:00 and another at 12:00:07 make one LTA call. The second finds a finished task and takes its result straight away.
2. **Simultaneous requests share.** Twelve page loads arriving in the same millisecond make one call per stop, because the first one stores its task *before* it waits. A cache of finished answers can't do this: all twelve would find it empty. This is the burst that brought LTA's 500s and the CDN block on 29 Nov.
3. **A failure is shared only by the requests already waiting on it.** They all show "Unavailable", which is what each would have got calling LTA themselves. The failed entry is then dropped, so the next request tries LTA again.

Countdowns stay correct, because what is cached is LTA's arrival *timestamps* (`EstimatedArrival`), not minutes. Each request still computes `minutes` and `exact_minutes` against its own `now`.

## Global Constraints

- Vercel serverless, `@vercel/python`, Python 3.12, region sin1. `vercel.json` is not touched.
- Every URL, HTML fragment and JSON shape stays the same, and so does everything users see. The only difference: an arrival can be up to 10 s older than LTA's latest.
- No caching beyond each stop's arrival answer. No `Server-Timing` header (that's Step 4). No README changes (Step 5).
- Surgical diff. `get_bus_arrival`'s signature and its parse loop are untouched. The test fakes in `test_map_views.py`, which replace `get_bus_arrival` wholesale, keep working as they are.
- Comments explain *why*, in `index.py`'s style. New concepts get a short plain-English comment where they first appear: TTL, caching the task rather than the answer, `asyncio.shield`, and why failures aren't kept.
- Tests use fakes only. Never load-test or burst real LTA or NEA (it got this machine's IP blocked on 29 Nov).
- Branch `fastapi/step-3-cache`, cut from `feature/fastapi-migration` at `fbbb800`. The PR goes **into `feature/fastapi-migration`, not `main`**.

## Decisions this plan makes (please check)

1. **Coalesce simultaneous requests. The spec said not to, until Step 4 showed the need. The need has been shown.** The spec's "no locks or coalescing" was written before Step 2's preview burst. That burst produced LTA 500s, and the load tests that followed got this machine's IP blocked by LTA's CDN. Without coalescing, the cache would skip LTA only for requests that arrive *after* the first one has finished. The burst case is the opposite: everything arrives before anything finishes. No lock is needed. A single-threaded event loop only switches between requests at an `await`, so "look in the dict, then store a task" is one uninterrupted step. Cost if wrong: about 10 more lines than a dict of answers.
2. **Every waiter goes through `asyncio.shield`.** Without it, if one of several waiting requests is cancelled, the shared LTA call is cancelled for all the others too (checked locally on 29 Nov). Nothing in the app cancels an arrivals call today: the 1.5 s `wait_for` covers only the weather. But a shared task must not depend on which request happened to start it.
3. **Failures are not cached.** A failed task is removed from the cache by the first request that sees its error. Requests already waiting share that one failure; the next request tries LTA again. The alternative was to serve the last good answer during an outage, the way `fetch_feed` does for weather. It was rejected for now: bus times that are minutes old, shown as live, mislead a rider more than "Unavailable" does. That option sits under *Later*.
4. **`ARRIVAL_TTL_SECONDS = 10` is a constant, not an env setting**, as the spec says. LTA's guide (v6.11) says Bus Arrival data updates every 20 s, so a 10 s cache adds at most 10 s of age to data that is already refreshed only every 20 s.
5. **The TTL uses the request's `now` (wall clock),** the same as `fetch_feed`. That keeps the tests deterministic: they pass the times in. An entry whose `fetched_at` is *ahead of* `now` counts as expired (`0 <= age < TTL`), so a clock that steps backwards can't pin an old answer in place.
6. **Expired entries are dropped whenever a new one is stored.** Without this the dict would grow by one entry for every distinct stop code ever asked for, and `valid_stop_code` accepts any five digits. Dropping them on write keeps the cache to the stops asked for in the last 10 s. Entries whose task is still running are never dropped.
7. **The cache key is the stop code alone.** The key in `api_key` is always this deployment's `API_KEY`, and the phone's location never reaches this code path (Anti-goal: location in cache keys).
8. **One code commit**, because the cache and its tests are a single concern.

## Known differences (go in the PR description)

- An arrival can now be up to 10 s older than LTA's latest. Countdowns are unaffected (see *How it fits together*). Only a change in LTA's estimate reaches you up to 10 s later.
- One viewer alone gains nothing between polls: the 20 s poll comes after the 10 s TTL. The savings come when a stop is viewed by more than one person, or a page and its poll overlap, and above all in bursts.
- Each Vercel instance has its own cache. Two instances that are both warm can each call LTA for the same stop.
- `/debug?stop=` shares the cache, so its raw values can also be up to 10 s old. The page shows `updated_at` and `now`. It doesn't show when LTA was asked.

## Review Focus

The ways this cache is most likely to hurt a rider that the tests below don't already cover elsewhere, most likely first. Each has a test in Task 1.

- **A cached answer must not freeze a countdown.** The same cached answer, read 5 s later, must give a smaller `exact_minutes`, and `minutes` must step down at the minute boundary.
- **One failure must not stick.** An HTTP 500 for a stop is followed, at the very same `now`, by a fresh LTA call that can succeed.
- **One cancelled waiter must not cancel the call the others are waiting on.**
- **Many simultaneous requests for one stop make one LTA call. Different stops still each make their own.**
- **The cache must stay small:** entries older than the TTL are gone after the next store, and an in-flight entry survives that clean-up.

---

### Task 1: The per-stop arrival cache

**Files:**
- Modify: `api/index.py`
  - New constant `ARRIVAL_TTL_SECONDS`, new `_arrival_cache`, new `request_services` and `arrival_services`, placed directly above `get_bus_arrival`.
  - `get_bus_arrival`: its first three statements, the `http_client.get` … `.get("Services", [])` block, are replaced by one `await arrival_services(...)`.
  - Its docstring gains one line: the answer may come from the cache.
- Modify: `scripts/test_upstream.py`. New checks, plus `index._arrival_cache.clear()` wherever an existing check needs a real LTA call (the arrivals, concurrency and redirect blocks). Without that, those checks would pass from the cache without making the call they're meant to test.

**Interfaces (Produces):**
- `ARRIVAL_TTL_SECONDS = 10`
- `_arrival_cache: dict[str, tuple[datetime, asyncio.Task]]`: stop code → (when the call started, the task making it).
- `async def request_services(api_key: str, stop_code: str) -> list[dict]`: the HTTP call that today's first three lines make, moved here unchanged. It returns `response.json().get("Services", [])` and raises the same errors as today.
- `async def arrival_services(api_key: str, stop_code: str, now: datetime) -> list[dict]`. It works like this:
  1. **Fresh entry** (`0 <= (now - fetched_at).total_seconds() < ARRIVAL_TTL_SECONDS`): reuse its task.
  2. **Otherwise:** drop every entry that has expired and whose task is done. Then create `asyncio.create_task(request_services(api_key, stop_code))` and store `(now, task)` under `stop_code`.
  3. `return await asyncio.shield(task)`. If that raises anything except `CancelledError`, remove the entry, but only if it still holds *this* task, and re-raise.
  4. The returned list is shared between requests. `get_bus_arrival` only reads it. Mutating it would be a bug.
- Unchanged:
  - `get_bus_arrival(api_key, stop_code, now) -> list[tuple[str, list[dict]]]`
  - `fetch_stops`
  - every route

- [ ] **Step 1: Write the failing tests in `scripts/test_upstream.py`.** Put them in a new `async def cache_checks()`, run with `asyncio.run` after `checks()`. Each check starts with `index._arrival_cache.clear()` and `seen.clear()`, and counts calls with `calls_to("/BusArrival")`. Each bullet below is one check, named for what it catches:
  - **Reused within the TTL, asked again after it:** `get_bus_arrival` at `NOW`, `NOW+7s` and `NOW+9.9s` makes 1 call. At `NOW+10s` it makes a 2nd.
  - **Countdowns stay live:** two reads of the same cached answer, at `NOW` and `NOW+5s`, give `exact_minutes` differing by 5/60 (within 1e-9). With `ARRIVALS` 5 min out and `BUFFER_SECONDS` 30, `minutes` is 4 at `NOW` and 3 at `NOW+31s`, and both reads are still served from one call.
  - **Simultaneous requests share one call:** with `delay["seconds"] = 0.2`, `gather` of 10 `get_bus_arrival(OK_CODE)` at `NOW` makes 1 call and all 10 return the parsed service "10". A `gather` over `OK_CODE` and 3 other codes makes 4 calls, one per stop.
  - **Failures aren't kept:** `BROKEN_CODE` (HTTP 500) at `NOW` raises `httpx2.HTTPStatusError`. A second call at the same `NOW` reaches LTA again (2 calls). `NOT_JSON_CODE` behaves the same way with `ValueError`.
  - **One failure goes to the requests already waiting on it, as errors:** `gather(fetch_stops(NOW, [(BROKEN_CODE, "A")]) × 3)` makes 1 call, and all three rows say "Unavailable".
  - **A cancelled waiter doesn't cancel the shared call:** with `delay["seconds"] = 0.2`, start two `create_task(get_bus_arrival(OK_CODE))`, sleep 0.05, cancel the first. The second still returns service "10", after 1 call.
  - **The cache stays small:** fill entries for `OK_CODE` at `NOW`. A request for a second code at `NOW+11s` leaves `OK_CODE` gone from `_arrival_cache`. An entry still in flight survives the same clean-up: start a slow task for a third code, then store a fourth code more than 10 s later, before it finishes, and the third code's entry is still there.
  - **A clock that goes back counts as expired:** an entry at `NOW`, then a request at `NOW-5s`, makes a 2nd call.
  - **The key is the stop alone:** the `params` of each LTA request in `seen` contain only `BusStopCode`.
- [ ] **Step 2: Run it and watch it fail.** Run `python scripts/test_upstream.py`. Expected: `AttributeError: module 'index' has no attribute '_arrival_cache'`.
- [ ] **Step 3: Implement the Interfaces block in `api/index.py`.** It needs a why-comment on each of:
  - the TTL and LTA's 20 s update, at the constant
  - caching the task rather than the answer, at `_arrival_cache`
  - `shield`, and dropping failures, inside `arrival_services`
  - dropping expired entries on write
- [ ] **Step 4: Run all tests.** Run each `scripts/test_*.py` with `-W error::DeprecationWarning`, then `node scripts/test_glide.js`, `test_accuracy.js` and `test_favourites.js`. Expected: each prints "all checks passed", with no "Task exception was never retrieved" warning in the output.
- [ ] **Step 5: Show that the important checks can fail.** On a scratch copy of `index.py`, never the real file, apply each of these mutations, run `test_upstream.py`, and expect a failure:
  - store only finished answers (no task)
  - drop the `shield`
  - stop removing the failed entry
  - skip the expired-entry clean-up
- [ ] **Step 6: Commit.** Run `git add api/index.py scripts/test_upstream.py`, then `git commit -m "Share each stop's LTA answer for 10 s, simultaneous requests included"`.

### Task 2: Measure with fakes, then open the PR

**Files:** none committed. The numbers go into the PR description.

- [ ] **Step 1: Count LTA calls under load, before and after, with fakes.** Write a scratch script, never committed, that:
  - imports `index`
  - sets `index.http_client = index.new_client(transport=httpx2.MockTransport(handler))`, where the handler sleeps 150 ms, counts calls and answers with one service
  - runs uvicorn on 127.0.0.1 with `lifespan="off"`, so the fake client stays in place
  - sends 600 requests from 50 concurrent clients, mixing `/map-list?stops=84009,11119`, `/map?stop=84009` and `/stops.json`

  Run it on `fbbb800` (checked out into a scratch folder) and on the branch. Record LTA calls, req/s, p50 and p95. Expected: on `fbbb800`, about one LTA call per stop per page request (≈ 600). On the branch, a small fraction of that: about 2 stops × (load time ÷ 10 s), plus one per simultaneous burst. Throughput must not drop, and there must be no 5xx.
- [ ] **Step 2: Check the preview, lightly.** Push, and wait for the preview URL. In the signed-in browser pane, load `/map?stop=84009`, then `/map-list?stop=84009` twice within 10 s. Expected: 200, live buses, and the weather chip on `/map`. **No bursts against the preview**: it calls real LTA.
- [ ] **Step 3: Open the PR** into `feature/fastapi-migration`. The description holds the call counts, the Decisions (Decision 1 flagged as a departure from the spec), the Known differences and the rulings.
- [ ] **Step 4: Final whole-branch review**, as executing-plans describes, with this plan's Review Focus passed to the reviewer word for word.
