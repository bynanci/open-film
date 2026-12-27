// SPDX-License-Identifier: Apache-2.0
import type { SpawnOptions } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { MediaAsset } from "@openfilm/core";
import {
  extractRepresentativeFrame,
  extractRepresentativeFrames,
  hashFile,
  inspectMedia,
  runProcess,
} from "../src/index.js";

// Observe the real decoder. Fault injection affects only a single seek,
// leaving the secure source snapshot and any sequential fallback intact.
const probe = vi.hoisted(() => ({
  calls: [] as string[][],
  fault: "" as
    | ""
    | "exit"
    | "empty"
    | "large"
    | "abort"
    | "stats_enc_pre"
    | "copyts"
    | "noPts",
  controller: new AbortController(),
}));
vi.mock("node:child_process", async (original) => {
  const cp = await original<typeof import("node:child_process")>();
  return {
    ...cp,
    spawn(command: string, args: string[], options: SpawnOptions) {
      if (command === "ffmpeg" && args.includes("image2pipe")) {
        probe.calls.push(args);
        if (args.includes("-accurate_seek") && probe.fault) {
          const fault = probe.fault;
          probe.fault = "";
          if (fault === "stats_enc_pre" || fault === "copyts")
            return cp.spawn(
              process.execPath,
              [
                "-e",
                `console.error("Unrecognized option '${fault}'.");process.exitCode=1`,
              ],
              options,
            );
          if (fault === "noPts")
            return cp.spawn(
              command,
              args.map((value, i) =>
                args[i - 1] === "-stats_enc_pre_fmt"
                  ? "openfilm-pts 0 9223372036854775807 0/1"
                  : value,
              ),
              options,
            );
          if (fault === "abort") probe.controller.abort();
          else
            return cp.spawn(
              process.execPath,
              [
                "-e",
                fault === "exit"
                  ? "process.exit(1)"
                  : fault === "large"
                    ? "process.stdout.write(Buffer.alloc(524289))"
                    : "",
              ],
              options,
            );
        }
      }
      return cp.spawn(command, args, options);
    },
  };
});

