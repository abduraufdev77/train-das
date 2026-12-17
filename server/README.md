# ERL inference server

FastAPI service that runs the continuous-target policy trained by `erl/rl/train.py`
on real-train data and shadows it with two NeTrainSim simulations:

- **rl**: driven by the policy's target (fraction of the speed limit). It starts where
  the real train is at departure, so a trip can start at any station.
- **driver**: the real train itself. Every simulated second it is put at the real
  train's position and speed with NeTrainSim's `sync` command (our fork, `../netrainsim`),
  so its energy is NeTrainSim's ER9E energy for the real train's movement.

Every `/predict` call is logged to SQLite with the policy output and both simulator states.

**To run it on a laptop for the experiment (Windows or macOS), follow [SETUP.md](SETUP.md):**
Docker builds the simulator, the server and the web app, and `docker compose up -d --build`
starts them.

The rest of this file is for development. NeTrainSim only runs on Linux, so on Windows
develop inside WSL.

## Run (WSL)

```bash
cd /mnt/d/projects/nuu/china-trains/dockerize
cp .env.example .env            # only if .env does not exist yet
.linux-venv/bin/pip install -r requirements.txt     # or: uv pip install --python .linux-venv/bin/python -r requirements.txt
.linux-venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
```

Interactive API docs: http://localhost:8000/docs (WSL forwards localhost to Windows).

Settings (`.env` or environment; relative paths are from `dockerize/`):

| Variable | Default |
|---|---|
| `MODEL_CHECKPOINT_PATH` | `checkpoints/policy_best.pth` (forward trip) |
| `MODEL_CHECKPOINT_PATH_RETURN` | `checkpoints/return/policy_best.pth` |
| `NETRAINSIM_BIN` | first found of `../netrainsim/build/…`, `../NeTrainSim/build/…`, `../NeTrainSim/build-linux/…` (`src/NeTrainSimConsole/NeTrainSim`) |
| `DATABASE_PATH` | `data/inference.db` |
| `SESSIONS_DIR` | `sessions` (simulator files and output, one folder per session) |
| `SESSIONS_KEEP_DAYS` | `7`: session folders older than this are deleted at start (0 keeps them) |
| `MAX_SESSIONS` | `4`: sessions that run at once; starting one more stops the oldest |
| `CORS_ORIGINS` | `*` (comma-separated origins allowed to call the API from a browser) |

The simulator build carries an absolute library path from the machine it was built on;
the server sets `LD_LIBRARY_PATH` (Linux) and `DYLD_LIBRARY_PATH` (macOS) to the binary's folder, where the core library is.

## API

### `POST /session`

| Field | |
|---|---|
| `trip` | `forward` (default) or `return`: picks the checkpoint and its deadline |
| `deadline_s` | optional; default `deadline_s` from the checkpoint's `run_config.json` (forward 7680, return 7560) |
| `session_id` | optional: the client's trip id (1-64 of `A-Z a-z 0-9 _ . : -`). If that session is running it is returned as it is, with `resumed: true`, so a client can call this again after a reconnect without losing the trip. Default: a random id. |
| `departure_epoch_s` | optional: departure time (unix s), trip time 0. Or call `POST /session/depart` when the train leaves. |

Builds the normalizer from the built-in files in `samples/route/` and
`samples/nodes_lonlat.csv`, measures the pace schedule (one full-speed
simulator trip, as in training, about 3 s) and starts both simulators with `-I`.
The trains file follows `trip`: `trains_forward.dat` (nodes 1 → 1499) or
`trains_return.dat` (1499 → 1), so distances count from the trip's own start.
Several sessions can run at once (`GET /sessions`); calls take `session_id`, and
without it use the newest. `GET /session` shows one, `DELETE /session` stops one.

`POST /session/depart?session_id=…` marks the departure (now, or
`departure_epoch_s`); a second call keeps the first time. Until then trip time is 0
and the simulators do not move.
The response includes `route`, the same geometry as `POST /route`.

#### The lon/lat file (`geo_file`)

- CSV/TSV with a header naming `lon` (or `lng`, `longitude`) and `lat` (`latitude`), and
  optionally `node_id`; headerless rows are read as `lon,lat` or `node_id,lon,lat`.
  A GeoJSON `LineString` (bare, Feature or FeatureCollection) also works.
