"""The live pipeline against the virtual train: start anywhere, both directions, noisy
GNSS, gaps, resends, restarts, and the WebSocket server with the fake simulator.

    .venv/bin/python -m pytest tests -q
"""

import csv
import importlib
import json
import statistics
import zlib
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from live.timetable import Timetable, clock_epoch  # noqa: E402
from live.track import Track  # noqa: E402
from live.trip import AdviceHold, LiveTrip  # noqa: E402
from live.virtual import Noise, VirtualTrain  # noqa: E402

DATA = HERE.parent.parent / "web" / "public" / "data"
TRACK = Track.load(DATA / "route.json")
TT = Timetable.load(DATA / "timetable_default.json")
IDS = [s.id for s in TRACK.stations]


def run_trip(tmp, vt: VirtualTrain, trip_id="t", packets=None, **kw) -> LiveTrip:
    trip = LiveTrip(trip_id, tmp / trip_id, TRACK, TT, **kw)
    for p in (packets if packets is not None else vt.packets()):
        trip.handle(p)
    trip.handle({"type": "finish"})
    return trip


def errors(trip: LiveTrip, vt: VirtualTrain):
    truth = {round(t): (c, v) for t, c, v in vt.truth}
    pos, spd = [], []
    for r in csv.DictReader(open(trip.dir / "rows_1s.csv")):
        k = round(float(r["t_utc"]) - vt.start_epoch)
        if k in truth and r["chainage_m"]:
            pos.append(abs(float(r["chainage_m"]) - truth[k][0]))
            spd.append(abs(float(r["speed_kmh"]) - truth[k][1] * 3.6))
    p95 = lambda x: sorted(x)[int(0.95 * len(x))]  # noqa: E731
    return p95(pos), p95(spd), max(pos)


def bins_of(trip: LiveTrip) -> list[dict]:
    return list(csv.DictReader(open(trip.dir / "bins_50m.csv")))


def check_bins(trip: LiveTrip, vt: VirtualTrain):
    """Every 50 m bin between the start and the end once, in travel order."""
    rows = bins_of(trip)
    ks = [int(r["bin"]) for r in rows]
    step = 1 if vt.direction == "up" else -1
    assert all(b - a == step for a, b in zip(ks, ks[1:])), "bins skip or repeat"
    assert abs(ks[0] - TRACK.bin_of(vt.c0)) <= 1  # a station on a bin edge
    assert abs(ks[-1] - TRACK.bin_of(vt.stop_ch[-1])) <= 1
    # time adds up: bins cover the whole trip after the first fix
    total = sum(float(r["dt_s"]) for r in rows)
    span = float(rows[-1]["t_out_s"]) - float(rows[0]["t_in_s"])
    assert abs(total - span) < 1.0


# ── start anywhere ──────────────────────────────────────────────────────────
STARTS = [(d, s) for d in ("up", "down") for s in (IDS[:-1] if d == "up" else IDS[1:])]


@pytest.mark.parametrize("direction,start", STARTS)
def test_start_at_every_station(tmp_path, direction, start):
    order = IDS if direction == "up" else IDS[::-1]
    i = order.index(start)
    end = order[min(i + 2, len(order) - 1)]
    vt = VirtualTrain(TRACK, direction, start, end_station=end, seed=zlib.crc32(f"{direction}{start}".encode()) % 1000)
    trip = run_trip(tmp_path, vt)
    st = trip.state
    assert st["where"]["start_station"] == start
    assert st["where"]["direction"] == direction
    assert st["where"]["direction_source"] == "movement"
    stops = [s["station"] for s in st["stops"]]
    assert stops == [start] + vt.stop_ids, stops
    for s in st["stops"][1:-1]:
        assert 25 <= s["dwell_s"] <= 40, s
    p95_pos, p95_spd, max_pos = errors(trip, vt)
    assert p95_pos < 8.0 and max_pos < 25.0, (p95_pos, max_pos)
    assert p95_spd < 2.0, p95_spd
    check_bins(trip, vt)
    # a stop is recorded in the bin of its station
    stopped = {r["stop_station"] for r in bins_of(trip) if r["stopped"] == "1"}
    assert set(vt.stop_ids[:-1]) <= stopped


