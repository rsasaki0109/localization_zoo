# Leg odometry: Bloesch EKF, contact-aided InEKF, invariant smoother and P-MUSE

Kinematic-inertial odometry for quadruped robots: IMU plus joint encoders and
foot contact flags, no camera or LiDAR. The robot model comes from a URDF, and
contacts are point feet. This is the repository's first legged-robot family.
Scope is quadrupeds only, because that is where public data with published
numbers exists. It is evaluated on the ANYmal GrandTour
CSVs of a published proprioceptive benchmark, with that benchmark's metric.

## Papers

- **Bloesch**: M. Bloesch, M. Hutter, M. A. Hoepflinger, S. Leutenegger,
  C. Gehring, C. D. Remy, R. Siegwart, "State Estimation for Legged Robots -
  Consistent Fusion of Leg Kinematics and IMU", RSS 2012. Written from the
  paper; there is no author code. The implementation covers:
  - a quaternion EKF with all N footholds in the state (eq. 8);
  - prediction with the Gamma_n series and the discrete F_k and Q_k
    (eqs. 28-45);
  - the stacked kinematic measurement (eqs. 46-53);
  - the observability-constrained linearisation of Sec. IV-B (eqs. 71-79).
    The Jacobians use the a-priori states. The IMU readings f*_{k,1},
    f*_{k,2} and omega*_k are the ones that join consecutive predictions
    exactly. Each foothold is linearised at its first estimate after touch-down.
- **InEKF**: R. Hartley, M. Ghaffari, R. M. Eustice, J. W. Grizzle,
  "Contact-aided invariant extended Kalman filtering for robot state
  estimation", IJRR 39(4), 2020 (arXiv:1904.09251). This is the
  right-invariant filter on SE_{2+K}(3) with IMU biases ("imperfect InEKF",
  Sec. 7). It is written from the paper:
  - error dynamics: eq. 28;
  - mean propagation with Gamma_0..2: eq. 50;
  - Phi = expm(A dt) and Q_d = Phi Qbar Phi^T dt: eq. 61;
  - forward-kinematic measurement: eqs. 16-20, with the update of eq. 29 in
    Joseph form;
  - contact augmentation and marginalisation: eqs. 30-32.

  The authors' C++ code (`RossHartley/invariant-ekf`) was not used.
- **Invariant smoother (IS)**: Z. Yoon, J.-H. Kim, H.-W. Park, "Invariant
  Smoother for Legged Robot State Estimation With Dynamic Contact Event
  Information", IEEE T-RO 40, 2024 (open access, CC BY 4.0). It is written
  from the paper; the authors' code was not read, because its source files
  say "all rights reserved". The implementation is a fixed-lag
  right-invariant smoother:
  - states in SE_{2+N}(3) with all N feet, plus the IMU biases (eq. 39);
  - prior, propagation, observation and marginalised-prior costs
    (eqs. 54-72);
  - Gauss-Newton with backtracking (gamma 0.3, at most 3 tries, at most 10
    iterations, |dcost|/cost <= 1e-3; Sec. VII);
  - slip rejection by re-evaluating the foot velocity (Sec. V-A);
  - the contact loop cost (Sec. V-B, eq. 73), with thresholds from Table II.

  Choices not in the paper (documented in `invariant_smoother.h`):
  - swing feet stay in the state with a free-moving propagation density;
  - the marginal prior is kept in square-root form, from an
    eigen-decomposition that drops non-positive eigenvalues;
  - a step that backtracking cannot make cost-decreasing is rejected;
  - measurements closer than 1 ms (duplicated time stamps) are merged into
    the next state;
  - contact loops that reach the marginalised state are dropped.

  The run history is under "Invariant smoother runs" below.
