// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  PRIMARY_COLOR_IDENTITY,
  resolveProjectTimebase,
  type ChromaKeyV1,
  type Clip,
  type Composition,
  type MediaAsset,
} from "@openfilm/core";
import { hashFile, inspectMedia, localPath, runProcess } from "@openfilm/media";
import { applyTimelineCommand, type EditorDocument } from "@openfilm/solver";
import {
  FFmpegRenderer,
  validateRenderClipCapabilities,
} from "../src/index.js";

const settings = { width: 160, height: 96, frameRate: 12 };
const backing = [128, 80, 32];
const green: ChromaKeyV1 = {
  version: 1,
  color: "#00ff00",
  similarity: 0.25,
  blend: 0.08,
};
let root: string;
let background: MediaAsset;
let screen: MediaAsset;

// Lossless RGB strips avoid YUV rounding and carry real, non-binary alpha.
async function video(name: string, colors: number[][], audio: string) {
  const path = join(root, name);
  const row = Buffer.concat(
    colors.map((color) =>
      Buffer.alloc((settings.width / colors.length) * 4, Buffer.from(color)),
    ),
  );
  await writeFile(
    `${path}.rgba`,
    Buffer.concat(Array<Buffer>(settings.height * 18).fill(row)),
  );
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-f",
    "rawvideo",
    "-video_size",
    `${settings.width}x${settings.height}`,
    "-pixel_format",
    "rgba",
    "-framerate",
    String(settings.frameRate),
    "-i",
    `${path}.rgba`,
    "-f",
    "lavfi",
    "-i",
    audio,
    "-c:a",
    "pcm_s16le",
    "-c:v",
    "ffv1",
    "-pix_fmt",
    "bgra",
    "-threads",
    "1",
    path,
  ]);
  return inspectMedia({ path, name, uri: pathToFileURL(path).href });
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openfilm-chroma-key-"));
  background = await video(
    "background.mkv",
    [[...backing, 255]],
    "sine=f=180:sample_rate=8000:duration=1.5",
  );
  screen = await video(
    "screen.mkv",
    [
      [0, 255, 0, 255],
      [0, 0, 255, 255],
      [255, 0, 0, 128],
      [0, 130, 0, 128],
      [255, 0, 255, 255],
    ],
    "aevalsrc=0.1*sin(2*PI*9000*t)|0.1*sin(2*PI*1000*t):s=48000:d=1.5",
  );
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

function composition(...edits: Partial<Clip>[]): Composition {
  const duration = edits.length / 2;
  return {
    id: "film",
    storyId: "story",
    duration,
    tracks: [
      {
        id: "main",
        type: "video",
        clips: [
          {
            id: "base",
            assetId: background.id,
            timelineStart: 0,
            timelineDuration: duration,
            transform: { volume: 0 },
          },
        ],
      },
      {
        id: "overlay",
        type: "overlay",
        clips: edits.map((edit, index) => ({
          id: `shot-${index}`,
          assetId: screen.id,
          timelineStart: index / 2,
          timelineDuration: 0.5,
          ...edit,
        })),
      },
    ],
  };
}

async function render(film: Composition, name: string, videoOnly = false) {
  const output = join(root, name);
  await new FFmpegRenderer().render(
    film,
    [background, screen],
    output,
    settings,
    {
      videoOnly,
      quality: "high-detail",
    },
  );
  const { stdout: rgb } = await runProcess("ffmpeg", [
    "-v",
    "error",
    "-i",
    output,
    "-an",
    "-threads",
    "1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "-",
  ]);
  const frameBytes = settings.width * settings.height * 3;
  expect(rgb.length).toBe(film.duration * settings.frameRate * frameBytes);
  const manifest = JSON.parse(
    await readFile(`${output}.manifest.json`, "utf8"),
  );
  expect(manifest.composition).toEqual(film);
  return (frame: number, x: number, expected: number[]) => {
    const offset = frame * frameBytes + frameBytes / 2 + x * 3;
    const pixel = [...rgb.subarray(offset, offset + 3)];
    for (const [channel, value] of expected.entries())
      expect(
        Math.abs(pixel[channel]! - value),
        `frame ${frame}, x=${x}, RGB ${pixel} vs ${expected}`,
      ).toBeLessThanOrEqual(5);
  };
}

