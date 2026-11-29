"""Self-check for vercel.json: static files go to Vercel's CDN, everything else
to the Python function. No network: it reads the file and matches routes the
way Vercel does (first match wins, each source anchored to the whole path).

Why the config looks the way it does (JSON can't carry comments):
- In the legacy `builds` mode only build outputs are deployed, so static/**
  needs its own @vercel/static build to exist as plain files at all.
- The /static route comes before the catch-all and sets a 1 hour cache: phones
  keep the files that long, and a deploy shows up within the hour.
- The Python build still bundles static/**: FastAPI's StaticFiles checks the
  folder exists at startup, and it keeps `uvicorn` serving them locally.

Run: python scripts/test_vercel_config.py
"""

import json
import pathlib
import re

config = json.loads(
    (pathlib.Path(__file__).resolve().parent.parent / "vercel.json").read_text()
)


def first_route(path: str) -> dict:
    """The route Vercel would use for this path: the first whose source matches."""
    for route in config["routes"]:
        if re.fullmatch(route["src"], path):
            return route
    raise AssertionError(f"no route for {path}")


# The Python build is as it was.
python_build = next(b for b in config["builds"] if b["use"] == "@vercel/python")
assert python_build["src"] == "api/index.py", python_build
assert {"templates/**", "static/**", "data/**"} <= set(
    python_build["config"]["includeFiles"]
), python_build

# static/ is published as plain files.
assert any(
    b["src"] == "static/**" and b["use"] == "@vercel/static" for b in config["builds"]
), config["builds"]

# /static/... (subfolders included) goes to those files, cached for an hour.
for path in ("/static/glide.js", "/static/map.css", "/static/weather/clear-day.svg"):
    route = first_route(path)
    assert route["dest"] == "/static/$1", (path, route)
    assert route["headers"]["Cache-Control"] == "public, max-age=3600", (path, route)

# Every other route still reaches Python.
for path in ("/", "/map", "/map-list", "/stops", "/stops.json", "/route.json",
             "/nearest-stop", "/debug"):
    assert first_route(path)["dest"] == "api/index.py", path

assert config["regions"] == ["sin1"], config["regions"]

print("vercel config: all checks passed")