- **P-MUSE**: Y. Nisticò, J. C. V. Soares, L. Amatucci, G. Fink, C. Semini,
  "MUSE: A Real-Time Multi-Sensor State Estimator for Quadruped Robots",
  IEEE RA-L 10(5), 2025 (arXiv 2503.12101), proprioceptive mode. It is written
  from the paper:
  - attitude: a nonlinear observer (Grip et al. 2015) and an exogenous Kalman
    filter linearised about it (eq. 6);
  - leg odometry: the mean of -(J q̇ + ω × r) over the stance legs (eqs. 3-4);
  - fusion: a linear KF on world position and velocity, driven by the rotated
    specific force and updated with the leg velocity (eqs. 7-10).

  The paper gives no gains, covariances or thresholds. They are taken from
  the configuration of the authors' public code (`iit-DLSLab/muse`,
  BSD-3-Clause; branch `main` = ANYmal defaults, `--muse-config master` =
  Unitree defaults). That code was read for values and update order only.
  Choices the paper leaves open (documented in `muse.h`):
  - the yaw reference of P-MUSE: as in the code, a pseudo-magnetometer equal
    to the XKF's own previous estimate;
  - the standard Kalman gain instead of the printed eq. 6c;
  - no update without a stance leg;
  - contact from the dataset flags (the CSVs have no joint torques for
    eqs. 1-2);
  - no slip detection (eq. 5 needs the controller's desired foot velocities,
    and the public code does not implement it). This is the paper's
    "P-MUSE no SD".

`urdf_kinematics.h` is a small URDF reader with serial-chain forward kinematics
and analytic Jacobians. It supports fixed, revolute, continuous and prismatic
joints. On ANYmal D it matches the Pinocchio foot positions and Jacobians shipped
with the benchmark to 5e-10, which is the precision of the CSV.

### Choices the papers leave open

- **Body frame.** Both filters work in the IMU frame. Foot positions are
  `R_bi^T (p_foot_base - t_bi)` with the URDF IMU mounting, so the lever arm is
  included. The benchmark's own filters use base-frame kinematics with
  IMU-frame inertial data.
- **Initial attitude.** Roll and pitch come from the first accelerometer
  sample; yaw and position start at zero. This is `--init gravity`, the
  default. `--init identity` starts the IMU frame at the identity rotation;
  `--init base-identity` starts the base frame there, as the benchmark's IEKF
  does.
- **Swing feet in Bloesch.** Eq. 21 sets the foothold noise to "infinity (or
  a very large value)" while the foot is in the air. The default takes that
  limit literally: a swing foothold is left out of the update and is
  re-initialised from the kinematics at touch-down. `--foot-swing V` uses a
  finite variance instead and measures every foot every step, as written in
  eq. 46. With a finite value, the touch-down change of the linearisation point
  breaks the constraint M U = 0. The unit test below shows the information gain
  this causes, which is why the infinite limit is the default.
- **Noise units.** All noise values are continuous-time densities (Q dt per
  step), as in Hartley eq. 61.

## Benchmark: ANYmal GrandTour (IIT DLS benchmark CSVs)

The benchmark is Y. Nisticò, J. C. V. Soares, J. Solà, C. Semini, "A
Proprioceptive-Only Benchmark for Quadruped State Estimation", arXiv:2605.11674.
It provides:
- CSVs converted from the GrandTour dataset (Frey et al., arXiv:2602.18164):
  400 Hz IMU, joint states and contacts, with an RTK/INS (CPT7) reference
  trajectory;
- one result table (Table I, sequence CYN-1, about 296 m);
- the authors' output trajectories on Google Drive.

`evaluation/grandtour_dataset.json` pins every file by SHA-256. It also pins the
ANYmal URDF to a benchmark commit; the URDF carries an ANYbotics copyright and
is fetched, not committed.

**Metric.** `evaluation/trajectory_metrics.py` ports the evo commands that
produced Table I:
- ATE: SE(3)-aligned RMSE;
- RPE over 1 m and over 1 frame (evo's `point_distance`, a difference of
  distances);
- `rot_part` over 1 m and over 1 frame.

On the authors' MUSE, IEKF and IS trajectories it gives the same values as
evo 1.38.2 to all printed digits. Two properties of this protocol matter for
reading the table:
- **The "RPE [°]" row of Table I is not in degrees.** The command passes
  `--pose_relation angle_deg ... --pose_relation rot_part`, and the last flag
  wins. The row is `rot_part = ||R_E - I||_F`, which has no unit.