def test_start_between_stations(tmp_path):
    """Recording starts while the train runs between two stations."""
    vt = VirtualTrain(TRACK, "up", "BYQ", end_station="BZS", seed=5)
    packets = list(vt.packets())
    # the phone joins 90 s after the departure from BYQ
    t_join = vt.start_epoch + vt.wait_before_s + 90
    late = [p for p in packets if p["t_utc_ms"] / 1000 >= t_join]
    for k, p in enumerate(late, 1):
        p["seq"] = k
    trip = run_trip(tmp_path, vt, packets=late)
    st = trip.state
    assert st["where"]["direction"] == "up"
    assert st["where"]["start_station"] == "BYQ"  # the station behind the train
    assert [s["station"] for s in st["stops"]] == ["PLQ", "BZS"]
    p95_pos, p95_spd, _ = errors(trip, vt)
    assert p95_pos < 8.0 and p95_spd < 2.0


# ── bad GNSS ────────────────────────────────────────────────────────────────
def test_noisy_gnss_dropouts_outliers_and_a_tunnel(tmp_path):
    noise = Noise(gnss_sigma_m=6.0, dropout=0.2, outlier=0.05, gap_s=(200.0, 60.0))
    vt = VirtualTrain(TRACK, "down", "ISK", end_station="ARH", noise=noise, seed=7)
    trip = run_trip(tmp_path, vt)
    st = trip.state
    assert st["where"]["direction"] == "down"
    assert [s["station"] for s in st["stops"]] == ["ISK"] + vt.stop_ids
    p95_pos, p95_spd, max_pos = errors(trip, vt)
    assert p95_pos < 15.0 and max_pos < 80.0, (p95_pos, max_pos)
    assert p95_spd < 4.0
    assert trip.locator.fixes_rejected > 0
    check_bins(trip, vt)
    # never moves backwards
    ch = [float(r["chainage_m"]) for r in csv.DictReader(open(trip.dir / "rows_1s.csv")) if r["chainage_m"]]
    assert all(b <= a + 0.5 for a, b in zip(ch, ch[1:]))


def test_far_from_the_line_waits(tmp_path):
    """Fixes 300 m off the track never give a position."""
    vt = VirtualTrain(TRACK, "up", "SLR", end_station="SHB", seed=2)
    trip = LiveTrip("off", tmp_path / "off", TRACK, TT)
    for k, p in enumerate(vt.packets()):
        if "gnss" in p:
            p["gnss"]["lat"] += 300 / 111_320
        trip.handle(p)
        if k > 600:
            break
    assert trip.state["where"] is None
    assert trip.state["health"]["gps"] == "finding"


# ── connection and restarts ─────────────────────────────────────────────────
def test_resend_after_a_drop_gives_the_same_trip(tmp_path):
    vt = VirtualTrain(TRACK, "up", "TSH", end_station="SHB", seed=11)
    packets = list(vt.packets())
    clean = run_trip(tmp_path, vt, "clean", packets=packets)

    trip = LiveTrip("drop", tmp_path / "drop", TRACK, TT)
    acks = []
    for p in packets[:1500]:
        acks.append(trip.handle(p)[0]["seq"])
    # the link drops for packets 1500-2399; the phone reconnects and resends after the ack
    hello = trip.handle({"type": "hello", "trip": "drop", "last_ack": acks[-1]})
    assert hello[0]["seq"] == 1500
    for p in packets[1500:1600]:  # some arrive twice
        trip.handle(p)
    for p in packets[1500:]:
        trip.handle(p)
    trip.handle({"type": "finish"})
    assert trip.acked == len(packets)
    assert trip.dup_packets == 100
    key = lambda r: (r["bin"], r["dt_s"], r["v_mean_kmh"], r["stopped"])  # noqa: E731
    assert [key(r) for r in bins_of(trip)] == [key(r) for r in bins_of(clean)]


def test_restart_rebuilds_from_the_raw_log(tmp_path):
    vt = VirtualTrain(TRACK, "down", "SHB", end_station="TSH", seed=13)
    packets = list(vt.packets())
    clean = run_trip(tmp_path, vt, "clean", packets=packets)

    first = LiveTrip("r", tmp_path / "r", TRACK, TT)
    for p in packets[:2000]:
        first.handle(p)
    first.close()  # the laptop restarts here
    second = LiveTrip("r", tmp_path / "r", TRACK, TT)
    assert second.acked == 2000
    assert second.handle(packets[1999])[0]["seq"] == 2000  # a resend is a duplicate
    for p in packets[2000:]:
        second.handle(p)
    second.handle({"type": "finish"})
    a = [(r["bin"], r["dt_s"], r["v_mean_kmh"]) for r in bins_of(second)]
    b = [(r["bin"], r["dt_s"], r["v_mean_kmh"]) for r in bins_of(clean)]
    assert a == b


