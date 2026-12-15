"""Self-check for GET /stops.tsv (the stop list the Android widget's settings screen searches).

Run: python scripts/test_stops_tsv.py

Uses the real data/bus_stops.json and data/bus_routes.json, no network: the
module needs API_KEY and BUS_STOP_CODES only to import, so dummies are set first.
"""

import os
import pathlib
import sys

os.environ.setdefault("API_KEY", "test")
os.environ.setdefault("BUS_STOP_CODES", "00001")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "api"))
import index  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

response = TestClient(index.app).get("/stops.tsv")
assert response.status_code == 200, response.status_code
assert response.headers["content-type"].startswith("text/tab-separated-values"), response.headers
# Cached for a day, like /stops.json: the phone only asks about once a week.
assert response.headers["Cache-Control"] == "public, max-age=86400", response.headers

lines = response.text.split("\n")
assert lines[-1] == "", "ends with a newline"
rows = [line.split("\t") for line in lines[:-1]]

# One row per stop in the lookup, four columns each: code, name, road, services.
assert len(rows) == len(index.BUS_STOPS) and len(rows) > 5000, len(rows)
for row in rows:
    assert len(row) == 4, row
    code, name, road, services = row
    assert len(code) == 5 and code.isdigit(), code
    assert name, code

# The fields agree with the picker, which reads the same lookup.
by_code = {r[0]: r for r in rows}
assert by_code["84009"][1] == index.stop_name("84009"), by_code["84009"]
assert by_code["84009"][2] == (index.stop_road("84009") or ""), by_code["84009"]

# Services are listed in bus-number order and are the ones that really call there.
for code, _, _, services in rows:
    numbers = services.split(",") if services else []
    assert numbers == sorted(numbers, key=index._service_order), (code, numbers)
called_at = {c for patterns in index.BUS_ROUTES.values() if isinstance(patterns, list) for p in patterns for c, _ in p["stops"]}
with_services = {r[0] for r in rows if r[3]}
assert with_services == called_at & set(index.BUS_STOPS), len(with_services ^ called_at)

print(f"stops.tsv: all checks passed ({len(rows)} stops, {len(with_services)} with services)")
