# train-das: driver advisory simulator for the Toshkent-Janubiy → Xo'jakent line

A driver advisory system (DAS) for the suburban electric train (*elektrichka*) from Toshkent-Janubiy to Xo'jakent, with:

- a **web simulator** that shows the driver the advised speed and scores every trip in energy;
- a **dataset generator** that builds the route model and simulates trips for model training;
- an **import of the ERL reinforcement-learning model's output**, which is the default source of the advised speed.

The advice is refreshed every 5 s (about every 50 m). At every station and at the end of the trip the simulator reports how much energy was used and how much it would have been with the advice followed.

Repository: https://github.com/abduraufdev77/train-das

## Quick start

You need **Node.js 18+**. Python is only needed to regenerate the data, not to run the app.

```bash
git clone https://github.com/abduraufdev77/train-das.git
cd train-das/web
npm install
npm run dev
```

Open http://localhost:5174. The app reads only `web/public/data/`, which is already in the repository. The base map (OpenFreeMap) needs an internet connection. `npm run build` makes a static site in `web/dist/` that any web server can host.

### Regenerating the data

Python 3.9+ with the standard library only (no `pip install`). All raw sources are in `data/raw/`, so no internet is needed. Run from the repository root, in this order:

```bash
python3 -I generator/build_route.py .   # route: geometry, stations, gradient, speed limits
python3 -I generator/sim.py .           # timetable + DAS + driver models + physics -> trips (~2 min)
python3 -I generator/validate.py .      # physical and logical checks
python3 -I generator/export_web.py .    # copy route, rolling stock and timetable to web/public/data/
python3 -I generator/import_rl.py .     # RL model output -> web/public/data/rl_plan.json + health report
python3 -I generator/doc_example.py .   # numbers for docs/calculations.html
```

## The app

React + TypeScript + Vite + MapLibre, laid out like a mobile app.

- **Simulator.** A navigation-style map (OpenFreeMap, 3D buildings) with the camera behind and above the train. Each station has a small card with its departure time and distance. The map can be panned and zoomed; after 3 s without input the camera returns to the train.
  - The **advice card** shows the advised speed in a large number and the gap to the current speed ("At the advised speed", "5 km/h above advised"). It gives no instructions: the driver sees both speeds and decides.
  - Below: a speedometer, the speed limit, the next stop (distance, departure time, punctuality) and the energy so far: used, with advice, and the difference. "Details" opens the speed chart of the current leg and the energy chart.
  - At every stop a section report shows the energy of that leg.
- **Report.** Energy and efficiency for the trip: total, with advice, saving potential, station-by-station comparison, speed profile and the stretches where the driver deviated from the advice.
- **Settings (administrator).** Edit departure times, add or remove services, change dwell times, export/import JSON. Times that cannot physically be met are marked red.
- **Two languages.** The interface is in Uzbek and English (English by default). The language is switched at the top of Settings and remembered on the device. Texts are in `web/src/lib/i18n.ts` and `web/src/lib/infoTexts.ts`.
- **The simulation runs in the browser.** `web/src/engine/` is a TypeScript port of the Python generator (physics, planner, driver models). One trip takes 0.1–0.3 s, so a timetable change shows at once. Keep the two copies in sync.

How every number is calculated is explained in [docs/calculations.html](docs/calculations.html).

## 1. Sources