def test_a_finished_trip_takes_no_more_data(tmp_path):
    vt = VirtualTrain(TRACK, "up", "SHB", end_station="FRZ", seed=5)
    packets = list(vt.packets())
    trip = run_trip(tmp_path, vt, "f", packets=packets[:-300])
    rows = (trip.dir / "rows_1s.csv").read_text()
    result = (trip.dir / "result_50m.csv").read_text()
    for p in packets[-300:]:  # still in the phone's queue when the driver finished
        assert trip.handle(p) == [{"type": "ack", "trip": "f", "seq": p["seq"]}]
    assert trip.acked == packets[-1]["seq"] and trip.after_finish == 300
    trip.close()
    assert (trip.dir / "rows_1s.csv").read_text() == rows
    assert (trip.dir / "result_50m.csv").read_text() == result
    # a log written before packets after finish were refused still opens
    with open(trip.dir / "raw.jsonl", "a") as f:
        for p in packets[-300:]:
            f.write(json.dumps({"rx": 0, "msg": p}) + "\n")
    # a phone that comes back is told the trip is closed, also after a laptop restart
    again = LiveTrip("f", tmp_path / "f", TRACK, TT)
    out = again.handle({"type": "hello", "trip": "f", "last_seq": packets[-1]["seq"]})
    assert out[0]["type"] == "ack" and any(m["type"] == "finished" for m in out)


def test_the_trip_ends_by_itself_at_the_last_station(tmp_path):
    vt = VirtualTrain(TRACK, "up", "QRQ", seed=3, end_dwell_s=90)  # to XJK, the end of the line
    trip = LiveTrip("end", tmp_path / "end", TRACK, TT)
    out = [m for p in vt.packets() for m in trip.handle(p)]
    fin = [m for m in out if m["type"] == "finished"]
    assert len(fin) == 1 and fin[0]["by"] == "arrival"
    assert trip.finished and trip.summary()["end_station"] == "XJK"
    arrived = trip.stops[-1].arrived_t
    assert trip.t - arrived < 65  # about AUTO_FINISH_S after arriving
    assert (trip.dir / "result_50m.csv").is_file() and (trip.dir / "live_feed.csv").is_file()
    # a stop on the way (dwell 30 s, or longer) does not end it
    vt2 = VirtualTrain(TRACK, "up", "QDR", end_station="BYQ", seed=4, dwell_s=120, end_dwell_s=20)
    t2 = run_trip(tmp_path, vt2, "mid", packets=None)
    assert t2.finished_by == "driver"


# ── timetable and display ───────────────────────────────────────────────────
def test_run_from_the_platform_is_the_next_departure():
    now = clock_epoch("08:40", 1_797_400_000)
    run, dep = TT.pick_run("BYQ", "up", now)
    assert run.id == "up_0746" and dep - now == 3 * 60  # BYQ 08:43
    run, _ = TT.pick_run("BYQ", "down", now, ahead_s=24 * 3600)
    assert run.direction == "down"
    assert TT.pick_run("XJK", "up", now) is None  # nothing leaves the terminus up
    # late at night tomorrow's first train is not this train
    assert TT.pick_run("BYQ", "up", clock_epoch("23:30", 1_797_400_000)) is None


def test_trip_follows_its_run_and_times_the_stops(tmp_path):
    run = TT.by_id["up_0746"]
    vt = VirtualTrain.for_run(TRACK, TT, run, "NYZ", wait_before_s=60, dwell_s=20)
    vt.end_station = None
    trip = run_trip(tmp_path, vt)
    st = trip.state
    assert st["run"] == "up_0746"
    assert st["stops"][0]["scheduled_dep"] == run.times["NYZ"]
    assert all(s["scheduled_dep"] == run.times[s["station"]] for s in st["stops"])


