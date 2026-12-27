#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Inspect frozen Windows addons with the local MSVC tools, without loading them."""
import argparse
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
spec = importlib.util.spec_from_file_location("linkage", HERE / "inspect-linkage.py")
linkage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(linkage)

# Extracted from the pnpm-lock SRI-verified, prebuilt 3.5.1 / 2.6.2 archives.
PINS = {
    "x64": {
        "koffi": "196305a93e64abcdbf4eec855df93546903c2dc31c511e076e609c9ceb7856e1",
        "@resvg/resvg-js": "a762c7c3d34a0083e50e44a88b6bb95bbc156386ae473e6eb7231c27cb23c04d",
    },
    "arm64": {
        "koffi": "1b1a753f2764d724e9fda0df1aa02849854a4be61f5bca8d0cf86653ce26ad30",
        "@resvg/resvg-js": "d11881fd12f25a81761fd46f59fdf56d34693673f40caca2145cf66d16ac85ae",
    },
}
# Resolve package metadata only. Neither the JS loader nor its native code runs.
RESOLVE = """
const { createRequire } = require("node:module");
const { realpathSync } = require("node:fs");
const [owner, addon] = process.argv.slice(1);
const local = createRequire(require.resolve(owner));
console.log(realpathSync(local.resolve(addon + "/package.json")));
"""


def require(ok, message):
    if not ok:
        raise ValueError(message)


def execute(command, cwd):
    allowed = {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP", "PROGRAMFILES", "PROGRAMFILES(X86)"}
    program = Path(command[0]).name.casefold()
    if program == "vswhere.exe":
        # The setup API discovers installed VS instances under ProgramData.
        # Do not forward the full runner environment or developer CLI overrides.
        allowed.update({"PROGRAMDATA", "ALLUSERSPROFILE", "PROGRAMW6432",
                        "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432"})
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    env["VSLANG"] = "1033"
    run = subprocess.run(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                         capture_output=True, timeout=60, check=True)
    require(not run.stderr.strip(), f"{program}: unexpected tool output on stderr")
    require(0 < len(run.stdout) <= linkage.LIMIT, f"{program}: missing or oversized tool output")
    result = run.stdout.decode("utf-8-sig").strip()
    require(result, f"{program}: empty tool output")
    return result


def dumpbin():
    vswhere = Path(os.environ["ProgramFiles(x86)"]) / "Microsoft Visual Studio/Installer/vswhere.exe"
    require(vswhere.is_file(), "Visual Studio Installer vswhere.exe missing")
    result = execute([vswhere, "-latest", "-products", "*", "-requires",
                      "Microsoft.VisualStudio.Component.VC.Tools.x86.x64",
                      "-property", "installationPath", "-utf8"], vswhere.parent)
    require(len(result.splitlines()) == 1 and Path(result).is_absolute(), "MSVC installation missing")
    vc = Path(result) / "VC"
    version = (vc / "Auxiliary/Build/Microsoft.VCToolsVersion.default.txt").read_text(encoding="utf-8-sig").strip()
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "invalid MSVC version")
    tool = vc / "Tools/MSVC" / version / "bin/Hostx64/x64/dumpbin.exe"
    require(tool.is_file(), "MSVC dumpbin.exe missing")
    return tool


def verify_image(data, arch, digest):
    require(hashlib.sha256(data).hexdigest() == digest, "addon digest mismatch")
    require(len(data) >= 64 and data[:2] == b"MZ", "missing DOS header")
    offset = struct.unpack_from("<I", data, 60)[0]
    require(64 <= offset <= len(data) - 26 and data[offset:offset+4] == b"PE\0\0", "invalid PE header")
    machine = struct.unpack_from("<H", data, offset+4)[0]
    flags = struct.unpack_from("<H", data, offset+22)[0]
    require(machine == {"x64": 0x8664, "arm64": 0xaa64}[arch], "wrong addon architecture")
    require(flags & 0x2000 and struct.unpack_from("<H", data, offset+24)[0] == 0x20b, "expected PE32+ DLL")


