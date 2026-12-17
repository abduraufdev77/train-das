"""FastAPI inference server for the ERL continuous-target policy.

Flow:
  POST /route     check the nodes, links, trains and lon/lat files and return the
                  route to draw, without starting anything.
  POST /session   use the four built-in sample route files. The server builds the
                  route normalizer, measures the pace schedule (one full-speed
                  simulator trip, as in training) and starts two NeTrainSim
                  processes in interactive mode (-n, -l, -t, -I):
                    "rl"     driven by the policy's target,
                    "driver" driven by the real driver's speed / speed limit.
  POST /predict   real-train speed, previous speed and GPS longitude/latitude. The server
                  builds the 19 normalized features, runs the policy, advances both
                  simulators to the current trip time and returns both states.
                  Every call is logged to SQLite.
"""

from __future__ import annotations

import json
import math
import os
import re
import shutil
import threading
import time
import uuid
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

import numpy as np
import torch
from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from tianshou.utils.net.common import Net
from tianshou.utils.net.continuous import ContinuousActorProbabilistic
from torch.distributions import Independent, Normal

import asyncio

from db import Database
from live.timetable import Timetable
from live.track import Track
from live.trip import LiveTrip, trip_report, write_dataset, write_live_feed
from live.virtual import Noise, VirtualTrain
from geo import GeoTableError, GeoTrack, parse_geo_table
from route import OBSERVATION_NAMES, TIME_MAX, Normalizer, Route, pace_schedule, parse_links, parse_nodes, parse_train
from simulator import Simulator, SimulatorError, floor_command, full_speed_positions, step_together

PROJECT_DIR = Path(__file__).resolve().parent
load_dotenv(PROJECT_DIR / ".env")

OBSERVATION_SIZE = 19
HIDDEN_SIZES = [256, 128, 64]
COAST_BELOW = 0.1  # policy outputs below this coast (train_env.COAST_BELOW)
FLOOR_BAND_MPS = 0.01  # train_env.FLOOR_BAND_MPS
MAX_ADVANCE_S = 6 * 3600  # one /predict never advances the simulators more than this
DEVICE = torch.device("cpu")


def _path(name: str, default: str) -> Path:
    p = Path(os.environ.get(name, "").strip() or default).expanduser()
    return p if p.is_absolute() else PROJECT_DIR / p


CHECKPOINTS = {
    "forward": _path("MODEL_CHECKPOINT_PATH", "checkpoints/policy_best.pth"),
    "return": _path("MODEL_CHECKPOINT_PATH_RETURN", "checkpoints/return/policy_best.pth"),
}
# NeTrainSim builds, first match wins: NETRAINSIM_BIN, then the usual build folders
# of the netrainsim submodule (repo root) and of a sibling NeTrainSim checkout.
_SIMULATOR_CANDIDATES = [
    "../netrainsim/build/src/NeTrainSimConsole/NeTrainSim",
    "../NeTrainSim/build/src/NeTrainSimConsole/NeTrainSim",
    "../NeTrainSim/build-linux/src/NeTrainSimConsole/NeTrainSim",
]


def _simulator_bin() -> Path:
    if os.environ.get("NETRAINSIM_BIN", "").strip():
        return _path("NETRAINSIM_BIN", "")
    for c in _SIMULATOR_CANDIDATES:
        if (PROJECT_DIR / c).is_file():
            return (PROJECT_DIR / c).resolve()
    return PROJECT_DIR / _SIMULATOR_CANDIDATES[0]


SIMULATOR_BIN = _simulator_bin()
DATABASE_PATH = _path("DATABASE_PATH", "data/inference.db")
SESSIONS_DIR = _path("SESSIONS_DIR", "sessions")
SESSIONS_KEEP_DAYS = float(os.environ.get("SESSIONS_KEEP_DAYS", "7"))
MAX_SESSIONS = int(os.environ.get("MAX_SESSIONS", "4"))
ROUTE_DIR = PROJECT_DIR / "samples" / "route"
# The trains file sets the path, so it differs per direction: forward runs nodes
# 1 -> 1499 (Toshkent-Janubiy -> Xo'jakent), return runs 1499 -> 1.
SESSION_ROUTE_FILES = {
    "forward": {
        "nodes": ROUTE_DIR / "nodes.dat",
        "links": ROUTE_DIR / "links.dat",
        "trains": ROUTE_DIR / "trains_forward.dat",
        "geo": PROJECT_DIR / "samples" / "nodes_lonlat.csv",
    },
    "return": {
        "nodes": ROUTE_DIR / "nodes.dat",
        "links": ROUTE_DIR / "links.dat",
        "trains": ROUTE_DIR / "trains_return.dat",
        "geo": PROJECT_DIR / "samples" / "nodes_lonlat.csv",
    },
}
SESSION_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")
# live pipeline: the line, timetable and model plan of the web app, and the trip folders
LIVE_DATA_DIR = _path("LIVE_DATA_DIR", "../web/public/data")
LIVE_DIR = _path("LIVE_DIR", "data/live")


# ── Policy ──────────────────────────────────────────────────────────────────
def load_actor(checkpoint_path: Path) -> ContinuousActorProbabilistic:
    if not checkpoint_path.is_file():
        raise FileNotFoundError(f"Model checkpoint not found: {checkpoint_path}")
    checkpoint = torch.load(checkpoint_path, map_location=DEVICE, weights_only=True)
    prefix = next(
        (p for p in ("policy.actor.", "actor.")
         if isinstance(checkpoint, dict) and p + "sigma_param" in checkpoint),
        None,
    )
    if prefix is None:
        raise ValueError(f"{checkpoint_path} is not a continuous-policy checkpoint")
    actor = ContinuousActorProbabilistic(
        preprocess_net=Net(state_shape=(OBSERVATION_SIZE,), hidden_sizes=HIDDEN_SIZES),
        action_shape=(1,),
        unbounded=True,
    ).to(DEVICE)
    actor.load_state_dict(
        {k.removeprefix(prefix): v for k, v in checkpoint.items() if k.startswith(prefix)},
        strict=True,
    )
    actor.eval()
    return actor


