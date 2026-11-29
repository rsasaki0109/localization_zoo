"""Contract tests for the evo port used by the leg odometry benchmark."""

import importlib.util
import json
import unittest
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[1]
EVAL = REPO_ROOT / "papers/leg_odometry/evaluation"


def load(name):
    spec = importlib.util.spec_from_file_location(name, EVAL / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


tm = load("trajectory_metrics")


def rot_z(a):
    c, s = np.cos(a), np.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def to_quat(R):
    """Rotation matrix -> (x, y, z, w), Shepperd's method."""
    tr = np.trace(R)
    if tr > max(R[0, 0], R[1, 1], R[2, 2]):
        w = np.sqrt(1 + tr) / 2
        q = [(R[2, 1] - R[1, 2]) / (4 * w), (R[0, 2] - R[2, 0]) / (4 * w), (R[1, 0] - R[0, 1]) / (4 * w), w]
    else:
        i = int(np.argmax(np.diag(R)))
        j, k = (i + 1) % 3, (i + 2) % 3
        r = np.sqrt(1 + R[i, i] - R[j, j] - R[k, k])
        q = [0.0, 0.0, 0.0, (R[k, j] - R[j, k]) / (2 * r)]
        q[i] = r / 2
        q[j] = (R[j, i] + R[i, j]) / (2 * r)
        q[k] = (R[k, i] + R[i, k]) / (2 * r)
    return np.array(q)


def make_traj(n=2000, dt=0.005, mount=np.eye(3), world=np.eye(3), offset=np.zeros(3), scale=1.0, t0=0.0):
    t = t0 + dt * np.arange(n)
    rows = []
    for k, tk in enumerate(t):
        yaw = 0.3 * tk
        p = scale * np.array([np.sin(0.2 * tk) * 5, tk * 0.5, 0.1 * np.sin(tk)])
        R = world @ rot_z(yaw) @ mount
        rows.append(np.concatenate([[tk], world @ p + offset, to_quat(R)]))
    return np.array(rows)


class TrajectoryMetricsTest(unittest.TestCase):
    def test_identical_trajectories_have_zero_error(self):
        ref = make_traj()
        m = tm.paper_metrics(ref, ref.copy())
        for k, v in m.items():
            self.assertLess(abs(v), 1e-6, k)

    def test_ate_removes_rigid_world_transform(self):
        ref = make_traj()
        est = make_traj(world=rot_z(1.1), offset=np.array([3.0, -2.0, 1.0]))
        self.assertLess(tm.ate(ref, est), 1e-9)
        self.assertGreater(tm.ate(ref, est, align=False), 1.0)

    def test_point_distance_is_a_difference_of_distances(self):
        ref = make_traj()
        est = make_traj(scale=1.1)
        # Over 1 m of estimated path the reference covers 1/1.1 m.
        self.assertAlmostEqual(tm.rpe(ref, est, 1.0, "m", "point_distance"), 1.0 - 1.0 / 1.1, delta=0.01)

    def test_rot_part_sees_the_body_mounting_and_alignment_removes_it(self):
        ref = make_traj()
        mount = np.array([[-1.0, 0, 0], [0, 1, 0], [0, 0, -1]])  # ANYmal IMU mounting
        est = make_traj(mount=mount)
        self.assertGreater(tm.rpe(ref, est, 1.0, "m", "rot_part"), 0.1)
        self.assertLess(tm.rpe_deg_body_aligned(ref, est), 1e-6)

    def test_association_follows_evo_nearest_within_10ms(self):
        ref = make_traj(n=100, dt=0.01)
        est = make_traj(n=400, dt=0.0025, t0=0.0004)
        r, e = tm.associate(ref, est)
        self.assertEqual(len(r), 100)
        self.assertLessEqual(np.max(np.abs(r[:, 0] - e[:, 0])), 0.00125 + 1e-12)
        idx1, idx2 = tm.matching_time_indices(np.array([0.0, 1.0, 5.0]), np.array([0.004, 0.995, 1.004]))
        self.assertEqual(list(idx1), [0, 1])
        self.assertEqual(list(idx2), [0, 2])


class GrandTourManifestTest(unittest.TestCase):
    def test_manifest_variants_and_expected_are_consistent(self):
        dataset = json.loads((EVAL / "grandtour_dataset.json").read_text())
        variants = json.loads((EVAL / "grandtour_variants.json").read_text())
        expected = json.loads((EVAL / "grandtour_expected.json").read_text())
        for seq, entry in dataset["sequences"].items():
            for f in entry["files"].values():
                self.assertEqual(len(f["sha256"]), 64)
            self.assertEqual(set(expected["sequences"][seq]["variants"]), {v["name"] for v in variants["variants"]})
        for v in variants["variants"]:
            self.assertIn(v["noise"], variants["noise_sets"])
            self.assertIn(v["method"], ("inekf", "bloesch", "is", "muse"))

    def test_stored_results_pass_the_drift_check(self):
        bench = load("grandtour_benchmark")
        results = REPO_ROOT / "experiments/results/leg_odometry_grandtour/results.json"

        class Args:
            pass

        a = Args()
        a.results = str(results)
        bench.cmd_check(a)  # raises SystemExit on drift


if __name__ == "__main__":
    unittest.main()
