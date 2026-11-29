# FastAPI Step 5: README, then the Final PR into `main` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The README describes the app as it now is (FastAPI, run locally with `uvicorn`). Then `feature/fastapi-migration` goes into `main`, which replaces Flask on the live site, and production is checked against the last preview.

**Architecture:**
- **No code changes.** Task 1 edits `README.md` only.
- **Task 2 is the release.** It opens one PR from `feature/fastapi-migration` into `main`, checks that production matches the preview once you have merged it, and keeps the way back ready.

**Tech Stack:** FastAPI 0.165, uvicorn 0.54 (local only), Vercel legacy `builds`.

**Spec:** `docs/superpowers/specs/2026-11-27-fastapi-backend-design.md`. This plan covers Step 5: "Update the README (how to run locally with `uvicorn`). → verify: the production deploy matches the last preview."

## How it fits together

```
fastapi/step-5-readme ──PR 5a──► feature/fastapi-migration ──PR 5b──► main ──► Vercel production
      (README only)                  (Steps 1–4, merged)         (you merge)    (Flask replaced)
```

- **PR 5a keeps the README change reviewable on its own.** It is the last change into the feature branch.
- **PR 5b is the whole migration as one diff against `main`.** You have already reviewed every piece in PRs #25–#31 (plus 5a), so its description is a summary and a release checklist, not new code. `main` has no commits that the feature branch lacks (checked: `git log feature..origin/main` is empty), so it merges cleanly.

## Global Constraints

- README edits are **surgical**. Only the places that describe Flask, the local run command, the request flow, caching, static files and testing change. The sections on features, ETA maths, the map, weather and env vars stay as written.
- No `.env` and no secrets in any commit. The env var names in the README are unchanged.
- The release PR goes into `main`, and **you merge it**. Never merge or push to `main` myself.
- Checking production means a handful of sequential requests (page, one refresh, one static file, `/debug`). **Never a burst against real LTA or NEA.**

## Decisions this plan makes (please check)

1. **Two PRs: 5a (README into the feature branch) and 5b (the feature branch into `main`).** The alternative, putting the README straight into the release PR, would mix a new change into a diff that should only contain reviewed work.
2. **Merge 5b with "Create a merge commit", not squash.** This keeps each step's commits and PR links in `main`'s history, so `git log` and blame still point at the step that made each change. It also leaves a single merge commit to revert if needed. Squashing would fold 30+ commits into one, losing that trail.
3. **Run locally with `uvicorn index:app --app-dir api --reload`** on http://localhost:8000, installed from `requirements-dev.txt`. That's the command `requirements-dev.txt` already documents. `--app-dir api` puts `api/` on the import path, as Vercel does.
4. **Check before merging, not after: production's poll interval.** Vercel's `REFRESH_SECONDS` is set in the dashboard, not in the repo. I'll read it from production's HTML (`hx-trigger="every Ns"`). If it's under 20, the PR flags it, because the Step 3 cache and LTA's 20 s update both assume polls of 20 s or more.
5. **Rollback:** Vercel → Deployments → the last Flask production deployment → *Instant Rollback*. That takes seconds and needs no git change. If the code itself has to go back, revert 5b's merge commit on `main`. The PR description spells out both.

## Review Focus

The things most likely to hurt someone if they go wrong in this step, most likely first:

- **Following the README must actually start the app.** A wrong command or port would leave whoever sets this up next stuck (Task 1, Step 3 runs it).
- **Production must serve FastAPI, not a mix.** After the merge, check that `/map` has `Server-Timing`, `/static/glide.js` comes from the CDN with `max-age=3600`, and buses and weather show (Task 2, Step 3).
- **The poll interval in production** must be 20 s or more (Decision 4, Task 2, Step 1).
- **The way back must be known before going forward.** The rollback steps are in the PR, and the Flask deployment is identified by its URL (Task 2, Step 1).
- **Nothing in the README may still say Flask or `flask run`** (Task 1, Step 2).

---

### Task 1 (PR 5a): Bring the README up to date

**Files:**
- Modify: `README.md`

What changes:
- **Architecture at a Glance:**
  - the diagram line "Flask routes" becomes "FastAPI routes (async)"
  - "Flask keeps API keys server-side" becomes "The server keeps API keys server-side"
  - add a line to the diagram: `static/` is served by Vercel's CDN