| Source | What was taken | Notes |
|---|---|---|
| Project brief `Toqimachi_Xojikent_Elektropoyezd_Malumotlari.docx` | Stations, dwell times, acceleration/braking/coasting figures, power, auxiliary load, architecture (physics model + LLM) | Checked in `validate.py` |
| Szkopiński & Kochan, *Energies* 2023, 16, 1764 | Running resistance F = A + B·V + C·V², energy in 1 s steps, rotating mass, 0.5 m/s² service braking | Written for the ETR610; coefficients adapted to the ER9E |
| tashtrans.uz timetable, 11.2026 (images) | Departure times from every station: 4+4 regular and 2+2 express services | Transcribed by hand: `data/raw/timetable_tashtrans_2026-11.csv`, `timetable_tashtrans_express_2026-11.csv`; the images are in `data/raw/` too |
| RL dataset (`speed_plan_50m` / `result_50m`, ERL) | Distances between stations and the speed limits | Taken as the real values (user decision, 30.11.2026) |
| OpenStreetMap (Overpass, ODbL) | Track geometry for the map, 24 station positions, level crossings, bridges, switches, curve radii | `data/raw/osm_railway_corridor.json` |
| SRTM 30 m (OpenTopoData) | Elevation and gradient | `data/raw/elevation_srtm30m.json` |

### Where the sources disagree

- **Distance.** Station distances come from the RL dataset: Toshkent-Janubiy → Xo'jakent is **74.889 km** (to 50 m). Along the OSM geometry it is 75.26 km. The map line is stretched between stations to the RL distances, so every station sits exactly at its RL km (`stations.csv` keeps the OSM km in `osm_km`). km 0 is Toshkent-Janubiy.
- **Elevation.** SRTM gives 414 m → 758 m (+343 m, +4.6 ‰ on average). The brief says 440 → 850 m. The gradient is smoothed into 500 m elements: between −6.8 ‰ and +12.1 ‰.
- **Speed limits come from the RL dataset.** 8 zones of 40/60/70/80 km/h (section 2). The earlier rule-based synthetic limits (switches, crossings, bridges, curves, temporary restrictions) were removed. With these limits some published times cannot be met: G'azalkent → Xo'jakent (13.5 km) is entirely in a 40 km/h zone, but the express covers it in 14 minutes (58 km/h on average). Our express schedule therefore runs 17–26 minutes behind tashtrans.
- **Some timetable times are physically impossible.** For example, the 07:46 service shows Qodiriya → Qibray (3.3 km) in 2 minutes. The timetable itself warns that intermediate times may be up to 2 minutes off. So:
  - times at Toshkent-Janubiy, Salor, Chirchiq and Xo'jakent are kept (where they can be met);
  - in between, the time is shared out in proportion to each leg's technical minimum running time (the same % supplement on every leg, as timetable planners do).

  The result is `data/schedule.csv`, with each station's difference from tashtrans in `delta_vs_tashtrans_min`.
