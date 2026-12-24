#!/usr/bin/env python3
from __future__ import annotations
import importlib.util, io, json, math, pathlib, tempfile, unittest
from unittest import mock

ROOT = pathlib.Path(__file__).parents[1]
spec = importlib.util.spec_from_file_location("public_benchmark", ROOT / "evaluation" / "public_dataset_benchmark.py")
tool = importlib.util.module_from_spec(spec); spec.loader.exec_module(tool)
check_spec = importlib.util.spec_from_file_location("check_public_benchmark", ROOT / "evaluation" / "check_public_benchmark.py")
checker = importlib.util.module_from_spec(check_spec); check_spec.loader.exec_module(checker)

class PublicDatasetTest(unittest.TestCase):
    def test_registry_pins_rights_and_hashes(self):
        data = tool.registry()
        self.assertEqual(set(data), {"cgu_bes", "uci_har", "parkinson"})
        self.assertTrue(all(item["license"] == "CC BY 4.0" for item in data.values()))
        self.assertEqual(data["cgu_bes"]["md5"], "2849b34a3a31bf299fef1f500187ac09")
        self.assertEqual(data["uci_har"]["md5"], "96924e20fe5b8c9ffc2196eec7d5048f")

    def test_empty_figshare_license_falls_back_to_datacite_only(self):
        empty = {"license": {"value": None, "name": None, "url": None}}
        with mock.patch.object(tool, "_datacite_license", return_value="CC BY 4.0") as datacite:
            self.assertEqual(tool._article_license(empty, "10.1/x"), ("CC BY 4.0", "datacite"))
            datacite.assert_called_once_with("10.1/x")
            datacite.reset_mock()
            # A license that Figshare states is never overridden.
            self.assertEqual(tool._article_license({"license": {"name": "CC BY-NC 4.0"}}, "10.1/x"),
                             ("CC BY-NC 4.0", "figshare"))
            datacite.assert_not_called()

    def test_datacite_license_is_none_when_missing_or_ambiguous(self):
        def rights(*names):
            body = {"data": {"attributes": {"rightsList": [{"rightsIdentifier": n} for n in names]}}}
            return io.BytesIO(json.dumps(body).encode())
        for names, expected in ((("cc-by-4.0",), "CC BY 4.0"), (("cc-by-nc-4.0",), "cc-by-nc-4.0"),
                                ((), None), (("cc-by-4.0", "cc0-1.0"), None)):
            with mock.patch.object(tool.urllib.request, "urlopen", return_value=rights(*names)):
                self.assertEqual(tool._datacite_license("10.1/x"), expected)

    def test_fixed_public_metrics_separate_subjects_and_reject_jump(self):
        fixture = json.loads((ROOT / "test/data/public_imu/cgu_bes_metrics_fixture.json").read_text())
        rows = fixture["recordings"]
        self.assertFalse({r["subject"] for r in rows if r["split"] == "train"} &
                         {r["subject"] for r in rows if r["split"] == "test"})
        predicts = lambda r: r["max_accel_norm"] >= 45 and r["max_gyro_norm"] >= 1 and r["posture_change_deg"] >= 30
        self.assertTrue(all(predicts(r) for r in rows if r["label"] == "fall"))
        self.assertTrue(all(not predicts(r) for r in rows if r["label"] == "adl"))

    def test_cgu_conversion_units_and_manifest(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory); source = root / "raw"; source.mkdir()
            lines = ["Subject01_ForwardFall", "FALL", "ForwardFall", "AccX, AccY, AccZ, GyroX, GyroY, GyroZ"]
            lines += [f"0, 0, 1, 0, 0, 0" for _ in range(200)]
            lines += ["3, 0, 1, 2, 0, 0", "0, 1, 0, 0, 0, 0"] * 100
            (source / "Subject01_ForwardFall.txt").write_text("\n".join(lines), encoding="utf-8")
            entries = tool.convert_cgu(source, root / "out")
            self.assertEqual(entries[0]["split"], "train")
            self.assertEqual(entries[0]["label"], "fall")
            csv_text = (root / "out" / entries[0]["path"]).read_text()
            self.assertIn("9.806650000", csv_text)

    def test_tuning_uses_training_split_and_writes_policy(self):
        fixture = json.loads((ROOT / "test/data/public_imu/cgu_bes_metrics_fixture.json").read_text())
        with tempfile.TemporaryDirectory() as directory:
            result = tool.tune(fixture["recordings"], pathlib.Path(directory))
            self.assertEqual(result["training_split"], "CGU-BES Subject01-09")
            self.assertTrue((pathlib.Path(directory) / "wearable-public-v1-policy.json").exists())
            self.assertIn("impact_requires_accel_and_gyro: true", (pathlib.Path(directory) / "wearable-public-v1.yaml").read_text())

    def test_self_contained_report(self):
        report = {"passed": True, "groups": {"cgu_bes": {"recordings": 1,
                  "fall_sensitivity": 1.0, "adl_false_positive_rate": 0.0,
                  "median_latency_s": 0.4}}, "results": [], "acceptance": {}}
        with tempfile.TemporaryDirectory() as directory:
            baseline = json.loads(json.dumps(report)); baseline["passed"] = False
            baseline["groups"]["cgu_bes"]["adl_false_positive_rate"] = 0.5
            output = pathlib.Path(directory) / "report.html"; tool.render(report, output, baseline)
            text = output.read_text(encoding="utf-8")
            self.assertIn("Public IMU benchmark", text)
            self.assertIn("Baseline → tuned", text)
            self.assertNotIn("<script src=", text)

    def test_regression_check_accepts_expected_and_flags_drift(self):
        expected = json.loads(checker.EXPECTED.read_text())
        self.assertEqual(checker.compare_groups({"groups": expected["groups"], "passed": expected["passed"]}, expected), [])
        drifted = json.loads(json.dumps(expected["groups"]))
        drifted["cgu_bes"]["fall_sensitivity"] -= 0.01; drifted["uci_har"]["cli_failures"] = 1; del drifted["parkinson"]
        errors = checker.compare_groups({"groups": drifted, "passed": expected["passed"]}, expected)
        self.assertEqual(len(errors), 3)
        self.assertTrue(any("cgu_bes.fall_sensitivity" in e for e in errors))

    def test_regression_check_compares_tuned_values_not_comments(self):
        with tempfile.TemporaryDirectory() as directory:
            tuned = pathlib.Path(directory)
            frozen = checker.CONFIG_DIR / "wearable-public-v1.yaml"
            body = "\n".join(l for l in frozen.read_text().splitlines() if not l.startswith("#"))
            (tuned / "wearable-public-v1.yaml").write_text(body)
            policy = json.loads((checker.CONFIG_DIR / "wearable-public-v1-policy.json").read_text()); policy.pop("description")
            (tuned / "wearable-public-v1-policy.json").write_text(json.dumps(policy))
            self.assertEqual(checker.compare_tuning(tuned, checker.CONFIG_DIR), [])
            (tuned / "wearable-public-v1.yaml").write_text(body.replace("45.0", "40.0"))
            self.assertEqual(len(checker.compare_tuning(tuned, checker.CONFIG_DIR)), 1)

    def test_expected_metrics_match_documented_result(self):
        cgu = json.loads(checker.EXPECTED.read_text())["groups"]["cgu_bes"]
        self.assertEqual(f"{cgu['fall_sensitivity']:.1%}", "96.7%")
        self.assertEqual(f"{cgu['median_latency_s']:.2f}", "2.13")
        self.assertEqual(f"{cgu['adl_false_positive_rate']:.1%}", "0.0%")
        doc = (ROOT / "evaluation" / "public_datasets.md").read_text()
        self.assertIn("96.7% CGU", doc)
        self.assertIn("acceptance gates pass", doc)
        policy = json.loads((ROOT / "config" / "wearable-public-v1-policy.json").read_text())
        self.assertEqual((policy["pre_window_s"], policy["post_window_s"], policy["minimum_posture_change_deg"]),
                         ([2.0, 1.0], [0.5, 1.5], 50.0))
        self.assertEqual(policy["confirmation_source"], "sdk")
        self.assertEqual((policy["vqf_confirmation"]["threshold_deg"], policy["vqf_confirmation"]["dwell_s"]),
                         (50.0, 0.1))
        profile = (ROOT / "config" / "wearable-public-v1.yaml").read_text()
        self.assertIn("posture_confirmation: true", profile)

    def test_early_confirmation_needs_a_settled_window(self):
        policy = {"minimum_posture_change_deg": 50.0, "pre_window_s": [2.0, 1.0], "post_window_s": [0.5, 1.5],
                  "early_confirmation": {"start_s": 0.25, "length_s": 0.25, "step_s": 0.05, "max_spread_deg": 10.0}}
        def write(path, wobble):
            rows = ["timestamp,gx,gy,gz,ax,ay,az"]
            for i in range(1000):  # 5 s at 200 Hz: upright, impact at 3.0 s, lying from 3.05 s
                t = i / 200.0
                if t < 3.05:
                    accel = (0.0, 0.0, 9.8)
                else:  # lying; optionally swinging +-40 degrees until 4.0 s
                    tilt = math.radians(40.0) * math.sin(40.0 * t) if (wobble and t < 4.0) else 0.0
                    accel = (9.8 * math.cos(tilt), 0.0, 9.8 * math.sin(tilt))
                rows.append(f"{t:.3f},0,0,0,{accel[0]},{accel[1]},{accel[2]}")
            path.write_text("\n".join(rows))
        with tempfile.TemporaryDirectory() as directory:
            settled = pathlib.Path(directory) / "settled.csv"; write(settled, False)
            self.assertAlmostEqual(tool.causal_confirmation(settled, [3.0], policy), 3.5)
            moving = pathlib.Path(directory) / "moving.csv"; write(moving, True)
            confirmed = tool.causal_confirmation(moving, [3.0], policy)
            self.assertIsNotNone(confirmed)
            self.assertGreater(confirmed, 3.9)  # waits until the body settles

    def test_posture_confirmation_is_causal(self):
        policy = {"minimum_posture_change_deg": 30.0, "pre_window_s": [1.5, 0.5], "post_window_s": [0.25, 0.75]}
        with tempfile.TemporaryDirectory() as directory:
            path = pathlib.Path(directory) / "r.csv"
            rows = ["timestamp,gx,gy,gz,ax,ay,az"]
            for i in range(600):  # 3 s at 200 Hz: upright, impact at 1.6 s, lying from 1.7 s
                t = i / 200.0
                accel = (0.0, 0.0, 9.8) if t < 1.7 else (9.8, 0.0, 0.0)
                rows.append(f"{t:.3f},0,0,0,{accel[0]},{accel[1]},{accel[2]}")
            path.write_text("\n".join(rows))
            self.assertAlmostEqual(tool.causal_confirmation(path, [1.6], policy), 2.35)
            # An impact too close to the end cannot be confirmed yet.
            self.assertIsNone(tool.causal_confirmation(path, [2.5], policy))
            # Same posture before and after: not a fall candidate.
            self.assertIsNone(tool.causal_confirmation(path, [0.9], {**policy, "post_window_s": [0.0, 0.5]}))

if __name__ == "__main__": unittest.main()
