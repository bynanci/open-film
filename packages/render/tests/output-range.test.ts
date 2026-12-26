// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { hashFile, inspectMedia, runProcess } from "@openfilm/media";
import {
  createExportProfile,
  type MediaAsset,
  type Composition,
} from "@openfilm/core";
import { FFmpegRenderer } from "../src/index.js";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("native SDR output range", () => {
  it.each(["tv", "pc"])(
    "converts %s source values to limited-range output instead of only retagging",
    async (range) => {
      const directory = await mkdtemp(join(tmpdir(), "openfilm-output-range-"));
      directories.push(directory);
      const source = join(directory, `source-${range}.mp4`);
      await runProcess("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=gray:s=160x90:r=30:d=0.5",
        "-vf",
        `drawbox=x=0:y=0:w=40:h=ih:color=black:t=fill,drawbox=x=120:y=0:w=40:h=ih:color=white:t=fill,scale=in_range=tv:out_range=${range},format=yuv420p`,
        "-c:v",
        "libx264",
        "-threads",
        "1",
        "-crf",
        "0",
        "-color_range",
        range,
        "-y",
        source,
      ]);
      const asset = await inspectMedia({
        path: source,
        uri: pathToFileURL(source).href,
        name: basename(source),
      });
      const composition: Composition = {
        id: `range-${range}`,
        storyId: "synthetic",
        duration: 0.5,
        tracks: [
          {
            id: "main",
            type: "video",
            clips: [
              {
                id: "gray",
                assetId: asset.id,
                sourceIn: 0,
                sourceOut: 0.5,
                timelineStart: 0,
                timelineDuration: 0.5,
                transform: { volume: 0 },
              },
            ],
          },
        ],
      };
      const output = join(directory, "render.mp4");
      await new FFmpegRenderer().render(
        composition,
        [asset],
        output,
        { width: 160, height: 90, frameRate: 30 },
        { videoOnly: true, quality: "high-detail" },
      );
      const probe = JSON.parse(
        (
          await runProcess("ffprobe", [
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=pix_fmt,color_range",
            "-of",
            "json",
            output,
          ])
        ).stdout.toString("utf8"),
      );
      // Decode without requesting another color conversion: changing only the H.264
      // full-range flag would leave values 0/255 and must fail these assertions.
      const pixels = (
        await runProcess("ffmpeg", [
          "-v",
          "error",
          "-ss",
          "0.2",
          "-i",
          output,
          "-frames:v",
          "1",
          "-c:v",
          "rawvideo",
          "-threads",
          "1",
          "-f",
          "rawvideo",
          "-",
        ])
      ).stdout;
      expect(pixels.length).toBe((160 * 90 * 3) / 2);
      expect(pixels[20 * 160 + 20]).toBeGreaterThanOrEqual(14);
      expect(pixels[20 * 160 + 20]).toBeLessThanOrEqual(18);
      expect(pixels[20 * 160 + 140]).toBeGreaterThanOrEqual(232);
      expect(pixels[20 * 160 + 140]).toBeLessThanOrEqual(238);
      expect(probe.streams[0].pix_fmt).toBe("yuv420p");
      expect(probe.streams[0].color_range).toBe("tv");
    },
  );
});

