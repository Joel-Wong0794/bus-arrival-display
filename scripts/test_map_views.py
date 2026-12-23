"""Self-check for the three views of the single map page. No network: DataMall
is replaced with a canned answer.

Run: python scripts/test_map_views.py
"""

import asyncio
import os
import pathlib
import sys
import time

os.environ.setdefault("API_KEY", "test")
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / "api"))
import index  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

# ?stops= parsing: valid five-digit codes, no repeats, in order, capped.
assert index.valid_stop_codes("84009, 11119,84009,abc,1234,") == ["84009", "11119"]
assert index.valid_stop_codes(None) == []
codes = ",".join(str(10000 + i) for i in range(20))
assert len(index.valid_stop_codes(codes)) == index.MAX_FAVOURITES

calls = []


async def fake_arrival(api_key, code, now):
    calls.append(code)
    minutes = {"84009": 2, "11119": 9}.get(code)
    if minutes is None:
        return []
    bus = {
        "lat": None, "lon": None, "load": "Seats", "minutes": minutes,
        "arrival_ms": 0, "raw": "", "exact_minutes": minutes, "monitored": 0,
        "destination": "to Somewhere", "type": "SD", "type_label": "Single deck",
    }
    return [("10" if code == "84009" else "20", [bus])]


async def no_weather(now, place=None):
    return None


async def fair_weather(now, place=None):
    return {
        "text": "Fair", "icon": "clear-day", "area": None, "now": None, "low": 25,
        "high": 34, "region": "west", "period": "", "outlook": "",
    }


index.get_bus_arrival = fake_arrival
index.read_weather = no_weather
client = TestClient(index.app)

# Start screen: no stop asked for, so no DataMall call and no bus list poll.
calls.clear()
page = client.get("/").text
assert calls == [], calls
assert 'data-mode="start"' in page and 'id="start"' in page
assert "hx-get=\"/map-list" not in page
assert client.get("/map").status_code == 200

# Same-name stops are told apart by road, in search results and the header.
hits = [h for h in index.search_stops("blk 402") if h["name"] == "Blk 402"]
assert len(hits) >= 2 and all(h["road"] for h in hits), hits
assert len({h["road"] for h in hits}) == len(hits), hits
results = client.get("/stops?q=blk%20402").text
assert results.count('class="stop-result-road"') >= 2
assert index.search_stops("bt batok rd"), "a road name should find its stops"

# One stop: everything running there.
page = client.get("/map?stop=84009").text
assert 'data-mode="stop"' in page and 'id="star"' in page
assert 'class="eyebrow-road"> · ' + index.stop_road("84009") in page
assert 'class="plate">10<' in page and "Next buses" in page

# Colour tiers: amber only within the "leave now" window (MAP_WINDOW_MINUTES),
# grey beyond it. Both fake buses have no GPS fix, so both rows are marked
# untracked (outlined plate) and neither is announced as a button.
assert 'class="bus-row soon untracked"' in page
assert 'data-tier="soon"' in page and 'role="button"' not in page
later = client.get("/map?stop=11119").text
assert 'class="bus-row later untracked"' in later and 'data-tier="later"' in later
assert f"Within {index.MAP_WINDOW_MINUTES} min" in later and "Later</span>" in later

# Asset URLs stay relative, exactly as Flask wrote them: an absolute http://
# URL would be blocked as mixed content on the https site. Each carries a
# version from the file's own bytes: phones cache static files for an hour,
# so a deploy that changes one must change its URL, or a phone runs the new
# page against the old script.
import hashlib  # noqa: E402

STATIC = pathlib.Path(index.ROOT) / "static"


def versioned(path: str) -> str:
    return f"/static/{path}?v=" + hashlib.sha256((STATIC / path).read_bytes()).hexdigest()[:10]


for name in ("glide.js", "accuracy.js", "countdown.js", "favourites.js"):
    assert f'src="{versioned(name)}"' in page, name
assert f'href="{versioned("map.css")}"' in page
assert index.static_url("glide.js") == versioned("glide.js")
# A file that isn't there still gets its plain URL (a 404), not a crash.
assert index.static_url("weather/no-such-icon.svg") == "/static/weather/no-such-icon.svg"
# The 20 s poll asks for the same view the page shows.
assert 'hx-get="/map-list?stop=84009"' in page

