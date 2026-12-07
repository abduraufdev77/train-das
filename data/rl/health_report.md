# RL data health check

Inputs: `data/rl/original/speed_plan_50m.xlsx` (RL speed plan) and `data/rl/original/result_50m.csv` (the RL model's output in the ML schema; it is not used for training).
Re-run: `python3 -I generator/import_rl.py .`

## speed_plan_50m.xlsx

- OK  Forward (up): 1498 rows, distance every 50 m (0 … 74850 m)
- OK  Forward (up): time never goes back (total 7646 s = 127.4 min)
- OK  Forward (up): no empty or non-numeric cells (0 found)
- OK  Forward (up): Drive / coast holds only drive/coast (1140 drive, 358 coast)
- OK  Forward (up): train speed and chosen speed stay under the limit (0 / 0 over)
- OK  Forward (up): step energy is never negative (0 negative; ER9E has no regenerative braking)
- OK  Forward (up): step energies add up to the Total row (702.7 vs 702.721)
- OK  Forward (up): time steps agree with the train speed (median Δt·v/50 m = 0.997)
- OK  Return (down): 1498 rows, distance every 50 m (0 … 74850 m)
- OK  Return (down): time never goes back (total 7546 s = 125.8 min)
- OK  Return (down): no empty or non-numeric cells (0 found)
- OK  Return (down): Drive / coast holds only drive/coast (129 drive, 1369 coast)
- OK  Return (down): train speed and chosen speed stay under the limit (0 / 0 over)
- OK  Return (down): step energy is never negative (0 negative; ER9E has no regenerative braking)
- OK  Return (down): step energies add up to the Total row (131.2 vs 131.248)
- OK  Return (down): time steps agree with the train speed (median Δt·v/50 m = 0.998)

## result_50m.csv

- INFO 2996 model rows, trips down_0710_ER9E_das_perfect, up_0710_ER9E_das_perfect; 22 columns, the same as data/ml_training_50m.csv
- INFO 2 more rows have no model values (up 74900 m, up 74950 m): past the model's last row, skipped

**Model output columns** (what the simulator relies on):
- OK  suggested_kmh equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  time_s equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  ref_energy_kwh equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  gradient_permille equals the xlsx in both directions (differs in 0 up / 0 down rows)
- NOTE ref_energy_kwh holds the model's energy per 50 m step (sum 702.72 kWh up, 131.25 kWh down), not a running total
- OK  limit_kmh (up) equals the xlsx (0 rows differ)
- OK  limit_kmh (down) is the up zones mirrored: 0 rows off the mirror (the xlsx Return sheet: 14); it differs from the xlsx in 14 rows, the zone ends 100 m apart

**Other columns** (not used by the simulator):
- BAD das_advice is filled (empty in every row)
- BAD ref_speed_kmh is filled (empty in every row)
- BAD ref_time_s is filled (empty in every row)
- OK  down rows have their own speed_kmh (1 of 1498 rows are a copy of the up rows)
- OK  down rows have their own energy_kwh (14 of 1498 rows are a copy of the up rows)
- BAD down rows have their own elevation_m (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own leg (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own dist_to_next_stop_m (1498 of 1498 rows are a copy of the up rows)
- OK  energy_kwh (up) per 50 m: sum 947.6 kWh, 0 negative, 0 empty; energy_per_50m_oct-2026.xlsx says 864.9 kWh
- BAD energy_kwh (down) per 50 m: sum 619.7 kWh, 0 negative, 3 empty; energy_per_50m_oct-2026.xlsx says 565.0 kWh
- NOTE speed_kmh / energy_kwh are a NeTrainSim driver run on its own 75 km grid, not the model's; the simulator takes the real trip from energy_per_50m_oct-2026.xlsx, which also has the time
- BAD straight track is empty in curve_radius_m (1361 rows say radius 0 m)
- NOTE curve_radius_m (1587 rows above 20 km): the curvature unit is unconfirmed in ERL too
- NOTE train_mass_t = 295 t (our ER9E with 400 passengers ≈ 311 t; ERL README says 373 t)

## Fit with our route

- RL track 74.889 km with 24 stops; our route 74.890 km with 24 stations.
- Matched 24 stations; not in the RL data: none (residual 0 m after a straight-line fit).
- Station offsets RL − ours (m): TJN +0, TQM +0, TSH +0, SLR +0, SHB +0, FRZ +0, NRH +0, QDR +0, QBR +0, BYQ -0, PLQ +0, BZS +0, NYZ +0, CHR +0, ARH +0, ARS +0, PRG +0, ISK +0, BRJ +0, GZK +0, BST +0, K53 +0, QRQ +0, XJK +0
- RL speed limits: [40.0, 60.0, 70.0, 80.0] km/h in 8 zones; our route uses exactly these limits.
- The RL train never stops: speed at the intermediate stops is 5.2–10.0 km/h and there is no dwell time.
- RL trip: up 127.4 min, 702.7 kWh; down 125.8 min, 131.2 kWh (NeTrainSim physics, catenary energy).

## How the simulator uses it

- The advised speed on screen is the model's output `suggested_kmh` from result_50m.csv, unchanged: the value of the model row the train is on. No smoothing, no caps.
- The simulator REPLAYS the runs instead of simulating them: "with advice" is the model's own run (time, speed and energy per 50 m from the xlsx) and "used" is the real trip (energy_per_50m), so the totals at the end are exactly the files' (motor energy only).
- Timetable rule: a stop is on time if the train gets there by its departure time; early, it waits (no motor energy); late, it leaves at once.

## NeTrainSim driver (real trip)

Input: `data/rl/original/energy_per_50m_oct-2026.xlsx`: the real train's recorded speeds (oct-2026 trip) run through NeTrainSim, one row per 50 m. Columns `driver_speed_kmh`, `driver_time_s`, `driver_energy_kwh` (running total) in rl_plan_50m.csv.

- up: 75.00 km, 134.2 min, 864.9 kWh (sum of rows 864.9); the model: 702.7 kWh, 127.5 min (-19 % energy).
  - Stops matched by the speed dips: driver − ours +300…+500 m (median +400 m); speed at the stops 5.2–16.0 km/h, so it never stands and there is no dwell energy.
- down: 75.00 km, 130.3 min, 565.0 kWh (sum of rows 565.0); the model: 131.2 kWh, 125.9 min (-77 % energy).
  - Stops matched by the speed dips: driver − ours -340…-240 m (median -315 m); speed at the stops 5.2–19.3 km/h, so it never stands and there is no dwell energy.
- Both energies come from NeTrainSim (motors, no auxiliary systems), so they compare with each other; the simulator's own kWh include auxiliary systems and are not comparable with these.