- **Energy.** The brief says "450–750 kWh for 72 km". The physics model (ER9E, 6 cars, ~300 t) gives **≈ 860–1020 kWh** towards Xo'jakent with DAS and **≈ 420–540 kWh** back. The average of the two directions falls in the brief's range. The climb alone (343 m) costs ≈ 345 kWh. It needs calibrating with real meter data.
- **Botanika** is not in the 11.2026 timetable and was removed. The RL dataset also has 24 stops, matching ours in order.
- **Express** services follow the real timetable: Toshkent → Chinorkent (08:47, 12:15) and Chinorkent → Toshkent (from Xo'jakent 11:00, 14:31). Our route ends at Xo'jakent; the Chinorkent part is not modelled. The express does not stop at To'qimachi.

## 2. Route model (`data/route/`)

| File | Contents |
|---|---|
| `stations.csv` | 24 stations: coordinates, km from Toshkent-Janubiy, distance from the previous one, elevation, dwell time, express stop, OSM km |
| `route_profile_50m.csv` | **Every 50 m:** km, lat/lon, elevation, gradient ‰, curve radius, line speed, static limit and its reason, effective limit in both directions (until the tail clears the restriction), next station and distance to it |
| `speed_limits_static.csv` | Piecewise-constant limits (8 segments, from the RL dataset) |
| `speed_restriction_zones.csv` | Restriction zones and their source (`rl_dataset`) |
| `infrastructure.csv` | Level crossings, bridges and switches with km (for information; they do not affect the limits) |
| `route.json` | 10 m arrays for the simulator and the map (lat, lon, km, elevation, gradient, radius, limit) |
| `route.geojson` | For the map: route line, stations, limit segments, level crossings |

**Speed limits** (RL dataset, `speed_plan_50m`; the 50 m row at d holds from d to d + 50 m):

| km | Limit |
|---|---|
| 0.00–3.05 | 40 km/h |
| 3.05–6.95 | 70 km/h |
| 6.95–10.65 | 40 km/h |
| 10.65–20.45 | 60 km/h |
| 20.45–33.25 | 80 km/h |
| 33.25–39.15 | 60 km/h |
| 39.15–50.45 | 80 km/h |
| 50.45–74.89 | 40 km/h |

A limit holds from when the head of the train enters the zone until its tail has left it (`effective_limit_*`).

## 3. Physics (`generator/physics.py`, `data/rolling_stock.json`)

Single mass point, 1 s step (4 sub-steps):

```
m_eff · dv/dt = F_traction − F_brake − R(v) − G
F_traction ≤ min(F_max, P_max / v)                   constant force, then constant power
R(v) = (a + b·V + c·V² + 700/R_curve) · m·g/1000     Davis (V in km/h, N/kN)
G    = i[‰] · m·g/1000                               gradient (positive uphill)
E_catenary = Σ F_traction·Δs / η + P_aux·Δt − E_regen
```

| Parameter | ER9E (6 cars) | EMU_REGEN (estimate, Škoda 25Ev / EP3D class) |
|---|---|---|
| Tare mass | 283 t, rotating mass ×1.08 | 255 t, ×1.07 |
| F_max / P_max | 215 kN / 2400 kW | 210 kN / 2800 kW |
| Resistance a, b, c | 1.1 / 0.011 / 0.00018 | 0.95 / 0.0086 / 0.00015 |
| η (catenary to wheel) | 0.83 | 0.86 |
| Auxiliary power | 90–150 kW (by season) | 90–170 kW |
| Braking (planning / max) | 0.5 / 0.7 m/s² | 0.5 / 0.8 m/s² |
| Regeneration | no | yes, 65 % efficiency |

Against the brief (checked in `validate.py`): 0→80 km/h in **45 s / 573 m** (brief 45–55 s, 550–700 m); 80→0 service braking **473 m** (brief 450–600 m); coasting loses **4.6 km/h per km** (brief 3–6).

## 4. Built-in planner (`generator/das.py`)

Each leg between stops uses the optimal-control structure (Pontryagin / Howlett, as in C-DAS systems such as CATO): **ACCELERATE → HOLD (vc) → COAST → BRAKE**.

1. Working backwards, a braking envelope is computed: the highest speed at every point from which the train can still meet all later limits (with a 3 km/h margin) and stop at the platform braking at 0.5 m/s².
2. For each hold speed vc (1 km/h steps) the coasting point is found by bisection so that the arrival time equals the timetable.
3. The (vc, coasting point) pair with the least catenary energy is chosen.
4. **Online mode** runs every 5 s. If the train is more than 20 s behind or ahead of the plan, or its speed differs by more than 8 km/h, the plan is rebuilt from the current state (`das_replans`). The speed shown is the plan speed about 2 s ahead, never above the limit − 2 km/h.

Planning one leg takes ≈ 0.1 s, fast enough for real time.

## 5. Driver models and trips (`generator/sim.py`)

| Profile | Behaviour |
|---|---|
| `das_perfect` | Follows the advice exactly. **The "with advice" energy comes from this trip** |
| `das_follower` | Follows with a 3 s delay and ±4 km/h drift, coasts in 80 % of coasting sections, ignores the advice on 1–3 stretches of 1–3 km (faster or slower) |
| `experienced` | No DAS. Knows the timetable: drives ~45 % above the leg's average required speed and starts coasting 900 m before the stop |
| `aggressive` | No DAS. Drives at the limit (sometimes +1.5 km/h), never coasts, brakes late at ~0.6 m/s². The worst case |

Generated trips:

- 8 regular services (4 each way) × 4 profiles = **32 ER9E trips**;
- **8 express trips** (2+2 real express services × 2 profiles, EMU_REGEN, 5 intermediate stops);
- season (winter / summer / autumn → auxiliary power) and passenger load (400–950, more at peak hours) vary.

## 6. Trip data (`data/`)

| File | Contents |
|---|---|
| `trips_index.csv` | One row per trip: energy, energy with advice, saving potential (kWh and %), delay, top speed, seconds over the limit |
| `trips/<id>/telemetry_5s.csv` | **Live stream (every 5 s):** time, km, lat/lon, speed, acceleration, advised speed and mode, limit and its reason, driver mode, traction and braking force, catenary power (kW), cumulative energy (traction, auxiliary, regeneration), distance to the next stop, delay against the plan |
| `trips/<id>/profile_50m.csv` | **Every 50 m:** actual speed, advice shown, ideal DAS trip speed, difference, time and energy (actual and ideal) |
| `trips/<id>/stops.csv` | Report at every stop: energy of the leg and with the advice, delay, and `report_uz` (driver-facing text in Uzbek) |
| `trips/<id>/summary.json` | Trip summary, deviation stretches (`deviation_sections`: km range, mean difference, extra kWh), `report_uz`. JSON ready to pass to an LLM |
| `schedule.csv` | Station-by-station schedule of every service: minimum running time, supplement %, difference from tashtrans |
| `ml_training_50m.csv` | The 50 m rows of all trips in one table (for XGBoost/MLP training: state + route → `ref_speed_kmh` / `suggested_kmh`) |

The `report_uz` texts are written in Uzbek on purpose: they are driver-facing output, like the interface.

### Results in short (ER9E, 74.89 km, built-in planner)

| Direction | Profile | Energy, kWh | Excess over the advice |
|---|---|---|---|
| Up (to Xo'jakent) | das_perfect | 856–1023 | 0 % (baseline) |
| | das_follower | 1018–1097 | 7–15 % |
| | experienced | 963–1123 | 9–11 % |
| | aggressive | 1123–1369 | 24–26 % |
| Down (to Toshkent-Janubiy) | das_perfect | 424–536 | 0 % |
| | das_follower | 455–708 | 7–23 % |
| | experienced | 512–644 | 13–19 % |
| | aggressive | 693–748 | 28–40 % |

With the low limits (80 km/h at most, the last 24 km at 40 km/h) the excess of the `aggressive` and `experienced` profiles is smaller than in the previous version.

- **Excess is measured on motor energy only.** Auxiliary systems (heating/air conditioning, lighting, compressor; 90–170 kW) run while the train stands too and do not depend on how it is driven. So "with advice" = the motor energy of the advised trip + this trip's own auxiliary energy. Standing at a station or arriving early and waiting is never counted as excess.
- `aggressive` is the worst case. Real drivers usually sit between `experienced` and `das_follower`. The literature reports 10–30 % savings with DAS.
- The saving potential can be slightly negative, because the baseline is a simulated driver following the plan, not a mathematical optimum.

## 7. Limitations and next steps

- Speed limits come from the RL dataset. The ERL README says they may be measured driver speeds; this is not confirmed. ER9E resistance coefficients and auxiliary power are estimates. Calibrate with the official speed order, train recorder data (KLUB) and meter data (`resistance_w0`, `traction_efficiency`, `aux_power_kW` in `rolling_stock.json`).
- The model has no wind, catenary voltage drop, signals or train ahead. Moving-block variant 5 from the paper could be added later.
- EMU_REGEN parameters are estimates until the official specification is available.
- App settings are stored only on the device (browser storage). Several administrators would need a server (API and database).

## 8. RL model advice

The advised speed in the simulator comes from the [ERL](https://github.com/newuu-se/ERL) reinforcement-learning model. The built-in planner stays available in the trip settings ("Advice source"). Earlier versions are kept locally in `backups/` (not in the repository).

```bash
python3 -I generator/import_rl.py .
```

- Inputs (in `data/rl/original/`, not modified):
  - `speed_plan_50m.xlsx`: the model's best run in NeTrainSim, one row per 50 m: its speed, time, drive/coast and the energy of each 50 m step (forward 702.7 kWh, return 131.2 kWh).
  - `result_50m.csv`: the same run in the ML schema; the advice is its `suggested_kmh`. Hand-made files can contain mistakes, so the health report checks it against the xlsx.
  - `energy_per_50m_oct-2026.xlsx`: **the real trip**: the speeds recorded on the real train, run through NeTrainSim (forward 864.9 kWh, return 565.0 kWh). Its track is 75.0 km and its stations sit 300–400 m from ours, so it is aligned stop by stop using its speed dips.
- Output: `data/rl/rl_plan_50m.csv`, `web/public/data/rl_plan.json` and `data/rl/health_report.md` (what was checked and what is wrong in the inputs).
- `python3 -I generator/complete_result_csv.py .` writes `data/rl/result_50m_completed.csv`: the latest CSV with its empty columns filled from the two xlsx files (`ref_time_s`, `ref_speed_kmh`, `das_advice` from the model; the real trip's `time_s` from energy_per_50m) and the down rows' own elevation, leg and distance to the next stop. `result_50m_completed.md` lists every change and what is still open.
- **The simulator replays these runs; it does not simulate them.** "With advice" is the model's own run and "Used" is the real trip, so at the end of the trip the numbers are exactly the files' (702.7 vs 864.9 kWh forward, motor energy only). At every moment the train is where the recording puts it at that running time, with the recorded speed and energy.
- **Timetable rule:** a stop is on time if the train gets there by its **departure** time. Arriving early it waits (standing uses no motor energy); arriving late it leaves at once. The goal is both: never late, and the least energy.
- On the 07:46 forward run the model saves 162 kWh (19 %) but is late at 12 of 23 stops (2:07 at Xo'jakent), and the real trip is late at 22 of 23 stops (0:23 at Xo'jakent). The model was trained against one whole-trip deadline with no stations, so it is early on the first half and late on the second. Fixing that (deadlines per stop) is up to the model team.
- Neither recording stands at stations: both slow to about 5–20 km/h at each stop and go on, with no dwell.
- The viewer's "on time" means the whole trip fits one deadline (7656 s ≤ 7680 s). Running straight through, the model passes every stop ahead of its departure time and reaches Xo'jakent 6.5 min early. It becomes late only because a train may not leave a stop before its departure time: the time it gains on the first half is lost waiting, and after Chirchiq its legs are slower than the timetable allows.
- **"RL model, on time"** (Advice source, regular services only; code in `web/src/engine/ontime.ts`): the model's own speed curve, re-timed section by section to the time the timetable gives (next departure − this departure − 10 s). Where the model would be early its curve is scaled down, where it would be late it is scaled up, within the speed limits. Our physics only measures how much a section's run time and energy change with the scale; those ratios are applied to the model's own NeTrainSim time and energy, so an unchanged section keeps exactly the model's numbers.

  | Run | Model | Model, on time |
  |---|---|---|
  | 07:46 up | 702.7 kWh, late at 12 of 23 | 707.0 kWh (+4.3), late at 1 (G'azalkent → Bo'stonliq, 1 s: 3:00 is below what the limits allow) |
  | 13:32 up | 702.7 kWh, late at 10 | 679.1 kWh (−23.6), late at 0 |
  | 05:20 down | 131.2 kWh, late at 5 | 101.9 kWh (−29.3), late at 0 |

  Express services are left out: the model's plan stops at every station, so it cannot be re-timed to an express timetable.
- The built-in planner mode still simulates the physics itself (with auxiliary energy, stops and driver styles).

Data licences: geometry © OpenStreetMap contributors (ODbL). Elevation: NASA SRTM.