- **The rotational RPE depends on the estimator's output frame.** The
  reference is the CPT7 frame. evo compares relative rotations without the
  mounting between the two frames, and that mounting dominates the value:
  - about 0.57 for every filter in Table I;
  - about 0.15 for this repository's IMU-frame output.

  The extra column "deg 1 m (body aligned)" is not part of the paper's
  protocol. It removes one constant rotation, fitted to the same relative
  rotations (Park & Martin), before taking the angle. It is the only
  rotational column that can be compared across estimators.

### Results

The two primary variants use one noise set for both sequences. `benchmark` is
the benchmark's own IEKF tuning for this robot, converted to densities:
- that code discretises as `Adj dt Q dt Adj^T`, so its values were multiplied
  by dt = 0.0025 s;
- the encoder variance is unchanged.

`hartley_table1` is the Cassie noise table of the InEKF paper. Variants,
sources and the order in which they were added: `evaluation/grandtour_variants.json`.
Stored results: [`experiments/results/leg_odometry_grandtour/`](../../experiments/results/leg_odometry_grandtour/).
Full table: [`docs/leg_odometry_benchmark.md`](../../docs/leg_odometry_benchmark.md).

CYN-1 (296 m), ATE [m] and translational RPE over 1 m [m]:

| Estimator | ATE | RPE 1 m | deg 1 m (body aligned) |
|---|---:|---:|---:|
| IEKF, paper Table I | 1.406 | 0.0432 | - |
| IS (invariant smoother), paper Table I | 1.363 | 0.0425 | - |
| MUSE, paper Table I | 2.269 | 0.0722 | - |
| IEKF, authors' code re-run here | 1.406 | 0.0431 | 0.491 |
| IEKF, authors' distributed trajectory | 23.921 | 0.6317 | 106.7 |
| IS, authors' distributed trajectory | 1.363 | 0.0425 | 0.498 |
| MUSE, authors' distributed trajectory | 2.270 | 0.0722 | 0.413 |
| **Bloesch** (`bloesch_benchmark`) | **1.431** | 0.0552 | 0.469 |
| **InEKF** (`inekf_benchmark`) | **1.422** | 0.0562 | 0.461 |
| InEKF with the benchmark code's choices (`inekf_benchmark_authors_parity`) | 1.406 | 0.0431 | 0.491 |
| Bloesch without Sec. IV-B constraint | 9.989 | 0.2033 | 1.001 |
| InEKF, Hartley Table 1 noise | 7.727 | 0.1392 | 0.678 |
| Bloesch, Hartley Table 1 noise | diverged (row 82214) | | |
| Bloesch, Hartley Table 1 noise, no bias estimation | 2.038 | 0.0420 | 0.401 |
| Bloesch, constraint by projection (`--oc-projection`) | 1.485 | 0.0585 | 0.635 |
| Bloesch, Hartley Table 1 noise, constraint by projection | 7.527 | 0.1344 | 0.689 |
| **IS**, window 3 (`is_benchmark`) | 1.422 | 0.0563 | 0.459 |
| **IS**, window 3, slip rejection + contact loop (`is_benchmark_sr_cl`) | **1.203** | 0.0462 | 0.445 |
| IS, window 1 (`is_benchmark_window1`) | 1.421 | 0.0563 | 0.459 |
| IS, slip rejection only (`is_benchmark_sr`, diagnostic) | 1.203 | 0.0444 | 0.445 |
| IS, contact loop only (`is_benchmark_cl`, diagnostic) | 1.421 | 0.0562 | 0.461 |
| P-MUSE, code's ANYmal values (`muse_main`) | 32.133 | 0.0746 | 1.790 |
| P-MUSE, code's Unitree values (`muse_master`) | 17.312 | 0.0745 | 4.286 |
| P-MUSE, NLO kp 0.1 (`muse_main_kp0.1`, diagnostic) | 26.894 | 0.0748 | 1.208 |

ARC-3 (317 m, no published numbers):