# The weather icon is a static file too, in a subfolder.
index.read_weather = fair_weather
assert f'src="{versioned("weather/clear-day.svg")}"' in client.get("/map?stop=84009").text
index.read_weather = no_weather


def timed_map(path: str) -> tuple[float, str]:
    started = time.perf_counter()
    text = client.get(path).text
    return time.perf_counter() - started, text


async def slow_arrival(api_key, code, now):
    await asyncio.sleep(0.4)
    return await fake_arrival(api_key, code, now)


def weather_after(seconds: float):
    async def slow_weather(now, place=None):
        await asyncio.sleep(seconds)
        return await fair_weather(now, place)
    return slow_weather


# Arrivals and weather are asked together: two 0.4 s waits cost one, not two.
index.get_bus_arrival, index.read_weather = slow_arrival, weather_after(0.4)
elapsed, page = timed_map("/map?stop=84009")
assert elapsed < 0.7, elapsed
assert 'class="plate">10<' in page and 'class="wx"' in page


def timings(response) -> dict[str, float]:
    """Server-Timing "a;dur=1.5, b;dur=2.0" -> {"a": 1.5, "b": 2.0}, in order."""
    parts = (p.split(";dur=") for p in response.headers["server-timing"].split(", "))
    return {name: float(ms) for name, ms in parts}


# Server-Timing says where a page's time went: arrivals and weather run side
# by side, so each takes its 0.4 s but the total is one wait, not two.
shown = timings(client.get("/map?stop=84009"))
assert list(shown) == ["arrivals", "weather", "total"], shown
assert shown["arrivals"] >= 400 and shown["weather"] >= 400, shown
assert max(shown["arrivals"], shown["weather"]) <= shown["total"], shown
assert shown["total"] < shown["arrivals"] + shown["weather"], shown

# The 20 s poll has no weather to time.
shown = timings(client.get("/map-list?stop=84009"))
assert list(shown) == ["arrivals", "total"] and shown["total"] >= shown["arrivals"], shown

# The start screen asks LTA nothing, and still says so.
assert timings(client.get("/"))["arrivals"] < 50

# Durations only, whatever the query string holds.
import re  # noqa: E402

header = client.get("/map?stop=84009&stops=11119,abc<script>").headers["server-timing"]
assert re.fullmatch(r"[a-z]+;dur=\d+\.\d(, [a-z]+;dur=\d+\.\d)*", header), header
assert index.server_timing(arrivals=0.0123, total=0.02) == "arrivals;dur=12.3, total;dur=20.0"

# A slow NEA costs the page its weather chip, never its buses.
index.get_bus_arrival, index.read_weather = fake_arrival, weather_after(5)
elapsed, page = timed_map("/map?stop=84009")
assert elapsed < index.WEATHER_BUDGET_SECONDS + 0.5, elapsed
assert 'class="plate">10<' in page and 'class="wx"' not in page

# The weather is taken where the map looks: the stop, else the first favourite.
places = []


async def record_place(now, place=None):
    places.append(place)
    return None


index.read_weather = record_place
for path, expected in [
    ("/map?stop=84009", index.stop_position("84009")),
    ("/map?stops=11119,84009", index.stop_position("11119")),
    ("/map?stop=84009&stops=11119", index.stop_position("84009")),
    ("/", None),
]:
    assert expected is not None or path == "/", "the check needs baked positions"
    places.clear()
    client.get(path)
    assert places == [expected], (path, places, expected)
index.read_weather = no_weather

# Static files: same paths, subfolders included, nothing outside static/.
assert client.get("/static/glide.js").status_code == 200
assert client.get("/static/weather/clear-day.svg").status_code == 200
# Encoded on purpose: the test client would tidy a literal "/static/../" into
# "/api/..." before sending, so the static handler would never see it.
assert client.get("/static/%2e%2e/api/index.py").status_code == 404

# Autoescaping is still on: the search box echoes what was typed.
echoed = client.get("/stops?q=%3Cb%3Ezz").text
assert "&lt;b&gt;zz" in echoed and "<b>zz" not in echoed

