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

- INFO 2996 rows, trips down_0710_ER9E_das_perfect, up_0710_ER9E_das_perfect; 22 columns, the same as data/ml_training_50m.csv

**Model output columns** (what the simulator relies on):
- OK  suggested_kmh equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  time_s equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  ref_energy_kwh equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  limit_kmh equals the xlsx in both directions (differs in 0 up / 0 down rows)
- OK  gradient_permille equals the xlsx in both directions (differs in 0 up / 0 down rows)
- NOTE ref_energy_kwh holds the model's energy per 50 m step (sum 702.7 kWh up), not a running total as in ml_training_50m.csv

**Other columns** (not used by the simulator):
- BAD das_advice is filled (empty in every row)
- BAD ref_speed_kmh is filled (empty in every row)
- BAD ref_time_s is filled (empty in every row)
- BAD down rows have their own speed_kmh (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own energy_kwh (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own elevation_m (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own leg (1498 of 1498 rows are a copy of the up rows)
- BAD down rows have their own dist_to_next_stop_m (1498 of 1498 rows are a copy of the up rows)
- BAD dist_to_next_stop_m points at the end of its leg (3 rows point elsewhere, e.g. the first row of ST03-ST04 says 2141 m to the stop at 10650 m)
- BAD speed_kmh matches the model's train speed (1482 of 1498 up rows differ from the xlsx; with time_s it gives median Δt·v/50 m = 1.130)
- BAD energy_kwh is never negative (143 negative values, per 50 m step, sum 942.5 kWh vs the model's 702.7 kWh; ER9E has no regenerative braking)
- BAD straight track is empty in curve_radius_m (1361 rows say radius 0 m)
- NOTE curve_radius_m = 100 / curvature% (e.g. 0.185 % → 540.5 m); the curvature unit is unconfirmed in ERL too (296 rows above 20 km)
- NOTE train_mass_t = 295.0 t (our ER9E with 400 passengers ≈ 311 t; ERL README says 373 t)

## Fit with our route

- RL track 74.889 km with 24 stops; our route 74.890 km with 24 stations.
- Matched 24 stations; not in the RL data: none (residual 0 m after a straight-line fit).
- Station offsets RL − ours (m): TJN +0, TQM +0, TSH +0, SLR +0, SHB +0, FRZ +0, NRH +0, QDR +0, QBR +0, BYQ -0, PLQ +0, BZS +0, NYZ +0, CHR +0, ARH +0, ARS +0, PRG +0, ISK +0, BRJ +0, GZK +0, BST +0, K53 +0, QRQ +0, XJK +0
- RL speed limits: [40.0, 60.0, 70.0, 80.0] km/h in 8 zones; our route uses exactly these limits.
- The RL train never stops: speed at the intermediate stops is 5.2–10.0 km/h and there is no dwell time.
- RL trip: up 127.4 min, 702.7 kWh; down 125.8 min, 131.2 kWh (NeTrainSim physics, catenary energy).

## How the simulator uses it

- Between stops the advised speed on screen is the model's output `suggested_kmh` from result_50m.csv, unchanged: the value of the model row the train is on (positions mapped between matched stations). No smoothing, no caps.
- The model's drive/coast flag (xlsx) marks the coasting sections.
- Stops are the system's job, not the model's: from the point where the train must start braking for the next stop the advice is the system's braking curve, until the train stands; dwell and departure are the system's too. The model's number is shown again after departure.
- The reference run ("with advice") is a driver doing what the model does: where it drives, drive to its speed; where it coasts, motors off; the stops as the system advises. The energies stay comparable with the actual run.