| Estimator | ATE | RPE 1 m | deg 1 m (body aligned) |
|---|---:|---:|---:|
| IEKF, authors' code re-run here | 0.900 | 0.0688 | 0.781 |
| IEKF, authors' distributed trajectory | 0.900 | 0.0688 | 0.781 |
| IS, authors' distributed trajectory | 0.894 | 0.0703 | 0.792 |
| MUSE, authors' distributed trajectory | 1.244 | 0.0846 | 0.427 |
| **Bloesch** (`bloesch_benchmark`) | **0.855** | 0.0839 | 0.742 |
| **InEKF** (`inekf_benchmark`) | **0.860** | 0.0845 | 0.724 |
| InEKF with the benchmark code's choices (`inekf_benchmark_authors_parity`) | 0.900 | 0.0688 | 0.781 |
| Bloesch without Sec. IV-B constraint | 5.194 | 0.2000 | 2.058 |
| InEKF, Hartley Table 1 noise | 3.139 | 0.1933 | 1.324 |
| Bloesch, Hartley Table 1 noise | diverged (row 31716) | | |
| Bloesch, Hartley Table 1 noise, no bias estimation | 1.349 | 0.0792 | 0.435 |
| Bloesch, constraint by projection (`--oc-projection`) | 0.867 | 0.0874 | 1.048 |
| Bloesch, Hartley Table 1 noise, constraint by projection | 3.235 | 0.1763 | 1.293 |
| **IS**, window 3 (`is_benchmark`) | 0.861 | 0.0843 | 0.722 |
| **IS**, window 3, slip rejection + contact loop (`is_benchmark_sr_cl`) | 1.246 | 0.0777 | 0.523 |
| IS, window 1 (`is_benchmark_window1`) | 0.861 | 0.0843 | 0.723 |
| IS, slip rejection only (`is_benchmark_sr`, diagnostic) | 1.246 | 0.0777 | 0.523 |
| IS, contact loop only (`is_benchmark_cl`, diagnostic) | 0.862 | 0.0844 | 0.724 |
| P-MUSE, code's ANYmal values (`muse_main`) | 6.182 | 0.0937 | 0.656 |
| P-MUSE, code's Unitree values (`muse_master`) | 13.774 | 0.0944 | 14.267 |
| P-MUSE, NLO kp 0.1 (`muse_main_kp0.1`, diagnostic) | 3.041 | 0.0937 | 0.592 |

### What the numbers say

- **Paper check.** The authors' distributed MUSE and IS trajectories reproduce
  Table I: IS exactly, MUSE within 6e-5 m ATE. For the IEKF, the authors' code
  was built and re-run here on the distributed CSVs
  ([record](../../experiments/results/leg_odometry_grandtour/authors_iekf_rerun.json)):
  - CYN-1: 1.405668 m ATE, equal to Table I to all six digits. The current
    commit and the commit before the "covariance matrices left uninitialised"
    fix give identical output (the latter run twice), so that fix does not
    matter here.
  - ARC-3: 0.900464 m, bit-identical to the distributed trajectory.
  - The two CYN-1 IEKF files on the benchmark's Drive (2026-10-26) do not come
    from this code: `tum/iekf_traj_tum.csv` scores 23.921 m and
    `iekf/fused_state.csv` 5.225 m. Use the re-run, not those files.
- **Both filters, written from the papers, are level with the best published
  filters.**
  - CYN-1: Bloesch 1.431 m and InEKF 1.422 m ATE, against 1.406 m (IEKF) and
    1.363 m (IS).
  - ARC-3: Bloesch 0.855 m and InEKF 0.860 m, against 0.894 m (IS) and
    0.900 m (IEKF).
  - Their translational RPE over 1 m is higher than IS on CYN-1 (0.055 and
    0.056 vs 0.043 m) and about equal on ARC-3 (0.084 vs 0.070 m).
- **The InEKF matches the benchmark's IEKF code exactly when given that code's
  choices.** `inekf_benchmark_authors_parity` turns on, as opt-in flags that
  are not in the paper:
  - base-frame kinematics without the IMU lever arm;
  - `Phi = I + A dt`, with the noise mapped without Phi;
  - the KAIST position terms;
  - Euler mean propagation;
  - the pre-correction rotation for new contacts;
  - the base frame aligned with the world at start;
  - g = 9.80665 and a fixed dt of 2.5 ms.

  With these, the trajectory stays within 2.6e-8 m of the re-run authors' code
  over all of CYN-1, and the ATE is 1.405668 m (Table I). The paper-faithful
  defaults give 1.422 m on CYN-1 and 0.860 m on ARC-3, against 1.406 m and
  0.900 m for the benchmark's choices: about even.
