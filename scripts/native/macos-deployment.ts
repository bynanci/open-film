// SPDX-License-Identifier: Apache-2.0
import { open } from "node:fs/promises";
import bundleConfig from "../../apps/desktop/src-tauri/tauri.bundle.conf.json" with { type: "json" };
import {
  runtimePath,
  type RuntimeManifest,
} from "../../apps/server/src/runtime-manifest.js";

const MACH_64 = 0xfeedfacf;
const BUILD_VERSION = 0x32;
const MIN_MACOSX = 0x24;
const MACOS = 1;

// Mach-O represents a deployment target as major:16, minor:8, patch:8.
function packedVersion(value: string) {
  const match = /^([1-9]\d{0,4})\.(\d{1,3})(?:\.(\d{1,3}))?$/u.exec(value);
  const major = Number(match?.[1]);
  const minor = Number(match?.[2]);
  const patch = Number(match?.[3] ?? 0);
  if (!match || major > 65535 || minor > 255 || patch > 255)
    throw new Error("Invalid Tauri macOS minimum system version");
  return major * 65536 + minor * 256 + patch;
}

function deploymentVersion(commands: Buffer, count: number) {
  let offset = 0;
  let version: number | undefined;
  for (let index = 0; index < count; index++) {
    if (offset + 8 > commands.length)
      throw new Error("Truncated Mach-O load command");
    const id = commands.readUInt32LE(offset);
    const size = commands.readUInt32LE(offset + 4);
    if (size < 8 || size % 8 !== 0 || offset + size > commands.length)
      throw new Error("Invalid Mach-O load command size");
    if (id === BUILD_VERSION || id === MIN_MACOSX) {
      if (version !== undefined)
        throw new Error("Ambiguous Mach-O deployment target");
      if (id === BUILD_VERSION) {
        if (
          size < 24 ||
          commands.readUInt32LE(offset + 8) !== MACOS ||
          size !== 24 + 8 * commands.readUInt32LE(offset + 20)
        )
          throw new Error("Invalid macOS LC_BUILD_VERSION");
        version = commands.readUInt32LE(offset + 12);
      } else {
        if (size !== 16) throw new Error("Invalid LC_VERSION_MIN_MACOSX");
        version = commands.readUInt32LE(offset + 8);
      }
    }
    offset += size;
  }
  if (offset !== commands.length || version === undefined || version < 65536)
    throw new Error("Missing or invalid macOS deployment target");
  return version;
}

/** Called on the verified inventory before launching or bundling the candidate. */
export async function macOSDeploymentConfig(
  root: string,
  manifest: Pick<RuntimeManifest, "files" | "architecture">,
) {
  let minimum = packedVersion(bundleConfig.bundle.macOS.minimumSystemVersion);
  const cpu = manifest.architecture === "arm64" ? 0x0100000c : 0x01000007;
  const header = Buffer.alloc(32);
  for (const file of manifest.files) {
    const handle = await open(runtimePath(root, file.path), "r");
    try {
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (bytesRead < 4 || header.readUInt32LE(0) !== MACH_64) {
        if (file.executable || /\.(?:node|dylib|so)$/iu.test(file.path))
          throw new Error("Missing thin Mach-O binary in macOS runtime");
        continue;
      }
      if (bytesRead !== header.length || header.readUInt32LE(4) !== cpu)
        throw new Error("Invalid Mach-O header or runtime architecture");
      const count = header.readUInt32LE(16);
      const size = header.readUInt32LE(20);
      if (
        size > 1024 * 1024 ||
        size > file.size - header.length ||
        count > size / 8
      )
        throw new Error("Invalid Mach-O load command table");
      const commands = Buffer.alloc(size);
      if (
        (await handle.read(commands, 0, size, header.length)).bytesRead !== size
      )
        throw new Error("Truncated Mach-O load command table");
      minimum = Math.max(minimum, deploymentVersion(commands, count));
    } finally {
      await handle.close();
    }
  }
  const components = [minimum >>> 16, (minimum >>> 8) & 255];
  if (minimum & 255) components.push(minimum & 255);
  return { bundle: { macOS: { minimumSystemVersion: components.join(".") } } };
}
