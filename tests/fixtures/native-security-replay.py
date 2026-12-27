# SPDX-License-Identifier: Apache-2.0
"""Private synthetic protocol fixture; never OS evidence or distribution approval."""
import copy
import importlib.util
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

REPO = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("admission_tests", REPO / "scripts/security/test-native-admission.py")
tests = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tests)
policy = tests.m
root = Path(sys.argv[1])
root.mkdir(parents=True, exist_ok=True)

def git(directory, *args):
    return subprocess.check_output(["git", "-c", "user.name=Synthetic Fixture", "-c", "user.email=fixture@example.invalid", *args], cwd=directory, text=True).strip()

def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(policy.source.canonical(value))

for name in ("vendor/glib-0.18.5", "third-party/glib-0.18.5"):
    shutil.copytree(REPO / name, root / name)
for folder, _, files in os.walk(root):
    Path(folder).chmod(0o755)
    for name in files: (Path(folder) / name).chmod(0o644)
app = root / policy.closure.APP
app.mkdir(parents=True)
for name in ("Cargo.lock", "Cargo.toml"):
    shutil.copyfile(REPO / policy.closure.APP / name, app / name)
(root / ".gitignore").write_text("evidence/\n")
git(root, "init", "-q")
git(root, "add", ".")
git(root, "commit", "-qm", "Synthetic source fixture")
candidate = git(root, "rev-parse", "HEAD")
source = policy.source.verify_source(root)
metadata = dict(version=1, workspace_root=str(app), workspace_members=["root"], resolve=dict(root="root", nodes=[]), packages=[])
packages = [("root", "openfilm-desktop", "1.0.0", None, str(app / "Cargo.toml")),
            ("glib", "glib", policy.closure.FAMILY["glib"], policy.REGISTRY, str(policy.closure.registry_manifest()))]
packages += [(name, name, version, policy.REGISTRY, str(root / "cache" / name / "Cargo.toml")) for name, version in policy.closure.FAMILY.items() if name != "glib"]
for identity, name, version, origin, path in packages:
    metadata["packages"].append(dict(id=identity, name=name, version=version, source=origin, manifest_path=path))
    deps = [dict(name=n.replace("-", "_"), pkg=n, dep_kinds=[dict(kind=None, target=None)]) for n in policy.closure.FAMILY] if identity == "root" else []
    if identity == "glib":
        deps = [dict(name="gio_sys", pkg="gio-sys", dep_kinds=[dict(kind=None, target=None)])]
    metadata["resolve"]["nodes"].append(dict(id=identity, features=[], deps=deps, dependencies=[d["pkg"] for d in deps]))
lock = (app / "Cargo.lock").read_bytes()
closure = policy.closure.verify_closure(metadata, lock, root, source)
closure["candidateSHA"] = candidate
fixture = tests.AdmissionTests()
fixture.setUp()
_, _, regression, audit = fixture.fixture()
for item in (regression, audit):
    item.update(candidateSHA=candidate, lockSHA256=policy.source.sha(lock), sourceSHA256=policy.source.sha(policy.source.canonical(source)))
regression["expectedSourceSHA256"] = regression["sourceSHA256"]
evidence = root / "evidence"
ad = evidence / "audit"
db = ad / "advisory-db"
db.mkdir(parents=True)
(db / "SYNTHETIC-NOT-AN-ADVISORY-DATABASE").write_text("Synthetic structural test only\n")
git(db, "init", "-q")
git(db, "add", ".")
git(db, "commit", "-qm", "Synthetic database identity")
audit["dbCommit"] = git(db, "rev-parse", "HEAD")
# Exercise the actual producer helper with a shallow two-commit database.
git(db, "commit", "--allow-empty", "-qm", "Synthetic second database commit")
origin = ad / "temporary-db-origin"
db.rename(origin)
git(ad, "clone", "--depth", "1", origin.as_uri(), str(db))
shutil.rmtree(origin)
audit["dbCommit"] = git(db, "rev-parse", "HEAD")
audit["dbSnapshot"] = policy.auditor.retain_advisory_bundle(db, ad / "advisory-db.bundle", audit["dbCommit"])
for name, report in audit["reports"].items():
    raw = policy.source.canonical(report.pop("raw"))
    report.pop("stderr")
    report.pop("validatedBytes")
    report.update(dbCommit=audit["dbCommit"], stdoutFile=name + ".stdout", stderrFile=name + ".stderr", stdoutSHA256=policy.source.sha(raw), stderrSHA256=policy.source.sha(b""), seconds=1.0)
    (ad / (name + ".stdout")).write_bytes(raw)
    (ad / (name + ".stderr")).write_bytes(b"")
# Exercise the actual, pre-upgrade and original graphs even in shallow test
# checkouts. Production evidence retrieves the pre-upgrade files from Git.
previous = copy.deepcopy(metadata)
for package in previous["packages"]:
    if package["name"] == "glib":
        package.update(version="0.18.5", source=None, manifest_path=str(root / policy.source.VENDOR / "Cargo.toml"))
    if package["name"] == "gio-sys":
        package["version"] = "0.18.1"
regression["transitiveIdentities"] = {
    "application": policy.controls.identities(metadata),
    **{name: policy.controls.identities(previous) for name in ("baseline", "patched", "preUpgrade")},
}
registry = copy.deepcopy(previous)
registry["packages"][1].update(source=policy.REGISTRY, manifest_path=str(root / "cache/glib-0.18.5/Cargo.toml"))
registry_lock = subprocess.run(
    ["patch", "--silent", "--batch", "--fuzz=0", "--output=-", str(root / policy.source.INPUTS / "original-registry-Cargo.lock")],
    input=(REPO / "tests/fixtures/pre-upgrade-registry.patch").read_bytes(), capture_output=True, check=True,
).stdout
assert policy.source.sha(registry_lock) == policy.closure.CONTROL_REGISTRY_SHA
audit["currentRegistryLockSHA256"] = audit["currentRegistrySeedSHA256"] = policy.source.sha(registry_lock)
audit["reports"]["actual"]["lockSHA256"] = audit["lockSHA256"]
audit["reports"]["currentRegistry"]["lockSHA256"] = audit["currentRegistryLockSHA256"]
(ad / "current-registry-Cargo.lock").write_bytes(registry_lock)
(ad / "historical-Cargo.lock").write_bytes((root / policy.source.INPUTS / "original-registry-Cargo.lock").read_bytes())
save(ad / "pre-upgrade-metadata.stdout", previous)
for path, value in ((evidence / "source.json", source), (evidence / "closure.json", closure), (evidence / "controls/regression.json", regression), (evidence / "metadata.json", metadata), (ad / "audit.json", audit), (ad / "actual-metadata.stdout", metadata), (ad / "current-registry-metadata.stdout", registry)):
    save(path, value)
# Expected admission is produced by the original complete CLI, not a hand-built
# optimistic result. Every byte remains synthetic structural fixture evidence.
subprocess.run([sys.executable, str(REPO / "scripts/security/native-admission.py"), "--repository", str(root), "--evidence-dir", str(evidence), "--output", str(evidence / "admission.json")], check=True, stdout=subprocess.DEVNULL)
print(candidate)