def run_policy(actor, obs: np.ndarray, stochastic: bool) -> tuple[float, float]:
    """(raw Gaussian output, action a in [0, 1]); a = (clip(raw, -1, 1) + 1) / 2."""
    with torch.inference_mode():
        loc_scale, _ = actor(torch.as_tensor(obs, device=DEVICE).unsqueeze(0))
        dist = Independent(Normal(*loc_scale), 1)
        raw = float((dist.sample() if stochastic else dist.mode).reshape(-1)[0])
    return raw, (float(np.clip(raw, -1.0, 1.0)) + 1.0) / 2.0


def run_config(checkpoint_path: Path) -> dict:
    cfg = checkpoint_path.parent / "run_config.json"
    return json.loads(cfg.read_text()) if cfg.is_file() else {}


# ── Session ─────────────────────────────────────────────────────────────────
@dataclass
class Session:
    id: str
    trip: str
    checkpoint: Path
    directory: Path
    normalizer: Normalizer
    geo: GeoTrack
    actor: ContinuousActorProbabilistic
    rl_sim: Simulator
    driver_sim: Simulator
    started_monotonic: float = field(default_factory=time.monotonic)
    # trip time 0: the real departure (unix time). None = not departed yet, and
    # trip time stays 0 until POST /session/depart or a scheduled departure is set.
    departure_epoch_s: float | None = None
    # set when a simulator died: advice goes on, the simulators stop
    sim_error: str | None = None
    sim_time_s: int = 0
    prev_target: float | None = None
    last_distance_m: float | None = None
    # the real train at the last /predict: (sim time s, distance m, speed m/s), to
    # interpolate the seconds between two calls for the driver simulator's sync
    last_real: tuple[float, float, float] | None = None
    # the RL simulator starts where the real train was at departure (any station)
    rl_placed: bool = False
    predictions: int = 0
    lock: threading.Lock = field(default_factory=threading.Lock)

    def close(self):
        for sim in (self.rl_sim, self.driver_sim):
            try:
                sim.close()
            except Exception:
                pass

    def trip_time_s(self, now_epoch_s: float | None = None) -> float:
        """Seconds since departure; 0 before it."""
        if self.departure_epoch_s is None:
            return 0.0
        now = time.time() if now_epoch_s is None else now_epoch_s
        return max(0.0, now - self.departure_epoch_s)

    def info(self) -> dict:
        r = self.normalizer.route
        return {
            "session_id": self.id,
            "trip": self.trip,
            "departure_epoch_s": self.departure_epoch_s,
            "sim_error": self.sim_error,
            "checkpoint": str(self.checkpoint),
            "deadline_s": self.normalizer.deadline_s,
            "route_length_m": r.length_m,
            "path_nodes": len(r.path_nodes),
            "train_length_m": r.train.length_m,
            "geo": {
                "mapping": self.geo.mapping,
                "matched_nodes": self.geo.matched_nodes,
                "geo_length_m": self.geo.geo_length_m,
                "length_difference_m": self.geo.geo_length_m - r.length_m,
            },
            "normalization": {
                "speed_scale_mps": self.normalizer.speed_scale,
                "max_route_speed_limit_mps": r.max_speed_limit_mps,
                "max_abs_route_grade_perc": r.max_abs_grade_perc,
            },
            "sim_time_s": self.sim_time_s,
            "predictions": self.predictions,
        }


def _read_upload(upload: UploadFile) -> str:
    try:
        return upload.file.read().decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(400, f"{upload.filename}: not a text file") from None


def _read_session_route_files(trip: str) -> tuple[str, str, str, str]:
    texts: list[str] = []
    for name, path in SESSION_ROUTE_FILES[trip].items():
        try:
            texts.append(path.read_text(encoding="utf-8-sig"))
        except FileNotFoundError:
            raise HTTPException(500, f"Required session route file not found: {path}") from None
        except UnicodeDecodeError:
            raise HTTPException(500, f"Required session route file is not text: {path}") from None
    return texts[0], texts[1], texts[2], texts[3]


def build_route(nodes_text: str, links_text: str, trains_text: str,
                geo_text: str) -> tuple[Route, GeoTrack]:
    try:
        route = Route(parse_nodes(nodes_text), parse_links(links_text), parse_train(trains_text))
    except (ValueError, IndexError, KeyError) as exc:
        raise HTTPException(400, f"Could not read the route files: {exc}") from None
    try:
        geo = GeoTrack(*parse_geo_table(geo_text), route)
    except GeoTableError as exc:
        raise HTTPException(400, f"lon/lat table: {exc}") from None
    return route, geo


def create_session(nodes_text: str, links_text: str, trains_text: str, geo_text: str,
                   trip: str, deadline_s: int | None, actors: dict,
                   sid: str | None = None) -> Session:
    route, geo = build_route(nodes_text, links_text, trains_text, geo_text)

    checkpoint = CHECKPOINTS[trip]
    if checkpoint not in actors:
        actors[checkpoint] = load_actor(checkpoint)
    if deadline_s is None:
        deadline_s = run_config(checkpoint).get("deadline_s")
    if not deadline_s:
        raise HTTPException(400, "deadline_s is required (no run_config.json next to the checkpoint)")

    sid = sid or uuid.uuid4().hex[:12]
    directory = SESSIONS_DIR / sid
    if directory.exists():  # an old run with this id: start clean
        shutil.rmtree(directory, ignore_errors=True)
    directory.mkdir(parents=True)
    files = {"nodes": nodes_text, "links": links_text, "trains": trains_text, "geo": geo_text}
    paths = {}
    for name, text in files.items():
        paths[name] = directory / (f"{name}.dat" if name != "geo" else "geo.txt")
        paths[name].write_text(text)
    args = (str(SIMULATOR_BIN), paths["nodes"], paths["links"], paths["trains"], directory)

    try:
        positions = full_speed_positions(*args, max_steps=2 * deadline_s)
        normalizer = Normalizer(route, int(deadline_s), pace_schedule(positions, int(deadline_s)))
        rl_sim = Simulator(*args, name="rl")
        driver_sim = Simulator(*args, name="driver")
        # first second coasts, as train_env.reset() does
        step_together([rl_sim, driver_sim], [{"coast": True}, {"coast": True}])
    except SimulatorError as exc:
        shutil.rmtree(directory, ignore_errors=True)
        raise HTTPException(500, f"Simulator failed to start: {exc}") from None

    return Session(
        id=sid, trip=trip, checkpoint=checkpoint, directory=directory,
        normalizer=normalizer, geo=geo, actor=actors[checkpoint],
        rl_sim=rl_sim, driver_sim=driver_sim, sim_time_s=1,
    )