- **The observability constraint is what makes Bloesch work.**
  - With the same noise, the plain EKF of Sec. III-D drifts in yaw: ATE rises
    7x on CYN-1 (1.43 → 9.99 m) and 6x on ARC-3 (0.86 → 5.19 m).
  - Translational RPE rises 3.7x on CYN-1 and 2.4x on ARC-3.
  - This is the inconsistency the paper's Sec. IV-B predicts, now measured on
    a real robot.
- **A bug in the first version of the InEKF, now fixed.** The first published
  results (2026-11-29) showed the InEKF drifting in yaw: CYN-1 5.645 m and
  ARC-3 1.940 m, and 28.13 / 14.21 m with the Hartley Table 1 noise. The cause
  was an indexing error in the contact augmentation of eq. (32): the new
  contact's y and z errors copied the position z error and an unrelated state,
  instead of the position y and z errors.
  - The noise-free tests, the Theorem 2 test and an equivariance check did not
    catch it, because their covariances stay tiny.
  - It was found by matching the benchmark's IEKF step by step. The test
    `ContactAugmentationCopiesPositionErrorPerAxis` now covers it.
  - All variants were re-run after the fix; the Bloesch results did not change.
- **The Hartley Table 1 noise is a poor fit for ANYmal.** The InEKF gives
  7.73 m on CYN-1 and 3.14 m on ARC-3, with 2-3x the translational RPE of the
  benchmark noise.
- **Bloesch with the Hartley Table 1 noise diverges on both sequences.** With
  the bias estimation disabled (Sec. IV-A allows this at runtime), it is stable:
  2.04 m on CYN-1 and 1.35 m on ARC-3.
  - **Cause.** The observability-constrained IMU reading f*_{k,1} of eq. 77
    divides the change between two a-priori positions by dt²/2. Each update is
    therefore amplified 1.6e5 times. On ARC-3, f*_{k,1} is 16-40 m/s² in normal
    operation and spikes to 1e3-1e4 just before the divergence at row 31716.
    The state then explodes within 25 steps while P stays well conditioned:
    a large update makes f*_{k,1} large, which feeds the next update through
    F_k.
  - **Opt-in fix (not in the paper).** `--oc-projection` enforces the same
    constraint the way Huang, Mourikis and Roumeliotis do (IJRR 2010), which
    the paper cites in Sec. IV-B. F_k and H_k are evaluated at the latest
    estimates, then replaced by the closest matrices that satisfy
    F_k U_k = U_{k+1} and H_k U = 0, with U (eq. 66) taken at the a-priori
    estimates. The observability unit test covers it.
  - **Result.** The protocol and success criteria were committed before the
    full runs (`oc_projection_protocol` in `grandtour_variants.json`). Both
    criteria are met:
    - with the Hartley Table 1 noise it finishes both sequences: 7.53 m on
      CYN-1 and 3.24 m on ARC-3, close to the InEKF with the same noise
      (7.73 / 3.14 m);
    - with the benchmark noise it is within 4 % of eqs. 71-79: 1.485 vs
      1.431 m and 0.867 vs 0.855 m.
  - **What it does not change.** The Hartley Table 1 noise remains a poor fit
    for ANYmal: disabling the bias estimation is still better (2.04 /
    1.35 m). The default stays the paper's eqs. 71-79.
