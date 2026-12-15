"""Self-check for GET /arrivals.json (read by the home screen widget).

Run: python scripts/test_arrivals_json.py

No network: the upstream lookup is swapped for a fixed reply.
"""

import os
import pathlib
import sys

os.environ.setdefault("API_KEY", "test")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "api"))
import httpx2  # noqa: E402
import index  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


def bus(arrival_ms):
    return {"arrival_ms": arrival_ms, "destination": "Loop"}


async def fake_arrivals(api_key, stop_code, now):
    if stop_code == "99999":
        raise httpx2.ConnectError("down")
    return [("49", [bus(1_000_000), bus(2_000_000)]), ("334", [bus(1_500_000)])]


index.get_bus_arrival = fake_arrivals
client = TestClient(index.app)
margin = index.BUFFER_SECONDS * 1000

response = client.get("/arrivals.json?stop=28561")
assert response.status_code == 200, response.status_code
assert response.headers["Cache-Control"] == "no-store", response.headers
body = response.json()
assert body["stop"] == "28561" and body["name"] == index.stop_name("28561"), body
assert [s["no"] for s in body["services"]] == ["49", "334"], body
# The safety margin is already taken off, so the widget's clock times err early.
first = body["services"][0]
assert first == {"no": "49", "destination": "Loop", "arrivals": [1_000_000 - margin, 2_000_000 - margin]}, first

# ?services= keeps only those, in the order asked, and skips ones not running.
picked = client.get("/arrivals.json?stop=28561&services=334,%2049,777").json()
assert [s["no"] for s in picked["services"]] == ["334", "49"], picked

assert client.get("/arrivals.json").status_code == 400
assert client.get("/arrivals.json?stop=abc").status_code == 400
# An upstream failure is an error status, so the widget keeps its last times
# instead of showing "no buses".
assert client.get("/arrivals.json?stop=99999").status_code == 502

print("arrivals.json: all checks passed")
