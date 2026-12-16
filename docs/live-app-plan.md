# Live driver app and laptop service: plan

Status: draft v2, 2026-12-16. Nothing here is built yet.

**Decisions taken on 2026-12-16:**
- The ERL inference server is copied into this repository and fixed here; we own the whole system.
- One phone app, written in React Native, does both real-trip data collection and simulation. It carries the full train-das simulator UI.
- The app keeps running in the background; its connection to the laptop must survive the app being closed or the screen going off.
- A recording can start at any station on the route, or between stations.
- There are no raw GPS logs from the October trip; the first real recording will be our own.

## 1. Goal

One phone app with two modes:

- **Real trip.** The phone rides in the cab of the ER9E. It records GPS, barometer and IMU, and streams them to a service on a laptop. The service:
  - works out where the train is;
  - asks the RL model for the advised speed;
  - keeps the timetable;
  - computes the real train's energy;
  - sends the live numbers back.

  The phone shows them in the train-das driver display. Everything is also stored per 50 m of route.
- **Simulation.** Same app, same display, no train. The service drives a virtual train, or replays a recorded trip, and sends the same live numbers.

Every real trip leaves a complete raw recording that can be replayed through the same service as if it were live. This is how the pipeline is tested before the pilot.

## 2. Why a phone

The current Live page (`feat/live-api-client`) runs in a laptop browser and takes the laptop's position. Laptops have no GPS chip, and browsers hide the barometer and stop GPS in the background. A phone has a real GNSS receiver, a barometer and an IMU, and a native app can keep reading them with the screen off. The policy, NeTrainSim and the sensor fusion stay on the laptop, as in the telemetry paper.

## 3. What is wrong today

### 3.1 The Live tab (seen on 2026-12-16)

| What the screen shows | Why |
|---|---|
| Real train at km 5.17 after 44 s, but both simulated trains at km 0.23 and 0.35 | Both NeTrainSim trains always start at km 0, wherever the real train is. Starting mid-route is not supported. |
| Real speed 95 km/h on a 70 km/h stretch | Raw browser/phone GPS speed with no filtering. |
| Real train standing (0 km/h, km 6.07) for 3 minutes, but RL kWh climbs from 9.4 to 23.0 | The RL train is a separate simulated train still driving its own trip. |
| Driver kWh stays at 16.6 while standing | The driver train is told "0.1 % of the limit" and crawls. |
| "RL sim uses 6.2 kWh less than the driver sim" | This compares two simulated trains. Neither is the real train. |

**How "real" energy is computed now.**
- It is a NeTrainSim number, but not for the real train.
- The "driver sim" is a second NeTrainSim train, told every call to hold the real speed as a share of the speed limit at *its own* position.
- It is never moved to the real train's position or speed, so it drifts away within minutes.
- NeTrainSim's interactive mode cannot set a train's position or speed. It only accepts a target speed, a share of the limit, or "coast".

### 3.2 The inference server (`newuu-se/erl-inference-server`, branch `feat/sim-inference-server`)

Read, not run. Line numbers refer to that branch.

1. **The return trip uses the forward trains file.** `SESSION_ROUTE_FILES` hard-codes `trains_forward.dat` (main.py:76).
2. **Two of the 19 model inputs come from the unsynced RL train.** Step energy (input 5) and traction notch (input 10) are not the real train's (main.py:434-442).
3. **Time starts at `POST /session`, not at departure.** Waiting on the platform counts as trip time.
4. **GPS is used raw.** There is no accuracy check, no smoothing, no rule against moving backwards and no stop detection. The route line is the simulator's node coordinates, not surveyed track.
5. **The timetable is one deadline** (7680 s up, 7560 s down). There are no per-station departure times, and every station's dwell is 0 in `nodes.dat`.
6. **One global session and no authentication.** A reconnect that calls `POST /session` kills the running trip.
7. **A NeTrainSim crash is permanent** (the server answers 500 until restarted).
8. **Long blocking steps happen under a lock.** Paths are hard-coded for WSL/Linux, session folders are never cleaned, and the tests use perfect positions only.

