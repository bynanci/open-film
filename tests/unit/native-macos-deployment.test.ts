// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { macOSDeploymentConfig } from "../../scripts/native/macos-deployment.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true })),
  );
});

function macho(version: number, legacy = false, arm64 = true) {
  const size = legacy ? 16 : 32;
  const bytes = Buffer.alloc(32 + size);
  bytes.writeUInt32LE(0xfeedfacf, 0);
  bytes.writeUInt32LE(arm64 ? 0x0100000c : 0x01000007, 4);
  bytes.writeUInt32LE(1, 16);
  bytes.writeUInt32LE(size, 20);
  bytes.writeUInt32LE(legacy ? 0x24 : 0x32, 32);
  bytes.writeUInt32LE(size, 36);
  bytes.writeUInt32LE(1, 40);
  bytes.writeUInt32LE(version, legacy ? 40 : 44);
  if (!legacy) bytes.writeUInt32LE(1, 52);
  return bytes;
}

async function inspect(
  binaries: Record<string, Buffer>,
  architecture: "x64" | "arm64" = "arm64",
) {
  const root = await mkdtemp(join(tmpdir(), "openfilm-macos-"));
  roots.push(root);
  const files = [];
  for (const [path, bytes] of Object.entries(binaries)) {
    await writeFile(join(root, path), bytes);
    files.push({
      path,
      size: bytes.length,
      component: "test",
      executable: path === "node",
      sha256: "a".repeat(64),
    });
  }
  return macOSDeploymentConfig(root, { architecture, files });
}

it("keeps the Node 26.15.1 deployment floor for Intel and accepts legacy Mach-O commands", async () => {
  const result = await inspect(
    {
      node: macho(0x0d0500, false, false),
      "resvg.node": macho(0x0a0d00, true, false),
      "koffi.node": macho(0x0b0000, false, false),
      "notice.txt": Buffer.from("MIT"),
    },
    "x64",
  );
  expect(result.bundle.macOS.minimumSystemVersion).toBe("13.5");
  const older = await inspect({ node: macho(0x0b0000) });
  expect(older.bundle.macOS.minimumSystemVersion).toBe("13.5");
});

it("uses the highest actual requirement across tools, addons and support libraries", async () => {
  const inputs = {
    node: macho(0x0d0500),
    ffmpeg: macho(0x0f0000),
    "codec.dylib": macho(0x0e0901),
  };
  expect((await inspect(inputs)).bundle.macOS.minimumSystemVersion).toBe(
    "15.0",
  );
  const newer = await inspect({ ...inputs, "native.node": macho(0x0f0a01) });
  expect(newer.bundle.macOS.minimumSystemVersion).toBe("15.10.1");
});

it.each([
  ["foreign CPU", 4, 0x01000007],
  ["incomplete command table", 20, 128],
  ["trailing bytes", 16, 0],
  ["unknown deployment command", 32, 1],
  ["oversized command", 36, 40],
  ["zero command length", 36, 0],
  ["non-macOS build", 40, 2],
  ["missing version", 44, 0],
  ["invalid tool count", 52, 2],
] as const)("blocks %s before native execution", async (_, offset, value) => {
  const bytes = macho(0x0d0500);
  bytes.writeUInt32LE(value, offset);
  await expect(inspect({ node: bytes })).rejects.toThrow(/Mach-O|macOS/u);
});

it("rejects duplicate targets and malformed addons", async () => {
  const bytes = macho(0x0f0000);
  const duplicate = Buffer.concat([bytes, bytes.subarray(32)]);
  duplicate.writeUInt32LE(2, 16);
  duplicate.writeUInt32LE(64, 20);
  await expect(inspect({ node: duplicate })).rejects.toThrow(/Ambiguous/u);
  await expect(
    inspect({ node: bytes, "missing.node": Buffer.from("bad") }),
  ).rejects.toThrow(/Mach-O/u);
});

it("overlays only the computed macOS version after the shared bundle config", async () => {
  const workflow = await readFile(
    ".github/workflows/native-installer.yml",
    "utf8",
  );
  const output = '"$RUNNER_TEMP/openfilm-macos-deployment.json"';
  expect(workflow).toContain('runtime "$EXPECTED_MANIFEST_SHA256" ' + output);
  expect(workflow).toContain(
    "--config src-tauri/tauri.bundle.conf.json --config " +
      output +
      " --bundles app,dmg",
  );
});
