#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Compare a candidate lock to source paths in the four pinned resvg-js addons.

Only counter-evidence. The absence of a path cannot rule out a contribution.
No network, archive extraction, addon loading or distribution approval.
"""
import argparse
import base64
import hashlib
import io
import json
from pathlib import Path
import re
import tarfile
import tomllib

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE = ROOT / "docs/evidence/runtime-intake-141"
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def bounded(path, limit):
    require(path.is_file() and not path.is_symlink(), "expected a regular input")
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    require(0 < len(data) <= limit, "empty or oversized input")
    return data


def addon(archive, pin, pnpm):
    sri = "sha512-" + base64.b64encode(hashlib.sha512(archive).digest()).decode("ascii")
    key = f"  '{pin['name']}@{pin['version']}':\n    resolution: {{integrity: {sri}}}\n"
    require(sri == pin["archiveSRI"] and key in pnpm, "archive does not match intake and pnpm")
    # Only parse after authenticating the archive. Never unpack it to disk.
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:gz") as tar:
        matches = [m for m in tar if m.name == pin["platformFile"]]
        require(len(matches) == 1 and matches[0].isfile()
                and 0 < matches[0].size <= 8 * 1024**2, "invalid native archive member")
        data = tar.extractfile(matches[0]).read()
    require(hashlib.sha256(data).hexdigest() == pin["sha256"], "native member digest mismatch")
    return data


def paths(data):
    data = data.replace(b"\\", b"/")
    crates = set(re.findall(
        rb"/registry/src/index\.crates\.io-[0-9a-f]+/([a-zA-Z0-9_-]+)-(\d+\.\d+\.\d+)/", data))
    rust = set(re.findall(rb"/rustc/([a-f0-9]{40})/library/", data))
    renderer = set(re.findall(
        rb"/git/checkouts/resvg-[0-9a-f]+/([0-9a-f]+)/crates/([a-z-]+)/", data))
    return ({f"{name.decode()}@{v.decode()}" for name, v in crates},
            {s.decode() for s in rust}, {(s.decode(), name.decode()) for s, name in renderer})


def verify_archives(directory, evidence):
    source = json.loads((EVIDENCE / "2026-12-27.json").read_bytes())
    pnpm = (ROOT / "pnpm-lock.yaml").read_text(encoding="utf-8")
    counts = {}
    expected_targets = {"darwin-x64", "darwin-arm64", "win32-x64", "win32-arm64"}
    for target in source["results"]:
        system, cpu = target["platform"], target["architecture"]
        target_id = f"{system}-{cpu}"
        require(target_id in expected_targets and target_id not in counts, "unexpected target")
        platform = f"{system}-{cpu}" + ("-msvc" if system == "win32" else "")
        name = f"resvg-js-{platform}"
        pins = [p for p in target["files"] if p.get("name") == "@resvg/" + name]
        require(len(pins) == 1 and pins[0]["version"] == "2.6.2", "unexpected addon pin")
        archive = bounded(directory / f"{name}-2.6.2.tgz", 4 * 1024**2)
        crates, rust, renderer = paths(addon(archive, pins[0], pnpm))
        expected = {key for key, item in evidence["crates"].items()
                    if system in item.get("platforms", ["darwin", "win32"])}
        require(crates == expected, "registry path inventory mismatch")
        require(rust == {evidence["toolchain"]["commit"]}, "Rust source path mismatch")
        revision = evidence["renderer"]["commit"][:7]
        require(renderer == {(revision, n) for n in evidence["renderer"]["packages"]},
                "renderer checkout path mismatch")
        counts[target_id] = len(crates)
    require(set(counts) == expected_targets, "incomplete platform set")
    return counts


def compare(raw, evidence):
    parsed = tomllib.loads(raw.decode("utf-8"))
    entries = parsed.get("package")
    require(parsed.get("version") in (3, 4) and isinstance(entries, list)
            and 0 < len(entries) <= 10_000, "unsupported Cargo.lock")
    packages = {}
    for item in entries:
        require(isinstance(item, dict) and isinstance(item.get("name"), str)
                and isinstance(item.get("version"), str), "invalid package identity")
        packages.setdefault(item["name"], []).append(item)
    conflicts = {"missingName": [], "otherVersion": [], "sourceOrChecksum": []}
    matched = 0
    for identity, pin in sorted(evidence["crates"].items()):
        name, version = identity.split("@")
        named = packages.get(name, [])
        exact = [p for p in named if p["version"] == version]
        if not named:
            conflicts["missingName"].append(identity)
        elif not exact:
            conflicts["otherVersion"].append(identity)
        elif (len(exact) != 1 or exact[0].get("source") != REGISTRY
              or exact[0].get("checksum") != pin["checksum"]):
            conflicts["sourceOrChecksum"].append(identity)
        else:
            matched += 1

    renderer = evidence["renderer"]
    git_source = "git+https://github.com/zimond/resvg?rev=3495d870#" + renderer["commit"]
    missing_git = [name for name, version in renderer["packages"].items()
                   if not any(p["version"] == version and p.get("source") == git_source
                              for p in packages.get(name, []))]
    wrapper = any(p["version"] == "1.0.0" and "source" not in p for p in packages.get("resvg-js", []))
    conflict = not wrapper or bool(missing_git) or any(conflicts.values())
    return {"status": "conflicts-found" if conflict else "no-observed-conflicts",
            "executed": False, "distributionApproved": False, "sourceClosureVerified": False,
            "lockSha256": hashlib.sha256(raw).hexdigest(), "lockPackages": len(entries),
            "wrapperPresent": wrapper, "missingRendererGitSources": sorted(missing_git),
            "matchingRegistryCoordinates": matched, "registryConflicts": conflicts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archives", type=Path, help="directory of the four original npm .tgz files")
    parser.add_argument("lock", type=Path, help="candidate wrapper Cargo.lock")
    args = parser.parse_args()
    try:
        evidence = json.loads((EVIDENCE / "resvg-2.6.2.json").read_bytes())
        counts = verify_archives(args.archives, evidence)
        result = compare(bounded(args.lock, 2 * 1024**2), evidence)
    except (ValueError, OSError, KeyError, TypeError, RecursionError, tarfile.TarError) as exc:
        parser.error(f"invalid input or evidence ({type(exc).__name__})")
    print(json.dumps({**result, "observedRegistryCoordinates": counts}, indent=2, sort_keys=True))
    return int(result["status"] == "conflicts-found")


if __name__ == "__main__":
    raise SystemExit(main())