def addon_spec(owner, arch):
    if owner == "koffi":
        return f"@koromix/koffi-win32-{arch}", "3.5.1", f"win32_{arch}/koffi.node"
    return f"@resvg/resvg-js-win32-{arch}-msvc", "2.6.2", f"resvgjs.win32-{arch}-msvc.node"


def installed_bytes(node, owner, arch):
    name, version, relative = addon_spec(owner, arch)
    package = Path(execute([node, "-e", RESOLVE, owner, name], REPO)).resolve(strict=True)
    modules = (REPO / "node_modules").resolve(strict=True)
    require(package.is_relative_to(modules) and package.name == "package.json", "foreign addon package")
    parent = json.loads((modules / owner / "package.json").read_text(encoding="utf-8"))
    require(parent["name"] == owner and parent["version"] == version
            and parent["optionalDependencies"][name] == version, "wrong addon owner or dependency pin")
    metadata = json.loads(package.read_text(encoding="utf-8"))
    require(metadata["name"] == name and metadata["version"] == version
            and metadata["os"] == ["win32"] and metadata["cpu"] == [arch], "wrong installed addon")
    binary = package.parent / relative
    require(binary.resolve(strict=True) == binary and binary.is_file()
            and binary.stat().st_size <= 16 * 1024**2, "linked or invalid addon")
    data = binary.read_bytes()
    verify_image(data, arch, PINS[arch][owner])
    return data


def inspect_addon(tool, node, owner, arch, folder):
    name, version, relative = addon_spec(owner, arch)
    data = installed_bytes(node, owner, arch)
    target = folder / Path(relative).name
    with target.open("xb") as handle:
        handle.write(data)
    observations = []
    for flags in linkage.DUMPBIN_COMMANDS:
        observations.append(execute([tool, "/NOLOGO", *flags, target.name], folder))
        require(target.read_bytes() == data, "addon changed during inspection")
    raw = "\n".join(observations)
    try:
        parsed = linkage.parse_linkage("win32", raw)
    except ValueError:
        # Only the dependency view of the fixed, byte-verified public addon.
        # Preserve enough context for reviewing MSVC output format changes.
        print(json.dumps({"package": name, "dependents": observations[-1][:2048]}), file=sys.stderr)
        raise
    require(parsed["architecture"] == arch, "dumpbin architecture mismatch")
    imports = {item.casefold() for item in parsed["imports"]}
    delayed = {item.casefold() for item in parsed["delayImports"]}
    if owner == "koffi":
        require(imports == {"kernel32.dll", "advapi32.dll", "node.exe"} and delayed == {"node.exe"},
                "Koffi host import mismatch")
    else:
        required = {"kernel32.dll", "ntdll.dll", "advapi32.dll", "bcrypt.dll"}
        if arch == "arm64":
            required.add("vcruntime140.dll")
            required.update(f"api-ms-win-crt-{part}-l1-1-0.dll"
                            for part in ("math", "string", "runtime", "convert", "stdio", "heap"))
        require(imports == required and not delayed, "resvg native import mismatch")
    return dict(package=name, version=version, addon=relative, sha256=PINS[arch][owner],
                architecture=arch, imports=parsed["imports"], delayImports=parsed["delayImports"], dumpbin=raw)


def inspect():
    require(sys.platform == "win32", "Windows runner required")
    tool = dumpbin()
    node = shutil.which("node.exe")
    require(node, "Node executable missing")
    arch = execute([node, "-p", "process.arch"], REPO)
    require(arch in PINS, "unsupported Node architecture")
    with tempfile.TemporaryDirectory(prefix="openfilm-addon-") as temp:
        results = [inspect_addon(tool, node, owner, arch, Path(temp)) for owner in PINS[arch]]
    return dict(schemaVersion=1, platform="win32", architecture=arch, distributionApproved=False,
                loadedAddons=False, dumpbinSHA256=linkage.file_hash(tool), addons=results)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    output = parser.parse_args().output
    record = inspect()
    output.parent.mkdir(parents=True, exist_ok=True)
    with output.open("x", encoding="utf-8") as handle:
        json.dump(record, handle, indent=2)
    print("Verified Windows PE architecture and dumpbin imports for Koffi and resvg.")


if __name__ == "__main__":
    main()