def test_display_holds_the_number_for_5_s():
    h = AdviceHold()
    assert h.update(0, 50, "power", 60)[0] == 50
    assert h.update(1, 54, "power", 60)[0] == 50  # changed, but held
    assert h.update(5, 54, "power", 60)[0] == 54
    assert h.update(6, 56, "power", 60)[0] == 54  # under 3 km/h
    assert h.update(7, 54, "coast", 60)[1] == "coast"  # mode change at once
    assert h.update(8, 40, "coast", 40)[0] == 40  # lower limit ahead at once


# ── the server ──────────────────────────────────────────────────────────────
@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("NETRAINSIM_BIN", str(HERE / "fake_netrainsim.py"))
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "inference.db"))
    monkeypatch.setenv("SESSIONS_DIR", str(tmp_path / "sessions"))
    monkeypatch.setenv("LIVE_DIR", str(tmp_path / "live"))
    for k in ("FAKE_NTS_CRASH_NAME", "FAKE_NTS_CRASH_AFTER"):
        monkeypatch.delenv(k, raising=False)
    import main
    importlib.reload(main)
    from fastapi.testclient import TestClient
    with TestClient(main.app) as c:
        yield c


def test_phone_websocket_trip_with_advice_and_files(client):
    vt = VirtualTrain(TRACK, "up", "QDR", end_station="BYQ", seed=21, trip="ws1")
    packets = list(vt.packets())
    states = []
    with client.websocket_connect("/ws/phone") as ws:
        ws.send_json({"type": "hello", "trip": "ws1"})
        assert ws.receive_json() == {"type": "ack", "trip": "ws1", "seq": 0}
        for p in packets[:1200]:
            ws.send_json(p)
            while True:
                m = ws.receive_json()
                if m["type"] == "state":
                    states.append(m)
                if m["type"] == "ack":
                    assert m["seq"] == p["seq"]
                    break
            # states for this packet come after its ack
        # (the connection drops here)
    with client.websocket_connect("/ws/phone") as ws:
        ws.send_json({"type": "hello", "trip": "ws1"})
        assert ws.receive_json()["seq"] == 1200
        for p in packets[1200:]:
            ws.send_json(p)
            while True:
                m = ws.receive_json()
                if m["type"] == "state":
                    states.append(m)
                if m["type"] == "ack":
                    break
        ws.send_json({"type": "finish"})
        ws.receive_json()
        fin = ws.receive_json()
        assert fin["type"] == "finished"

    # no run leaves QDR within the hour here, so the direction comes from the movement
    # (after 50 m); from then on there is advice
    sure = next(i for i, s in enumerate(states) if s["where"] and s["where"]["direction_source"] == "movement")
    moving = [s for s in states[sure + 1:] if s["speed_kmh"] and s["speed_kmh"] > 20]
    assert moving and all(s["advice"] and s["advice"]["target_kmh"] > 0 for s in moving)
    assert states[-1]["health"]["model"] == "ok"
    assert states[-1]["energy"]["real_kwh"] > 0
    assert [s["station"] for s in states[-1]["stops"]] == ["QDR", "QBR", "BYQ"]
    r = client.get("/live/trip/ws1/file/result_50m.csv")
    assert r.status_code == 200
    rows = list(csv.DictReader(r.text.splitlines()))
    assert rows and rows[0]["direction"] == "up"
    assert sum(r["energy_kwh"] != "" for r in rows) > 0.9 * len(rows)  # from the model's start on
    assert client.get("/live/trip/ws1").json()["finished"]
    # the web Live page's CSV, with both simulators filled in once the model runs
    feed = list(csv.DictReader(client.get("/live/trip/ws1/file/live_feed.csv").text.splitlines()))
    assert list(feed[0]) == ["time_s", "lon", "lat", "gps_offset_m", "distance_m", "speed_kmh", "limit_kmh",
                             "rl_output", "rl_command", "rl_pos_m", "rl_speed_kmh", "rl_energy_kwh",
                             "driver_ratio", "driver_command", "driver_pos_m", "driver_speed_kmh",
                             "driver_energy_kwh"]
    ran = [r for r in feed if r["rl_output"]]
    assert len(ran) > len(feed) * 0.8 and ran[-1]["driver_energy_kwh"] and ran[-1]["rl_command"]
    rep = client.get("/live/trip/ws1/report").json()
    assert rep["summary"]["finished"] and [s["name"] for s in rep["stops"]][0]
    assert len(rep["series"]["km"]) <= 501 and len(rep["path"]) > 10
    assert "live_feed.csv" in rep["files"]
    assert any(t["trip"] == "ws1" for t in client.get("/live/trips").json())