it("keys green and blue independently on a shared decoder before grading and multiplies the soft matte by the original alpha", async () => {
  const sourcePath = localPath(screen.uri);
  const before = await hashFile(sourcePath);
  const film = composition(
    {},
    { chromaKey: green },
    {
      chromaKey: { ...green, color: "#0000FF" },
      primaryColor: { ...PRIMARY_COLOR_IDENTITY, exposureEv: -2 },
    },
  );
  const sample = await render(film, "screens.mp4");
  sample(0, 16, [0, 255, 0]);
  sample(5, 48, [0, 0, 255]);
  sample(6, 16, backing);
  sample(6, 48, [0, 0, 255]);
  sample(11, 80, [192, 40, 16]);
  // Green distance = 125 / (255 * sqrt(3)), so matte = 0.413 and
  // combined alpha = 0.413 * 128 / 255, over the orange backing.
  sample(11, 112, [102, 90, 25]);
  sample(12, 48, backing);
  sample(17, 16, [0, 64, 0]);
  expect(await hashFile(sourcePath)).toBe(before);
});

it("composes a custom hard key before the look, fade and animated opacity on a video-only render", async () => {
  const film = composition({
    chromaKey: { ...green, color: "#ff00ff", similarity: 0.01, blend: 0 },
    look: { version: 1, preset: "retro", strength: 1 },
    transition: { type: "crossfade", duration: 0.25 },
    animation: {
      version: 1,
      visualTracks: [
        {
          property: "opacity",
          keys: [
            { frame: 0, value: 1, interpolation: "hold" },
            { frame: 4, value: 0.5 },
          ],
        },
      ],
    },
  });
  film.tracks[1]!.type = "video";
  const sample = await render(film, "custom.mp4", true);
  // Retro maps opaque green to RGB(29, 246, 27). The fade reaches 1/3
  // at frame 1, the opacity track drops to 1/2 at frame 4.
  sample(0, 16, backing);
  sample(1, 16, [95, 135, 30]);
  sample(3, 16, [29, 246, 27]);
  sample(5, 16, [79, 163, 30]);
  sample(3, 144, backing);
  sample(5, 144, backing);
});

it.each([1, 2])(
  "preserves stereo PCM when adding mono backgrounds under %i keyed shot(s)",
  async (count) => {
    // In the repeated case, one decoder feeds two silent clips, another
    // feeds a silent clip and an audible clip. Only the latter enters amix.
    const film = composition(
      ...Array.from({ length: count }, (_, index) => ({
        chromaKey: green,
        ...(index === 1 ? { transform: { volume: 0 } } : {}),
      })),
    );
    film.tracks.shift();
    const main = film.tracks[0]!;
    main.type = "video";
    const assets = [screen, background];
    let document: EditorDocument = {
      story: { id: film.storyId, title: "Key", beats: [] },
      composition: film,
    };
    for (const clip of main.clips)
      document = applyTimelineCommand(
        document,
        assets,
        {
          type: "chromaKey.background.add",
          foregroundClipId: clip.id,
          assetId: background.id,
          clipId: `back-${clip.id}`,
        },
        { origin: "direct", timebase: resolveProjectTimebase(settings) },
      );
    async function sound(input: Composition, suffix: string) {
      const output = join(root, `sound-${count}-${suffix}.mp4`);
      await new FFmpegRenderer().render(input, assets, output, settings);
      const probe = await runProcess("ffprobe", [
        "-v",
        "error",
        "-select_streams",
        "a:0",
        "-show_entries",
        "stream=channels,sample_rate",
        "-of",
        "json",
        output,
      ]);
      expect(JSON.parse(probe.stdout.toString()).streams[0]).toMatchObject({
        channels: 2,
        sample_rate: "48000",
      });
      return (
        await runProcess("ffmpeg", [
          "-v",
          "error",
          "-i",
          output,
          "-vn",
          "-f",
          "s16le",
          "-",
        ])
      ).stdout;
    }
    const baseline = await sound(film, "baseline");
    expect(baseline.some((b) => b !== 0)).toBe(true);
    const layered = await sound(document.composition, "layered");
    expect(layered.equals(baseline)).toBe(true);
  },
);

it("rejects invalid keys and incompatible media before opening sources or replacing a prior render", async () => {
  const film = composition({ chromaKey: green });
  const preflight = (media: MediaAsset) =>
    validateRenderClipCapabilities(film, [background, media]);
  expect(() => preflight({ ...screen, mediaType: "image" })).toThrow(
    /chromaKey/,
  );
  film.tracks[1]!.type = "titles";
  expect(() => preflight(screen)).toThrow(/chromaKey/);
  const output = join(root, "prior.mp4");
  await writeFile(output, "previous");
  await expect(
    new FFmpegRenderer().render(
      composition({ chromaKey: { ...green, color: "#00ff00,scale=1:1" } }),
      [
        background,
        { ...screen, uri: pathToFileURL(join(root, "missing.mkv")).href },
      ],
      output,
      settings,
    ),
  ).rejects.toThrow(/chromaKey.color/);
  expect(await readFile(output, "utf8")).toBe("previous");
});
