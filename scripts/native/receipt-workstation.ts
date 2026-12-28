// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  validateWorkstationQaRecord,
  WORKSTATION_QA_SCHEMA_VERSION,
  type WorkstationQaRecord,
} from "../workstation-qa.js";
import {
  MAX_ARTIFACT_BYTES,
  pinFile,
  readEvidence,
  readPinnedBytes,
  requireEvidence,
  validateFinalBytes,
  validateIdentity,
  validateObservation,
  verifyPin,
  type CandidateIdentity,
  type FinalBytes,
  type Observation,
} from "./receipt-contract.js";

const installerGate = {
  win32: "windows-installer",
  darwin: "macos-installer",
  linux: "linux-installer",
} as const;

// Keep the schema 1.0 reader and the standalone recording tool independent.
// The lifecycle observation has already been matched to the sealed candidate.
export async function verifyWorkstationBinding(
  root: string,
  observation: Observation,
  identity: CandidateIdentity,
  final: FinalBytes,
) {
  const named = (name: string) => {
    const matches = observation.raw.filter(
      (pin) => pin.path.split("/").at(-1)?.toLowerCase() === name,
    );
    requireEvidence(
      matches.length === 1,
      `Lifecycle requires exactly one retained ${name}`,
    );
    return matches[0]!;
  };
  const recordPin = named("workstation-qa.json");
  const record = await readEvidence<WorkstationQaRecord>(root, recordPin);
  requireEvidence(
    validateWorkstationQaRecord(record).length === 0 &&
      record.schemaVersion === WORKSTATION_QA_SCHEMA_VERSION,
    "Invalid workstation QA 1.1 record",
  );
  const { platform, architecture } = identity.target;
  const arch = record.environment.arch.toLowerCase();
  requireEvidence(
    record.candidateSha.toLowerCase() === identity.candidateSha &&
      record.environment.platform === platform &&
      (architecture === "arm64"
        ? ["arm64", "aarch64"].includes(arch)
        : ["x64", "x86_64", "amd64"].includes(arch)),
    "Workstation candidate or target mismatch",
  );
  const gateId = installerGate[platform];
  const gate = record.gates[gateId];
  requireEvidence(
    gate.status === "passed" &&
      gate.completedAt &&
      Date.parse(gate.completedAt) <= Date.parse(observation.observedAt) &&
      Date.parse(record.createdAt) <= Date.parse(observation.observedAt),
    "Lifecycle must follow a completed workstation installer gate",
  );

  // The workflow retains this sidecar alongside its large transport archive.
  // Only the two small leaves enter the bounded lifecycle evidence graph.
  const sidecar = await readPinnedBytes(root, named("installers.tar.sha256"));
  const archiveSha256 = /^([a-fA-F0-9]{64}) {2}installers\.tar\r?\n$/u
    .exec(sidecar.toString("utf8"))?.[1]
    ?.toLowerCase();
  requireEvidence(archiveSha256, "Invalid installer archive checksum receipt");
  const check = (kind: string, expected: string[]) => {
    const actual = new Set(
      gate.inputs
        ?.filter((item) => item.kind === kind)
        .map((item) => item.sha256?.toLowerCase()),
    );
    requireEvidence(
      actual.size === new Set(expected).size &&
        expected.every((hash) => actual.has(hash)),
      `Workstation ${kind} digest mismatch`,
    );
  };
  // candidate-receipt is the original candidate.json, never the final receipt
  // that will reference this record. Signing can change the installer bytes.
  check("candidate-receipt", [final.candidateIdentitySha256]);
  check("runtime-manifest", [final.runtimeManifest.sha256]);
  check(
    "installer",
    final.installers.map((pin) => pin.sha256),
  );
  check("installer-archive", [archiveSha256]);
  return { gate: gateId, archiveSha256, workstationSha256: recordPin.sha256 };
}

/** Read-only preflight on the assembly host before requesting independent review. */
export async function checkWorkstation(
  root: string,
  candidate: string,
  finalBytes: string,
  lifecycle: string,
  archive: string,
) {
  const candidatePin = await pinFile(root, candidate);
  const identity = await readEvidence(root, candidatePin);
  validateIdentity(identity);
  const final = await readEvidence(root, await pinFile(root, finalBytes));
  validateFinalBytes(final, identity, candidatePin.sha256);
  const observation = validateObservation(
    await readEvidence(root, await pinFile(root, lifecycle)),
    "lifecycle",
    identity,
    final,
  );
  requireEvidence(
    Date.parse(observation.observedAt) <= Date.now(),
    "Future observation timestamp",
  );
  const binding = await verifyWorkstationBinding(
    root,
    observation,
    identity,
    final,
  );
  for (const raw of observation.raw) await verifyPin(root, raw);
  await verifyPin(root, final.runtimeManifest);
  for (const pin of [final.shell, ...final.installers])
    await verifyPin(root, pin, MAX_ARTIFACT_BYTES);
  await pinFile(root, archive, MAX_ARTIFACT_BYTES, (fd, sha256) => {
    requireEvidence(
      sha256 === binding.archiveSha256,
      "Installer archive bytes mismatch",
    );
    const archivedCandidate = execFileSync(
      process.platform === "win32" ? "python" : "python3",
      [
        "-I",
        "-B",
        fileURLToPath(new URL("./check-archive-candidate.py", import.meta.url)),
      ],
      {
        stdio: [fd, "pipe", "pipe"],
        encoding: "utf8",
        maxBuffer: 16 * 1024,
        timeout: 30_000,
      },
    );
    requireEvidence(
      archivedCandidate.trim() === candidatePin.sha256,
      "Archived candidate identity mismatch",
    );
  });
  return {
    verification: "record-only",
    distributionApproved: false,
    candidateSha: identity.candidateSha,
    target: identity.target,
    finalArtifactsSha256: final.artifactsSha256,
    ...binding,
  };
}