- Rows with a node id that lies on the train's path pin that node to its route distance;
  points between are interpolated. Without ids the whole line is scaled to the route
  length (and reversed if it runs against the path).
- Segment lengths may differ from the links file, but the line's total length, measured
  on the WGS84 ellipsoid, must be within **50 m** of the route length, otherwise 400.
- `tools/nodes_to_lonlat.py` converts a UTM nodes file into this table;
  `samples/nodes_lonlat.csv` is the one for the training route (+30 m against the links file).

### `POST /route` (multipart form)

The same four files; checks them and returns the geometry without starting anything,
so a client can draw the route as soon as the files are chosen:
`route_length_m`, `geo_length_m`, `length_difference_m`, `mapping`, `line`
(`[{distance_m, lon, lat}]`), `stations` (`[{node_id, distance_m, lonlat}]`) and
`profile` (`[{start_m, end_m, speed_limit_mps, grade_perc}]`). `GET /session/route`
returns it for the running session.

```bash
curl -F trip=forward http://localhost:8000/session
```

### `POST /predict` (JSON)

```json
{"speed_mps": 12.4, "prev_speed_mps": 12.1, "longitude": 69.2299, "latitude": 41.2603, "time_s": 420}
```

| Field | |
|---|---|
| `speed_mps`, `prev_speed_mps` | current and previous real speed |
| `dt_s` | seconds between the two speeds (default 1); acceleration = difference / `dt_s` |
| `longitude`, `latitude` | current GPS position (WGS84 degrees) |
| `time_s` | seconds since departure; default: wall-clock time since the departure, 0 before it |
| `session_id` | the session to use; default the newest |
| `stochastic` | sample the policy instead of taking its mean (default false) |

What happens:

1. The GPS fix is projected onto the lon/lat line (searching near the last position
   first) and mapped to the distance along the route; `gps_offset_m` is how far the fix
   is from the line.
2. The 19 features are built and normalized exactly like `NeTrainSimEnv._state_to_obs`
   (table below). Step energy and notch come from the **driver** simulator, which
   mirrors the real train (the real train reports neither).
3. The policy gives `a` in [0, 1]. `a < 0.1` means coast (as in training).
4. Commands:
   - **rl** simulator: `{"target_frac": a}`, or `{"coast": true}` whenever the rl
     simulator's own train is faster than `a × limit` (+0.01 m/s), checked every simulated
     second: the "floor" rule the policy was trained with.
   - **rl** simulator, first simulated second only: `{"sync": ...}` at the real train's
     position and speed, with no acceleration (the trip may start mid-route).
   - **driver** simulator: one `{"sync": {"position_m", "speed_mps"}}` per simulated
     second. Between two calls the position and speed are interpolated linearly from the
     previous call's to this call's; the first sync places the train with no
     acceleration. The response's `driver.ratio` is real speed / limit (can exceed 1).
5. Both simulators are stepped together, one second at a time, until their clock reaches
   `time_s`. The response returns both states, the features and the commands, plus
   `lonlat` for the snapped real position and `rl.lonlat`, `driver.lonlat` for where each
   simulated train is.

Each simulator output also has `steps`: every second simulated by this call
(`t`, `position_m`, `speed_mps`, `energy_kwh` consumed so far, `lon`, `lat`, `command` as
the target fraction or `null` for coast). A client that concatenates them has the full
path of both simulated trains, however far apart its calls are.

### `POST /session/finish`

The RL simulator follows trip time, and the policy is paced for the deadline, so when
the real train arrives early the RL train is still on the way. This call (made by the
browser client when its test drive arrives, or by its "finish RL trip" button) lets the
policy drive its own simulator to the end of the route: one decision per simulated
second on the RL simulator's own state, with the same floor rule, as in training. It
stops on arrival or at 2 × deadline and returns `arrived`, `sim_time_s` and `rl.steps`.
The driver simulator is not advanced. It is logged as a `predictions` row with
`source = 'rl_finish'`.

`GET /predictions?limit=100` returns the logged calls of the active session, newest first.

### Features

