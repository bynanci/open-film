// SPDX-License-Identifier: Apache-2.0
// Offline verification of the retained #141 npm archives. No unpacking or npm execution.
import assert from "node:assert/strict";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Public corroborating key records from https://github.com/nodejs/corepack/blob/v0.31.0/config.json
// Git blob ee1899a2adfd6ad286a779cfeb32bc31c4e39915. Never trust the snapshot's key alone.
const pins = [
  {
    expires: "2025-01-29T00:00:00.000Z",
    keyid: "SHA256:jl3bwswu80PjjokCgh0o2w5c2U4LhQAE57gj9cz1kzA",
    keytype: "ecdsa-sha2-nistp256",
    scheme: "ecdsa-sha2-nistp256",
    key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE1Olb3zMAFFxXKHiIkQO5cJ3Yhl5i6UPp+IhuteBJbuHcA5UogKo0EWtlWwW6KSaKoTNEYL7JlCQiVnkhBktUgg==",
  },
  {
    expires: null,
    keyid: "SHA256:DhQ8wR5APBvFHLF/+Tc+AYvPOdTpcIDqOhxsBHRwC7U",
    keytype: "ecdsa-sha2-nistp256",
    scheme: "ecdsa-sha2-nistp256",
    key: "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEY6Ya7W++7aUPzvMTrezH6Ycx3c+HOKYCcNGybJZSCJq/fd7Qa8uuAKtdIkUQtQiEKERhAmE5lMMJhP8OkDOa2g==",
  },
];
const hash = (data, algorithm = "sha256", format = "hex") =>
  createHash(algorithm).update(data).digest(format);
const targets = ["darwin-arm64", "darwin-x64", "win32-arm64", "win32-x64"];
const expected = new Set(["@resvg/resvg-js@2.6.2"]);
for (const target of targets) {
  expected.add(
    "@resvg/resvg-js-" +
      target +
      (target.startsWith("win32") ? "-msvc" : "") +
      "@2.6.2",
  );
  expected.add("@koromix/koffi-" + target + "@3.5.1");
}

function audit() {
  const [snapshotPath, lockPath, ...dirs] = process.argv.slice(2);
  assert(
    snapshotPath && lockPath && [0, 2].includes(dirs.length),
    "usage: node check-addon-signatures.mjs <registry.json> <pnpm-lock.yaml> [<addons-dir> <wrapper-dir>]",
  );
  const raw = readFileSync(snapshotPath);
  const snapshot = JSON.parse(raw);
  const checked = new Date();
  // Read only the exact packages layout retained with this inventory.
  const lock = readFileSync(lockPath);
  // pnpm 12 stores the package-manager lock and workspace lock as two YAML documents.
  const packages = lock
    .toString("utf8")
    .replaceAll("\r\n", "\n")
    .split("\npackages:\n")
    .slice(1)
    .flatMap((chunk) => {
      const [entries, snapshots] = chunk.split("\nsnapshots:\n");
      assert(snapshots, "Expected a snapshots section");
      return entries.split("\n");
    });
  const results = [];
  for (const record of snapshot.records) {
    assert(
      typeof record.name === "string" && typeof record.version === "string",
      "Invalid package identity",
    );
    const spec = record.name + "@" + record.version;
    assert(expected.delete(spec), "Unexpected or duplicate coordinate");
    const file = record.name.split("/")[1] + "-" + record.version + ".tgz";
    const dir = record.name === "@resvg/resvg-js" ? dirs[1] : dirs[0];
    assert.equal(
      record.tarball,
      "https://registry.npmjs.org/" + record.name + "/-/" + file,
      "Tarball URL",
    );
    const sri = record.integrity;
    assert(
      typeof sri === "string" && /^sha512-[A-Za-z0-9+/]{86}==$/u.test(sri),
      "Invalid package integrity",
    );
    const bytes = dirs.length ? readFileSync(join(dir, file)) : undefined;
    if (bytes)
      assert.equal(
        "sha512-" + hash(bytes, "sha512", "base64"),
        sri,
        "Archive integrity mismatch for " + spec,
      );
    const line = "  '" + spec + "':";
    const i = packages.indexOf(line);
    assert(
      i >= 0 && i === packages.lastIndexOf(line),
      "Ambiguous lock entry " + spec,
    );
    assert.equal(
      packages[i + 1],
      "    resolution: {integrity: " + sri + "}",
      "Lock integrity mismatch for " + spec,
    );
    assert(
      Array.isArray(record.signatures) &&
        record.signatures.length ===
          (record.name.startsWith("@koromix/") ? 2 : 1),
      "Unexpected signature count for " + spec,
    );
    const [{ keyid }] = record.signatures;
    const pin = record.name.startsWith("@koromix/") ? pins[1] : pins[0];
    assert.equal(pin.keyid, keyid, "Unexpected registry key");
    assert.deepEqual(
      snapshot.keys.filter((key) => key.keyid === keyid),
      [pin],
      "Changed registry key or expiry",
    );
    const key = createPublicKey({
      type: "spki",
      format: "der",
      key: Buffer.from(pin.key, "base64"),
    });
    for (const { keyid: signer, sig } of record.signatures) {
      assert.equal(signer, keyid, "Unexpected additional signer for " + spec);
      const signature = Buffer.from(sig, "base64");
      assert.equal(signature.toString("base64"), sig, "Malformed signature");
      assert(
        verify("sha256", Buffer.from(spec + ":" + sri), key, signature),
        "Signature mismatch for " + spec,
      );
    }
    const expired =
      pin.expires !== null && Date.parse(pin.expires) <= checked.getTime();
    results.push({
      spec,
      archiveSha256: bytes ? hash(bytes) : undefined,
      lockAndRegistryIntegrityMatch: true,
      signatureMatchesPinnedKey: true,
      keyid,
      signatures: record.signatures.length,
      expires: pin.expires,
      status: expired ? "expired-registry-key" : "registry-signature-only",
    });
  }
  assert.equal(expected.size, 0, "Missing required packages");
  const expired = results.filter(
    (r) => r.status === "expired-registry-key",
  ).length;
  console.log(
    JSON.stringify(
      {
        checkedUTC: checked.toISOString(),
        node: process.version,
        snapshotSHA256: hash(raw),
        lockSHA256: hash(lock),
        archivesChecked: dirs.length > 0,
        checked: results.length,
        expired,
        status: expired ? "expired-registry-key" : "registry-signature-only",
        runtimeExecuted: false,
        sourceClosureVerified: false,
        distributionApproved: false,
        results,
      },
      null,
      2,
    ),
  );
  return expired ? 1 : 0;
}
try {
  process.exitCode = audit();
} catch (error) {
  console.error(
    "Registry check failed: " +
      (error.code === "ERR_ASSERTION"
        ? error.message.split("\n")[0]
        : (error.code ?? "invalid inputs")),
  );
  process.exitCode = 2;
}
