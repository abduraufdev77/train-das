"""Session handling, direction and trip time, against the fake simulator.

    .venv/bin/python -m pytest tests -q
"""

import importlib
import os
import sys
import time
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

# Toshkent-Janubiy (node 1) and Xo'jakent end (node 1500) of samples/nodes_lonlat.csv
TJN = (69.2298833, 41.2603212)
XJK = (69.9167335, 41.6176124)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("NETRAINSIM_BIN", str(HERE / "fake_netrainsim.py"))
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "inference.db"))
    monkeypatch.setenv("SESSIONS_DIR", str(tmp_path / "sessions"))
    monkeypatch.setenv("MAX_SESSIONS", "2")
    for k in ("FAKE_NTS_CRASH_NAME", "FAKE_NTS_CRASH_AFTER"):
        monkeypatch.delenv(k, raising=False)
    import main
    importlib.reload(main)
    from fastapi.testclient import TestClient
    with TestClient(main.app) as c:
        yield c


def start(client, **form):
    r = client.post("/session", data={k: str(v) for k, v in form.items()})
    assert r.status_code == 200, r.text
    return r.json()


def predict(client, sid, lonlat, speed=10.0, **extra):
    body = {"speed_mps": speed, "prev_speed_mps": speed, "longitude": lonlat[0],
            "latitude": lonlat[1], "session_id": sid, **extra}
    r = client.post("/predict", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_return_trip_runs_from_xojakent(client):
    # one fix per session: after the first fix the search stays within 2 km of the last one
    fwd = start(client, trip="forward", session_id="up")
    ret = start(client, trip="return", session_id="down")
    # forward: Xo'jakent is the end of the trip; return: it is the start
    assert predict(client, "up", XJK)["distance_m"] > fwd["route_length_m"] - 200
    assert predict(client, "down", XJK)["distance_m"] < 200
    client.delete("/session", params={"session_id": "up"})
    client.delete("/session", params={"session_id": "down"})
    fwd = start(client, trip="forward", session_id="up2")
    ret = start(client, trip="return", session_id="down2")
    assert predict(client, "up2", TJN)["distance_m"] < 100
    assert predict(client, "down2", TJN)["distance_m"] > ret["route_length_m"] - 100


def test_same_id_resumes_instead_of_restarting(client):
    a = start(client, trip="forward", session_id="trip-1")
    predict(client, "trip-1", TJN, time_s=30)
    b = start(client, trip="forward", session_id="trip-1")
    assert a["resumed"] is False and b["resumed"] is True
    assert b["sim_time_s"] == 30 and b["predictions"] == 1
    r = client.post("/session", data={"trip": "return", "session_id": "trip-1"})
    assert r.status_code == 409


def test_sessions_run_side_by_side_and_oldest_is_evicted(client):
    start(client, session_id="a")
    start(client, session_id="b")
    assert predict(client, "a", TJN, time_s=5)["session_id"] == "a"
    assert predict(client, "b", TJN, time_s=7)["sim_time_s"] == 7
    start(client, session_id="c")  # MAX_SESSIONS = 2
    assert client.get("/health").json()["sessions"] == ["b", "c"]
    r = client.post("/predict", json={"speed_mps": 0, "prev_speed_mps": 0, "longitude": TJN[0],
                                      "latitude": TJN[1], "session_id": "a"})
    assert r.status_code == 409


def test_trip_time_starts_at_departure(client):
    start(client, session_id="t")
    # not departed: the simulators stay where they are
    assert predict(client, "t", TJN, speed=0)["time_s"] == 0
    d = client.post("/session/depart", params={"session_id": "t",
                                               "departure_epoch_s": time.time() - 12}).json()
    assert 11 <= d["trip_time_s"] <= 14
    p = predict(client, "t", TJN, speed=0)
    assert 11 <= p["time_s"] <= 14 and p["sim_time_s"] >= 11
    # a second depart keeps the first time
    again = client.post("/session/depart", params={"session_id": "t"}).json()
    assert again["departure_epoch_s"] == d["departure_epoch_s"]


def test_scheduled_departure_in_the_future_keeps_time_at_zero(client):
    start(client, session_id="s", departure_epoch_s=time.time() + 600)
    assert predict(client, "s", TJN, speed=0)["time_s"] == 0


def test_advice_goes_on_when_a_simulator_dies(client, monkeypatch):
    monkeypatch.setenv("FAKE_NTS_CRASH_NAME", "sim_rl")
    monkeypatch.setenv("FAKE_NTS_CRASH_AFTER", "20")
    start(client, session_id="x")
    p = predict(client, "x", TJN, time_s=60)
    assert p["sim_error"]
    later = predict(client, "x", TJN, time_s=90)
    assert later["sim_error"] and 0.0 <= later["rl"]["output"] <= 1.0
    assert client.post("/session/finish", params={"session_id": "x"}).status_code == 503


def test_old_session_folders_are_removed(tmp_path, monkeypatch):
    old = tmp_path / "sessions" / "old"
    old.mkdir(parents=True)
    past = time.time() - 30 * 86400
    os.utime(old, (past, past))
    monkeypatch.setenv("SESSIONS_DIR", str(tmp_path / "sessions"))
    import main
    importlib.reload(main)
    main._clean_old_sessions()
    assert not old.exists()


# two points mid-route (nodes 699 and 719, about 1 km apart)
MID_A = (69.5466755, 41.4297311)
MID_B = (69.5552448, 41.4360193)


def test_trip_started_mid_route_puts_both_trains_there(client):
    start(client, session_id="mid")
    p = predict(client, "mid", MID_A, speed=0.0, time_s=3)
    d = p["distance_m"]
    assert 30_000 < d < 45_000
    # RL train placed at the real train, not at km 0
    assert abs(p["rl"]["steps"][0]["position_m"] - d) < 1
    # the driver simulator mirrors the real train
    assert abs(p["driver"]["state"]["position_m"] - d) < 1
    assert "sync" in p["driver"]["command"]


def test_driver_simulator_follows_the_real_train_between_calls(client):
    start(client, session_id="f")
    a = predict(client, "f", MID_A, speed=15.0, time_s=10)
    b = predict(client, "f", MID_B, speed=15.0, time_s=80)
    pos = [st["position_m"] for st in b["driver"]["steps"]]
    assert len(pos) == 70
    assert all(q >= p - 1e-6 for p, q in zip(pos, pos[1:]))  # moves forward only
    assert abs(pos[0] - a["distance_m"]) < 40 and abs(pos[-1] - b["distance_m"]) < 1
    # its energy is the real train's: it grows while the real train moves
    assert b["driver"]["state"]["energy_consumed_kwh_cum"] > a["driver"]["state"]["energy_consumed_kwh_cum"]
