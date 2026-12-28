// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  artifactDigest,
  pinFile,
  REQUIRED_CHECKS,
  type CandidateIdentity,
  type CandidateTarget,
  type FinalBytes,
  type Observation,
} from "../../scripts/native/receipt-contract.js";
import { checkWorkstation } from "../../scripts/native/receipt-workstation.js";
import {
  createWorkstationQaRecord,
  validateWorkstationQaRecord,
} from "../../scripts/workstation-qa.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true });
});

const windows = {
  platform: "win32",
  architecture: "x64",
  triple: "x86_64-pc-windows-msvc",
  abi: "msvc",
} as const;
const apple = {
  platform: "darwin",
  architecture: "arm64",
  triple: "aarch64-apple-darwin",
  abi: "macOS 14",
} as const;

// Synthetic files only. The workstation's OS and the replay host can differ.
async function fixture(
  target: CandidateTarget = windows,
  archivedSha?: string,
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "OpenFilm 測試-")));
  roots.push(root);
  for (const dir of ["runtime", "bundle", "evidence"])
    await mkdir(join(root, dir));
  const save = async (path: string, value: unknown) => {
    await writeFile(
      join(root, path),
      typeof value === "string" ? value : JSON.stringify(value),
    );
    return pinFile(root, path);
  };
  const { platform, architecture } = target;
  const installers = {
    win32: ["bundle/setup.exe", "bundle/setup.msi"],
    darwin: ["bundle/app.dmg"],
    linux: ["bundle/app.deb"],
  }[platform];
  const candidate: CandidateIdentity = {
    schemaVersion: 1,
    kind: "native-candidate-identity",
    disposition: "incomplete",
    distributionApproved: false,
    automaticUpdates: false,
    candidateSha: "a".repeat(40),
    target,
    runtimeRoot: "runtime",
    runtimeManifest: await save("runtime/runtime-manifest.json", {}),
    shell: await save("app", "initial shell"),
    installers: await Promise.all(
      installers.map((p) => save(p, "initial " + p)),
    ),
  };
  const identity = await save("candidate.json", candidate);
  // The workflow transports the original pre-trust identity and installer.
  await save("bundle/candidate.json", {
    ...candidate,
    candidateSha: archivedSha ?? candidate.candidateSha,
  });
  const archive = "installers.tar";
  execFileSync(process.platform === "win32" ? "python" : "python3", [
    "scripts/native/archive-candidate.py",
    join(root, "bundle"),
    join(root, archive),
  ]);
  const transport = await pinFile(root, archive);
  if (platform === "win32")
    await save(archive + ".sha256", transport.sha256 + "  installers.tar\r\n");
  const files = {
    runtimeManifest: candidate.runtimeManifest,
    shell: await save("app", "final shell"),
    installers: await Promise.all(installers.map((p) => save(p, "final " + p))),
  };
  const final: FinalBytes = {
    schemaVersion: 1,
    kind: "native-final-bytes",
    disposition: "incomplete",
    distributionApproved: false,
    candidateIdentitySha256: identity.sha256,
    ...files,
    artifactsSha256: artifactDigest(files),
  };
  await save("final.json", final);
  const qa = createWorkstationQaRecord(candidate.candidateSha.toUpperCase());
  qa.environment.platform = platform;
  qa.environment.arch = architecture;
  const gateId = {
    win32: "windows-installer",
    darwin: "macos-installer",
    linux: "linux-installer",
  } as const;
  const gate = qa.gates[gateId[platform]];
  const input = (kind: string, pin: { path: string; sha256: string }) => ({
    kind,
    label: pin.path,
    sha256: pin.sha256.toUpperCase(),
  });
  gate.inputs = [
    input("installer-archive", transport),
    input("candidate-receipt", identity),
    input("runtime-manifest", candidate.runtimeManifest),
    ...final.installers.map((p) => input("installer", p)),
  ];
  gate.status = "passed";
  gate.completedAt = qa.createdAt;
  gate.observations = [
    {
      check: "synthetic",
      status: "pass",
      actual: "synthetic",
      evidence: ["operator.log"],
    },
  ];
  const recordPath = "evidence/workstation-qa.json";
  const lifecycle: Observation = {
    schemaVersion: 1,
    kind: "lifecycle",
    candidateSha: candidate.candidateSha,
    candidateIdentitySha256: identity.sha256,
    finalArtifactsSha256: final.artifactsSha256,
    target,
    observationMode: "executed",
    status: "passed",
    observedAt: qa.createdAt,
    observer: "test",
    tool: "fixture",
    toolVersion: "1",
    checks: [...REQUIRED_CHECKS.lifecycle],
    raw: [
      await save(recordPath, qa),
      await pinFile(root, archive + ".sha256"),
      await save("evidence/operator.log", "synthetic"),
    ],
  };
  const args = [
    root,
    identity.path,
    "final.json",
    "lifecycle.json",
    archive,
  ] as const;
  const check = async () => {
    await save("lifecycle.json", lifecycle);
    return checkWorkstation(...args);
  };
  const repin = async (record: unknown = qa) => {
    lifecycle.raw[0] = await save(recordPath, record);
    return check();
  };
  return { save, candidate, qa, gate, lifecycle, check, repin, args };
}

