"""Offline portability/evidence regressions. No test here establishes Resolve QA."""
import importlib.util
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

sys.dont_write_bytecode = True
RUNNER = pathlib.Path(__file__).resolve().parents[3] / "scripts/resolve-qa/resolve_qa.py"
specification = importlib.util.spec_from_file_location("resolve_qa", RUNNER)
qa = importlib.util.module_from_spec(specification)
specification.loader.exec_module(qa)


def rational(seconds, rate=24):
    return {"value": seconds * rate, "rate": rate}


def fixture(root, name="cuts"):
    media = root / "media files" / "旅行  #1 & café.mp4"
    media.parent.mkdir(parents=True)
    media.write_bytes(b"unit-test bytes, not a decodable or Resolve-verified media fixture")
    original = "file:///D:/Original%20media/%E6%97%85%E8%A1%8C%20%20%231%20%26%20caf%C3%A9.mp4"
    source = {"OTIO_SCHEMA": "Clip.1", "source_range": {"start_time": rational(0.5), "duration": rational(1)},
              "metadata": {"openfilm": {"assetId": "video", "clipId": "clip", "clip": {"timelineDuration": 2, "transform": {"speed": 0.5}}}},
              "media_reference": {"target_url": original}}
    timeline = {"global_start_time": rational(0), "tracks": {"children": [{"kind": "Video", "children": [
        {"OTIO_SCHEMA": "Gap.1", "source_range": {"duration": rational(2)}}, source,
        {"OTIO_SCHEMA": "Gap.1", "source_range": {"duration": rational(1)}}]}]}}
    qa.write_json(root / (name + ".otio"), timeline)
    qa.write_json(root / "manifest.json", {"assets": [{"id": "video", "mediaType": "video", "frameRate": 24}]})
    bundle = {"schemaVersion": 1, "kind": "openfilm-resolve-qa", "openfilm": {"checkoutSha": "a" * 40, "candidateSha": "b" * 40, "dirtyFiles": []},
              "assets": [{"id": "video", "originalUri": original, "relativePath": media.relative_to(root).as_posix(), "sha256": qa.digest(media)}],
              "fixtures": [{"name": name, "path": name + ".otio", "frameRate": 24}],
              "files": [{"path": path, "sha256": qa.digest(root / path)} for path in [name + ".otio", "manifest.json"]], "realResolveVerified": False}
    qa.write_json(root / "bundle.json", bundle)
    return bundle, media, timeline


class WorkstationTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="openfilm-workstation-test-")
        self.root = pathlib.Path(self.temporary.name) / "relocated 日本 # &"
        self.root.mkdir()
        self.bundle, self.media, self.document = fixture(self.root)

    def tearDown(self):
        self.temporary.cleanup()

    def test_relocates_windows_origin_to_local_urls_and_preserves_all_original_bytes(self):
        before = {item: item.read_bytes() for item in self.root.rglob("*") if item.is_file()}
        prepared = qa.prepare(self.root)
        url = qa.read_json(prepared / "cuts.otio")["tracks"]["children"][0]["children"][1]["media_reference"]["target_url"]
        self.assertEqual(url, self.media.resolve().as_uri())
        self.assertIn("%23", url)
        self.assertIn("%26", url)
        self.assertIn("%20%20", url)
        self.assertIn("%E6%97%85", url)
        self.assertEqual(before, {item: item.read_bytes() for item in before})
        self.assertFalse(qa.read_json(prepared / "prepared.json")["realResolveVerified"])
        self.assertNotEqual(qa.prepare(self.root), prepared)

    def test_preparation_must_be_repeated_after_another_move(self):
        prepared = qa.prepare(self.root)
        destination = self.root.with_name("moved again")
        shutil.move(self.root, destination)
        with self.assertRaisesRegex(ValueError, "moved or changed"):
            qa.load_prepared(destination, destination / prepared.name, "cuts")
        new = qa.prepare(destination)
        qa.load_prepared(destination, new, "cuts")

    def test_source_tamper_fails_before_creating_prepared_output(self):
        self.media.write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            qa.prepare(self.root)
        self.assertEqual(list(self.root.glob("prepared-*")), [])

    def test_timeline_tamper_fails_hash_check(self):
        (self.root / "cuts.otio").write_text("{}")
        with self.assertRaisesRegex(ValueError, "hash mismatch"):
            qa.prepare(self.root)

    def test_modified_prepared_timeline_cannot_be_used_as_original_evidence(self):
        prepared = qa.prepare(self.root)
        (prepared / "cuts.otio").write_text("{}")
        with self.assertRaisesRegex(ValueError, "Prepared timeline changed"):
            qa.load_prepared(self.root, prepared, "cuts")

    def test_preparation_requires_the_original_timeline_and_manifest_in_the_hash_inventory(self):
        for missing in ["cuts.otio", "manifest.json"]:
            with self.subTest(missing=missing):
                files = [item for item in self.bundle["files"] if item["path"] != missing]
                qa.write_json(self.root / "bundle.json", {**self.bundle, "files": files})
                with self.assertRaisesRegex(ValueError, "inventory"):
                    qa.prepare(self.root)
        self.assertEqual(list(self.root.glob("prepared-*")), [])

    def test_preparation_binds_distinct_fixture_names_to_their_own_documents(self):
        cuts = self.bundle["fixtures"][0]
        for fixtures in [[cuts, cuts], [{**cuts, "name": "sync-30"}], [{**cuts, "name": "unexpected"}]]:
            with self.subTest(fixtures=fixtures):
                qa.write_json(self.root / "bundle.json", {**self.bundle, "fixtures": fixtures})
                with self.assertRaisesRegex(ValueError, "fixture"):
                    qa.prepare(self.root)
        self.assertEqual(list(self.root.glob("prepared-*")), [])

    def test_rehashed_prepared_edits_do_not_redefine_expected_timing_or_relinking(self):
        for change in ["timing", "relink", "fixture"]:
            with self.subTest(change=change):
                prepared = qa.prepare(self.root)
                record = qa.read_json(prepared / "prepared.json")
                timeline = qa.read_json(prepared / "cuts.otio")
                clip = timeline["tracks"]["children"][0]["children"][1]
                if change == "timing":
                    clip["source_range"]["duration"] = rational(2)
                elif change == "relink":
                    clip["media_reference"]["target_url"] = "file:///different.mp4"
                else:
                    record["fixtures"][0]["path"] = "different.otio"
                path = prepared / record["fixtures"][0]["path"]
                qa.write_json(path, timeline)
                record["fixtures"][0]["sha256"] = qa.digest(path)
                qa.write_json(prepared / "prepared.json", record)
                with self.assertRaisesRegex(ValueError, "Prepared timeline changed"):
                    qa.manual_record(self.root, prepared, "cuts")
                with patch.object(qa, "connect") as connect, self.assertRaisesRegex(ValueError, "Prepared timeline changed"):
                    qa.run(self.root, prepared, "cuts")
                connect.assert_not_called()
        self.assertEqual(list(self.root.glob("manual-*")), [])
        self.assertEqual(list(self.root.glob("run-*")), [])

    def test_unknown_source_url_is_not_silently_left_on_another_machine(self):
        self.document["tracks"]["children"][0]["children"][1]["media_reference"]["target_url"] = "file:///unknown/source.mp4"
        with self.assertRaisesRegex(ValueError, "Unlisted OTIO"):
            qa.rewrite_urls(self.document, {self.bundle["assets"][0]["originalUri"]: self.media.as_uri()})

    def test_traversal_windows_drive_and_symlinks_are_rejected(self):
        for value in ["../outside.mp4", "/tmp/outside.mp4", "C:/outside.mp4", r"media files\outside.mp4"]:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, "Unsafe bundle"):
                qa.member(self.root, value)
        link = self.root / "alias.mp4"
        try:
            link.symlink_to(self.media)
        except OSError:
            self.skipTest("OS does not permit test symlinks")
        with self.assertRaisesRegex(ValueError, "Symlink"):
            qa.member(self.root, link.name)

    def expected(self):
        return qa.expectations(self.document, self.bundle, self.root)

    def observation(self):
        expected = self.expected()
        clip = expected["tracks"][0]["clips"][0]
        return {"frameRate": 24, "durationFrames": 96, "trackCounts": {"video": 1, "audio": 0}, "tracks": [
            {"kind": "video", "index": 1, "clips": [{"startFrame": 48, "durationFrames": 24, "sourceSha256": clip["sourceSha256"], "sourceStartFrame": 12}]}]}

    def test_expected_timing_is_native_cut_not_metadata_only_retime(self):
        expected = self.expected()
        self.assertEqual(expected["tracks"][0]["clips"][0]["durationFrames"], 24)
        self.assertEqual(expected["durationFrames"], 96)

    def test_comparison_pass_still_requires_manual_application_checks(self):
        checks = qa.compare_observation(self.expected(), self.observation())
        self.assertTrue(all(item["status"] == "passed" for item in checks))
        self.assertEqual(qa.classify(checks), "api-checks-passed-manual-qa-required")

    def test_counts_and_frames_do_not_accept_boolean_or_unrepresentable_readings(self):
        for expected in [0, 1, 0.0, 1.0]:
            for actual in [False, True, 10**400, float("inf"), float("nan"), "not a frame"]:
                with self.subTest(expected=expected, actual=actual):
                    self.assertEqual(qa.comparison("frame", expected, actual)["status"], "mismatch")
        self.assertEqual(qa.comparison("rate", 23.976, "23.976")["status"], "passed")
        self.assertEqual(qa.comparison("frame", 1.5, 1.50005, 0.0001)["status"], "passed")
        self.assertEqual(qa.comparison("frame", 0, None)["status"], "unavailable")
        self.assertEqual(qa.comparison("artifact", True, 1)["status"], "mismatch")
        for kind, value in [("audio", False), ("video", True)]:
            observed = self.observation()
            observed["trackCounts"][kind] = value
            self.assertEqual(qa.classify(qa.compare_observation(self.expected(), observed)), "mismatch")
        observed = self.observation()
        observed["tracks"][0]["index"] = True
        self.assertNotEqual(qa.classify(qa.compare_observation(self.expected(), observed)),
                            "api-checks-passed-manual-qa-required")

    def observe_clip(self, origin=100, end=196, clip_start=148, count=1, rate="24"):
        project = types.SimpleNamespace(GetSetting=lambda key: "24")
        clip = types.SimpleNamespace(GetStart=lambda subframes: clip_start, GetDuration=lambda subframes: 24)
        timeline = types.SimpleNamespace(
            GetStartFrame=lambda: origin, GetEndFrame=lambda: end, GetName=lambda: "Timing check",
            GetSetting=lambda key: rate, GetTrackCount=lambda kind: count if kind == "video" else 0,
            GetItemListInTrack=lambda kind, index: [clip],
        )
        return qa.observe(project, timeline, True)

    def test_invalid_api_values_are_rejected_before_range_or_subtraction(self):
        for field in ["origin", "end", "clip_start"]:
            for value in [True, False, float("nan"), float("inf"), 10**400]:
                with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                    self.observe_clip(**{field: value})
        for count in [False, True, -1, 1.25, "1", None, 10**400]:
            with self.subTest(count=count), self.assertRaises(ValueError):
                self.observe_clip(count=count)

    def test_observation_preserves_subframes_missing_starts_and_timeline_rate_failures(self):
        result = self.observe_clip(origin=100.25, end=197, clip_start=148.75)
        self.assertEqual(result["durationFrames"], 96.75)
        self.assertEqual(result["tracks"][0]["clips"][0]["startFrame"], 48.5)
        missing = self.observe_clip(clip_start=None)
        self.assertIsNone(missing["tracks"][0]["clips"][0]["startFrame"])
        self.assertEqual(self.observe_clip(rate=None)["frameRate"], "24")
        invalid = self.observe_clip(rate=False)
        self.assertEqual(qa.compare_observation(self.expected(), invalid)[0]["status"], "mismatch")

    def test_fractional_rounding_and_wrong_source_hash_are_mismatches(self):
        expected, observed = self.expected(), self.observation()
        expected["tracks"][0]["clips"][0]["startFrame"] = 47.952047952
        observed["tracks"][0]["clips"][0]["sourceSha256"] = "wrong-source"
        checks = qa.compare_observation(expected, observed)
        self.assertEqual(qa.classify(checks), "mismatch")
        self.assertEqual(sum(item["status"] == "mismatch" for item in checks), 2)

    def test_unavailable_source_start_is_not_reported_as_verified_trim(self):
        observed = self.observation()
        observed["tracks"][0]["clips"][0].pop("sourceStartFrame")
        checks = qa.compare_observation(self.expected(), observed)
        self.assertEqual(qa.classify(checks), "partial")
        self.assertEqual(checks[-1]["status"], "unavailable")

    def test_manual_template_is_not_application_evidence(self):
        prepared = qa.prepare(self.root)
        output = qa.manual_record(self.root, prepared, "cuts")
        evidence = qa.read_json(output / "manual-evidence.json")
        self.assertEqual(evidence["status"], "not-run")
        self.assertEqual(evidence["evidenceType"], "manual-template-not-observed")
        self.assertFalse(evidence["realNleVerified"])
        self.assertEqual(evidence["openfilm"], self.bundle["openfilm"])

    def test_cli_manual_selects_each_sync_fixture_from_hash_verified_bundle(self):
        for name in ["sync-30", "sync-fractional"]:
            with self.subTest(fixture=name):
                root = self.root / name
                root.mkdir()
                bundle, _, _ = fixture(root, name)
                prepared_result = subprocess.run([sys.executable, str(RUNNER), "prepare", "--bundle", str(root)], capture_output=True, text=True)
                self.assertEqual(prepared_result.returncode, 0, prepared_result.stderr)
                prepared = pathlib.Path(json.loads(prepared_result.stdout)["output"])
                self.assertFalse(qa.read_json(prepared / "prepared.json")["realResolveVerified"])
                result = subprocess.run([sys.executable, str(RUNNER), "manual", "--bundle", str(root), "--prepared", str(prepared), "--fixture", name], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)
                report = json.loads(result.stdout)
                self.assertFalse(report["realNleVerified"])
                evidence = qa.read_json(pathlib.Path(report["output"]) / "manual-evidence.json")
                self.assertEqual(pathlib.Path(evidence["fixture"]), prepared / (name + ".otio"))
                self.assertEqual(evidence["fixtureSha256"], qa.digest(prepared / (name + ".otio")))
                self.assertEqual(evidence["bundleSha256"], qa.digest(root / "bundle.json"))
                self.assertEqual(evidence["openfilm"], bundle["openfilm"])
                self.assertEqual(evidence["expected"]["durationFrames"], 96)
                self.assertEqual(evidence["status"], "not-run")
                self.assertEqual(evidence["evidenceType"], "manual-template-not-observed")
                self.assertFalse(evidence["realNleVerified"])

    def test_cli_sync_selection_still_rejects_changed_source_before_manual_output(self):
        for name in ["sync-30", "sync-fractional"]:
            with self.subTest(fixture=name):
                root = self.root / name
                root.mkdir()
                _, media, _ = fixture(root, name)
                prepared = qa.prepare(root)
                media.write_bytes(b"changed source")
                result = subprocess.run([sys.executable, str(RUNNER), "manual", "--bundle", str(root), "--prepared", str(prepared), "--fixture", name], capture_output=True, text=True)
                self.assertEqual(result.returncode, 2, result.stderr)
                evidence = json.loads(result.stderr)
                self.assertIn("hash mismatch", evidence["reason"])
                self.assertFalse(evidence["realNleVerified"])
                self.assertEqual(list(root.glob("manual-*")), [])

    def test_cli_invalid_fixture_is_rejected_before_manual_output(self):
        prepared = qa.prepare(self.root)
        result = subprocess.run([sys.executable, str(RUNNER), "manual", "--bundle", str(self.root), "--prepared", str(prepared), "--fixture", "unknown-sync"], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertIn("invalid choice", result.stderr)
        self.assertEqual(list(self.root.glob("manual-*")), [])

    def test_missing_resolve_returns_blocked_nonzero_with_written_evidence(self):
        prepared = qa.prepare(self.root)
        result = subprocess.run([sys.executable, str(RUNNER), "run", "--bundle", str(self.root), "--prepared", str(prepared), "--api", str(self.root / "no-installed-api")], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2, result.stderr)
        output = pathlib.Path(json.loads(result.stdout)["output"])
        evidence = qa.read_json(output / "evidence.json")
        self.assertEqual(evidence["status"], "blocked")
        self.assertFalse(evidence["realNleVerified"])
        self.assertNotIn("beforeSave", evidence)
        self.assertIn("not found", evidence["environment"]["reason"])

    def test_probe_missing_api_does_not_create_or_modify_a_project(self):
        result = subprocess.run([sys.executable, str(RUNNER), "probe", "--api", str(self.root / "missing")], capture_output=True, text=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(json.loads(result.stdout)["status"], "blocked")

    def test_active_project_guard_never_creates_or_closes_a_project(self):
        # A guard-only double; it produces blocked evidence, never verification.
        class Manager:
            def GetCurrentProject(self):
                return object()
            def CreateProject(self, name):
                raise AssertionError("Must not create a project while another is open")
        resolve = types.SimpleNamespace(GetProjectManager=lambda: Manager())
        with patch.object(qa, "connect", return_value=(resolve, {"status": "guard-test-double"})):
            output, code = qa.run(self.root, qa.prepare(self.root), "cuts")
        self.assertEqual(code, 2)
        self.assertEqual(qa.read_json(output / "evidence.json")["status"], "blocked")

    def test_lost_project_manager_capability_writes_blocked_evidence(self):
        def disconnected():
            raise RuntimeError("Resolve disconnected")
        for getter in [lambda: None, disconnected, lambda: types.SimpleNamespace(GetCurrentProject=disconnected)]:
            with self.subTest(getter=getter), patch.object(qa, "connect", return_value=(types.SimpleNamespace(GetProjectManager=getter), {"status": "failure-test-double"})):
                output, code = qa.run(self.root, qa.prepare(self.root), "cuts")
                evidence = qa.read_json(output / "evidence.json")
                self.assertEqual(code, 2)
                self.assertEqual(evidence["status"], "blocked")
                self.assertFalse(evidence["realNleVerified"])

    def test_native_export_failure_invalid_flag_or_missing_file_cannot_pass(self):
        # Only failure classification is exercised: these are not application observations.
        for export_result in [False, True, 1, "False", b"1"]:
            class Project:
                def GetName(self):
                    return self.name
                def SetSetting(self, key, value):
                    return True
                def GetMediaPool(self):
                    return types.SimpleNamespace(ImportTimelineFromFile=lambda *args: object())
                def GetCurrentTimeline(self):
                    return object()
            class Manager:
                project = None
                saved_project = None
                def GetCurrentProject(self):
                    return self.project
                def CreateProject(self, name):
                    self.project = Project()
                    self.project.name = name
                    self.saved_project = self.project
                    return self.project
                def SaveProject(self):
                    return True
                def ExportProject(self, *args):
                    if export_result is not True:
                        pathlib.Path(args[1]).write_bytes(b"test-double")
                    return export_result
                def CloseProject(self, project):
                    self.project = None
                    return True
                def LoadProject(self, name):
                    self.project = self.saved_project
                    return self.project
            manager = Manager()
            resolve = types.SimpleNamespace(GetProjectManager=lambda: manager)
            with self.subTest(export_result=export_result), patch.object(qa, "connect", return_value=(resolve, {"status": "failure-test-double", "versionFields": [20, 2, 0]})), patch.object(qa, "observe", return_value=self.observation()):
                output, code = qa.run(self.root, qa.prepare(self.root), "cuts")
                evidence = qa.read_json(output / "evidence.json")
                self.assertEqual(code, 2)
                self.assertEqual(evidence["status"], "mismatch")
                self.assertEqual(evidence["nativeProjectArtifact"]["status"], "mismatch")
                if isinstance(export_result, bytes):
                    self.assertEqual(evidence["nativeProjectExported"], {"invalidResponseType": "bytes"})
                self.assertNotIn("nativeProject", evidence)
                self.assertFalse(evidence["realNleVerified"])

    def test_only_explicit_success_allows_the_next_project_action(self):
        prepared = qa.prepare(self.root)
        steps = ["setFrameRate", "import", "saved", "export", "closedAfterSave", "reopen"]
        for stage in ("setFrameRate", "saved", "closedAfterSave"):
            for result in (None, False, 0, 1, -1, "False", "true", [False], {"ok": False}, b"1", float("nan")):
                with self.subTest(stage=stage, result=result):
                    actions = []
                    manager, project, pool = Mock(), Mock(), Mock()
                    manager.GetCurrentProject.return_value = None

                    def create(name):
                        project.GetName.return_value = name
                        manager.GetCurrentProject.return_value = project
                        return project

                    def respond(action):
                        actions.append(action)
                        return result if stage == action else True

                    def close(_):
                        manager.GetCurrentProject.return_value = None
                        return respond("closedAfterSave")

                    manager.CreateProject.side_effect = create
                    project.SetSetting.side_effect = lambda *args: respond("setFrameRate")
                    project.GetMediaPool.return_value = pool
                    pool.ImportTimelineFromFile.side_effect = lambda *args: respond("import")
                    manager.SaveProject.side_effect = lambda: respond("saved")
                    manager.ExportProject.side_effect = lambda *args: respond("export")
                    manager.CloseProject.side_effect = close
                    manager.LoadProject.side_effect = lambda name: respond("reopen")
                    resolve = types.SimpleNamespace(GetProjectManager=lambda: manager)
                    env = {"status": "failure-test-double", "versionFields": [20, 2, 0]}
                    with patch.object(qa, "connect", return_value=(resolve, env)), patch.object(qa, "observe", return_value=self.observation()):
                        output, code = qa.run(self.root, prepared, "cuts")
                    evidence = qa.read_json(output / "evidence.json")
                    self.assertEqual(actions, steps[:steps.index(stage) + 1])
                    self.assertEqual(code, 2)
                    self.assertEqual(evidence["status"], "blocked")
                    self.assertFalse(evidence["realNleVerified"])
                    if isinstance(result, (bytes, float)):
                        self.assertEqual(evidence[stage], {"invalidResponseType": type(result).__name__})
                    else:
                        self.assertEqual(evidence[stage], result)
                        self.assertIs(type(evidence[stage]), type(result))

    def test_unsaved_qa_project_is_never_closed(self):
        # Failure-only double; it proves no data-loss action occurs, not API success.
        class Project:
            def GetName(self):
                return self.name
            def SetSetting(self, key, value):
                return True
            def GetMediaPool(self):
                return types.SimpleNamespace(ImportTimelineFromFile=lambda *args: object())
        class Manager:
            project = None
            def GetCurrentProject(self):
                return self.project
            def CreateProject(self, name):
                self.project = Project()
                self.project.name = name
                return self.project
            def SaveProject(self):
                return False
            def CloseProject(self, project):
                raise AssertionError("Must not close after failed save")
            def ExportProject(self, *args):
                raise AssertionError("Must not export after failed save")
        manager = Manager()
        resolve = types.SimpleNamespace(GetProjectManager=lambda: manager)
        with patch.object(qa, "connect", return_value=(resolve, {"status": "failure-test-double", "versionFields": [20, 2, 0]})), patch.object(qa, "observe", return_value=self.observation()):
            output, code = qa.run(self.root, qa.prepare(self.root), "cuts")
        self.assertEqual(code, 2)
        evidence = qa.read_json(output / "evidence.json")
        self.assertFalse(evidence["saved"])
        self.assertFalse(evidence["realNleVerified"])
        self.assertNotIn("closedAfterSave", evidence)
        self.assertIn("Saving", evidence["reason"])


if __name__ == "__main__":
    unittest.main()
