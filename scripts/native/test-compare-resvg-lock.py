# SPDX-License-Identifier: Apache-2.0
"""Synthetic comparator tests and internal consistency of the pinned observations."""
import base64
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("resvg", Path(__file__).with_name("compare-resvg-lock.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
PIN = "f" * 64
REV = "3495d870" + "a" * 32
OBSERVED = {"crates": {"png@0.17.5": {"checksum": PIN}},
            "renderer": {"packages": {"resvg": "0.34.1"}, "commit": REV}}
LOCK = f"""version = 3
[[package]]
name = "resvg-js"
version = "1.0.0"
[[package]]
name = "resvg"
version = "0.34.1"
source = "git+https://github.com/zimond/resvg?rev=3495d870#{REV}"
[[package]]
name = "png"
version = "0.17.5"
source = "{m.REGISTRY}"
checksum = "{PIN}"
"""


class ComparisonTests(unittest.TestCase):
    def test_even_matching_paths_are_not_closure(self):
        result = m.compare(LOCK.encode(), OBSERVED)
        self.assertEqual(result["status"], "no-observed-conflicts")
        self.assertEqual(result["matchingRegistryCoordinates"], 1)
        for key in ("sourceClosureVerified", "executed", "distributionApproved"):
            self.assertIs(result[key], False)

    def test_missing_changed_and_ambiguous_registry_coordinates(self):
        for conflict, lock in [
            ("missingName", LOCK.replace('"png"', '"not-png"')),
            ("otherVersion", LOCK.replace("0.17.5", "0.17.8")),
            ("sourceOrChecksum", LOCK.replace(PIN, "0" * 64)),
            ("sourceOrChecksum", LOCK.replace(m.REGISTRY, "registry+https://example.invalid")),
            ("sourceOrChecksum", LOCK + "[[package]]" + LOCK.split("[[package]]")[-1]),
        ]:
            with self.subTest(conflict=conflict):
                result = m.compare(lock.encode(), OBSERVED)
                self.assertEqual(result["status"], "conflicts-found")
                self.assertEqual(result["registryConflicts"][conflict], ["png@0.17.5"])

    def test_wrapper_and_full_checkout_revision_are_required(self):
        for changed in [LOCK.replace("1.0.0", "2.6.2"), LOCK.replace(REV, REV[:-1] + "b")]:
            self.assertEqual(m.compare(changed.encode(), OBSERVED)["status"], "conflicts-found")
        for raw in [b"", b"version=3", b"version=3\npackage=[1]"]:
            with self.assertRaises(ValueError):
                m.compare(raw, OBSERVED)

    def test_archive_and_member_pins_precede_path_inspection(self):
        blob = b"test bytes"
        output = io.BytesIO()
        member = tarfile.TarInfo("package/addon.node")
        member.size = len(blob)
        with tarfile.open(fileobj=output, mode="w:gz") as tar:
            tar.addfile(member, io.BytesIO(blob))
        archive = output.getvalue()
        sri = "sha512-" + base64.b64encode(hashlib.sha512(archive).digest()).decode("ascii")
        pin = {"name": "addon", "version": "1", "platformFile": member.name,
               "sha256": hashlib.sha256(blob).hexdigest(), "archiveSRI": sri}
        pnpm = f"  'addon@1':\n    resolution: {{integrity: {sri}}}\n"
        self.assertEqual(m.addon(archive, pin, pnpm), blob)
        for data, identity, lock in [(archive + b"!", pin, pnpm), (archive, pin, ""),
                                     (archive, dict(pin, sha256=PIN), pnpm)]:
            with self.assertRaises(ValueError):
                m.addon(data, identity, lock)

    def test_path_normalization_does_not_emit_local_directories(self):
        data = (b"/private/.cargo/registry/src/index.crates.io-abc/png-0.17.5/src/"
                b"\0/private/.cargo/git/checkouts/resvg-def/3495d87/crates/resvg/src/"
                b"\0/rustc/" + REV.encode() + b"/library/std/")
        for raw in [data, data.replace(b"/", b"\\")]:
            self.assertEqual(m.paths(raw), ({"png@0.17.5"}, {REV}, {("3495d87", "resvg")}))

    def test_input_limits_before_comparison(self):
        with tempfile.TemporaryDirectory() as work:
            root = Path(work)
            path = root / "Cargo.lock"
            for candidate in [root, path]:
                with self.assertRaises(ValueError):
                    m.bounded(candidate, 4)
            for invalid in [b"", b"12345"]:
                path.write_bytes(invalid)
                with self.assertRaises(ValueError):
                    m.bounded(path, 4)
            path.write_bytes(b"1234")
            self.assertEqual(m.bounded(path, 4), b"1234")

    def test_retained_standalone_comparison_accounts_for_all_observations(self):
        evidence = json.loads((m.EVIDENCE / "resvg-2.6.2.json").read_bytes())
        control = evidence["standaloneLockComparison"]
        self.assertEqual(control["lockSha256"], evidence["renderer"]["standaloneLockSha256"])
        self.assertEqual(control["status"], "conflicts-found")
        self.assertIn("png@0.17.5", control["registryConflicts"]["otherVersion"])
        conflicts = control["registryConflicts"]
        self.assertEqual(len(conflicts["otherVersion"]), 16)
        self.assertEqual(len(conflicts["missingName"]), 19)
        self.assertFalse(conflicts["sourceOrChecksum"])
        rejected = conflicts["otherVersion"] + conflicts["missingName"]
        self.assertTrue(set(rejected) <= evidence["crates"].keys())
        self.assertEqual(len(rejected), len(set(rejected)))
        self.assertEqual(len(rejected) + control["matchingRegistryCoordinates"], 49)
        self.assertEqual(len(evidence["crates"]), 49)
        self.assertEqual(set(control["missingRendererGitSources"]),
                         set(evidence["renderer"]["packages"]))
        self.assertFalse(control["wrapperPresent"])
        self.assertTrue(evidence["crates"]["bytemuck@1.15.0"]["yanked"])
        self.assertFalse(evidence["distributionApproved"])


if __name__ == "__main__":
    unittest.main()
