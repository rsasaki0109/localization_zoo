# Leg odometry on ANYmal GrandTour (IIT DLS benchmark CSVs)

`results.json` is the output of `grandtour_benchmark.py report`, from the
following commands (2026-11-29). The leg odometry code is in
[`papers/leg_odometry`](../../../papers/leg_odometry/); the summary and
interpretation are in its README, and the full table is in
[`docs/leg_odometry_benchmark.md`](../../../docs/leg_odometry_benchmark.md).

```bash
cmake -S papers/leg_odometry -B build/leg_odometry -DCMAKE_BUILD_TYPE=Release
cmake --build build/leg_odometry -j4
E=papers/leg_odometry/evaluation
python3 $E/grandtour_benchmark.py fetch  --data-dir $DATA
python3 $E/grandtour_benchmark.py run    --data-dir $DATA --binary build/leg_odometry/leg_odometry_cli --jobs 4
python3 $E/grandtour_benchmark.py report --data-dir $DATA --out-json results.json --out-md docs/leg_odometry_benchmark.md
python3 $E/grandtour_benchmark.py check  --results results.json
```

Host: 4-core Intel Xeon @ 2.10 GHz (x86_64), g++ 13.3.0 -O3 (CMake Release),
Eigen 3.4, Python 3.13 with numpy 2.5. The runtimes in `us_per_step` were taken
with four runs in parallel.

Inputs: `grandtour_dataset.json` (SHA-256 of every file; benchmark commit
`6a4205e7`). Variants and their history: `grandtour_variants.json`.
In `results.json`, the authors' trajectories (MUSE, IEKF, IS) are scored from
the files they distribute. `authors_iekf_rerun.json` records a re-run of their
IEKF built from source (commits `6a4205e7` and `02e98b3^`), with its commands.
On CYN-1 it reproduces Table I (1.405668 m ATE). The distributed CYN-1 IEKF
files do not match that re-run.
