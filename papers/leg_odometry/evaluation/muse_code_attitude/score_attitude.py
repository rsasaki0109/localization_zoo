#!/usr/bin/env python3
"""Attitude-only comparison on a time prefix (not a paper metric).

For each rotation trajectory: the yaw change from its first pose minus the
ground-truth yaw change, at the end of the prefix, and the body-aligned
rotation RPE over 1 m.  All trajectories use the positions of --positions
(so the 1 m segments are the same) and their own orientations.

  score_attitude.py --data-dir DATA --seq CYN-1 --t-end T --positions P.tum \
      --rot NAME=ROT.tum [...] --out-json OUT
"""
import argparse, json, sys
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import trajectory_metrics as tm


def yaw(x):
    R = tm.quat_to_rot(x[:, 4:8])
    return np.degrees(np.unwrap(np.arctan2(R[:, 1, 0], R[:, 0, 0])))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--data-dir", required=True)
    ap.add_argument("--seq", required=True)
    ap.add_argument("--t-end", type=float, required=True)
    ap.add_argument("--positions", required=True)
    ap.add_argument("--rot", nargs="+", required=True)
    ap.add_argument("--out-json", required=True)
    a = ap.parse_args()
    ref = tm.load_tum(Path(a.data_dir) / a.seq / "groundtruth_traj_tum.csv")
    pos = tm.load_tum(a.positions)
    pos = pos[pos[:, 0] <= a.t_end]
    out = {"note": __doc__.strip().splitlines()[0], "sequence": a.seq, "t_end": a.t_end, "results": {}}
    for item in a.rot:
        name, path = item.split("=", 1)
        rot = tm.load_tum(path)
        rot = rot[rot[:, 0] <= a.t_end]
        p, r = tm.associate(pos, rot)
        est = np.hstack([p[:, :4], r[:, 4:8]])
        g, e = tm.associate(ref, est)
        dy = (yaw(e) - yaw(e)[0]) - (yaw(g) - yaw(g)[0])
        out["results"][name] = {"yaw_drift_vs_gt_deg_abs": float(abs(dy[-1])),
                                "rpe_1m_deg_body_aligned": float(tm.rpe_deg_body_aligned(ref, est))}
    Path(a.out_json).write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