| # | Feature | Normalized value |
|---|---|---|
| 0 | speed | `speed / (max_route_limit / 0.95)` |
| 1 | position | `distance / route_length` |
| 2 | grade | `grade / max_abs_route_grade` (sign follows the direction of travel) |
| 3 | curvature | unchanged |
| 4 | step energy | driver simulator's (real train's) last-second consumption `/ 1.5` |
| 5 | speed limit | `limit / 22.22` (lowest under the train, as the simulator applies it) |
| 6 | elapsed time | `min(time_s / deadline, 2)` |
| 7 | pace lag | `max(0, schedule(time_s) - distance) / route_length` |
| 8 | acceleration | `/ 2` |
| 9 | notch | driver simulator's (real train's) `notch / max(1, notch_max)` |
| 10-12 | grade ahead 0.5/1/2 km | mean grade `/ max_abs_route_grade` |
| 13-15 | limit ahead 0.5/1/2 km | lowest limit `/ 22.22` (0 if the route ends inside the window) |
| 16 | next stop | `min(distance to next station or route end, 10 km) / 10 km` |
| 17-18 | previous target, coast flag | unchanged |

NeTrainSim reads the tip's link before it moves the train each second, so its reported
grade, curvature, limit and next station describe where the train was one second earlier.
The normalizer reads those features at `distance - speed × 1 s` to match what the policy
saw in training (`REPORT_LAG_S` in `route.py`).

### Database

`data/inference.db` (SQLite): `sessions` (one row per `POST /session`) and `predictions`
(inputs, distance, the 19 features, raw and final policy output, both commands, both
simulator states, and every simulated second of the call in `rl_sim_steps` and
`driver_sim_steps`, all as JSON; `source` is `gps` or `rl_finish`). Older databases get
the new columns added on start.

## Live trips (phone app)

The phone streams its sensors to `ws://<laptop>:8000/ws/phone`; the server works out
where the train is, records the trip and sends back a state message every second.
The code is in `live/`; the line, timetable and model plan come from the web app
(`../web/public/data`, set by `LIVE_DATA_DIR`), so both use the same data.

**Messages (schema v1, `docs/live-app-plan.md` §5).**
- First `{"type":"hello","trip":"<id>"}`. The answer is `{"type":"ack","seq":N}`: every
  packet up to N is stored, so the phone resends from N+1. A trip id that exists
  continues; nothing starts over on a reconnect.
- `sensors` packets (10 per second): `seq`, `t_utc_ms`, `gnss` (when there is a new
  fix), `imu` (50 Hz accelerometer), `baro_hpa`. Each gets an ack; duplicates are
  dropped.
- `start_trip` (optional: `direction`, `run`, `mode`, `phone_from_front_m`),
  `mark_station`, `finish`, `ping`.
- `finish` closes the trip and writes the result files; the answer is
  `{"type":"finished","by":"driver"}`. The phone sends it only after its whole
  backlog. After that, packets are acked but not used, and a `hello` for the trip is
  answered with `finished`, so a phone that comes back later stops.
- The trip also ends by itself (`"by":"arrival"`) when the train has stood 60 s at the
  run's last station (with no run: the end of the line in its direction), after it
  left another station. A stop on the way never ends it.
- The server sends `state` once a second of data time: position, speed, limit, next
  stop with its scheduled departure, the advice as shown to the driver, energy,
  stops so far, the station where the trip will end, and health.
- A timetable run is taken only if it departs within an hour; otherwise the trip has
  no run (no departure times) until one is chosen.

**What happens to a trip.**
- The raw log `raw.jsonl` is written before anything else. A trip folder that has
  one is rebuilt from it after a restart.
- Start anywhere: the first position needs 5 fixes that agree with each other and
  with GNSS speed, under 50 m from the track. A train standing at a station gets the
  next departure from that station in the timetable; the direction is confirmed
  once it has moved 50 m.
- An along-track Kalman filter (position, speed, acceleration) uses GNSS position and
  speed and the phone's accelerometer (gravity and the train's axis are learned on
  the way). Fixes more than 30 m off the track or far from the filter are rejected;
  8 rejected fixes that agree with each other, anywhere on the line, relock the
  filter there. A standing train holds its position. After a minute without a fix
  the speed is held (no accelerometer, no acceleration guess), never above 144 km/h.
- The model runs every second through a session of its own (`<trip>-up/down`): the
  real train is mirrored in NeTrainSim (`sync`), the RL train starts where the real
  train was. The policy's trip time counts from the run's scheduled departure at its
  origin, scaled so the run's scheduled time equals the trained deadline.
