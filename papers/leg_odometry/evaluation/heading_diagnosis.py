#!/usr/bin/env python3
"""Heading-drift breakdown of leg odometry runs on GrandTour (not a paper metric).

Splits the yaw drift of each run into 2 s windows: the error of a window is
the estimated yaw increment minus the ground-truth yaw increment.  Their sum
is the net heading drift; their absolute sum measures local heading error.
Windows are grouped by the ground-truth turn (left > 2 deg, right < -2 deg,
straight otherwise).  Optional --state-log files (leg_odometry_cli
--state-log) add the angle that the difference of the IMU-z gyro-bias estimates
integrates to (IMU z is close to the gravity axis on ANYmal D),
relative to the first run given.

  heading_diagnosis.py --data-dir DATA --sequences CYN-1 ARC-3 \
      --variants is_benchmark is_benchmark_sr is_benchmark_cl is_benchmark_sr_cl \
      --out-json heading_diagnosis.json [--state-log SEQ:VARIANT:CSV ...]
"""
import argparse
import json
from pathlib import Path

import numpy as np

import trajectory_metrics as tm

WINDOW = 2.0


def yaw(traj):
    R = tm.quat_to_rot(traj[:, 4:8])
    return np.unwrap(np.arctan2(R[:, 1, 0], R[:, 0, 0]))


def breakdown(ref, est):
    t0 = est[0, 0]
    T = np.arange(0.0, est[-1, 0] - t0 - WINDOW, WINDOW)
    ye = np.interp(T, est[:, 0] - t0, yaw(est))
    yg = np.interp(T, ref[:, 0] - t0, yaw(ref))
    turn = np.degrees(np.diff(yg))
    err = np.degrees(np.diff(ye)) - turn
    return {
        "net_heading_drift_deg": float(err.sum()),
        "sum_abs_window_error_deg": float(np.abs(err).sum()),
        "left_turns_deg": float(err[turn > 2.0].sum()),
        "right_turns_deg": float(err[turn < -2.0].sum()),
        "straight_deg": float(err[np.abs(turn) <= 2.0].sum()),
        "yaw_rate_scale_slope": float(np.polyfit(turn, err, 1)[0]),
        "windows": int(len(err)),
    }


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--sequences", nargs="+", required=True)
    ap.add_argument("--variants", nargs="+", required=True)
    ap.add_argument("--state-log", nargs="*", default=[], help="SEQ:VARIANT:CSV")
    ap.add_argument("--out-json", required=True)
    a = ap.parse_args()
    data = Path(a.data_dir)
    logs = {}
    for s in a.state_log:
        seq, var, path = s.split(":", 2)
        logs[(seq, var)] = np.genfromtxt(path, delimiter=",", names=True)
    out = {"note": __doc__.strip().splitlines()[0], "window_s": WINDOW, "sequences": {}}
    for seq in a.sequences:
        ref = tm.load_tum(data / seq / "groundtruth_traj_tum.csv")
        res = {}
        for v in a.variants:
            est = tm.load_tum(data / seq / "runs" / v / "traj_tum.csv")
            m = breakdown(ref, est)
            m["ate_m"] = tm.paper_metrics(ref, est)["ate_m"]
            res[v] = m
        base = next((v for v in a.variants if (seq, v) in logs), None)
        for v in a.variants:
            if base is None or (seq, v) not in logs or v == base:
                continue
            x, b = logs[(seq, v)], logs[(seq, base)]
            n = min(len(x), len(b))
            t = x["t"][:n]
            d = (x["bg_z"][:n] - b["bg_z"][:n])[1:] * np.diff(t)
            res[v][f"gyro_bias_imu_z_integral_vs_{base}_deg"] = float(np.degrees(d.sum()))
            res[v]["mean_slip_factors_per_window"] = float(x["slip_factors"].sum() / (10 * len(x)))
        out["sequences"][seq] = res
    Path(a.out_json).write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