let directory: string;
let mp4: MediaAsset;
async function fixture(extension: string, options: string[]) {
  const name = "sample." + extension;
  const path = join(directory, name);
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=128x72:r=30000/1001:d=4.1",
    ...options,
    "-filter_threads",
    "1",
    "-threads",
    "1",
    "-g",
    "30",
    "-y",
    path,
  ]);
  const asset = await inspectMedia({
    path,
    name,
    uri: pathToFileURL(path).href,
  });
  return { ...asset, contentHash: await hashFile(path) };
}
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "openfilm-frame-seek-"));
  mp4 = await fixture("mp4", [
    "-vf",
    "setpts=PTS+1.25/TB",
    "-fps_mode",
    "passthrough",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-bf",
    "2",
  ]);
});
beforeEach(() => {
  probe.calls.length = 0;
  probe.controller = new AbortController();
  probe.fault = "";
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

async function checkFrames(asset: MediaAsset, times: number[]) {
  const expected = await extractRepresentativeFrames(
    { ...asset, metadata: {} },
    times,
  );
  const actual = await extractRepresentativeFrames(asset, times);
  expect(probe.calls).toHaveLength(times.length * 2);
  expect(
    new Set(
      expected.map((frame) => Buffer.from(frame.bytes).toString("base64")),
    ).size,
  ).toBeGreaterThan(1);
  const snapshots = new Set<string>();
  for (const [i, time] of times.entries()) {
    const original = probe.calls[i]!;
    expect(original.indexOf("-ss")).toBeGreaterThan(original.indexOf("-i"));
    const fast = probe.calls[i + times.length]!;
    const input = fast.indexOf("-i");
    expect(fast.slice(input - 3, input)).toEqual([
      "-accurate_seek",
      "-ss",
      time.toFixed(6),
    ]);
    expect(fast[fast.indexOf("-protocol_whitelist") + 1]).toBe("file");
    expect(fast.indexOf("-format_whitelist")).toBeGreaterThan(0);
    expect(fast.indexOf("-format_whitelist")).toBeLessThan(input);
    snapshots.add(fast[input + 1]!);
    expect(
      Buffer.from(actual[i]!.bytes).equals(Buffer.from(expected[i]!.bytes)),
    ).toBe(true);
    expect(actual[i]!.sourceTimeSeconds).toBe(expected[i]!.sourceTimeSeconds);
  }
  expect(snapshots.size).toBe(1);
  expect(await hashFile(fileURLToPath(asset.uri))).toBe(asset.contentHash);
  return actual;
}
it("matches sequential JPEGs at a fractional frame boundary with B frames and a nonzero origin", async () => {
  const frames = await checkFrames(mp4, [1.001, 2.25, 3.303301]);
  expect(frames[1]!.sourceTimeSeconds).toBe((68 * 1001) / 30_000);
});
it("matches sequential JPEGs on a variable-rate VP9 WebM without cues", async () => {
  const webm = await fixture("webm", [
    "-vf",
    "select='not(eq(mod(n,5),1))'",
    "-fps_mode",
    "passthrough",
    "-c:v",
    "libvpx-vp9",
    "-deadline",
    "realtime",
    "-cpu-used",
    "8",
    "-live",
    "1",
  ]);
  const frames = await checkFrames(webm, [1.0015, 2.25, 3.303299]);
  // Skipping frame 31 in a 30,000/1001 stream moves this sample more than
  // 20ms from the target. WebM timestamps are in whole milliseconds.
  expect(frames[0]!.sourceTimeSeconds).toBe(1.068);
});
it.each(["stats_enc_pre", "copyts"] as const)(
  "keeps the original JPEG without inventing a timestamp if %s is unsupported",
  async (option) => {
    probe.fault = option;
    const fallback = await extractRepresentativeFrame(mp4, 2.25);
    expect(probe.calls).toHaveLength(2);
    expect(probe.calls[0]).toContain("-" + option);
    expect(probe.calls[1]).toContain("-accurate_seek");
    expect(probe.calls[1]).not.toContain("-stats_enc_pre");
    expect(probe.calls[1]).not.toContain("-copyts");
    expect(fallback).not.toHaveProperty("sourceTimeSeconds");
    const actual = await extractRepresentativeFrame(mp4, 2.25);
    expect(Buffer.from(actual.bytes).equals(Buffer.from(fallback.bytes))).toBe(
      true,
    );
  },
);
it("keeps the frame but rejects FFmpeg's missing input timestamp sentinel", async () => {
  probe.fault = "noPts";
  const frame = await extractRepresentativeFrame(mp4, 2.25);
  expect(frame).not.toHaveProperty("sourceTimeSeconds");
  expect(probe.calls).toHaveLength(1);
});
it("does not seek for the first frame or an image", async () => {
  await extractRepresentativeFrame(mp4, 0);
  const image = await fixture("png", ["-frames:v", "1", "-update", "1"]);
  await extractRepresentativeFrame(image, 0);
  expect(probe.calls).toHaveLength(2);
  for (const args of probe.calls) expect(args).not.toContain("-ss");
});
it.each(["exit", "empty"] as const)(
  "uses the same snapshot on seek %s",
  async (fault) => {
    probe.fault = fault;
    const actual = await extractRepresentativeFrame(mp4, 2.25);
    expect(probe.calls).toHaveLength(2);
    const [first, last] = probe.calls;
    expect(first).toContain("-accurate_seek");
    expect(last!.indexOf("-ss")).toBeGreaterThan(last!.indexOf("-i"));
    expect(first![first!.indexOf("-i") + 1]).toBe(
      last![last!.indexOf("-i") + 1],
    );
    const expected = await extractRepresentativeFrame(
      { ...mp4, metadata: {} },
      2.25,
    );
    expect(Buffer.from(actual.bytes).equals(Buffer.from(expected.bytes))).toBe(
      true,
    );
  },
);
it("keeps the original deadline when seeking cannot provide a frame", async () => {
  probe.fault = "empty";
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => (probe.calls.length ? 120001 : 0));
  try {
    await expect(extractRepresentativeFrame(mp4, 1.5)).rejects.toThrow(
      /time limit/,
    );
    expect(probe.calls).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});
it("does not retry cancellation or an oversized reply", async () => {
  probe.fault = "large";
  await expect(extractRepresentativeFrame(mp4, 1.5)).rejects.toThrow(
    /size limit/,
  );
  expect(probe.calls).toHaveLength(1);
  probe.fault = "abort";
  await expect(
    extractRepresentativeFrame(mp4, 1.5, probe.controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(probe.calls).toHaveLength(2);
});
it("rejects changed content before launching either decoder", async () => {
  await expect(
    extractRepresentativeFrame({ ...mp4, contentHash: "0".repeat(64) }, 1.5),
  ).rejects.toMatchObject({ code: "source.changed" });
  expect(probe.calls).toHaveLength(0);
});