- **How the App Works:**
  - "stateless Flask application" becomes "stateless FastAPI (ASGI) application"
  - `vercel.json` sends every request to `api/index.py` **except `/static/...`**, which Vercel's CDN serves with a 1 h cache
- **Reference data, caching, and failures** gains four bullets, one line each:
  - upstream calls run side by side on one shared `httpx2` client, at most 20 connections at a time
  - each stop's LTA answer is shared for 10 s, including between requests that arrive together
  - weather gets 1.5 s before the page goes out without it
  - static files are cached for 1 h
- **Setup:**
  - Install becomes `pip install -r requirements-dev.txt`
  - Run becomes `uvicorn index:app --app-dir api --reload`
  - Visit becomes http://localhost:8000
- **Map page** dependency line: "beyond Flask, requests, python-dotenv and htmx" becomes "beyond FastAPI, httpx2, python-dotenv and htmx".
- **Debug View** gains one short paragraph on `Server-Timing`:
  - what `arrivals`, `weather` and `total` mean
  - where to see them (DevTools → Network → the request → *Timing*)
- **Deploy to Vercel:** `vercel.json` also publishes `static/` through `@vercel/static`.
- **Testing:**
  - "No formal test suite" becomes "Self-checks, no test framework"
  - add `python scripts/test_upstream.py` (the real request code against canned replies: the cache, failures, connection cap)
  - add `python scripts/test_vercel_config.py` (routing: static to the CDN, the rest to Python)
  - fix the order of the existing items 19 and 20

- [ ] **Step 1: Make the edits above.** Nothing else in the README changes.
- [ ] **Step 2: Check no Flask remains.** Run `grep -n -i "flask\|localhost:5000\|requests," README.md`. Expected: no lines, except history the README tells on purpose, if any. Ledger each line left in place, with the reason.
- [ ] **Step 3: Follow the new Setup yourself.** With `API_KEY=test`, so no real LTA call succeeds, run `uvicorn index:app --app-dir api --port 8000` in the background. Expected:
  - `GET /` gives 200 with `data-mode="start"`. The start screen calls nothing upstream.
  - `GET /static/glide.js` gives 200.
  - The server stops cleanly.

  Then run every `scripts/test_*.py` and the three JS tests. Expected: all pass.
- [ ] **Step 4: Commit, push `fastapi/step-5-readme`, and open PR 5a** into `feature/fastapi-migration`. The message is "Update the README for FastAPI: run with uvicorn, caching, CDN, Server-Timing". The PR body lists each section changed.

### Task 2 (PR 5b): Release into `main`

**Files:** none. This is the PR, and checks around it.

- [ ] **Step 1: Before opening, read production.** In the signed-in browser pane, make one request to production `/map?stop=84009`. Record:
  - the poll interval in its HTML (Decision 4)
  - the current production deployment's URL from GitHub's deployments API, for the rollback note
  - that `/static/glide.js` today has `max-age=0` and no `Server-Timing`, as the "before"
- [ ] **Step 2: Open PR 5b** from `feature/fastapi-migration` into `main`, once you have merged 5a. Its description holds:
  - a one-paragraph summary
  - a table of PRs #25–#31 and 5a, one line each
  - the Step 4 measurements table
  - what users will and won't notice (from the spec's results)
  - the poll-interval check
  - "merge with *Create a merge commit*" (Decision 2)
  - the rollback steps (Decision 5)

  **Stop here. You review and merge.**
- [ ] **Step 3: After your merge, check production against the last preview.** Once Vercel's production deploy shows success, make a few sequential requests. Expected:
  - `/map?stop=84009` gives 200, with live buses and the weather chip. Its `Server-Timing` has `arrivals`, `weather` and `total`, and `x-vercel-id` shows `sin1`.
  - `/map-list?stop=84009` gives 200 with `Server-Timing`.
  - `/static/glide.js` gives 200 with `public, max-age=3600` and one hop.
  - `/debug?stop=84009` gives 200.

  The same results as the 4b preview mean production matches.
- [ ] **Step 4: Close out.**
  - Delete the merged local step branches.
  - Update the migration notes.
  - Report what changed for users, and how to roll back if anything looks wrong.