it("replays the actual archive tool and the read-only preflight CLI", async () => {
  const { args, check, lifecycle } = await fixture(windows);
  const result = await check();
  expect(result).toMatchObject({
    gate: "windows-installer",
    verification: "record-only",
    distributionApproved: false,
    workstationSha256: lifecycle.raw[0]!.sha256,
    finalArtifactsSha256: lifecycle.finalArtifactsSha256,
  });
  const stdout = execFileSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "scripts/native/receipt.ts",
      "check-workstation",
      ...args,
    ],
    { encoding: "utf8" },
  );
  expect(JSON.parse(stdout)).toEqual(result);
});

it("rejects another candidate inside a matching archive and checksum", async () => {
  const { check } = await fixture(apple, "b".repeat(40));
  await expect(check()).rejects.toThrow(/Archived candidate identity mismatch/);
});

it("accepts the target's architecture across hosts and preserves CRLF and uppercase digests", async () => {
  const intel = {
    ...apple,
    architecture: "x64",
    triple: "x86_64-apple-darwin",
  } as const;
  const armWindows = {
    ...windows,
    architecture: "arm64",
    triple: "aarch64-pc-windows-msvc",
  } as const;
  const linux = {
    platform: "linux",
    architecture: "x64",
    triple: "x86_64-unknown-linux-gnu",
    abi: "glibc",
  } as const;
  for (const [target, arch] of [
    [apple, "arm64"],
    [intel, "x86_64"],
    [windows, "AMD64"],
    [armWindows, "AArch64"],
    [linux, "x64"],
  ] as const) {
    const { qa, repin } = await fixture(target);
    qa.environment.arch = arch;
    await expect(repin()).resolves.toMatchObject({
      target,
      distributionApproved: false,
    });
  }
});

it("rejects a re-pinned valid record for another candidate, target, or time", async () => {
  const { qa, repin } = await fixture();
  const other = (await fixture(apple)).qa;
  for (const record of [
    other,
    { ...qa, candidateSha: "b".repeat(40) },
    { ...qa, environment: { ...qa.environment, arch: "arm64" } },
  ]) {
    expect(validateWorkstationQaRecord(record)).toEqual([]);
    await expect(repin(record)).rejects.toThrow(/candidate or target/);
  }
  qa.gates["windows-installer"].completedAt = "2099-01-01T00:00:00.000Z";
  await expect(repin()).rejects.toThrow(/completed workstation/);
  qa.gates["windows-installer"] = { status: "not-run", observations: [] };
  await expect(repin()).rejects.toThrow(/completed workstation/);
});

it("keeps legacy records readable while requiring 1.1 for cross-checks", async () => {
  const { qa, repin } = await fixture();
  const gates: Record<string, unknown> = { ...qa.gates };
  delete gates["macos-installer"];
  delete gates["linux-installer"];
  const legacy = { ...qa, gates, schemaVersion: "1.0.0" };
  expect(validateWorkstationQaRecord(legacy)).toEqual([]);
  await expect(repin(legacy)).rejects.toThrow(/Invalid workstation/);
});

it("checks every final installer and rejects conflicting or stale input hashes", async () => {
  const { gate, candidate, repin } = await fixture();
  const inputs = gate.inputs!;
  for (const entry of inputs) {
    const stale = { ...entry, sha256: candidate.installers[0]!.sha256 };
    gate.inputs = inputs.map((i) => (i === entry ? stale : i));
    await expect(repin()).rejects.toThrow(entry.kind + " digest mismatch");
    gate.inputs = [...inputs, stale];
    await expect(repin()).rejects.toThrow(entry.kind + " digest mismatch");
  }
  gate.inputs = inputs.slice(0, -1);
  await expect(repin()).rejects.toThrow(/installer digest mismatch/);
});

it("requires unambiguous pinned leaves and the original checksum format", async () => {
  const { save, lifecycle, check } = await fixture();
  const raw = lifecycle.raw;
  for (const pin of raw.slice(0, 2)) {
    lifecycle.raw = raw.filter((p) => p !== pin);
    await expect(check()).rejects.toThrow(/exactly one/);
    lifecycle.raw = [
      ...raw,
      { ...pin, path: "copy/" + pin.path.toUpperCase() },
    ];
    await expect(check()).rejects.toThrow(/exactly one/);
  }
  lifecycle.raw = raw;
  lifecycle.raw[1] = await save(
    "installers.tar.sha256",
    "a".repeat(64) + "  other.tar\n",
  );
  await expect(check()).rejects.toThrow(/archive checksum/);
});

it("detects replaced archive, final artifacts, manifest, and retained observations", async () => {
  const { args, save, check, candidate, lifecycle } = await fixture();
  for (const pin of [
    candidate.shell,
    ...candidate.installers,
    candidate.runtimeManifest,
    ...lifecycle.raw,
  ]) {
    const path = join(args[0], pin.path);
    const original = await readFile(path);
    await save(pin.path, "different bytes");
    await expect(check()).rejects.toThrow(/Pinned evidence/);
    await writeFile(path, original);
  }
  await save("installers.tar", "other archive");
  await expect(check()).rejects.toThrow(/archive bytes mismatch/);
});