**What is kept:**
- the policies (`checkpoints/`);
- the 19-value observation code (`route.py`, checked against training by `tests/check_normalizer.py`);
- the NeTrainSim interactive driver (`simulator.py`);
- the Docker setup.

The policy was trained with **one decision per simulated second** (`/finish` and `check_normalizer.py` both step it once per second). The "every 15 s" in the press release is not what the code does.

### 3.3 The existing Android app (`app-release.apk`)

This is what reverse engineering shows. The app is Flutter AOT, so there is no Dart source; this comes from the manifest, library paths and strings.

- **Package:** `com.example.train_logger`. Code paths: `models/{log_record, station_event, tracking_session}`, `services/{tracking, location, stop_detector, storage, export}`, and the screens `home`, `dashboard`, `map`, `station_list`, `tracking_controls`.
- **Libraries:** `geolocator` with an Android foreground service (`ACCESS_BACKGROUND_LOCATION`, `FOREGROUND_SERVICE_LOCATION`, `WAKE_LOCK`, a notification), plus `flutter_map`, `riverpod` and `share_plus`.
- **What it records:**
  - GPS fixes, saved to `train_log_records.jsonl`: `timestamp`, lat, lon, `altitude`, `altitude_accuracy`, `accuracy`, `heading`, `heading_accuracy`, speed, `speed_accuracy`.
  - The first record needs 50 m of travel ("Start tracking and travel 50 m"), so it most likely uses a 50 m distance filter.
  - A stop detector ("Stopped since …").
  - Station events, marked by hand with "Mark Station" or found automatically, with dwell.
  - CSV export through the share sheet.
- **What it lacks:** barometer, IMU, any link to a server, RL advice and the route model. It is a GPS logger only.

**Ideas to reuse:**
- the foreground-service setup;
- writing to a temp file and then the JSONL (it survives crashes);
- marking stations by hand as a fallback.

A 50 m distance filter is too coarse for us. We record every fix at 1 Hz and cut the route into 50 m pieces on the laptop.

## 4. Architecture

```
┌──────────── phone: React Native app (Android first) ───────────────┐
│ Native module (Kotlin), runs in a foreground service:              │
│   GNSS 1 Hz · barometer · accelerometer/gyro 50 Hz                 │
│   raw recorder (always on) · WebSocket client with resend buffer   │
│ JS/React Native UI: train-das screens ported from web/             │
│   (simulator, driver display, map, report, settings)               │
└────────────────────────────────────────────────────────────────────┘
          phone hotspot; the laptop joins it (and gets internet)
┌──────────── laptop: train-das server (Docker) ─────────────────────┐
│ server/  (forked ERL server, fixed, plus the live pipeline)        │
│   sources: phone · replay of a recording · virtual train           │
│   locate: start anywhere, map matching, along-track Kalman filter  │
│   timetable: per-station departures, on time = by departure        │
│   energy: real train through NeTrainSim (sync command, §6.5)       │
│   advice: policy 1 Hz on the real train's state, held for display  │
│   storage: raw JSONL + 1 s rows + 50 m bins (SQLite)               │
│ netrainsim/ (our NeTrainSim fork, git submodule, GPL-3.0)          │
└────────────────────────────────────────────────────────────────────┘
```

### 4.1 Repository layout

```
train-das/
  web/         existing simulator (Vercel), gets a live data source
  app/         React Native app (new)
  server/      Python service: forked ERL server + live pipeline (new)
  netrainsim/  git submodule -> our fork of newuu-se/NeTrainSim
  generator/   existing Python data tools
  docs/
```

- `server/` starts as a copy of `erl-inference-server` at commit `7354350`, with the source recorded in `server/UPSTREAM.md`.
- That repository has no license file; the ERL team agreed on 2026-12-16 to keep it in the public train-das repository.
- NeTrainSim is GPL-3.0. Our fork stays public and GPL; it is linked as a submodule, not copied.

### 4.2 The phone app

