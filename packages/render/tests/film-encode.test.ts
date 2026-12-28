// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runProcess } from "@openfilm/media";
import { runFilmEncode } from "../src/film-encode.js";
vi.mock("@openfilm/media", async (original) => ({
  ...(await original<typeof import("@openfilm/media")>()),
  runProcess: vi.fn(),
}));
const minute = 60_000;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.mocked(runProcess).mockReset();
});
afterEach(() => vi.useRealTimers());

function encode(overrides: Partial<Parameters<typeof runFilmEncode>[1]> = {}) {
  let end!: () => void;
  const events: number[] = [];
  vi.mocked(runProcess).mockImplementationOnce(
    async (_command, _args, options) => {
      await new Promise<void>((resolve, reject) => {
        end = resolve;
        options?.signal?.addEventListener(
          "abort",
          () =>
            reject(
              Object.assign(new Error("cancelled"), { name: "AbortError" }),
            ),
          { once: true },
        );
      });
      return { stdout: Buffer.alloc(0), stderr: "" };
    },
  );
  const finished = runFilmEncode(["-progress", "pipe:1"], {
    cwd: ".",
    duration: 180,
    followProgress: true,
    onProgress: (x) => events.push(x),
    ...overrides,
  }).then(
    () => "success",
    (error: Error) => error.message,
  );
  const process = vi.mocked(runProcess).mock.calls[0]![2]!;
  return {
    finished,
    events,
    end,
    process,
    write: (line: string) => process.onStdout!(Buffer.from(line)),
  };
}

it("lets an advancing three-minute film finish after 30 minutes, within a hard hour", async () => {
  const f = encode();
  expect(f.process.timeoutMs).toBe(60 * minute);
  f.write("out_time_us=70000000\n");
  for (let m = 29; m <= 34; m++) {
    await vi.advanceTimersByTimeAsync(m === 29 ? m * minute : minute);
    f.write("out_time_");
    f.write("us=" + m * 5_000_000 + "\r\n");
    expect(f.process.signal?.aborted).toBe(false);
  }
  f.write("progress=end\n");
  f.end();
  expect(await f.finished).toBe("success");
  expect(f.events.at(-1)).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([
  ["only the final marker", "progress=end\nout_time_us=170000000\n"],
  ["insufficient progress", "out_time_us=89999999\n"],
  ["legacy alias", "out_time_ms=160000000\n"],
  [
    "invalid values",
    "out_time_us=-1\nout_time_us=N/A\nout_time_us=181000000\nout_time_us=1.6e8\n",
  ],
  ["a stale clock", "out_time_us=60000000\nout_time_us=70000000\n"],
])("stops at the original deadline on %s", async (_reason, line) => {
  const f = encode();
  f.write("out_time_us=70000000\n");
  await vi.advanceTimersByTimeAsync(29 * minute);
  f.write(line);
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.process.signal?.aborted).toBe(true);
  expect(await f.finished).toBe("ffmpeg exceeded its time limit");
});

it("requires a second advancing reading, even if the first is near the end", async () => {
  const f = encode();
  await vi.advanceTimersByTimeAsync(29 * minute);
  f.write("out_time_us=176000000\n");
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.process.signal?.aborted).toBe(true);
  expect(await f.finished).toBe("ffmpeg exceeded its time limit");
});

it("reaps a stalled encode two minutes after its last valid advance despite UI errors", async () => {
  const f = encode({
    onProgress: () => {
      throw new Error("observer");
    },
  });
  f.write("out_time_us=91000000\n");
  await vi.advanceTimersByTimeAsync(29 * minute);
  f.write("out_time_us=141000000\n");
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.process.signal?.aborted).toBe(false);
  f.write("out_time_us=141000000\nout_time_us=140000000\nprogress=end\n");
  await vi.advanceTimersByTimeAsync(minute);
  expect(f.process.signal?.aborted).toBe(true);
  expect(await f.finished).toBe("ffmpeg exceeded its time limit");
});

it("preserves user cancellation and clears the extra timer", async () => {
  const controller = new AbortController();
  const f = encode({ signal: controller.signal });
  controller.abort();
  expect(await f.finished).toBe("cancelled");
  expect(vi.getTimerCount()).toBe(0);
});

it.each([{ duration: 59.99 }, { followProgress: false }])(
  "preserves the standard deadline and exact signal for %j",
  async (options) => {
    const parent = new AbortController();
    const f = encode({ ...options, signal: parent.signal });
    expect(f.process.timeoutMs).toBe(30 * minute);
    expect(f.process.signal).toBe(parent.signal);
    expect(vi.getTimerCount()).toBe(0);
    f.write("out_time_ms=5000000\nout_time_us=5000000\nprogress=end\n");
    f.end();
    expect(await f.finished).toBe("success");
    expect(f.events).toEqual([5 / (options.duration ?? 180), 1]);
  },
);
