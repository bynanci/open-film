// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import type { MediaAsset } from "@openfilm/core";
import { createProxy } from "../src/index.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

const minute = 60_000;
let directory: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "openfilm-proxy-limit-"));
  await writeFile(join(directory, "source.webm"), "source");
});
afterAll(() => rm(directory, { recursive: true, force: true }));
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  spawn.mockReset();
});
afterEach(() => vi.useRealTimers());

// Only the child is simulated. Exercise the real progress pipe, hard timeout,
// abort handling and close/reap path under a monotonic clock.
async function start(
  overrides: {
    duration?: number;
    audio?: boolean;
    follow?: boolean;
    report?: boolean;
    observerError?: boolean;
  } = {},
) {
  const parent = new AbortController();
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    kill: vi.fn(() => {
      queueMicrotask(() => child.emit("close", 1));
      return true;
    }),
  });
  const ready = new Promise<void>((resolve) => {
    spawn.mockImplementationOnce(() => {
      resolve();
      return child;
    });
  });
  const asset: MediaAsset = {
    id: "preview-source",
    uri: pathToFileURL(join(directory, "source.webm")).href,
    name: "source",
    mediaType: overrides.audio ? "audio" : "video",
    duration: overrides.duration ?? 180,
    metadata: {},
    tags: [],
    state: {},
  };
  const results: number[] = [];
  const finished = createProxy(
    asset,
    join(directory, "preview.mp4"),
    parent.signal,
    {
      followEncodingProgress: overrides.follow ?? true,
      maximumBytes: 8192,
      onProgress:
        overrides.report === false
          ? undefined
          : (value) => {
              results.push(value);
              if (overrides.observerError)
                throw new Error("display unavailable");
            },
    },
  ).then(
    () => "complete",
    (error: Error) => error.message,
  );
  await Promise.race([
    ready,
    finished.then((result) => {
      throw new Error(result);
    }),
  ]);
  const [program, args] = spawn.mock.calls[0] as [string, string[]];
  expect(program).toBe("ffmpeg");
  expect(args.slice(-3, -1)).toEqual(["-fs", "8192"]);
  return {
    args,
    parent,
    child,
    results,
    finished,
    send: (text: string) => child.stdout.emit("data", Buffer.from(text)),
  };
}

it("finishes a progressing queued preview after ten minutes and clears both timers", async () => {
  const p = await start({ observerError: true });
  expect(p.args).toContain("pipe:1");
  await vi.advanceTimersByTimeAsync(9 * minute);
  p.send("out_time_us=1000000\nout_time_");
  p.send("us=90000000\r\n");
  await vi.advanceTimersByTimeAsync(minute);
  expect(p.child.kill).not.toHaveBeenCalled();
  p.send("out_time_us=180000000\nprogress=end\n");
  p.child.emit("close", 0);
  expect(await p.finished).toBe("complete");
  expect(p.results).toEqual([1 / 180, 0.5, 1]);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["old alias", "out_time_ms=150000000\n"],
  ["end marker", "progress=end\r\nout_time_us=150000000\n"],
  ["implausible clock", "out_time_us=180000001\n"],
  ["insufficient progress", "out_time_us=89999999\n"],
  ["stale reading", "out_time_us=30000000\n"],
  ["overlong partial record", "z".repeat(180) + "|out_time_us=97000000\n"],
])("stops at ten minutes on %s", async (_reason, data) => {
  const p = await start();
  p.send("out_time_us=30000000\n");
  await vi.advanceTimersByTimeAsync(9 * minute);
  for (const part of data.split("|")) p.send(part);
  await vi.advanceTimersByTimeAsync(minute);
  expect(p.child.kill).toHaveBeenCalledWith("SIGTERM");
  expect(await p.finished).toBe("ffmpeg exceeded its time limit");
  expect(p.parent.signal.aborted).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  { audio: true },
  { follow: false },
  { report: false },
  { duration: 59.9 },
  { duration: Infinity },
])("keeps a fixed ten-minute limit for %j", async (overrides) => {
  const p = await start(overrides);
  if (overrides.report === false || overrides.duration === Infinity)
    expect(p.args).not.toContain("-progress");
  await vi.advanceTimersByTimeAsync(9 * minute);
  p.send("out_time_us=1000000\nout_time_us=100000000\n");
  await vi.advanceTimersByTimeAsync(minute);
  expect(p.child.kill).toHaveBeenCalledWith("SIGTERM");
  expect(await p.finished).toBe("ffmpeg exceeded its time limit");
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["stalled", "cancelled", "hard cap"])(
  "stops a %s preview during the extension",
  async (reason) => {
    const p = await start();
    p.send("out_time_us=30000000\n");
    await vi.advanceTimersByTimeAsync(9 * minute);
    p.send("out_time_us=90000000\n");
    await vi.advanceTimersByTimeAsync(minute);
    expect(p.child.kill).not.toHaveBeenCalled();
    if (reason === "cancelled") {
      p.parent.abort();
    } else if (reason === "stalled") {
      p.send("out_time_us=90000000\nout_time_us=89000000\nprogress=end\n");
      await vi.advanceTimersByTimeAsync(minute);
    } else {
      for (let m = 10; m < 20; m++) {
        expect(p.child.kill).not.toHaveBeenCalled();
        p.send("out_time_us=" + (90 + m) * 1_000_000 + "\n");
        await vi.advanceTimersByTimeAsync(minute);
      }
    }
    expect(p.child.kill).toHaveBeenCalledWith("SIGTERM");
    expect(await p.finished).toBe(
      reason === "cancelled"
        ? "Operation cancelled"
        : "ffmpeg exceeded its time limit",
    );
    expect(vi.getTimerCount()).toBe(0);
  },
);