def test_phone_must_say_hello_first(client):
    with client.websocket_connect("/ws/phone") as ws:
        ws.send_json({"type": "sensors", "seq": 1})
        assert ws.receive_json()["type"] == "error"
        ws.send_json({"type": "hello", "trip": "bad id with spaces"})
        assert ws.receive_json()["type"] == "error"


def test_virtual_source_runs_to_the_end(client):
    r = client.post("/live/virtual", json={"start_station": "K53", "direction": "up", "speed": 200,
                                           "trip_id": "v1"})
    assert r.status_code == 200, r.text
    assert r.json()["stops"] == ["QRQ", "XJK"]
    import time
    for _ in range(200):
        info = client.get("/live/trip/v1").json()
        if info["finished"]:
            break
        time.sleep(0.1)
    assert info["finished"], info["summary"]
    assert [s["station"] for s in info["state"]["stops"]] == ["K53", "QRQ", "XJK"]
    json.loads(client.get("/live/trip/v1/file/summary.json").text)


def test_finishing_a_virtual_train_stops_it(client):
    r = client.post("/live/virtual", json={"start_station": "TJN", "direction": "up", "speed": 1,
                                           "trip_id": "v2"})
    assert r.status_code == 200, r.text
    r = client.post("/live/trip/v2/finish")
    assert r.status_code == 200, r.text
    info = client.get("/live/trip/v2").json()
    assert info["finished"]
    assert "v2" not in client.app.state.feeders
    assert client.post("/live/trip/no-such-trip/finish").status_code == 404


def test_the_system_brings_the_train_to_each_stop(tmp_path):
    """The model knows no stations: near each stop a braking curve to the platform is
    shown instead (as in the web simulator), down to a crawl, and let go after departure."""
    vt = VirtualTrain(TRACK, "up", "SHB", end_station="NRH", seed=2)
    trip = run_trip(tmp_path, vt)
    rows = [r for r in csv.DictReader(open(trip.dir / "rows_1s.csv")) if r["chainage_m"]]
    for sid in ("FRZ", "NRH"):
        c = TRACK.station_by_id[sid].chainage_m
        near = [r for r in rows if 0 < c - float(r["chainage_m"]) < 400 and float(r["speed_kmh"]) > 1]
        app = [r for r in near if r["shown_mode"] == "approach"]
        assert app, sid
        start = max(c - float(r["chainage_m"]) for r in app)
        assert 150 < start < 400, (sid, start)  # begins where braking at 0.5 m/s² must begin
        last = min(app, key=lambda r: c - float(r["chainage_m"]))
        assert c - float(last["chainage_m"]) < 10 and float(last["shown_kmh"]) <= 5, (sid, last)
        shown = [float(r["shown_kmh"]) for r in app]
        assert all(b <= a for a, b in zip(shown, shown[1:])), sid  # only falls
    fr = TRACK.station_by_id["FRZ"].chainage_m
    after = [r for r in rows if 5 < float(r["chainage_m"]) - fr < 300]
    assert after and not any(r["shown_mode"] == "approach" for r in after)
    data = list(csv.DictReader(open(trip.dir / "dataset_50m.csv")))
    assert any(r["stop_approach"] == "1" for r in data) and any(r["stop_approach"] == "0" for r in data)