- **React Native with a native Android module.** The JS layer can be paused in the background, so everything that must keep running lives in Kotlin inside a foreground service (type `location`): sensors, recorder and WebSocket. The JS UI only subscribes to it.
  - The service keeps running when the app is swiped away or the screen is off.
  - It holds a partial wake lock while a trip is running.
  - It shows a notification with the status (recording, connected, next stop) and a Stop button.
  - It asks once to be excluded from battery optimisation (Xiaomi/Samsung kill services otherwise), with a help screen per brand.
  - It restarts itself after the system kills it (`START_STICKY`, then it resumes the same trip file).
- **The connection never loses data.**
  - Every packet has a sequence number and is written to disk first.
  - The WebSocket reconnects with backoff (1, 2, 5, 10 s).
  - On reconnect it resends everything after the last sequence number the laptop acknowledged.
  - A ping every 5 s; a link with no answer for 15 s is treated as dead.
  - The laptop's trip continues, keyed by trip id, so a reconnect is never a new session.
- **UI: the train-das screens rebuilt in React Native.** The engine (`web/src/engine/*`, plain TypeScript) and the store logic are shared as they are. Screens are re-done with React Native components:
  - MapLibre React Native for the map, with offline tiles for the 75 km corridor;
  - Victory Native or Skia for the charts.

  Simulation mode runs the same engine on the phone with no laptop needed, as the website does now. Live and replay modes take their state from the laptop.
- **Modes:**
  - *Real trip:* record and stream; show advice.
  - *Record only:* advice hidden from the driver, for the first rides.
  - *Simulation:* on the phone.
  - *Replay:* a recorded trip, run through the laptop.

## 5. Messages

**Phone → laptop: one packet every 100 ms.**

```json
{"type":"sensors","v":1,"trip":"2026-12-20T07-41-up","seq":1234,"t_mono_ms":5120334,"t_utc_ms":1797400000150,
 "gnss":{"t_fix_ms":1797400000000,"lat":41.311081,"lon":69.279737,"alt_m":455.2,
         "acc_h_m":3.2,"acc_v_m":6.0,"spd_mps":13.89,"spd_acc_mps":0.4,"bearing":84.5,"sats":17},
 "baro_hpa":962.45,
 "imu":[{"dt_ms":0,"ax":0.02,"ay":-0.15,"az":9.81,"gx":0.001,"gy":-0.002,"gz":0.045}],
 "device":{"battery":0.81,"charging":true}}
```

- `gnss` appears only when there is a new fix.
- All times are the phone's clocks.

**Phone → laptop: control messages.**
- `hello` (trip id, last acknowledged sequence number)
- `start_trip` (mode, direction if known, phone position in the train in m from the front)
- `mark_station` (manual fallback)
- `finish`
- `ping`

**Laptop → phone:** an `ack` (last sequence number stored), then a `state` message every 1 s.

```json
{"type":"state","v":1,"t":1797400001,"mode":"real","trip":"2026-12-20T07-41-up","service":"07:46 up",
 "where":{"chainage_m":12840,"bin":256,"lat":41.33,"lon":69.31,"offset_m":4.1,"quality":"good",
          "at_station":null,"prev_station":"TSH","next_station":"SHB"},
 "speed_kmh":52.3,"accel_mps2":0.12,"limit_kmh":60,
 "next_stop":{"id":"SHB","dist_m":1420,"dep":"08:14","time_to_dep_s":185,"status":"ahead","delay_s":0},
 "advice":{"target_kmh":48,"mode":"power","held_s":3,"ok":true},
 "energy":{"real_kwh":131.2,"rl_kwh":118.4},
 "health":{"gps":"ok","model":"ok","latency_ms":38,"recording":true}}
```

The display reads only this object. It does not care whether the data comes from a real trip, a replay or a virtual train.

## 6. Server pipeline

### 6.1 Ingest
- Store every packet to the raw log before anything else.
- Drop duplicate sequence numbers and acknowledge what was stored.
- Packets that arrive late after a gap are processed in time order.

### 6.2 Locate, including starting anywhere

- **First fix.** Search the whole route line (`route.json`, 10 m steps) for the nearest point. Accept it only if:
  - accuracy is under 20 m;
  - the point is under 50 m off the track;
  - a few consecutive fixes agree.

  The phone shows "Finding position…" until then.