- **Invariant smoother runs.**
  - **The smoother alone gives nothing over the filter.** With window 3 and
    without the Sec. V methods, the smoother reaches 1.422 m on CYN-1 and
    0.861 m on ARC-3, equal to the InEKF to the millimetre, and the window-1
    smoother gives the same. The output is the newest state of the window,
    which the later states cannot yet refine.
  - **Slip rejection and the contact loop help on CYN-1.** There the ATE is
    1.203 m, the lowest of all estimators, below the authors' IS (1.363 m).
    RPE over 1 m falls from 0.056 to 0.046 m.
  - **On ARC-3 they hurt the ATE.** It rises from 0.861 to 1.246 m. The
    translational RPE (0.084 → 0.078 m) and the body-aligned rotation
    (0.72° → 0.52°) still improve, so the loss is a slow drift rather than
    local error.
  - **Run history.** The three variants and their settings were committed
    before the full runs (`invariant_smoother_protocol` in
    `grandtour_variants.json`). The first two full runs were invalid because
    of numerical bugs, recorded there:
    - a covariance floor that swamped the bias random walk;
    - an indefinite marginal prior;
    - a near-singular covariance at duplicated time stamps.

    The bugs were diagnosed on CYN-1 prefixes. The numbers above are the
    third run, with unchanged variants.
  - **Why slip rejection hurts the ARC-3 ATE** (`sr_cl_diagnosis` in
    `grandtour_variants.json`; numbers in
    [`heading_diagnosis.json`](../../experiments/results/leg_odometry_grandtour/heading_diagnosis.json),
    from 2 s windows of yaw increment error against the ground truth):
    - It is slip rejection alone: SR only gives 1.246 m, CL only 0.862 m
      (as without either). With window 3 and the benchmark contact noise, the
      contact loop changes nothing measurable on either sequence.
    - Every smoother variant under-turns by about 0.5-1 % of the turn angle
      (slope of window error against ground-truth turn: -0.006 on ARC-3,
      -0.013 on CYN-1). Without SR the errors of left and right turns
      cancel on ARC-3 (-26.4° and +31.4°, net +3.3°).
    - SR lowers the local heading error (sum of absolute window errors
      98.6° → 86.6° on ARC-3, 68.0° → 64.9° on CYN-1), but on ARC-3 almost
      only in right turns (+31.4° → +18.2°; left -26.4° → -25.6°). The net
      heading drift becomes -8.9°, and the ATE follows the net drift.
    - The gyro-bias estimate is not the cause: the difference of the IMU-z
      bias estimates integrates to 1.4° over ARC-3.
    - On CYN-1 the same mechanism lowers the net drift (-2.3° → -0.8°), so
      the ATE gain there is partly the same cancellation effect. The sign of
      the SR effect on ATE is not robust across these two sequences; its
      effect on local heading error is.
  - **Runtime.** About 0.9 ms per step with window 3 and 0.45 ms with window
    1, against 0.11-0.58 ms (WS 1-5) for the authors' IS in the benchmark
    paper on its own hardware.
- **P-MUSE does not reproduce Table I** (negative result). The protocol and
  the three variants were committed before the full runs (`muse_protocol` in
  `grandtour_variants.json`).
  - ATE: `muse_main` 32.1 m on CYN-1 and 6.18 m on ARC-3, against 2.269 m
    for MUSE in Table I and 1.244 m for the authors' ARC-3 trajectory.
  - The leg velocity and the fusion work: translational RPE over 1 m is
    0.075 m on CYN-1 against 0.072 m for the authors' trajectory. The loss is
    heading. The attitude filter's gyro bias about the vertical
    drifts to about 1e-2 rad/s (final estimate, `stats.json` of the run), and
    the net heading drift over CYN-1 is -369° (`heading_diagnosis.json`).
  - **The authors' public attitude code shows the same drift.** Built
    from its headers with a small driver
    (`evaluation/muse_code_attitude/`, BSD-3 code, not committed) and run with
    its ANYmal configuration on the first 20000 rows of CYN-1, it drifts
    17.4° in yaw, against 35.4° for this implementation and 0.75° for the
    authors' distributed MUSE trajectory
    ([`muse_code_attitude.json`](../../experiments/results/leg_odometry_grandtour/muse_code_attitude.json)).
    So the published configuration does not give Table I either, and the
    setting used for Table I is unknown.
  - The factor of two between this implementation and the public code
    remains. Known differences: the code adds the NLO correction without
    re-projecting R onto SO(3), parametrises the XKF error through
    quaternion maps, and resets the XKF only on a 180° disagreement. These
    were not reproduced.
  - A lower NLO gain (kp 0.1, chosen on the CYN-1 prefix) helps ARC-3
    (3.04 m) but not CYN-1 (26.9 m).
- **Runtime.** On one core of an Intel Xeon at 2.1 GHz: about 24 µs per
  400 Hz step for Bloesch and 48 µs for InEKF, using dynamic-size Eigen
  matrices. The paper reports 0.02 ms for its IEKF on unspecified hardware.

