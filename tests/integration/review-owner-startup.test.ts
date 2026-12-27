// SPDX-License-Identifier: Apache-2.0
import { expect, it, vi } from "vitest";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startServer } from "../../apps/server/src/server.js";
import { OpenFilmApplication } from "@openfilm/application";

// Keep the OS response under explicit control instead of timing PowerShell or
// sysctl. The server, workspace request, application and storage are real.
const probes = vi.hoisted(() => ({
  sync: vi.fn(() => {
    throw new Error("Unexpected blocking OS query");
  }),
  async: vi.fn(
    (
      _file: string,
      _args: string[],
      { signal }: { signal: AbortSignal },
      finish: (error: Error | null, output: string) => void,
    ) => {
      signal.addEventListener("abort", () =>
        finish(new Error("cancelled"), ""),
      );
    },
  ),
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  platform: () => "darwin",
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: probes.async,
  execFileSync: probes.sync,
}));

it("serves the workspace while the OS probe is pending and cancels idle startup on close", async () => {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), "openfilm-owner-startup-"),
  );
  const options = {
    port: 0,
    projectRoot: root,
    userDataDirectory: join(root, "data"),
  };
  const directory = join(root, "test.openfilm");
  const workspace = async (port: number) => {
    const response = await fetch(`http://127.0.0.1:${port}/api/workspace`);
    expect(response.status).toBe(200);
    await response.json();
  };
  try {
    expect(probes.async).not.toHaveBeenCalled();
    const idle = await startServer(options);
    try {
      await workspace(idle.port);
      expect(probes.async).toHaveBeenCalledTimes(1);
    } finally {
      await idle.close();
    }
    expect(probes.async.mock.calls[0]![2].signal.aborted).toBe(true);
    const active = await startServer(options);
    try {
      const creating = OpenFilmApplication.create(
        directory,
        "First edit",
        {},
        options,
      );
      await workspace(active.port);
      const probe = probes.async.mock.calls[1]!;
      expect(probe[0]).toBe("/usr/sbin/sysctl");
      expect(probe[2].signal.aborted).toBe(false);
      probe[3](null, "11111111-2222-4333-8444-555555555555");
      (await creating).close();
      (await OpenFilmApplication.open(directory, options)).close();
      expect(probes.async).toHaveBeenCalledTimes(2);
      expect(probes.sync).not.toHaveBeenCalled();
    } finally {
      await active.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
