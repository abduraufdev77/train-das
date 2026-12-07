# result_50m_completed.csv

Made by `python3 -I generator/complete_result_csv.py .` from `data/rl/original/result_50m.csv` (the latest fixed CSV). Every value the CSV had is kept, except the ones listed under *Corrected*.

| | up | down |
|---|---|---|
| model energy (`ref_energy_kwh`) | 702.72 kWh | 131.25 kWh |
| model time (`ref_time_s`, last row) | 7646 s | 7546 s |
| real-trip energy (`energy_kwh`) | 947.57 kWh | 621.89 kWh |
| real-trip time (`time_s`, last row) | 8032 s | 7770 s |
| real-trip energy in energy_per_50m_oct-2026.xlsx | 864.91 kWh | 565.02 kWh |

## Filled (the cell was empty)

- down `das_advice`: 1498 rows — from the model's drive/coast and target (speed_plan_50m.xlsx)
- down `energy_kwh`: 3 rows — real-trip energy (energy_per_50m_oct-2026.xlsx)
- down `ref_speed_kmh`: 1498 rows — model train speed (speed_plan_50m.xlsx)
- down `ref_time_s`: 1498 rows — model time, moved from time_s (speed_plan_50m.xlsx)
- up `das_advice`: 1498 rows — from the model's drive/coast and target (speed_plan_50m.xlsx)
- up `ref_speed_kmh`: 1498 rows — model train speed (speed_plan_50m.xlsx)
- up `ref_time_s`: 1498 rows — model time, moved from time_s (speed_plan_50m.xlsx)
- up `speed_kmh`: 2 rows — real-trip speed (energy_per_50m_oct-2026.xlsx)
- up `time_s`: 2 rows — real-trip time (energy_per_50m_oct-2026.xlsx)

## Corrected (the cell had a wrong value)

- down `dist_to_next_stop_m`: 1461 rows — down: distance to its own next stop
- down `elevation_m`: 1498 rows — down: elevation at this point, from the up rows
- down `leg`: 1498 rows — down: its own leg, counted from Xo'jakent
- down `time_s`: 1496 rows — real-trip time replaces the model's (energy_per_50m_oct-2026.xlsx)
- up `dist_to_next_stop_m`: 3 rows — up: pointed at another stop
- up `time_s`: 1497 rows — real-trip time replaces the model's (energy_per_50m_oct-2026.xlsx)

## Still open

- The real trip's `energy_kwh` (up 947.6, down 621.9 kWh) is from another NeTrainSim run than energy_per_50m_oct-2026.xlsx (up 864.9, down 565.0 kWh), and `speed_kmh` matches neither exactly. `time_s` now comes from the xlsx run, so time and energy of the real trip are not from one run. A `time_s` from the same run as `energy_kwh` would close this.
- The real trip is on its own 75.0 km grid and the model on the 74.889 km RL track: one `s_m` is not the same place for both (stations 300–400 m apart). Up rows 74 900 and 74 950 m are real-trip only.
- `curve_radius_m` is kept as is: ~57 × the earlier values (e.g. 30 971 m instead of 540.5 m) and 0 on straight track; the curvature unit is unconfirmed.
- Empty cells left: up {'leg': 2, 'dist_to_next_stop_m': 2, 'gradient_permille': 2, 'curve_radius_m': 2, 'limit_kmh': 2, 'elevation_m': 2, 'suggested_kmh': 2, 'das_advice': 2, 'ref_speed_kmh': 2, 'ref_time_s': 2, 'ref_energy_kwh': 2}, down {}.