Both sequences are development data: the variants were chosen without
tuning on them, but the history in `grandtour_variants.json` says which
runs were seen before which variant was added.

## Usage

```bash
cmake -S papers/leg_odometry -B build/leg_odometry -DCMAKE_BUILD_TYPE=Release
cmake --build build/leg_odometry -j"$(nproc)"
./build/leg_odometry/test_leg_odometry

E=papers/leg_odometry/evaluation
python3 $E/grandtour_benchmark.py fetch  --data-dir /data/grandtour   # ~520 MB, SHA-256 verified
python3 $E/grandtour_benchmark.py run    --data-dir /data/grandtour --binary build/leg_odometry/leg_odometry_cli
python3 $E/grandtour_benchmark.py report --data-dir /data/grandtour --out-json results.json --out-md results.md
python3 $E/grandtour_benchmark.py check  --results results.json
```

One run by hand:

```bash
./build/leg_odometry/leg_odometry_cli --method bloesch --robot /data/grandtour/anymal_d.cfg \
  --sensor /data/grandtour/CYN-1/sensor_data.csv --out traj.tum \
  --gyro 2.5e-7 --acc 2.5e-4 --foot-contact 2.5e-7 --gyro-bias 2.5e-13 --acc-bias 2.5e-13 --encoder 1e-5
```

**Input CSV.** The columns are:
- `t`;
- `imu_wx..imu_wz` and `imu_ax..imu_az` (IMU frame);
- `joint_pos_<URDF joint>` for every actuated joint of each leg chain;
- one contact column per leg (1 = contact).

**Robot config** (text, one item per line):

```
urdf anymal.urdf
base_link base
imu_link imu_link
leg LF LF_FOOT contact_LF
...
```

Each `leg` is a URDF chain from the base link to the foot frame; it may contain
any number of revolute or prismatic joints.

## Tests (`test/test_leg_odometry.cpp`)

The tests use `test/simulated_robot.h`, a synthetic robot with a turning,
rolling and pitching base, stance feet fixed in the world, and the IMU and
kinematic measurements that follow, for a quadruped trot.

- **URDF:**
  - parsing, the rpy convention, comments ignored;
  - zero-configuration chain;
  - Jacobian against finite differences for a 3-DoF leg and a 6-DoF chain;
  - IMU-frame foot position and encoder covariance.
- **Gamma_n** against the series of eq. 28.
- **Noise-free tracking** for both filters on the trot. Over 20 s
  (about 18 m), the position error stays below 5 cm and the attitude error
  below 0.6°.
- **InEKF contact augmentation and marginalisation** follow the stance pattern;
  the augmentation copies the position error per axis (eq. 32).
- **Hartley's Theorem 2:** an initial yaw and translation error is carried
  unchanged.
- **Bloesch Sec. IV-B:** along the unobservable yaw and translation directions
  (eq. 66), the information u^T P^-1 u never increases with the constraint.
  The plain EKF gains yaw information.
- **Bloesch eq. 21:** footholds relocate after each step.
- **IS:**
  - noise-free tracking, with and without slip rejection and the contact
    loop;
  - a yaw-rotated problem gives the rotated solution to 1e-8, because the
    costs are group-affine;
  - slip rejection halves the velocity error when a foot slips while
    reporting contact;
  - contact loops are built only along static contact runs, and the window
    stays bounded.
- **P-MUSE:**
  - the stance-leg mean of eqs. 3-4 is the IMU velocity (contact changes,
    where the simulator's finite-difference foot velocity is wrong, are
    marked as swing);
  - the NLO and XKF level a tilted start and estimate the observable gyro
    bias, accelerometer-only and with the default pseudo-magnetometer;
  - a noise-free trot is tracked with both value sets.

## Scope and next steps

- **Quadrupeds only.** Humanoids are out of scope until a public dataset with
  published kinematic-inertial numbers exists; flat-foot (6-DoF) contacts are
  not implemented.
- **MUSE slip detection (eq. 5) is not implemented**: it needs the
  controller's desired foot velocities, which the GrandTour CSVs do not have.
- **Open: why the published MUSE trajectory keeps its heading** while the
  public attitude code with its ANYmal configuration does not.