- The driver sees a new number at most every 5 s and only on a change of 3 km/h or
  more; a mode change or a lower limit ahead shows at once.
- The model knows no stations, so the approach to each stop is the system's, as in
  the web simulator: once braking at 0.5 m/s² must begin (braking distance + 5 s +
  50 m reach the platform of the next stop of the run), a braking curve to the
  platform replaces the model's number (`mode: "approach"`, `sys: true`) until the
  train stands; after departure the model advises again. The model still runs: its
  own number stays in `rows_1s.csv` (`advice_kmh`), the one shown in `shown_kmh`.
- With the link down the phone keeps every sample and resends it after; the server
  works those seconds out in order, so the files are complete. Their advice was never
  on the screen (the phone shows it as paused after 3 s without a fresh state), so
  `shown_kmh` stays empty for a sample that came more than 3 s later than usual;
  `late_s` says by how much (measured from the smallest delay seen, so the phone's and
  the laptop's clocks need not agree). A record-only trip has no `shown_kmh` at all.

**Files** in `data/live/<trip>/` (`LIVE_DIR`), also at `GET /live/trip/<trip>/file/<name>`:

| File | Contents |
|---|---|
| `raw.jsonl` | every message as received |
| `rows_1s.csv` | one row per second: position, speed, advice, energy, GPS quality |
| `bins_50m.csv` | one row per 50 m bin (chainage from Toshkent-Janubiy): time in/out, speeds, energy, stops, GPS fixes, barometric height change |
| `result_50m.csv` | the bins in the `result_50m` columns, `ref_*` from the model plan |
| `live_feed.csv` | one row per second in the columns of the web Live page's download: `time_s, lon, lat, gps_offset_m, distance_m, speed_kmh, limit_kmh, rl_*, driver_*` |
| `dataset_50m.csv` | the trip's one combined file ("Download all data" in the app), a row per 50 m in travel order: where and when, the line (limit, gradient, curve, height), the real train from GPS and phone sensors (speeds, acceleration, GPS quality, stops), its NeTrainSim energy, the model's live advice, the model's own NeTrainSim train on the same 50 m (`rl_*`), `excess_kwh` (real minus model, motor energy) and the plan made before (`plan_*`). Written when the trip finishes; built on first download for older trips |
| `stops.json`, `summary.json` | stops with arrival vs scheduled departure; totals |

**Other endpoints.**
- `GET /live/trips` (newest first, with each trip's summary), `GET /live/trip/<trip>`.
- `POST /live/trip/<trip>/finish` closes a trip now. A virtual train or replay that is
  still playing stops first; a trip left open by a server restart is rebuilt from its
  folder and closed.
- `DELETE /live/trip/<trip>` deletes a finished trip: its folder with every file. A trip
  still recording, or a virtual train still playing, answers 409 (finish it first).
- `GET /live/trip/<trip>/report`: summary, stops with names, up to 500 points along
  the trip (`km`, speed, limit, advice, energy of the train and of the model) and the
  path, for the phone's trip report.
- `WS /ws/watch?trip=<trip>`: the state messages, for the web app or a second screen.
- `POST /live/virtual` `{"start_station":"BYQ","direction":"up","speed":20}`: a virtual
  train with noisy GNSS, accelerometer and barometer, through the whole pipeline.
  With `"run":"up_0746"` it keeps that run's stops and times.
- `POST /live/replay` `{"source_trip":"<trip>","speed":10}`: play a recording again.

## Tests

Session handling, directions and trip time, with a stand-in for NeTrainSim
(`tests/fake_netrainsim.py`), so no simulator build is needed:

```bash
python3.14 -m venv .venv && .venv/bin/pip install -r requirements.txt pytest
.venv/bin/python -m pytest tests -q
```

`tests/test_live.py` drives the live pipeline with the virtual train: a start at
every station in both directions, a start between stations, noisy GNSS with
dropouts, outliers and a 60 s tunnel, a dropped connection with resends, a laptop
restart in the middle of a trip, the timetable run and the WebSocket server.

If a simulator process dies during `/predict`, the response carries `sim_error`
and the advice goes on; the simulated trains stop there (NeTrainSim cannot be put
back where it was yet), and `/session/finish` answers 503.

### Against NeTrainSim (WSL)

```bash
R=../train-routes/tash-khodji/netrainsim_v2
# the normalizer against erl/rl/train_env.py on a full simulated trip
.linux-venv/bin/python tests/check_normalizer.py --nodes ../data/nodesFile_24_stations.dat \
    --links $R/linksFile_v2_fixed_speed.dat --trains $R/trainsFile_rl.dat
# end to end against a running server: replays a simulated trip as the "real" train
.linux-venv/bin/python tests/replay.py --nodes ../data/nodesFile_24_stations.dat \
    --links $R/linksFile_v2_fixed_speed.dat --trains $R/trainsFile_rl.dat --geo samples/nodes_lonlat.csv
```

## Test scenarios (for reviewers)

`scenarios/` holds ready-to-run checks. Run them from WSL / Linux in `dockerize/`:

```bash
bash scenarios/run_all.sh        # starts a server on :8000 if none is running, runs all, stops it
bash scenarios/03_full_trip_forward.sh   # or one at a time, against a running server
```

| Script | What it checks |
|---|---|
| `01_start_session.sh` | upload route files; prints route length, deadline, scales, first sim states |
| `02_single_predict.sh` | one `/predict` at the first node, 30 s in: features, policy output, both sim states |
| `03_full_trip_forward.sh` | replays a whole simulated trip (~1,370 calls); all logged, driver sim never coasts |
| `04_return_trip.sh` | return-trip checkpoint and deadline, 300 calls |
| `05_overspeed_driver.sh` | real speed 1.2 × limit: driver ratio > 1, driver command clipped to 1.0, never coast |
| `06_normalizer_check.sh` | no server: the normalizer against `erl/rl/train_env.py` on a full trip |
| `07_errors.sh` | 400 bad file, 409 no session / wrong session, 422 bad input |
| `08_inspect_db.sh` | sessions in the database and the last predictions with both sim states |

Route files default to the china-trains layout (`../data`, `../train-routes/...`).
Override with `NODES`, `LINKS`, `TRAINS`, `TRAINS_RETURN`, `URL` or `PYTHON`, e.g.
`URL=http://127.0.0.1:9000 bash scenarios/07_errors.sh`. Scenario 6 also needs the
`erl/` checkout next to `dockerize/`.

## Browser client

`train-das/web` (branch `feat/live-api-client`) has a **Live** page for this API: pick the four
files (checked in the browser, then drawn as soon as `POST /route` accepts them), start a
session, and feed positions from the device GPS or from a built-in test drive along the
route. Every `/predict` response drives the map (real train, rl sim, driver sim), the
speed and energy charts and the response log.

### Run the server and the web app together (WSL)

1. Make sure `train-das` sits next to `dockerize` and is on the `feat/live-api-client` branch:
   ```bash
   cd /mnt/d/projects/nuu/china-trains/train-das && git checkout feat/live-api-client
   ```
2. Start both with one command:
   ```bash
   cd /mnt/d/projects/nuu/china-trains/dockerize
   bash run_live.sh
   ```
   The first run downloads the web app's libraries (about a minute). The server then takes
   about a minute to load the model. Wait for `Ready.`
   If Node.js is missing, the script prints the one-line command that installs it.
3. Open **http://localhost:5174** in your Windows browser. The page opens on the Live tab.
4. Check that the badge in the top right says *server online*. If not, the "Server URL"
   box should read `http://localhost:8000`.
5. Choose the four files. For the training route:
   - Nodes: `data/nodesFile_24_stations.dat`
   - Links: `train-routes/tash-khodji/netrainsim_v2/linksFile_v2_fixed_speed.dat`
   - Trains: `train-routes/tash-khodji/netrainsim_v2/trainsFile_rl.dat`
   - Lon/lat table: `dockerize/samples/nodes_lonlat.csv`

   Each gets a green tick, then the route appears on the map.
6. Press **Start session** (a few seconds), then **Test drive** to replay a train along the
   route (10x time by default), or **Device GPS** on a phone or laptop with GPS.
7. Press **Ctrl+C** in the WSL terminal to stop both. Logs are in `dockerize/logs/`.

Device GPS only works on `localhost` or over https, so for a phone on the train you need
to serve the page over https; the test drive needs neither.