# ── App ─────────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    if not SIMULATOR_BIN.is_file():
        raise RuntimeError(f"NeTrainSim binary not found: {SIMULATOR_BIN} (set NETRAINSIM_BIN)")
    _clean_old_sessions()
    app.state.db = Database(DATABASE_PATH)
    app.state.actors = {CHECKPOINTS["forward"]: load_actor(CHECKPOINTS["forward"])}
    app.state.sessions = {}  # id -> Session, oldest first
    app.state.creating = set()  # ids being created right now
    app.state.session_lock = threading.Lock()  # guards the two above; held only briefly
    app.state.track = Track.load(LIVE_DATA_DIR / "route.json")
    app.state.timetable = Timetable.load(LIVE_DATA_DIR / "timetable_default.json")
    plan_path = LIVE_DATA_DIR / "rl_plan.json"
    app.state.plan = json.loads(plan_path.read_text()) if plan_path.is_file() else {}
    app.state.trips = {}  # trip id -> LiveTrip
    app.state.trips_lock = threading.Lock()
    app.state.feeders = {}  # trip id -> asyncio task (virtual / replay sources)
    yield
    for task in list(app.state.feeders.values()):
        task.cancel()
    for t in list(app.state.trips.values()):
        t.close()
    for s in list(app.state.sessions.values()):
        s.close()
    app.state.db.close()


def _clean_old_sessions() -> None:
    """Delete session folders (simulator files) older than SESSIONS_KEEP_DAYS."""
    if SESSIONS_KEEP_DAYS <= 0 or not SESSIONS_DIR.is_dir():
        return
    cutoff = time.time() - SESSIONS_KEEP_DAYS * 86400
    for d in SESSIONS_DIR.iterdir():
        try:
            if d.is_dir() and d.stat().st_mtime < cutoff:
                shutil.rmtree(d, ignore_errors=True)
        except OSError:
            pass


