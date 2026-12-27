import { macOSDeploymentConfig } from "./macos-deployment.js";
import { verifyOwnedLaunch } from "./verify-launch.js";
import { runtimeEnvironment } from "../../apps/server/src/native-launcher.js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawn } from "node:child_process";
import {
  assertDistributableRuntime,
  runtimeHash,
  runtimePath,
  verifyRuntimeBundle,
} from "../../apps/server/src/runtime-manifest.js";
const [bundle, expected, macOSConfigPath] = process.argv.slice(2);
if (!bundle || !expected || !/^[a-f0-9]{64}$/u.test(expected))
  throw new Error(
    "Usage: verify.ts <bundle> <independently-reviewed-manifest-sha256> [macos-config-output]",
  );
const root = resolve(bundle);
const manifest = await verifyRuntimeBundle(root, { manifestSha256: expected });
assertDistributableRuntime(manifest);
const deployment =
  manifest.platform === "darwin"
    ? await macOSDeploymentConfig(root, manifest)
    : undefined;
const config = JSON.parse(
  await readFile(resolve("apps/desktop/src-tauri/tauri.conf.json"), "utf8"),
) as { version: string };
const cargo = await readFile(
  resolve("apps/desktop/src-tauri/Cargo.toml"),
  "utf8",
);
const cargoVersion = /^version\s*=\s*"([^"]+)"/mu.exec(cargo)?.[1];
if (
  manifest.appVersion !== config.version ||
  manifest.appVersion !== cargoVersion
)
  throw new Error("Runtime app version does not match the desktop shell");
for (const [entry, source] of [
  ["service", "dist/server/index.mjs"],
  ["launcher", "dist/native/launcher.mjs"],
] as const)
  if (
    (await runtimeHash(runtimePath(root, manifest.entries[entry]))) !==
    (await runtimeHash(resolve(source)))
  )
    throw new Error(
      "Runtime service/launcher does not match this checkout's build",
    );
const temporary = await mkdtemp(join(tmpdir(), "openfilm-runtime-smoke-"));
try {
  const child = spawn(
    runtimePath(root, manifest.entries.node),
    [
      runtimePath(root, manifest.entries.launcher),
      root,
      join(temporary, "data"),
      join(temporary, "projects"),
    ],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: runtimeEnvironment(
        root,
        join(temporary, "data"),
        join(temporary, "projects"),
      ),
    },
  );
  const { ready, closed } = await verifyOwnedLaunch(child);
  if (deployment && macOSConfigPath)
    await writeFile(macOSConfigPath, JSON.stringify(deployment), {
      flag: "wx",
    });
  console.log(
    JSON.stringify({
      verified: true,
      files: manifest.files.length,
      platform: manifest.platform,
      architecture: manifest.architecture,
      macOSMinimumSystemVersion: deployment?.bundle.macOS.minimumSystemVersion,
      ready,
      closed,
      automaticUpdates: false,
    }),
  );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