# Favourites: both stops fetched, the 9-minute bus moves to "next up".
calls.clear()
page = client.get("/map?stops=84009,11119").text
assert sorted(calls) == ["11119", "84009"], calls
assert 'data-mode="favourites"' in page and "2 saved stops" in page
assert 'class="plate">10<' in page and 'class="plate">20<' not in page
assert "After that:" in page and "<strong>20</strong> in 9 min" in page
# Favourites list only buses within the window, so the legend has no grey key.
assert "Later</span>" not in page

# Nothing within the window: the list and the map pill both say what is next.
listing = client.get("/map-list?stops=11119").text
assert "Nothing due in the next" in listing
assert 'data-status="Nothing in 5 min · next 20 in 9 min"' in listing

# ?stop= wins over ?stops=, and junk falls back to the start screen.
assert 'data-mode="stop"' in client.get("/map?stop=84009&stops=11119").text
assert 'data-mode="start"' in client.get("/map?stop=nope&stops=x").text

# One row per service: its buses share a row, but a different destination or a
# different stop is a different row. LTA lists some services once per direction
# (123 at 14381), and both directions must keep their own pins.
def tracked(minutes, destination, lat=1.27):
    return {
        "lat": lat, "lon": None if lat is None else 103.82, "load": "Seats",
        "minutes": minutes, "arrival_ms": minutes * 60_000, "raw": "",
        "exact_minutes": minutes, "monitored": int(lat is not None),
        "destination": destination, "type": "SD", "type_label": "Single deck",
    }


async def two_way_arrival(api_key, code, now):
    return [
        ("123", [tracked(9, "to B"), tracked(20, "to B", lat=None), tracked(31, "to B")]),
        ("123", [tracked(2, "to A"), tracked(4, "to A"), tracked(17, "to A")]),
        ("7", [tracked(8, "to C")]),
    ]


def keys(html: str) -> list[str]:
    return re.findall(r'data-key="([^"]*)"', html)


index.get_bus_arrival = two_way_arrival
listing = client.get("/map-list?stop=14381").text
assert listing.count('<li class="svc') == 3, listing
# Rows run soonest-first by their next bus.
assert re.findall(r'class="bus-dest">([^<]*)<', listing) == ["to A", "to C", "to B"]
# Seven buses, seven different keys, and all six with a GPS fix are pinned.
assert len(keys(listing)) == 7 and len(set(keys(listing))) == 7, keys(listing)
assert listing.count("data-lat=") == 6 and listing.count('role="button"') == 6
# Each time is coloured for its own bus, not for the row's next one.
assert listing.count('class="bus-after soon"') == 1, listing
assert listing.count('class="bus-after later"') == 2, listing
assert listing.count('class="bus-after later untracked"') == 1, listing
assert 'data-status="2 services · 7 buses"' in listing

# Favourites: a row's later buses are shown whatever their time, but only those
# inside the window are on the map. "to B" and 7 wait under "After that".
listing = client.get("/map-list?stops=14381").text
assert listing.count('<li class="svc') == 1, listing
assert len(keys(listing)) == 2 and listing.count("data-lat=") == 2, keys(listing)
assert listing.count('class="bus-after later off-map"') == 1, listing
assert 'data-status="2 buses due in 5 min"' in listing
after = listing[listing.index("After that:"):]
assert re.findall(r"<strong>(\w+)</strong> in (\d+) min", after) == [("7", "8"), ("123", "9")], after

# The same service at two stops is two rows, each naming its stop.
listing = client.get("/map-list?stops=14381,14389").text
assert listing.count('<li class="svc') == 2 and len(set(keys(listing))) == 4, keys(listing)

# Every time in the list carries its target, pinned or not, on the map or not.
for query, times in (("stop=14381", 7), ("stops=14381", 3)):
    listing = client.get(f"/map-list?{query}").text
    assert listing.count("data-arrival=") == times, (query, listing)
    assert listing.count("data-tier=") == times, (query, listing)

# The reply says what the server's clock read as it was drawn, not when the
# request came in: LTA may have taken seconds to answer in between.
async def slow_two_way(api_key, code, now):
    await asyncio.sleep(0.3)
    return await two_way_arrival(api_key, code, now)


