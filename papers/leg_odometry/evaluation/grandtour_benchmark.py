#!/usr/bin/env python3
"""Leg odometry on the GrandTour CSVs of the IIT DLS proprioceptive benchmark.

  fetch   download the CSVs and the ANYmal URDF, verify SHA-256
  run     run every variant of grandtour_variants.json on every sequence
  report  score the runs and the authors' distributed trajectories with the
          paper's metrics (trajectory_metrics.py) -> results.json / .md
  check   compare a results.json with the committed expected values

Example:
  python3 grandtour_benchmark.py fetch  --data-dir /data/grandtour
  python3 grandtour_benchmark.py run    --data-dir /data/grandtour --binary build/leg_odometry_cli
  python3 grandtour_benchmark.py report --data-dir /data/grandtour --out-json results.json --out-md results.md
  python3 grandtour_benchmark.py check  --results results.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import subprocess
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import trajectory_metrics as tm  # noqa: E402

DATASET = json.loads((HERE / "grandtour_dataset.json").read_text())
VARIANTS = json.loads((HERE / "grandtour_variants.json").read_text())
EXPECTED = HERE / "grandtour_expected.json"
AUTHORS = {"MUSE": "muse_traj_tum.csv", "IEKF": "iekf_traj_tum.csv", "IS": "is_traj_tum.csv"}
METRICS = ["ate_m", "rpe_1m_m", "rpe_1f_m", "rpe_1m_rot_part", "rpe_1f_rot_part", "rpe_1m_deg", "rpe_1m_deg_body_aligned"]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(url: str, dest: Path, digest: str) -> None:
    if dest.exists() and sha256(dest) == digest:
        print(f"[ok] {dest}")
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    print(f"[get] {dest.name} <- {url}")
    with urllib.request.urlopen(url, timeout=120) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f, 1 << 20)
    got = sha256(tmp)
    if got != digest:
        tmp.unlink()
        raise SystemExit(f"SHA-256 mismatch for {dest.name}: {got} != {digest}")
    tmp.rename(dest)


def cmd_fetch(a) -> None:
    data = Path(a.data_dir)
    u = DATASET["urdf"]
    download(u["url"], data / u["path"], u["sha256"])
    for seq in a.sequences:
        for name, f in DATASET["sequences"][seq]["files"].items():
            download(DATASET["drive_download"].format(id=f["id"]), data / seq / name, f["sha256"])


def variant_args(v) -> list[str]:
    return VARIANTS["noise_sets"][v["noise"]]["args"] + v["args"]


def cmd_run(a) -> None:
    data = Path(a.data_dir)
    cfg = data / "anymal_d.cfg"
    cfg.write_text((HERE / "anymal_d.cfg").read_text())
    jobs = []
    for seq in a.sequences:
        for v in VARIANTS["variants"]:
            if a.variants and v["name"] not in a.variants:
                continue
            out = data / seq / "runs" / v["name"]
            out.mkdir(parents=True, exist_ok=True)
            cmd = [str(Path(a.binary).resolve()), "--method", v["method"], "--robot", str(cfg),
                   "--sensor", str(data / seq / "sensor_data.csv"), "--out", str(out / "traj_tum.csv"),
                   "--stats", str(out / "stats.json")] + variant_args(v)
            jobs.append((seq, v["name"], cmd, out))

    def go(job):
        seq, name, cmd, out = job
        with open(out / "log.txt", "w") as log:
            log.write(" ".join(cmd) + "\n")
            log.flush()
            rc = subprocess.call(cmd, stdout=log, stderr=subprocess.STDOUT)
        print(f"[{'ok' if rc == 0 else 'FAIL'}] {seq} {name}")
        return rc

    with ThreadPoolExecutor(max_workers=a.jobs) as ex:
        rcs = list(ex.map(go, jobs))
    if any(rcs):
        raise SystemExit(1)


def finite_metrics(ref, est):
    if not all(math.isfinite(x) for x in est[:, 1:].ravel()):
        bad = int((~(abs(est[:, 1:]) < float("inf"))).any(axis=1).argmax())
        return {"diverged": True, "first_nonfinite_row": bad, "rows": int(len(est))}
    m = tm.paper_metrics(ref, est)
    m["path_length_m"] = float(sum(
        ((ref[1:, 1:4] - ref[:-1, 1:4]) ** 2).sum(axis=1) ** 0.5))
    return m


def cmd_report(a) -> None:
    data = Path(a.data_dir)
    out = {"dataset": DATASET["benchmark_repository"], "benchmark_commit": DATASET["benchmark_commit"],
           "metric_note": tm.__doc__.strip().splitlines()[0], "sequences": {}}
    for seq in a.sequences:
        ref = tm.load_tum(data / seq / "groundtruth_traj_tum.csv")
        res = {"authors": {}, "variants": {}}
        for name, fname in AUTHORS.items():
            res["authors"][name] = finite_metrics(ref, tm.load_tum(data / seq / fname))
        for v in VARIANTS["variants"]:
            run = data / seq / "runs" / v["name"]
            if not (run / "traj_tum.csv").exists():
                continue
            m = finite_metrics(ref, tm.load_tum(run / "traj_tum.csv"))
            stats = json.loads((run / "stats.json").read_text()) if (run / "stats.json").exists() else {}
            m["us_per_step"] = stats.get("us_per_step")
            m["command"] = " ".join(["leg_odometry_cli", "--method", v["method"]] + variant_args(v))
            res["variants"][v["name"]] = m
        out["sequences"][seq] = res
        print(f"[done] {seq}")
    Path(a.out_json).write_text(json.dumps(out, indent=2) + "\n")
    if a.out_md:
        Path(a.out_md).write_text(markdown(out))


def fmt(x, nd=3):
    return "-" if x is None else f"{x:.{nd}f}"


def markdown(r) -> str:
    lines = ["# Leg odometry on GrandTour (IIT DLS benchmark CSVs)", "",
             "Generated by `papers/leg_odometry/evaluation/grandtour_benchmark.py report`.",
             "ATE: SE(3)-aligned RMSE. RPE 1 m: difference of distances over 1 m of estimated path (evo point_distance).",
             "rot_part: ||R_E - I||_F over 1 m (the paper's degree row). deg (body aligned): rotation angle after removing",
             "the constant IMU/CPT7 mounting (not in the paper).", "",
             "The CYN-1 IEKF files on the benchmark's Drive do not come from the authors' code: built and re-run",
             "from source, that code gives 1.405668 m ATE on CYN-1, equal to Table I",
             "(experiments/results/leg_odometry_grandtour/authors_iekf_rerun.json).", ""]
    pub = DATASET["published"]
    for seq, res in r["sequences"].items():
        lines += [f"## {seq}", "", "| Estimator | ATE [m] | RPE 1 m [m] | RPE 1 f [m] | rot_part 1 m | rot_part 1 f | deg 1 m (body aligned) | us/step |",
                  "|---|---:|---:|---:|---:|---:|---:|---:|"]
        if seq in pub:
            for name, m in pub[seq].items():
                lines.append(f"| {name}, paper Table I | {fmt(m['ate_m'])} | {fmt(m['rpe_1m_m'], 4)} | {fmt(m['rpe_1f_m'], 6)} | "
                             f"{fmt(m['rpe_1m_rot_part'])} | {fmt(m['rpe_1f_rot_part'], 6)} | - | - |")
        for group, label in (("authors", "authors' distributed trajectory"), ("variants", None)):
            for name, m in res[group].items():
                title = f"{name}, {label}" if label else f"`{name}`"
                if m.get("diverged"):
                    lines.append(f"| {title} | diverged (non-finite from row {m['first_nonfinite_row']}) | | | | | | |")
                    continue
                lines.append(f"| {title} | {fmt(m['ate_m'])} | {fmt(m['rpe_1m_m'], 4)} | {fmt(m['rpe_1f_m'], 6)} | "
                             f"{fmt(m['rpe_1m_rot_part'])} | {fmt(m['rpe_1f_rot_part'], 6)} | {fmt(m['rpe_1m_deg_body_aligned'])} | "
                             f"{fmt(m.get('us_per_step'), 1)} |")
        lines.append("")
    return "\n".join(lines)


def cmd_check(a) -> None:
    got = json.loads(Path(a.results).read_text())
    exp = json.loads(EXPECTED.read_text())
    bad = []
    for seq, groups in exp["sequences"].items():
        for group, entries in groups.items():
            for name, m in entries.items():
                g = got["sequences"].get(seq, {}).get(group, {}).get(name)
                if g is None:
                    bad.append(f"{seq}/{group}/{name}: missing")
                    continue
                if m.get("diverged") or g.get("diverged"):
                    if bool(m.get("diverged")) != bool(g.get("diverged")):
                        bad.append(f"{seq}/{group}/{name}: divergence changed")
                    continue
                for k in METRICS:
                    if abs(g[k] - m[k]) > exp["tolerance_rel"] * abs(m[k]) + 1e-9:
                        bad.append(f"{seq}/{group}/{name}/{k}: {g[k]:.6f} vs expected {m[k]:.6f}")
    if bad:
        print("\n".join(bad))
        raise SystemExit(1)
    print("results match grandtour_expected.json")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    seqs = list(DATASET["sequences"])
    for name in ("fetch", "run", "report"):
        s = sub.add_parser(name)
        s.add_argument("--data-dir", required=True)
        s.add_argument("--sequences", nargs="+", default=seqs, choices=seqs)
    sub.choices["run"].add_argument("--binary", required=True)
    sub.choices["run"].add_argument("--variants", nargs="*")
    sub.choices["run"].add_argument("--jobs", type=int, default=os.cpu_count() or 1)
    sub.choices["report"].add_argument("--out-json", required=True)
    sub.choices["report"].add_argument("--out-md")
    c = sub.add_parser("check")
    c.add_argument("--results", required=True)
    a = p.parse_args()
    {"fetch": cmd_fetch, "run": cmd_run, "report": cmd_report, "check": cmd_check}[a.cmd](a)


if __name__ == "__main__":
    main()