- **At a station or between stations.**
  - *At station X:* within X's platform zone (station chainage ± half the platform, about 150 m) and standing.
  - *Between X and Y:* anywhere else, with the distance to Y.
- **Direction.**
  - Taken from the chosen service if there is one. Otherwise from the first 50 m of movement: chainage rising means up (Toshkent-Janubiy → Xo'jakent).
  - Until the train moves, a train standing at a station takes the direction of the next departure from that station in the timetable.
- **Service.** The tashtrans timetable entry that leaves this station in that direction nearest to now (the driver can change it). Trip time and lateness count from that station's departure, not from pressing Start.
- **After the start.**
  - Map matching searches only near the filtered position.
  - Fixes are rejected if they are inaccurate, more than 30 m off track, or imply an impossible speed.
  - The filtered position may not move backwards while the speed is positive.
  - The position is shifted to the front of the train (the phone's place in the train is set at start).

### 6.3 Along-track Kalman filter
- State: chainage, speed and acceleration.
- Measurements: GNSS position (1 Hz), GNSS speed, and IMU longitudinal acceleration (50 Hz). The phone's axes are calibrated while standing; the longitudinal axis is found from the first acceleration.
- Standstill: speed under 0.5 km/h with a quiet IMU snaps the speed to 0 and holds the position. This removes drifting at platforms.
- Output: every 1 s, plus a quality flag.

### 6.4 50 m bins

The route is cut into the same fixed 50 m grid as `result_50m` and `rl_plan.json`: 1498 bins (the last one 40 m), numbered from Toshkent-Janubiy whatever the direction. A trip that starts at station 9 fills bins from there on, and its bins line up with every other trip and with the model's plan.

Each bin row holds:
- trip, direction, bin;
- time in and time out (so the time spent in the bin);
- speed in, out, mean, min and max;
- mean acceleration;
- real energy (traction, regenerated, net);
- RL advised speed and coast flag;
- speed limit;
- GPS quality and number of fixes;
- barometric height change;
- whether the train stopped in the bin, at which station, and how long;
- a `partial` flag for the first and last bins.

Export uses the `result_50m` columns, so the web simulator can open a recorded trip as a "real trip" exactly like the October file.

### 6.5 Energy of the real train, through NeTrainSim

We now own a NeTrainSim fork, so we add one interactive command:

```json
{"sync": {"position_m": 12840.0, "speed_mps": 14.53, "dt_s": 1.0}}
```

It moves the train to the real position and speed, works out the force needed for that speed change (traction or braking), and returns that step's energy from NeTrainSim's own ER9E model.

- **The real train.** A NeTrainSim train synced every second gives "real" energy from NeTrainSim's own model, as the team expected the Live tab to do.
- **Starting mid-route.** The same command places the simulated trains at the real start position.
- **"What would the model do from here".** The RL train can be synced to the real train at any time, for example at each station, so the comparison does not drift.
- **Check.** Running the October speed profile through `sync` should give the 864.9 kWh of `energy_per_50m_oct-2026.xlsx`, within about 1 %.

**Status, 2026-12-16.** `sync` is built in our fork (`netrainsim`, branch `train-das-sync`), and the server's driver simulator now mirrors the real train with it.

| Check | Result |
|---|---|
| A NeTrainSim run replayed through `sync` | 63.41 vs 63.61 kWh over 6.1 km (−0.3 %) |
| Start mid-route, drive on, move back, jump to the end | works; process exits cleanly at the end |
| October up, real speeds per 50 m, one sync per second | 831.4 vs 864.9 kWh (−3.9 %) |
| October down | 503.7 vs 565.0 kWh (−10.9 %) |

| The RL model's own run (per 50 m), up | 724.2 vs its 702.7 kWh (+3.1 %) |
| The RL model's own run, down | 267.8 vs its 131.2 kWh (+104 %) |

`energy_per_50m_oct-2026.xlsx` is NeTrainSim's energy for prof. Sirojiddin's data, recorded on the live train. 50 m speed rows are too coarse to rebuild energy exactly: small errors in acceleration add up, and on a trip with much coasting (RL, down) they double the result. With the same method on the same track, up gives real 831.4 vs RL 724.2 kWh (12.9 % less). The presentation's 18.8 % compares 864.9 (oct-2026 track, NeTrainSim's own driving) with 702.7 (RL track). The live system records every second, so its energy will be far more exact than this 50 m reconstruction.

The October gap grows evenly along the line, so it is a difference of method or input, not one bad stretch. The xlsx was made on the 75.0 km "oct-2026" track, and we do not know how its speeds were fed to NeTrainSim. To close the gap we need the script or settings that produced `energy_per_50m_oct-2026.xlsx` (track files, trains file, time step, how speeds were applied).

Also fixed on the way: `Network::getPreviousNodeByDistance` read past the end of the path when the train was exactly at its end.

Fallback if the fork takes too long: compute the same physics in Python (`generator/physics.py`, checked against NeTrainSim on the same speed profile).

### 6.6 Advice and how often it changes

- The policy runs **once per second**, as it was trained, on the real train's filtered state. Energy and notch come from the synced NeTrainSim train, not from a drifting one.
- The driver sees a **new number at most every 5 s**, and only when it moved by 3 km/h or more, or when the mode changed (power / coast / brake). A lower speed limit ahead or a coast order shows at once.
- If the policy should really decide only every 5 s, it has to be **retrained** with 5 s steps (the action held for 5 environment steps). Feeding a 1 s policy every 5 s without retraining puts it on inputs it never saw: its "previous target" and acceleration values change.

### 6.7 Timetable
- Per-station departures from tashtrans 11.2026.
- A stop is on time if the train arrives by its departure time; waiting until departure is fine.
- The server reports time to departure, ahead/late and delay for the next stop, plus a list per stop.
- The policy's single deadline input is set to the scheduled arrival time at the last station of this service.

### 6.8 Sources
- `phone`: the WebSocket feed.
- `replay`: a raw recording at 1–20× speed.
- `virtual`: a simulated train (our physics) following the advice or a driver style, which produces noisy sensor packets.

All three go through steps 6.1–6.7.

### 6.9 Fixes to the copied server
- the trains file per direction;
- sessions keyed by trip id and resumable;
- time counted from departure;
- NeTrainSim restart on crash;
- no long work under locks (one worker per trip);
- paths from settings (macOS, Linux, Docker);
- old sessions cleaned up;
- tests with noisy GPS, gaps, platform jitter and starts at every station.

## 7. Steps

1. **Bring the code in (1–2 days).**
   - Copy the ERL server into `server/`.
   - Fork NeTrainSim on GitHub and add it as a submodule.
   - Freeze message schema v1.
2. **Server core with `replay` and `virtual` (1–2 weeks).**
   - Ingest, start anywhere, map matching, Kalman filter, 50 m bins, timetable, and the §6.9 fixes.
   - Done when a synthetic noisy trip that starts at any of the 24 stations gives the right station, direction, bins and stop times.
3. **NeTrainSim `sync` (1 week).** Done when the October profile gives 864.9 kWh ±1 %, and the RL train can be started at any station.
4. **Advice (3–5 days).** Policy at 1 Hz on real state; display hold; failure handling. Compare with `rl_plan.json` on replays.
5. **Phone app (3–4 weeks).**
   - First the Kotlin foreground service, recorder and WebSocket. Test background survival: screen off, app swiped away, network drop, 2.5 h on battery and on charge.
   - Then the React Native UI, with the shared engine and the simulation mode.
6. **Web:** a "live" data source and opening recorded trips (3–5 days).
7. **Field tests:**
   - walk and car tests;
   - a train ride in record-only mode;
   - the pilot agreed with Uzbekistan Railways.

## 8. Open questions

1. Which license should train-das carry (it has none yet, so others may read the code but not reuse it)?
2. Should the policy be retrained for 5 s decisions, or keep 1 s decisions with the 5 s display hold (§6.6)?
3. Which phone, where is it mounted in the cab, and is there power for the whole trip?
4. Pilot rules: does the driver see the advice from the first ride, or only after a record-only ride?
5. iOS: needed for the pilot, or Android only for now?