describe("native SDR output color", () => {
  async function red(directory: string, range: "tv" | "pc", tagged = true) {
    const path = join(directory, tagged ? "red.mp4" : "untagged.mp4");
    // Red in BT.709 has Y=63 at limited range, versus Y=81 in BT.601.
    // Start with explicit YUV samples so the generator cannot infer a matrix.
    const yuv = range === "tv" ? "lum=63:cb=102:cr=240" : "lum=54:cb=99:cr=255";
    await runProcess("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "nullsrc=s=160x90:r=12:d=0.25,format=yuv420p,geq=" +
        yuv +
        ",setparams=range=" +
        range +
        (tagged
          ? ":color_primaries=bt709:color_trc=bt709:colorspace=bt709"
          : ""),
      "-threads",
      "1",
      "-c:v",
      "libx264",
      "-crf",
      "0",
      "-color_range",
      range,
      path,
    ]);
    const asset = await inspectMedia({
      path,
      uri: pathToFileURL(path).href,
      name: basename(path),
    });
    asset.contentHash = await hashFile(path);
    return asset;
  }

  async function render(output: string, assets: MediaAsset[], profile = false) {
    const composition: Composition = {
      id: "sdr",
      storyId: "story",
      duration: assets.length * 0.25,
      tracks: [
        {
          id: "track",
          type: "video",
          clips: assets.map((asset, index) => ({
            id: "red-" + index,
            assetId: asset.id,
            sourceIn: 0,
            sourceOut: 0.25,
            timelineStart: index * 0.25,
            timelineDuration: 0.25,
          })),
        },
      ],
    };
    await new FFmpegRenderer().render(
      composition,
      assets,
      output,
      { width: 160, height: 90, frameRate: 12 },
      profile
        ? {
            exportProfile: createExportProfile({
              ratio: "16:9",
              width: 192,
              height: 108,
              frameRate: 12,
            }),
          }
        : { videoOnly: true },
    );
    return JSON.parse(
      (
        await runProcess("ffprobe", [
          "-v",
          "error",
          "-select_streams",
          "v:0",
          "-show_entries",
          "stream=width,height,pix_fmt,color_range,color_space,color_primaries,color_transfer",
          "-of",
          "json",
          output,
        ])
      ).stdout.toString("utf8"),
    ).streams[0];
  }
  it.each(["tv", "pc"] as const)(
    "retains verified BT.709 SDR metadata and red sample values from %s range",
    async (range) => {
      const directory = await mkdtemp(join(tmpdir(), "openfilm-bt709-"));
      directories.push(directory);
      const asset = await red(directory, range);
      expect(asset.metadata["openfilm.color"]).toMatchObject({
        hdr: false,
        primaries: "bt709",
        transfer: "bt709",
        matrix: "bt709",
      });
      const output = join(directory, "cut.mp4");
      const stream = await render(output, [asset], range === "pc");
      const pixels = (
        await runProcess("ffmpeg", [
          "-v",
          "error",
          "-threads",
          "1",
          "-i",
          output,
          "-frames:v",
          "1",
          "-threads",
          "1",
          "-f",
          "rawvideo",
          "-",
        ])
      ).stdout;
      const area = stream.width * stream.height;
      expect(pixels.length).toBe(area * 1.5);
      // Allow rounding and compression in the Y, Cb and Cr planes.
      expect(Math.abs(pixels[area / 2]! - 63)).toBeLessThanOrEqual(3);
      expect(Math.abs(pixels[area + area / 8]! - 102)).toBeLessThanOrEqual(3);
      expect(
        Math.abs(pixels[area + (area * 3) / 8]! - 240),
      ).toBeLessThanOrEqual(3);
      expect(stream).toMatchObject({
        pix_fmt: "yuv420p",
        color_range: "tv",
        color_space: "bt709",
        color_primaries: "bt709",
        color_transfer: "bt709",
      });
    },
  );
  it("keeps mixed or unverified color unknown", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-bt709-"));
    directories.push(directory);
    const tagged = await red(directory, "tv"),
      unknown = await red(directory, "tv", false);
    const mixed = await render(join(directory, "mixed.mp4"), [unknown, tagged]);
    // The imported color facts and hash must not carry over to replacement bytes.
    const stale = await render(join(directory, "stale.mp4"), [
      { ...tagged, uri: unknown.uri },
    ]);
    for (const stream of [mixed, stale]) {
      expect(stream.color_transfer).not.toBe("bt709");
      expect(stream.color_primaries).not.toBe("bt709");
      expect(stream.color_range).toBe("tv");
    }
  });
});
