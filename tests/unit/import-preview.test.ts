// SPDX-License-Identifier: Apache-2.0
import type { MediaAsset } from "@openfilm/core";
import { describe, expect, it } from "vitest";
import {
  canDeferImportPreview,
  canDeferWebmPreview,
} from "../../packages/application/src/import-preview.js";

const video = {
  codec_type: "video",
  codec_tag_string: "avc1",
  codec_name: "h264",
  profile: "High",
  level: 51,
  pix_fmt: "yuv420p",
  field_order: "progressive",
};
const audio = {
  codec_type: "audio",
  codec_tag_string: "mp4a",
  codec_name: "aac",
  profile: "LC",
  channels: 2,
  sample_rate: "48000",
};
function clip(streams: unknown[] = [video]): MediaAsset {
  return {
    id: "clip",
    name: "clip.mp4",
    uri: "file:///local/clip.mp4",
    mediaType: "video",
    hdr: false,
    codec: "h264",
    tags: [],
    state: {},
    metadata: {
      "openfilm.ffprobe": {
        format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
        streams,
      },
    },
  };
}
describe("direct preview eligibility", () => {
  it("accepts progressive SDR AVC with no audio or one supported AAC-LC track in either order", () => {
    expect(canDeferImportPreview(clip())).toBe(true);
    expect(canDeferImportPreview(clip([video, audio]))).toBe(true);
    expect(canDeferImportPreview(clip([audio, video]))).toBe(true);
  });
  it("keeps preview preparation for incompatible or uncertain sources", () => {
    for (const overrides of [
      { hdr: true },
      { hdr: undefined },
      { codec: "hevc" },
      { mediaType: "360-video" },
      { mediaType: "audio" },
      { uri: "file:///local/clip.mov" },
      { metadata: {} },
      {
        metadata: {
          "openfilm.ffprobe": {
            streams: [video],
            format: { format_name: "matroska,webm" },
          },
        },
      },
    ] satisfies Partial<MediaAsset>[])
      expect(canDeferImportPreview({ ...clip(), ...overrides })).toBe(false);
    for (const streams of [
      [],
      [null],
      [video, video],
      [video, audio, audio],
      [{ ...video, codec_name: "hevc" }],
      [{ ...video, profile: "High 10" }],
      [{ ...video, level: 52 }],
      [{ ...video, pix_fmt: "yuv444p" }],
      [{ ...video, field_order: "tt" }],
      [{ ...video, disposition: { attached_pic: 1 } }],
      [video, { ...audio, channels: 6 }],
      [video, { ...audio, sample_rate: "96000" }],
      [video, { ...audio, codec_name: "ac3" }],
      [video, { ...audio, profile: "HE-AAC" }],
    ])
      expect(canDeferImportPreview(clip(streams))).toBe(false);
  });
});

const vp9 = {
  codec_type: "video",
  codec_name: "vp9",
  profile: "Profile 0",
  width: 3840,
  height: 2160,
  pix_fmt: "yuv420p",
  disposition: { attached_pic: 0 },
};
const opus = {
  codec_type: "audio",
  codec_name: "opus",
  sample_rate: "48000",
  channels: 2,
};
function webm(streams: unknown[] = [vp9]): MediaAsset {
  return {
    ...clip(),
    name: "clip.webm",
    uri: "file:///local/clip.WEBM",
    codec: "vp9",
    frameRate: 30,
    metadata: {
      "openfilm.ffprobe": { format: { format_name: "matroska,webm" }, streams },
      "openfilm.exif": { DocType: "webm", MIMEType: "video/webm" },
    },
  };
}

describe("direct WebM preview eligibility", () => {
  it("uses independent WebM and player checks and accepts only a single VP9 picture with optional Opus", () => {
    expect(canDeferImportPreview(webm())).toBe(false);
    expect(canDeferWebmPreview(clip())).toBe(false);
    expect(canDeferWebmPreview(webm())).toBe(true);
    expect(canDeferWebmPreview(webm([vp9, opus]))).toBe(true);
    expect(
      canDeferWebmPreview(
        webm([
          { ...opus, channels: 1 },
          { ...vp9, field_order: "progressive" },
        ]),
      ),
    ).toBe(true);
  });
  it("requires positive WebM identification even for a file renamed from Matroska", () => {
    const source = webm();
    for (const changes of [
      { uri: "file:///local/original.mkv" },
      { hdr: true },
      { hdr: undefined },
      { mediaType: "360-video" },
      { codec: "av1" },
      { frameRate: 0 },
      { frameRate: undefined },
      { frameRate: NaN },
      { frameRate: 60 },
      { metadata: {} },
      { metadata: { "openfilm.ffprobe": source.metadata["openfilm.ffprobe"] } },
      {
        metadata: {
          ...source.metadata,
          "openfilm.exif": { DocType: "matroska", MIMEType: "video/webm" },
        },
      },
      {
        metadata: {
          ...source.metadata,
          "openfilm.ffprobe": {
            format: { format_name: "mp4" },
            streams: [vp9],
          },
        },
      },
    ] satisfies Partial<MediaAsset>[])
      expect(canDeferWebmPreview({ ...source, ...changes })).toBe(false);
  });
  it("leaves alpha, high bit depth, extra streams and out-of-profile dimensions on the ordinary path", () => {
    for (const change of [
      { codec_name: "vp8" },
      { profile: "Profile 2" },
      { pix_fmt: "yuv420p10le" },
      { width: 3842 },
      { height: 2162 },
      { width: undefined },
      { height: "2160" },
      { width: 0 },
      { field_order: "tt" },
      { disposition: { attached_pic: 1 } },
      { tags: { ALPHA_MODE: "1" } },
      { tags: { alpha_mode: "1" } },
    ])
      expect(canDeferWebmPreview(webm([{ ...vp9, ...change }]))).toBe(false);
    for (const streams of [
      [],
      [null],
      [vp9, vp9],
      [vp9, audio],
      [vp9, opus, opus],
      [vp9, { ...opus, channels: 6 }],
      [vp9, { ...opus, sample_rate: "8000" }],
      [vp9, { codec_type: "subtitle" }],
    ])
      expect(canDeferWebmPreview(webm(streams))).toBe(false);
  });
});