def test_advice_after_a_gap_in_the_link_counts_as_not_shown(tmp_path, monkeypatch):
    """The phone keeps the samples while the link is down and resends them after: those
    seconds' advice was never on the screen, so shown_kmh stays empty and late_s says why."""
    import live.trip as trip_mod
    vt = VirtualTrain(TRACK, "up", "SHB", end_station="NRH", seed=2)
    fr = TRACK.station_by_id["FRZ"].chainage_m
    clock = {"now": 0.0}
    monkeypatch.setattr(trip_mod.time, "time", lambda: clock["now"])
    trip = LiveTrip("gap", tmp_path / "gap", TRACK, TT)
    held = []
    for p in vt.packets():
        c = vt.truth[-1][1] if vt.truth else 0.0
        t = p["t_utc_ms"] / 1000
        if fr - 700 < c < fr + 20:  # no link on the approach to Feruza
            held.append(p)
            continue
        for q in held:  # back: what was kept goes first
            clock["now"] = t + 0.05
            trip.handle(q)
        held = []
        clock["now"] = t + 0.05
        trip.handle(p)
    trip.handle({"type": "finish"})
    rows = [r for r in csv.DictReader(open(trip.dir / "rows_1s.csv")) if r["chainage_m"]]
    gap = [r for r in rows if fr - 600 < float(r["chainage_m"]) < fr - 5]
    assert gap and all(r["shown_kmh"] == "" and float(r["late_s"]) > 3 for r in gap)
    assert any(r["advice_mode"] or r["late_s"] for r in gap)  # the server still worked them out
    nrh = TRACK.station_by_id["NRH"].chainage_m
    live = [r for r in rows if nrh - 300 < float(r["chainage_m"]) < nrh - 5]
    assert any(r["shown_mode"] == "approach" for r in live)
    assert all(float(r["late_s"]) < 1 for r in live)


def test_dataset_50m_is_one_row_per_bin(tmp_path):
    vt = VirtualTrain(TRACK, "up", "SHB", end_station="NRH", seed=5)
    trip = run_trip(tmp_path, vt)
    rows = list(csv.DictReader(open(trip.dir / "dataset_50m.csv")))
    bins = list(csv.DictReader(open(trip.dir / "bins_50m.csv")))
    from live.trip import DATASET_COLUMNS
    assert list(rows[0]) == DATASET_COLUMNS
    assert [int(r["bin"]) for r in rows] == sorted(int(b["bin"]) for b in bins)  # travel order, every bin once
    assert all(r["lat"] and r["lon"] and r["leg"] and r["t_in_utc"].endswith("Z") for r in rows)
    assert {r["stop_station"] for r in rows if r["stop_station"]} >= {"SHB", "FRZ", "NRH"}


def test_deleting_a_trip(client):
    r = client.post("/live/virtual", json={"start_station": "TJN", "direction": "up", "speed": 1,
                                           "trip_id": "v3"})
    assert r.status_code == 200, r.text
    assert client.delete("/live/trip/v3").status_code == 409  # still playing
    assert client.post("/live/trip/v3/finish").status_code == 200
    r = client.delete("/live/trip/v3")
    assert r.status_code == 200, r.text
    assert "v3" not in [t["trip"] for t in client.get("/live/trips").json()]
    assert client.get("/live/trip/v3/report").status_code == 404
    assert client.delete("/live/trip/v3").status_code == 404
    assert client.delete("/live/trip/..").status_code == 404
    # called directly, as a raw request could send it
    import asyncio
    from fastapi import HTTPException
    import main
    for bad in ("..", ".", "...", "a/b"):
        try:
            asyncio.run(main.live_trip_delete(bad, type("R", (), {"app": client.app})()))
            raise AssertionError(bad)
        except HTTPException as e:
            assert e.status_code == 404
    assert main.LIVE_DIR.is_dir()


def test_a_long_gps_loss_does_not_run_away_and_relocks_far_away():
    """An hour without GNSS (phone GPS died, emulator feed stopped): the speed is held,
    never above the line's top speed, and fixes far from the guess relock the filter."""
    from live.locator import MAX_SPEED_MPS, Locator

    track = TRACK
    loc = Locator(track)
    t = 1000.0
    c = 9000.0
    for i in range(40):  # moving at 15 m/s
        lat, lon = track.latlon_at(c + 15.0 * i)
        loc.on_gnss(t + i, lat, lon, 5.0, 15.0, 0.5)
        loc.on_imu_accel(0.3)  # a biased accelerometer
    for k in range(3600):
        loc.advance(t + 40 + k)
        loc.on_imu_accel(0.3)
    assert loc.speed() <= MAX_SPEED_MPS + 1e-9
    assert loc.kf.a == 0.0
    # the train actually stands 6 km back; fixes from there relock the filter
    lat, lon = track.latlon_at(3000.0)
    res = [loc.on_gnss(t + 3640 + i, lat, lon, 5.0, 0.0, 0.3) for i in range(12)]
    assert "relocked" in res
    assert abs(loc.chainage() - 3000.0) < 30.0
