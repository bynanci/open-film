# SPDX-License-Identifier: Apache-2.0
"""Synthetic Windows helper tests. These do not stand in for a Windows run."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("windows_addons", Path(__file__).with_name("verify-windows-addons.py"))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def image(arch):
    data = bytearray(128)
    data[:2] = b"MZ"
    struct.pack_into("<I", data, 60, 64)
    data[64:68] = b"PE\0\0"
    struct.pack_into("<H", data, 68, 0x8664 if arch == "x64" else 0xAA64)
    struct.pack_into("<HH", data, 86, 0x2022, 0x20B)
    return bytes(data)


class AddonTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()

    def test_pe_headers_and_reviewed_bytes(self):
        for arch in m.PINS:
            payload = image(arch)
            digest = hashlib.sha256(payload).hexdigest()
            m.verify_image(payload, arch, digest)
            with self.assertRaisesRegex(ValueError, "architecture"):
                m.verify_image(payload, "arm64" if arch == "x64" else "x64", digest)
            with self.assertRaisesRegex(ValueError, "digest"):
                m.verify_image(payload + b"x", arch, digest)
            for offset in (0, 60, 64, 87, 88):
                data = bytearray(payload)
                data[offset] = 0
                with self.subTest(offset=offset), self.assertRaises(ValueError):
                    m.verify_image(data, arch, hashlib.sha256(data).hexdigest())

    def test_missing_vswhere_tool_and_unsafe_version(self):
        with patch.dict(os.environ, {"ProgramFiles(x86)": str(self.root)}):
            with self.assertRaisesRegex(ValueError, "vswhere"):
                m.dumpbin()
            vswhere = self.root / "Microsoft Visual Studio/Installer/vswhere.exe"
            vswhere.parent.mkdir(parents=True)
            vswhere.touch()
            version = self.root / "VC/Auxiliary/Build/Microsoft.VCToolsVersion.default.txt"
            version.parent.mkdir(parents=True)
            with patch.object(m, "execute", return_value=str(self.root)):
                version.write_text("../../outside")
                with self.assertRaisesRegex(ValueError, "version"):
                    m.dumpbin()
                version.write_text("14.42.34433")
                with self.assertRaisesRegex(ValueError, "dumpbin"):
                    m.dumpbin()
                tool = self.root / "VC/Tools/MSVC/14.42.34433/bin/Hostx64/x64/dumpbin.exe"
                tool.parent.mkdir(parents=True)
                tool.touch()
                self.assertEqual(m.dumpbin(), tool)

    def test_only_vswhere_receives_visual_studio_setup_discovery_variables(self):
        with patch.dict(os.environ, {
            "ProgramData": str(self.root),
            "ALLUSERSPROFILE": str(self.root),
            "CommonProgramFiles(x86)": str(self.root / "Common"),
            "NODE_OPTIONS": "--inspect",
            "GITHUB_TOKEN": "not-a-token",
            "UserProfile": str(self.root / "Users"),
        }):
            for program in ("vswhere.exe", "node.exe", "dumpbin.exe"):
                with self.subTest(program=program), patch.object(
                    subprocess, "run", return_value=subprocess.CompletedProcess([], 0, b"result", b"")
                ) as run:
                    self.assertEqual(m.execute([self.root / program], self.root), "result")
                    env = {k.upper(): v for k, v in run.call_args.kwargs["env"].items()}
                    self.assertFalse({"NODE_OPTIONS", "GITHUB_TOKEN", "USERPROFILE"}.intersection(env))
                    for key in ("PROGRAMDATA", "ALLUSERSPROFILE", "COMMONPROGRAMFILES(X86)"):
                        self.assertEqual(key in env, program == "vswhere.exe")
                    if program == "vswhere.exe":
                        self.assertEqual(env["PROGRAMDATA"], str(self.root))

    def test_installed_package_is_resolved_without_executing_loader_or_binary(self):
        node = shutil.which("node")
        self.assertIsNotNone(node)
        for owner in m.PINS["x64"]:
            package, version, relative = m.addon_spec(owner, "x64")
            modules = self.root / "node_modules"
            loader = modules / owner
            loader.mkdir(parents=True)
            (loader/"index.js").write_text("throw Error('executed owner')")
            (loader/"package.json").write_text(json.dumps({"name": owner, "version": version,
                                                         "optionalDependencies": {package: version}}))
            host = modules / package
            host.mkdir(parents=True)
            metadata = {"name": package, "version": version, "os": ["win32"], "cpu": ["x64"]}
            (host/"package.json").write_text(json.dumps(metadata))
            (host/"index.js").write_text("throw Error('executed addon')")
            binary = host / relative
            binary.parent.mkdir(exist_ok=True)
            data = image("x64")
            binary.write_bytes(data)
            with patch.object(m, "REPO", self.root), patch.dict(m.PINS["x64"], {owner: hashlib.sha256(data).hexdigest()}):
                self.assertEqual(m.installed_bytes(node, owner, "x64"), data)
                binary.write_bytes(data+b"x")
                with self.assertRaisesRegex(ValueError, "digest"):
                    m.installed_bytes(node, owner, "x64")
                metadata["version"] = "0.0.0"
                (host/"package.json").write_text(json.dumps(metadata))
                with self.assertRaisesRegex(ValueError, "wrong installed"):
                    m.installed_bytes(node, owner, "x64")

    def test_foreign_package_and_tool_failures(self):
        package = self.root / "foreign.json"
        package.write_text("{}")
        with patch.object(m, "execute", return_value=str(package)):
            with self.assertRaises((ValueError, OSError)):
                m.installed_bytes("node", "koffi", "x64")
        for stdout, stderr in ((b"", b""), (b"some result", b"warning")):
            with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0, stdout, stderr)):
                with self.assertRaisesRegex(ValueError, "output"):
                    m.execute(["tool"], self.root)

    def test_dumpbin_imports_must_match_the_addon_and_architecture(self):
        header = "8664 machine (x64)\nSECTION HEADER #1\n    .text name\n  Summary"
        imports = "Image has the following dependencies:\n    KERNEL32.dll\n    ADVAPI32.dll\n"
        koffi = imports + "Image has the following delay load dependencies:\n    NODE.EXE\nSummary"
        resvg = imports + "    bcrypt.dll\n    ntdll.dll\nSummary"
        for owner, raw in (("koffi", koffi), ("@resvg/resvg-js", resvg)):
            for idx, (headers, dependencies) in enumerate((
                (header, raw), (header.replace("8664 machine (x64)", "AA64 machine (ARM64)"), raw),
                (header, raw.replace("ADVAPI32.dll", "unexpected.dll")), (header, imports),
                (header, raw.replace("KERNEL32.dll", "unexpected.import-format")),
            )):
                root = self.root / (owner.replace("/", "_") + str(idx))
                root.mkdir()
                with patch.object(m, "installed_bytes", return_value=image("x64")), patch.object(
                    m, "execute", side_effect=[headers, dependencies]
                ) as run:
                    if idx == 0:
                        result = m.inspect_addon("tool", "node", owner, "x64", root)
                        self.assertEqual(result["dumpbin"], headers+"\n"+dependencies)
                        self.assertEqual([call.args[0][1:-1] for call in run.call_args_list],
                                         [["/NOLOGO", "/HEADERS"], ["/NOLOGO", "/DEPENDENTS"]])
                    else:
                        with self.assertRaises(ValueError):
                            m.inspect_addon("tool", "node", owner, "x64", root)


if __name__ == "__main__":
    unittest.main()
