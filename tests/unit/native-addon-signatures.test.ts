// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const sample = () =>
  JSON.parse(
    readFileSync(
      "docs/evidence/runtime-intake-141/npm-registry-2026-12-28.json",
      "utf8",
    ),
  ) as {
    keys: { expires: string | null }[];
    records: {
      name: string;
      version: string;
      integrity: string;
      signatures: { sig: string }[];
    }[];
  };

// Build the two-document lock shape from the historical metadata. A newer
// workspace lock should not silently redefine these particular inputs.
function inspect(
  mode:
    | "metadata"
    | "signature"
    | "expiry"
    | "lock"
    | "duplicate"
    | "missing"
    | "archive",
) {
  const snapshot = sample();
  const root = mkdtempSync(join(tmpdir(), "openfilm-registry-"));
  try {
    const registry = join(root, "registry.json");
    const lock = join(root, "pnpm-lock.yaml");
    const entries = snapshot.records.map(
      ({ name, version, integrity }) =>
        "  '" +
        name +
        "@" +
        version +
        "':\n    resolution: {integrity: " +
        integrity +
        "}",
    );
    const record = snapshot.records.find((x) => x.signatures.length === 2)!;
    if (mode === "signature")
      record.signatures[1]!.sig = snapshot.records[0]!.signatures[0]!.sig;
    if (mode === "expiry") snapshot.keys.find((k) => k.expires)!.expires = null;
    if (mode === "lock")
      entries[2] = entries[2]!.replace("sha512-", "sha512-A");
    if (mode === "duplicate") entries.push(entries[1]!);
    if (mode === "missing") snapshot.records.pop();
    const dirs = mode === "archive" ? [root, root] : [];
    if (dirs.length)
      writeFileSync(join(root, "resvg-js-2.6.2.tgz"), "unrelated bytes");
    writeFileSync(registry, JSON.stringify(snapshot));
    writeFileSync(
      lock,
      "---\npackages:\n  other: {}\nsnapshots:\n  other: {}\n---\npackages:\n" +
        entries.join("\n") +
        "\nsnapshots:\n  end: {}\n",
    );
    return spawnSync(
      process.execPath,
      ["scripts/native/check-addon-signatures.mjs", registry, lock, ...dirs],
      { encoding: "utf8" },
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("keeps a signature with an expired key separate from approval or an archive check", () => {
  const r = inspect("metadata");
  expect(r.status).toBe(1);
  expect(r.stderr).toBe("");
  const result = JSON.parse(r.stdout);
  expect(result).toMatchObject({
    checked: 9,
    expired: 5,
    status: "expired-registry-key",
    archivesChecked: false,
    runtimeExecuted: false,
    sourceClosureVerified: false,
    distributionApproved: false,
  });
  expect(
    result.results.reduce(
      (total: number, row: { signatures: number }) => total + row.signatures,
      0,
    ),
  ).toBe(13);
  expect(r.stdout).not.toContain("archiveSha256");
});

it.each([
  "signature",
  "expiry",
  "lock",
  "duplicate",
  "missing",
  "archive",
] as const)(
  "rejects changed registry evidence (%s) without a partial verdict",
  (mode) => {
    const r = inspect(mode);
    expect(r.status).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("Registry check failed");
    if (mode === "archive")
      expect(r.stderr).toContain("Archive integrity mismatch");
  },
);
