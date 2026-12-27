import { expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

it("launches the Tauri capture shim from a native path containing Unicode, spaces and URL delimiters", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "OpenFilm 剪輯 #100% ")),
  );
  try {
    const cwd = join(root, "apps", "desktop", "src-tauri");
    const scripts = join(root, "scripts", "native");
    const entry = join(scripts, "capture-cargo-build.mjs");
    await mkdir(cwd, { recursive: true });
    await mkdir(scripts, { recursive: true });
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ type: "module" }),
    );
    await copyFile("apps/desktop/src-tauri/build", join(cwd, "build"));
    // Run the distributed Node shim against a recorder, without building Cargo.
    await writeFile(
      entry,
      "console.log(JSON.stringify({url:import.meta.url,args:process.argv.slice(1)}));",
    );
    // The recorder never runs Cargo. It must receive these arguments verbatim.
    const args = [
      "--target",
      "x86_64-pc-windows-msvc",
      "--locked",
      "--message-format=json",
    ];
    const launched = spawnSync(process.execPath, ["build", ...args], {
      cwd,
      encoding: "utf8",
      timeout: 10000,
    });
    expect(launched.status, launched.stderr).toBe(0);
    expect(JSON.parse(launched.stdout)).toEqual({
      url: pathToFileURL(entry).href,
      args: [entry, "build", ...args],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
