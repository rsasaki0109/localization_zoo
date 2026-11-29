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

## Diagnostics (not paper metrics)

`heading_diagnosis.json` (why slip rejection changes the ATE; see
`sr_cl_diagnosis` in `grandtour_variants.json`). The state logs come from
runs with the same settings as `is_benchmark_sr` / `is_benchmark_cl`
(bit-identical trajectories) plus `--state-log`:

```bash
B=build/leg_odometry/leg_odometry_cli; N="--gyro 2.5e-7 --acc 2.5e-4 --foot-contact 2.5e-7 --gyro-bias 2.5e-13 --acc-bias 2.5e-13 --encoder 1e-5 --window 3"
$B --method is $N --slip-rejection --foot-slip 1.25e-4 --robot $DATA/anymal_d.cfg --sensor $DATA/ARC-3/sensor_data.csv --out sr.tum --state-log sr_state.csv
$B --method is $N --contact-loop --robot $DATA/anymal_d.cfg --sensor $DATA/ARC-3/sensor_data.csv --out cl.tum --state-log cl_state.csv
python3 $E/heading_diagnosis.py --data-dir $DATA --sequences CYN-1 ARC-3 \
  --variants is_benchmark_cl is_benchmark is_benchmark_sr is_benchmark_sr_cl muse_main \
  --state-log ARC-3:is_benchmark_cl:cl_state.csv ARC-3:is_benchmark_sr:sr_state.csv \
  --out-json heading_diagnosis.json
```

`muse_code_attitude.json` (the authors' public MUSE attitude code, branch
`main` as fetched on 2026-11-29, against this implementation and the authors'
distributed trajectory, first 20000 rows of CYN-1):

```bash
bash $E/muse_code_attitude/run.sh $DATA /tmp/mca
T=$(tail -1 /tmp/mca/cyn1_prefix.csv | cut -d, -f1)
python3 $E/muse_code_attitude/score_attitude.py --data-dir $DATA --seq CYN-1 --t-end $T \
  --positions $DATA/CYN-1/muse_traj_tum.csv \
  --rot authors_code_main_config=/tmp/mca/code_attitude.tum \
        this_repo_muse_main=$DATA/CYN-1/runs/muse_main/traj_tum.csv \
        authors_distributed=$DATA/CYN-1/muse_traj_tum.csv \
  --out-json muse_code_attitude.json
```