index.get_bus_arrival = slow_two_way
for path in ("/map-list?stop=14381", "/map?stop=14381"):
    asked = time.time() * 1000
    stamp = int(re.search(r'data-server-now="(\d+)"', client.get(path).text)[1])
    assert asked + 290 <= stamp <= time.time() * 1000 + 1, (path, stamp - asked)


# Rows run in exact order: 4m 10s before 4m 50s, though both are "4 min".
def due_in(seconds, destination):
    return {**tracked(seconds // 60, destination), "arrival_ms": seconds * 1000}


async def same_minute(api_key, code, now):
    if code == "14389":
        return [("9", [due_in(265, "to Z")])]
    return [("5", [due_in(290, "to X")]), ("6", [due_in(250, "to Y")])]


index.get_bus_arrival = same_minute
listing = client.get("/map-list?stop=14381").text
assert re.findall(r'class="bus-dest">([^<]*)<', listing) == ["to Y", "to X"]
listing = client.get("/map-list?stops=14381,14389").text
assert re.findall(r'class="bus-dest">([^<]*)<', listing) == ["to Y", "to Z", "to X"]


# The first draw turns to a red "Arr" at the same moment as the browser's own
# countdown (static/countdown.js), or a bus would flip on the first tick.
# "minutes" is unchanged: 60 s is still 1 there, for /debug and the favourites.
async def around_a_minute(api_key, code, now):
    def left(seconds):
        return {**due_in(seconds, "to X"), "minutes": int(seconds // 60), "exact_minutes": seconds / 60}

    return [("5", [left(60.999), left(60.999)]), ("6", [left(61), left(61)])]


index.get_bus_arrival = around_a_minute
for query in ("stop=14381", "stops=14381"):
    listing = client.get(f"/map-list?{query}").text
    arr, one = listing.split('<li class="svc')[1:]
    assert arr.count('data-tier="arriving"') == 2 and arr.count(">Arr<") == 2, arr
    assert arr.count('eta-say">Arriving<') == 2, arr
    assert one.count('data-tier="soon"') == 2 and one.count('eta-say">1 min<') == 2, one
    assert "Arr" not in one, one


# LTA failing. Every stop in view: a refresh is a 502, which htmx does not swap
# in, so the rows on screen stay. A first load has no rows to keep, so it says so.
async def half_down(api_key, code, now):
    if code != "84009":
        raise index.httpx2.ConnectError("down")
    return await fake_arrival(api_key, code, now)


index.get_bus_arrival = half_down
for query in ("stop=11119", "stops=11119,14381"):
    assert client.get(f"/map-list?{query}").status_code == 502, query
    first = client.get(f"/map?{query}")
    assert first.status_code == 200 and "Arrivals are unavailable right now" in first.text
    assert "Nothing running" not in first.text and "No buses" not in first.text
    assert "Live ·" not in first.text, "nothing on this page is live"

# Only some favourites: the rest show as normal, and a note names the others.
answer = client.get("/map-list?stops=84009,11119")
assert answer.status_code == 200 and 'class="plate">10<' in answer.text
assert f"No answer from LTA for {index.stop_name('11119')}" in answer.text, answer.text
# A stop that answers with no buses has not failed, and neither has a start screen.
index.get_bus_arrival = fake_arrival
quiet = client.get("/map-list?stop=14381")
assert quiet.status_code == 200 and "Nothing running at" in quiet.text
assert "No answer from LTA" not in quiet.text
assert client.get("/map-list").status_code == 200

# A tapped bus's stops go between the map and the list, outside the part each
# refresh replaces, so opened parts survive it. The start screen has no buses.
for path in ("/map?stop=84009", "/map?stops=84009,11119"):
    page = client.get(path).text
    assert page.index('id="map"') < page.index('id="timeline"') < page.index('id="bus-list"'), path
assert 'id="timeline"' not in client.get("/").text
assert 'id="timeline"' not in client.get("/map-list?stop=84009").text

# The old dashboard is gone; the debug view takes one stop.
assert client.get("/arrivals").status_code == 404
assert client.get("/debug?stop=84009").status_code == 200

print("map views: all checks passed")