app = FastAPI(
    title="ERL Inference API",
    description="Train-control policy inference with two NeTrainSim shadow simulations.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.environ.get("CORS_ORIGINS", "*").split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

ROUTE_FILES_DOC = {
    "nodes_file": "NeTrainSim nodes file (-n)",
    "links_file": "NeTrainSim links file (-l)",
    "trains_file": "NeTrainSim trains file (-t)",
    "geo_file": "Real longitude/latitude of the track: CSV with lon,lat columns (and "
                "optionally node_id), rows in order along the line, or a GeoJSON LineString. "
                "Its length must match the route within 50 m.",
}


def _session(request: Request, session_id: str | None = None) -> Session:
    """The session with this id; without an id, the newest one."""
    sessions: dict[str, Session] = request.app.state.sessions
    if session_id is None:
        if not sessions:
            raise HTTPException(409, "No session: POST /session first")
        return next(reversed(sessions.values()))
    s = sessions.get(session_id)
    if s is None:
        raise HTTPException(409, f"No session {session_id}: POST /session with this session_id to start it")
    return s


def _check_live(request: Request, s: Session) -> None:
    """Inside s.lock: the session may have been stopped while we waited."""
    if request.app.state.sessions.get(s.id) is not s:
        raise HTTPException(409, f"Session {s.id} was stopped")


@app.get("/health")
def health(request: Request) -> dict:
    sessions = request.app.state.sessions
    newest = next(reversed(sessions)) if sessions else None
    return {"status": "ok", "session_id": newest, "sessions": list(sessions)}


@app.post("/session")
def start_session(
    request: Request,
    trip: Literal["forward", "return"] = Form("forward", description="Direction: forward = Toshkent-Janubiy -> Xo'jakent"),
    deadline_s: int | None = Form(None, description="Trip deadline in s; default from the checkpoint's run_config.json"),
    session_id: str | None = Form(
        None, description="The client's trip id. If a session with this id is running, it is "
                          "returned as it is (resumed), so a client can safely call this again "
                          "after a reconnect. Default: a new random id."),
    departure_epoch_s: float | None = Form(
        None, description="Departure time (unix seconds) = trip time 0. Leave out and call "
                          "POST /session/depart when the train leaves."),
) -> dict:
    """Start a session: route normalizer, pace schedule and both simulators.

    Sessions are keyed by id and several can run at once (up to MAX_SESSIONS; the
    oldest is stopped to make room). Starting an id that is running resumes it."""
    if session_id is not None and not SESSION_ID_RE.match(session_id):
        raise HTTPException(422, "session_id: 1-64 characters from A-Z a-z 0-9 _ . : -")
    state = request.app.state
    with state.session_lock:
        existing = state.sessions.get(session_id) if session_id else None
        if existing is None and session_id in state.creating:
            raise HTTPException(409, f"Session {session_id} is being started; try again in a few seconds")
        if existing is None and session_id:
            state.creating.add(session_id)
    if existing is not None:
        if existing.trip != trip:
            raise HTTPException(409, f"Session {session_id} runs the {existing.trip} trip, not {trip}")
        with existing.lock:
            if departure_epoch_s is not None and existing.departure_epoch_s is None:
                existing.departure_epoch_s = departure_epoch_s
            return {**existing.info(), "resumed": True,
                    "route": existing.geo.geometry(existing.normalizer.route),
                    "rl_sim_state": existing.rl_sim.state, "driver_sim_state": existing.driver_sim.state}

    try:
        # slow (pace trip, two simulator starts): done outside the registry lock
        texts = _read_session_route_files(trip)
        s = create_session(*texts, trip, deadline_s, state.actors, sid=session_id)
        s.departure_epoch_s = departure_epoch_s
        files = SESSION_ROUTE_FILES[trip]
        state.db.add_session(
            id=s.id, trip=s.trip, checkpoint=str(s.checkpoint),
            deadline_s=s.normalizer.deadline_s, route_length_m=s.normalizer.route.length_m,
            nodes_file=str(files["nodes"]), links_file=str(files["links"]),
            trains_file=str(files["trains"]), geo_file=str(files["geo"]),
        )
        _register_session(state, s)
    finally:
        if session_id:
            with state.session_lock:
                state.creating.discard(session_id)
    return {**s.info(), "resumed": False, "route": s.geo.geometry(s.normalizer.route),
            "rl_sim_state": s.rl_sim.state, "driver_sim_state": s.driver_sim.state}


def _register_session(state, s: Session) -> None:
    """Add a started session; stop the oldest ones past MAX_SESSIONS."""
    evicted: list[Session] = []
    with state.session_lock:
        state.sessions[s.id] = s
        while len(state.sessions) > max(1, MAX_SESSIONS):
            evicted.append(state.sessions.pop(next(iter(state.sessions))))
    for old in evicted:
        with old.lock:
            old.close()


@app.post("/session/depart")
def depart(request: Request, session_id: str | None = None,
           departure_epoch_s: float | None = None) -> dict:
    """Mark the departure: trip time starts now (or at departure_epoch_s).
    Calling it again keeps the first departure."""
    s = _session(request, session_id)
    with s.lock:
        _check_live(request, s)
        if s.departure_epoch_s is None:
            s.departure_epoch_s = time.time() if departure_epoch_s is None else departure_epoch_s
        return {"session_id": s.id, "departure_epoch_s": s.departure_epoch_s,
                "trip_time_s": s.trip_time_s()}


@app.post("/route")
def preview_route(
    nodes_file: UploadFile = File(..., description=ROUTE_FILES_DOC["nodes_file"]),
    links_file: UploadFile = File(..., description=ROUTE_FILES_DOC["links_file"]),
    trains_file: UploadFile = File(..., description=ROUTE_FILES_DOC["trains_file"]),
    geo_file: UploadFile = File(..., description=ROUTE_FILES_DOC["geo_file"]),
) -> dict:
    """Check the four files and return the route to draw (line, stations, limits,
    grades), without starting a session."""
    route, geo = build_route(*[_read_upload(f) for f in (nodes_file, links_file, trains_file, geo_file)])
    return geo.geometry(route)


@app.get("/session/route")
def session_route(request: Request, session_id: str | None = None) -> dict:
    s = _session(request, session_id)
    return s.geo.geometry(s.normalizer.route)


@app.get("/session")
def get_session(request: Request, session_id: str | None = None) -> dict:
    return _session(request, session_id).info()


@app.get("/sessions")
def list_sessions(request: Request) -> list[dict]:
    return [s.info() for s in request.app.state.sessions.values()]


@app.delete("/session")
def stop_session(request: Request, session_id: str | None = None) -> dict:
    s = _session(request, session_id)
    with request.app.state.session_lock:
        request.app.state.sessions.pop(s.id, None)
    with s.lock:
        s.close()
    return {"stopped": s.id}


class PredictRequest(BaseModel):
    speed_mps: float = Field(ge=0, description="Current real-train speed (m/s)")
    prev_speed_mps: float = Field(ge=0, description="Previous real-train speed (m/s)")
    longitude: float = Field(ge=-180, le=180, description="GPS longitude (degrees, WGS84)")
    latitude: float = Field(ge=-90, le=90, description="GPS latitude (degrees, WGS84)")
    dt_s: float = Field(1.0, gt=0, description="Seconds between the previous and current speed")
    time_s: float | None = Field(
        None, ge=0,
        description="Seconds since departure. The simulators are advanced to this time. "
                    "Default: wall-clock time since the departure (POST /session/depart or "
                    "departure_epoch_s); 0 before it.",
    )
    session_id: str | None = Field(None, description="Session to use; default the newest")
    stochastic: bool = Field(False, description="Sample the policy instead of taking its mean")


class SimStep(BaseModel):
    """One simulated second."""
    t: int = Field(description="Simulator time (s)")
    position_m: float
    speed_mps: float
    energy_kwh: float = Field(description="Energy consumed so far (kWh)")
    lon: float
    lat: float
    command: float | None = Field(description="target fraction of the limit, null = coast")


class SimOutput(BaseModel):
    command: dict
    state: dict | None
    lonlat: list[float] | None = Field(None, description="Where the simulated train is, [lon, lat]")
    steps: list[SimStep] = Field(
        default_factory=list,
        description="Every second simulated by this call, oldest first (the last one is `state`)")


class RLOutput(SimOutput):
    output: float = Field(description="Policy output a in [0, 1], target as a fraction of the limit")
    raw_action: float
    effective_target: float = Field(description="0 when a < 0.1 (coast), else a")


class DriverOutput(SimOutput):
    """The real train, mirrored in NeTrainSim: every simulated second the driver
    simulator is put where the real train was ("sync"), so its energy is
    NeTrainSim's energy for the real train's movement."""
    ratio: float = Field(description="Real speed / current speed limit (can exceed 1)")


class PredictResponse(BaseModel):
    session_id: str
    sim_error: str | None = Field(
        None, description="Set when a simulator died: the advice is still valid, the "
                          "simulated trains have stopped")
    prediction_id: int
    time_s: float
    sim_time_s: int
    sim_steps: int
    distance_m: float
    gps_offset_m: float = Field(description="Distance of the GPS fix from the track")
    lonlat: list[float] = Field(description="The GPS fix snapped onto the track, [lon, lat]")
    speed_limit_mps: float
    acceleration_mps2: float
    observation: dict[str, float]
    rl: RLOutput
    driver: DriverOutput


@app.post("/predict", response_model=PredictResponse)
def predict(payload: PredictRequest, request: Request) -> PredictResponse:
    s = _session(request, payload.session_id)
    with s.lock:
        _check_live(request, s)
        elapsed = payload.time_s if payload.time_s is not None else s.trip_time_s()
        distance, offset = s.geo.locate(payload.longitude, payload.latitude,
                                        near_route_m=s.last_distance_m)
        acceleration = (payload.speed_mps - payload.prev_speed_mps) / payload.dt_s
        return advise(s, request.app.state.db, elapsed=elapsed, policy_s=elapsed,
                      distance=distance, offset=offset, speed_mps=payload.speed_mps,
                      prev_speed_mps=payload.prev_speed_mps, acceleration=acceleration,
                      lon=payload.longitude, lat=payload.latitude, stochastic=payload.stochastic)


def advise(s: Session, db: Database, *, elapsed: float, policy_s: float, distance: float,
           offset: float, speed_mps: float, prev_speed_mps: float, acceleration: float,
           lon: float, lat: float, stochastic: bool = False) -> PredictResponse:
    """One decision on the real train's state; advances both simulators to `elapsed`
    (seconds since departure). `policy_s` is the trip time the policy sees (time_frac,
    behind_frac); /predict uses elapsed, a live trip its timetable time. Hold s.lock."""
    n = s.normalizer

    # energy and notch of the real train: from the driver simulator, which
    # follows the real train second by second (sync)
    real_state = s.driver_sim.state or {}
    obs, feats = n.observation(
        speed_mps=speed_mps,
        acceleration_mps2=acceleration,
        distance_m=distance,
        step_s=policy_s,
        step_energy_kwh=s.driver_sim.last_step_energy_kwh,
        notch=float(real_state.get("notch", 0)),
        notch_max=float(real_state.get("notch_max", 8)),
        prev_target=s.prev_target,
    )
    raw, a = run_policy(s.actor, obs, stochastic)
    target = 0.0 if a < COAST_BELOW else a
    limit = feats["speed_limit_mps"]

    # RL simulator: hold a × limit, but coast whenever the SIMULATED train is
    # faster than that (+ band), re-decided every simulated second from the RL
    # simulator's own state: the "floor" rule the policy was trained with.
    rl_command = floor_command(s.rl_sim, target, FLOOR_BAND_MPS)
    place = {"sync": {"position_m": round(distance, 3), "speed_mps": round(speed_mps, 4),
                      "acceleration_mps2": 0.0}}

    def rl_step(sim):
        # first simulated second: put the RL train where the real train is
        # (a trip may start at any station), then the policy drives it
        if not s.rl_placed:
            s.rl_placed = True
            return place
        return floor_command(sim, target, FLOOR_BAND_MPS)

    ratio = speed_mps / limit if limit > 0 else 0.0
    steps = 0 if s.sim_error else min(max(0, int(math.floor(elapsed)) - s.sim_time_s), MAX_ADVANCE_S)
    # driver simulator: the real train, one sync per simulated second, with the
    # position and speed interpolated between the previous call and this one
    t0, d0, v0 = s.last_real if s.last_real is not None else (s.sim_time_s, distance, speed_mps)
    span = max(1e-9, elapsed - t0)
    first_sync = s.last_real is None

    def driver_step(sim):
        nonlocal first_sync
        k = s.sim_time_s + 1  # the simulated second this command produces
        f = min(1.0, max(0.0, (k - t0) / span))
        cmd = {"position_m": round(d0 + (distance - d0) * f, 3),
               "speed_mps": round(max(0.0, v0 + (speed_mps - v0) * f), 4)}
        if first_sync:  # placing the train: no acceleration from standstill
            cmd["acceleration_mps2"] = 0.0
            first_sync = False
        return {"sync": cmd}

    driver_command: dict = {}
    rl_steps: list[dict] = []
    driver_steps: list[dict] = []
    try:
        for _ in range(steps):
            if s.rl_sim.finished and s.driver_sim.finished:
                break
            was = (s.rl_sim.finished, s.driver_sim.finished)
            step_together([s.rl_sim, s.driver_sim], [rl_step, driver_step])
            driver_command = s.driver_sim.last_command or {}
            s.sim_time_s += 1
            if not was[0]:
                rl_steps.append(_step_record(s, s.rl_sim))
            if not was[1]:
                driver_steps.append(_step_record(s, s.driver_sim))
    except SimulatorError as exc:
        # NeTrainSim cannot be restarted where it was (it has no set-state yet),
        # so the simulated trains stop here; the policy's advice goes on.
        s.sim_error = str(exc)
        s.close()
    steps = max(len(rl_steps), len(driver_steps))

    if steps and s.rl_sim.last_command is not None:
        rl_command = s.rl_sim.last_command  # the command of the last simulated second
    if steps:
        s.last_real = (elapsed, distance, speed_mps)
    s.prev_target = target
    s.last_distance_m = distance
    s.predictions += 1
    pid = db.add_prediction(
        session_id=s.id, time_s=elapsed,
        speed_mps=speed_mps, prev_speed_mps=prev_speed_mps,
        longitude=lon, latitude=lat,
        gps_offset_m=offset, distance_m=distance, speed_limit_mps=limit,
        observation=obs.tolist(), raw_action=raw, rl_output=a, rl_command=rl_command,
        driver_ratio=ratio, driver_command=driver_command, sim_steps=steps,
        rl_sim_state=s.rl_sim.state, driver_sim_state=s.driver_sim.state,
        rl_sim_steps=rl_steps, driver_sim_steps=driver_steps,
    )
    return PredictResponse(
        session_id=s.id, sim_error=s.sim_error, prediction_id=pid, time_s=elapsed,
        sim_time_s=s.sim_time_s, sim_steps=steps,
        distance_m=distance, gps_offset_m=offset, lonlat=s.geo.lonlat_at(distance),
        speed_limit_mps=limit,
        acceleration_mps2=acceleration,
        observation=dict(zip(OBSERVATION_NAMES, obs.tolist())),
        rl=RLOutput(output=a, raw_action=raw, effective_target=target,
                    command=rl_command, state=s.rl_sim.state,
                    lonlat=_sim_lonlat(s, s.rl_sim), steps=rl_steps),
        driver=DriverOutput(ratio=ratio, command=driver_command, state=s.driver_sim.state,
                            lonlat=_sim_lonlat(s, s.driver_sim), steps=driver_steps),
    )


def _step_record(s: Session, sim: Simulator) -> dict:
    st = sim.state or {}
    pos = float(st.get("position_m", 0.0))
    lon, lat = s.geo.lonlat_at(pos)
    cmd = sim.last_command or {}
    return {
        "t": s.sim_time_s, "position_m": pos, "speed_mps": float(st.get("speed_mps", 0.0)),
        "energy_kwh": float(st.get("energy_consumed_kwh_cum", sim.consumed_cum_kwh)),
        "lon": lon, "lat": lat,
        "command": None if "coast" in cmd else cmd.get("target_frac"),
    }


class FinishResponse(BaseModel):
    session_id: str
    sim_time_s: int
    sim_steps: int
    arrived: bool
    rl: SimOutput


@app.post("/session/finish", response_model=FinishResponse)
def finish(request: Request, session_id: str | None = None) -> FinishResponse:
    """After the real train has arrived: run the RL simulator to the end of the route.

    From here the policy drives on its own simulator's state (speed, position,
    acceleration, energy, notch), one decision per simulated second with the same
    floor rule, as in training. Stops on arrival or at 2 x deadline.
    The driver simulator is left as it is."""
    s = _session(request, session_id)
    with s.lock:
        _check_live(request, s)
        if s.sim_error:
            raise HTTPException(503, f"The simulators stopped: {s.sim_error}")
        n, sim = s.normalizer, s.rl_sim
        limit_s = int(TIME_MAX * n.deadline_s)
        steps: list[dict] = []
        target = s.prev_target or 0.0
        try:
            while not sim.finished and s.sim_time_s < limit_s:
                st = sim.state or {}
                obs, _ = n.observation(
                    speed_mps=float(st.get("speed_mps", 0.0)),
                    acceleration_mps2=float(st.get("acceleration_mps2", 0.0)),
                    distance_m=float(st.get("position_m", 0.0)),
                    step_s=s.sim_time_s,
                    step_energy_kwh=sim.last_step_energy_kwh,
                    notch=float(st.get("notch", 0)),
                    notch_max=float(st.get("notch_max", 8)),
                    prev_target=s.prev_target,
                )
                _, a = run_policy(s.actor, obs, False)
                target = 0.0 if a < COAST_BELOW else a
                step_together([sim], [floor_command(sim, target, FLOOR_BAND_MPS)])
                s.sim_time_s += 1
                s.prev_target = target
                steps.append(_step_record(s, sim))
        except SimulatorError as exc:
            raise HTTPException(500, str(exc)) from None
        st = sim.state or {}
        pos = float(st.get("position_m", 0.0))
        lon, lat = s.geo.lonlat_at(pos)
        request.app.state.db.add_prediction(
            session_id=s.id, source="rl_finish", time_s=float(s.sim_time_s),
            speed_mps=float(st.get("speed_mps", 0.0)), prev_speed_mps=0.0,
            longitude=lon, latitude=lat, gps_offset_m=0.0, distance_m=pos,
            speed_limit_mps=float(st.get("speed_limit_mps", 0.0)),
            observation=[], raw_action=0.0, rl_output=target,
            rl_command=sim.last_command or {}, driver_ratio=0.0, driver_command={},
            sim_steps=len(steps), rl_sim_state=sim.state, driver_sim_state=s.driver_sim.state,
            rl_sim_steps=steps, driver_sim_steps=[],
        )
        return FinishResponse(
            session_id=s.id, sim_time_s=s.sim_time_s, sim_steps=len(steps),
            arrived=bool(sim.finished),
            rl=SimOutput(command=sim.last_command or {}, state=sim.state,
                         lonlat=[lon, lat], steps=steps),
        )


def _sim_lonlat(s: Session, sim: Simulator) -> list[float] | None:
    return s.geo.lonlat_at(float(sim.state["position_m"])) if sim.state else None


@app.get("/predictions")
def list_predictions(request: Request, session_id: str | None = None, limit: int = 100) -> list[dict]:
    """Logged /predict calls, newest first (default: the active session)."""
    sid = session_id or _session(request).id
    return request.app.state.db.predictions(sid, min(max(limit, 1), 10_000))


# ── Live trips ──────────────────────────────────────────────────────────────
# The phone (or a replay, or the virtual train) streams sensor packets over a
# WebSocket; the trip turns them into a position, 1 s rows, 50 m bins and a state
# message per second, and asks the model through a session of its own.
TRIP_ID_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")


class SessionAdvisor:
    """The model and both NeTrainSim mirrors for one live trip (a Session)."""

    def __init__(self, state, sid: str):
        self.state = state
        self.sid = sid
        self.s: Session | None = None

    def start(self, direction: str, chainage_m: float) -> None:
        trip = "forward" if direction == "up" else "return"
        old = self.state.sessions.get(self.sid)
        if old is not None and old.trip == trip:
            self.s = old  # resumed after a restart of the trip
            return
        texts = _read_session_route_files(trip)
        self.s = create_session(*texts, trip, None, self.state.actors, sid=self.sid)
        _register_session(self.state, self.s)

    def step(self, trip_s: float, policy_s: float, chainage_m: float, speed_mps: float,
             accel_mps2: float) -> dict:
        s = self.s
        if s is None or self.state.sessions.get(s.id) is not s:
            raise RuntimeError("the model session was stopped")
        lat, lon = self.state.track.latlon_at(chainage_m)
        with s.lock:
            distance, offset = s.geo.locate(lon, lat, near_route_m=s.last_distance_m)
            r = advise(s, self.state.db, elapsed=trip_s, policy_s=policy_s, distance=distance,
                       offset=offset, speed_mps=speed_mps, prev_speed_mps=speed_mps,
                       acceleration=accel_mps2, lon=lon, lat=lat)
        limit = r.speed_limit_mps
        target = r.rl.effective_target * limit
        coast = target <= 0 or speed_mps > target + 0.3
        drv = s.driver_sim.state or {}
        rl = s.rl_sim.state or {}
        def cmd(c: dict) -> str:  # as the web Live page writes it
            return "coast" if c.get("coast") else f"{float(c.get('target_frac', 0.0)) * 100:.1f} % of limit"

        def kmh(st: dict) -> float | None:
            return None if st.get("speed_mps") is None else round(float(st["speed_mps"]) * 3.6, 2)

        return {
            "target_kmh": round((target if target > 0 else speed_mps) * 3.6, 1),
            "coast": coast, "policy_output": r.rl.output,
            "distance_m": round(r.distance_m, 1), "gps_offset_m": round(r.gps_offset_m, 1),
            "rl_output": round(r.rl.output, 4), "rl_command": cmd(r.rl.command),
            "rl_pos_m": None if rl.get("position_m") is None else round(float(rl["position_m"]), 1),
            "rl_speed_kmh": kmh(rl),
            "driver_ratio": round(r.driver.ratio, 4), "driver_command": cmd(r.driver.command),
            "driver_pos_m": None if drv.get("position_m") is None else round(float(drv["position_m"]), 1),
            "driver_speed_kmh": kmh(drv),
            "real_kwh": round(float(drv.get("energy_consumed_kwh_cum", s.driver_sim.consumed_cum_kwh)), 3),
            "regen_kwh": round(float(drv.get("energy_regenerated_kwh_cum", 0.0)), 3),
            "rl_kwh": round(float(rl.get("energy_consumed_kwh_cum", s.rl_sim.consumed_cum_kwh)), 3),
            "error": r.sim_error,
        }

    def close(self) -> None:
        if self.s is not None:
            with self.state.session_lock:
                self.state.sessions.pop(self.s.id, None)
            with self.s.lock:
                self.s.close()


def _get_trip(state, trip_id: str, create: bool = True) -> LiveTrip:
    if not TRIP_ID_RE.match(trip_id or ""):
        raise HTTPException(422, "trip id: 1-64 characters from A-Z a-z 0-9 _ . : -")
    with state.trips_lock:
        t = state.trips.get(trip_id)
        if t is not None or not create:
            if t is None:
                raise HTTPException(404, f"No live trip {trip_id}")
            return t
    # a trip folder from before a restart is rebuilt from its raw log (outside the lock)
    t = LiveTrip(trip_id, LIVE_DIR / trip_id, state.track, state.timetable, state.plan,
                 advisor_factory=lambda sid: SessionAdvisor(state, sid),
                 deadlines={d: float(run_config(CHECKPOINTS[k]).get("deadline_s") or v)
                            for d, k, v in (("up", "forward", 7680), ("down", "return", 7560))})
    with state.trips_lock:
        return state.trips.setdefault(trip_id, t)


@app.websocket("/ws/phone")
async def ws_phone(ws: WebSocket):
    """The phone's stream. First message: {"type":"hello","trip":...}; the reply is an
    ack with the last stored sequence number, so the phone resends what is missing.
    Then sensors / start_trip / mark_station / finish / ping, each answered with an
    ack and, once a second, a state message."""
    await ws.accept()
    state = ws.app.state
    trip: LiveTrip | None = None
    try:
        while True:
            msg = await ws.receive_json()
            if trip is None:
                if not isinstance(msg, dict) or msg.get("type") != "hello":
                    await ws.send_json({"type": "error", "error": "send hello with the trip id first"})
                    continue
                try:
                    trip = await run_in_threadpool(_get_trip, state, str(msg.get("trip", "")))
                except HTTPException as exc:
                    await ws.send_json({"type": "error", "error": exc.detail})
                    continue
            for out in await run_in_threadpool(trip.handle, msg):
                await ws.send_json(out)
    except WebSocketDisconnect:
        pass
    except Exception as exc:  # a bad message must not kill the server; the phone reconnects
        try:
            await ws.send_json({"type": "error", "error": f"{type(exc).__name__}: {exc}"})
            await ws.close()
        except Exception:
            pass


@app.websocket("/ws/watch")
async def ws_watch(ws: WebSocket, trip: str):
    """State messages of a live trip, for the web app or a second screen."""
    await ws.accept()
    state = ws.app.state
    try:
        t = await run_in_threadpool(_get_trip, state, trip, False)
    except HTTPException as exc:
        await ws.send_json({"type": "error", "error": exc.detail})
        await ws.close()
        return
    loop = asyncio.get_running_loop()
    q: asyncio.Queue = asyncio.Queue(maxsize=600)

    def listener(st: dict):
        loop.call_soon_threadsafe(lambda: q.full() or q.put_nowait(st))

    t.listeners.append(listener)
    try:
        if t.state:
            await ws.send_json(t.state)
        while True:
            await ws.send_json(await q.get())
    except (WebSocketDisconnect, RuntimeError):
        pass
    finally:
        if listener in t.listeners:
            t.listeners.remove(listener)


@app.get("/live/trips")
def live_trips(request: Request) -> list[dict]:
    """Live trips in memory and trip folders on disk."""
    state = request.app.state
    out = {tid: {**t.summary(), "finished": t.finished, "in_memory": True}
           for tid, t in state.trips.items()}
    if LIVE_DIR.is_dir():
        for d in sorted(LIVE_DIR.iterdir()):
            if d.is_dir() and d.name not in out:
                saved = {}
                if (d / "summary.json").is_file():
                    try:
                        saved = json.loads((d / "summary.json").read_text())
                    except ValueError:
                        pass
                out[d.name] = {**saved, "trip": d.name, "in_memory": False,
                               "finished": (d / "summary.json").is_file()}
    # newest first (trip ids start with the date and time)
    return sorted(out.values(), key=lambda x: x.get("started_utc") or 0, reverse=True)


@app.get("/live/trip/{trip_id}")
def live_trip(trip_id: str, request: Request) -> dict:
    t = _get_trip(request.app.state, trip_id, create=(LIVE_DIR / trip_id).is_dir())
    return {"summary": t.summary(), "finished": t.finished, "state": t.state, "files": t.files()}


@app.get("/live/trip/{trip_id}/file/{name}")
def live_trip_file(trip_id: str, name: str, request: Request):
    """raw.jsonl, rows_1s.csv, bins_50m.csv, result_50m.csv, stops.json, summary.json,
    live_feed.csv (the web Live page's CSV columns; written fresh for a running trip),
    dataset_50m.csv (everything combined per 50 m; a finished trip only)."""
    if not TRIP_ID_RE.match(trip_id) or name not in {
            "raw.jsonl", "rows_1s.csv", "bins_50m.csv", "result_50m.csv", "stops.json", "summary.json",
            "live_feed.csv", "dataset_50m.csv"}:
        raise HTTPException(404, "No such file")
    path = LIVE_DIR / trip_id / name
    if name == "live_feed.csv" and (LIVE_DIR / trip_id).is_dir() and not (
            path.is_file() and (LIVE_DIR / trip_id / "summary.json").is_file()):
        write_live_feed(LIVE_DIR / trip_id)
    if name == "dataset_50m.csv" and not path.is_file() and (LIVE_DIR / trip_id / "summary.json").is_file():
        write_dataset(LIVE_DIR / trip_id, request.app.state.track)  # trips finished before this file existed
    if not path.is_file():
        raise HTTPException(404, f"{name} is not written yet")
    return FileResponse(path, filename=f"{trip_id}_{name}")


@app.get("/live/trip/{trip_id}/report")
def live_trip_report(trip_id: str, request: Request) -> dict:
    """A recorded trip for the phone: summary, stops, speed and energy along the
    line (at most 500 points), the path, the files to download."""
    if not TRIP_ID_RE.match(trip_id) or not (LIVE_DIR / trip_id).is_dir():
        raise HTTPException(404, f"No live trip {trip_id}")
    state = request.app.state
    t = state.trips.get(trip_id)
    if t is not None:
        with t.lock:
            for f in (t._rows_f, t._bins_f):
                if f:
                    f.flush()
            rep = trip_report(t.dir, state.track)
            rep["summary"] = {**rep["summary"], **t.summary()}
            rep["stops"] = [{**x.as_dict(), "name": rep["station_names"].get(x.station, x.station)}
                            for x in t.stops]
            return rep
    return trip_report(LIVE_DIR / trip_id, state.track)


@app.post("/live/trip/{trip_id}/finish")
async def live_trip_finish(trip_id: str, request: Request) -> dict:
    """Close a trip now. A virtual train or replay that is still playing stops first."""
    state = request.app.state
    # a trip left open by a server restart is rebuilt from its folder
    t = _get_trip(state, trip_id, create=TRIP_ID_RE.match(trip_id or "") is not None and (LIVE_DIR / trip_id).is_dir())
    task = state.feeders.get(trip_id)
    if task is not None:
        task.cancel()
        try:
            await task  # waits for a packet already being handled
        except asyncio.CancelledError:
            pass
    return (await run_in_threadpool(t.handle, {"type": "finish"}))[-1]


@app.delete("/live/trip/{trip_id}")
async def live_trip_delete(trip_id: str, request: Request) -> dict:
    """Delete a finished trip: its folder with every file. A trip still recording
    (or a virtual train still playing) is refused: finish it first."""
    folder = LIVE_DIR / (trip_id or "")
    # only a folder right inside LIVE_DIR ("." and ".." pass the id pattern)
    if (not TRIP_ID_RE.match(trip_id or "") or trip_id.strip(".") == ""
            or folder.resolve().parent != LIVE_DIR.resolve() or not folder.is_dir()):
        raise HTTPException(404, f"No live trip {trip_id}")
    state = request.app.state
    t = state.trips.get(trip_id)
    finished = t.finished if t is not None else (LIVE_DIR / trip_id / "summary.json").is_file()
    if trip_id in state.feeders or not finished:
        raise HTTPException(409, "The trip is still recording: finish it first")
    if t is not None:
        with state.trips_lock:
            state.trips.pop(trip_id, None)
        t.close()
    await run_in_threadpool(shutil.rmtree, folder)
    return {"deleted": trip_id}


class VirtualRequest(BaseModel):
    start_station: str = Field(description="Station id to start at, e.g. BYQ")
    direction: Literal["up", "down"] = "up"
    end_station: str | None = Field(None, description="Last station; default the end of the line")
    run: str | None = Field(None, description="Timetable run id; its stops and times are used")
    speed: float = Field(10.0, gt=0, le=200, description="Replay speed (x real time)")
    seed: int = 1
    dwell_s: float = 30.0
    gnss_sigma_m: float = 3.0
    dropout: float = Field(0.02, ge=0, le=1)
    outlier: float = Field(0.01, ge=0, le=1)
    trip_id: str | None = None


class ReplayRequest(BaseModel):
    source_trip: str = Field(description="A trip folder with raw.jsonl")
    speed: float = Field(10.0, gt=0, le=200)
    trip_id: str | None = None


async def _feed(state, trip: LiveTrip, messages, speed: float):
    """Play messages into a trip on their own clock (t_utc_ms), `speed` times faster."""
    prev = None
    try:
        for msg in messages:
            t = msg.get("t_utc_ms") if isinstance(msg, dict) else None
            if t is not None and prev is not None and t > prev:
                await asyncio.sleep((t - prev) / 1000.0 / speed)
            if t is not None:
                prev = t
            await run_in_threadpool(trip.handle, msg)
        await run_in_threadpool(trip.handle, {"type": "finish"})
    finally:
        state.feeders.pop(trip.id, None)


def _start_feeder(state, trip: LiveTrip, messages, speed: float) -> None:
    if trip.id in state.feeders:
        raise HTTPException(409, f"Trip {trip.id} is already being played")
    state.feeders[trip.id] = asyncio.get_running_loop().create_task(_feed(state, trip, messages, speed))


@app.post("/live/virtual")
async def live_virtual(body: VirtualRequest, request: Request) -> dict:
    """Start a virtual train: noisy phone packets from any station, through the whole
    live pipeline (as from a phone), at `speed` x real time."""
    state = request.app.state
    tt, track = state.timetable, state.track
    if body.start_station not in track.station_by_id:
        raise HTTPException(422, f"Unknown station {body.start_station}")
    noise = Noise(gnss_sigma_m=body.gnss_sigma_m, dropout=body.dropout, outlier=body.outlier)
    tid = body.trip_id or f"virtual-{body.start_station}-{body.direction}-{uuid.uuid4().hex[:6]}"
    if body.run:
        run = tt.by_id.get(body.run)
        if run is None:
            raise HTTPException(422, f"Unknown run {body.run}")
        vt = VirtualTrain.for_run(track, tt, run, body.start_station, start_epoch=time.time(),
                                  dwell_s=body.dwell_s, noise=noise, seed=body.seed, trip=tid)
    else:
        vt = VirtualTrain(track, body.direction, body.start_station, end_station=body.end_station,
                          start_epoch=time.time(), dwell_s=body.dwell_s, noise=noise, seed=body.seed, trip=tid)
    trip = await run_in_threadpool(_get_trip, state, tid)
    _start_feeder(state, trip, vt.packets(), body.speed)
    return {"trip": tid, "stops": vt.stop_ids, "watch": f"/ws/watch?trip={tid}"}


@app.post("/live/replay")
async def live_replay(body: ReplayRequest, request: Request) -> dict:
    """Play a recorded trip's raw log into a new trip."""
    src = LIVE_DIR / body.source_trip / "raw.jsonl"
    if not TRIP_ID_RE.match(body.source_trip) or not src.is_file():
        raise HTTPException(404, f"No recording {body.source_trip}")

    def messages():
        with open(src) as f:
            for line in f:
                try:
                    m = json.loads(line)
                except json.JSONDecodeError:
                    continue
                m = m.get("msg", m)
                if m.get("type") != "finish":
                    yield m

    tid = body.trip_id or f"replay-{body.source_trip}-{uuid.uuid4().hex[:6]}"
    trip = await run_in_threadpool(_get_trip, request.app.state, tid)
    _start_feeder(request.app.state, trip, messages(), body.speed)
    return {"trip": tid, "watch": f"/ws/watch?trip={tid}"}
