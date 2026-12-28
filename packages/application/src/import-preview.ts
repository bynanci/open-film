// SPDX-License-Identifier: Apache-2.0
import type { MediaAsset } from "@openfilm/core";

/**
 * The opt-in fast path is narrower than the formats FFmpeg can read. A generic
 * MP4 extension or an AVC video track alone says nothing about the audio,
 * bit depth, other tracks, or whether a browser can play the original.
 */
export function canDeferImportPreview(asset: MediaAsset): boolean {
  if (
    asset.mediaType !== "video" ||
    asset.codec !== "h264" ||
    asset.hdr !== false ||
    !asset.uri.toLowerCase().endsWith(".mp4")
  )
    return false;
  const probe = asset.metadata["openfilm.ffprobe"] as
    { format?: { format_name?: unknown }; streams?: unknown } | undefined;
  const format = probe?.format?.format_name;
  const streams = probe?.streams;
  if (
    typeof format !== "string" ||
    !format.split(",").includes("mp4") ||
    !Array.isArray(streams) ||
    streams.length < 1 ||
    streams.length > 2
  )
    return false;
  const video = streams.find((stream) => stream?.codec_type === "video");
  if (
    video?.codec_name !== "h264" ||
    video.codec_tag_string !== "avc1" ||
    !["Constrained Baseline", "Baseline", "Main", "High"].includes(
      video.profile,
    ) ||
    !Number.isInteger(video.level) ||
    video.level < 10 ||
    video.level > 51 ||
    video.pix_fmt !== "yuv420p" ||
    video.field_order !== "progressive" ||
    video.disposition?.attached_pic === 1
  )
    return false;
  if (streams.length === 1) return true;
  const audio = streams.find((stream) => stream?.codec_type === "audio");
  return (
    audio?.codec_name === "aac" &&
    audio.codec_tag_string === "mp4a" &&
    audio.profile === "LC" &&
    [1, 2].includes(audio.channels) &&
    ["44100", "48000"].includes(audio.sample_rate)
  );
}

/**
 * ffprobe labels both Matroska and WebM "matroska,webm". Require a second
 * positive DocType reading from the existing metadata pass before opting out
 * of proxy creation. Missing metadata always retains the normal fallback.
 */
export function canDeferWebmPreview(asset: MediaAsset): boolean {
  if (
    asset.mediaType !== "video" ||
    asset.codec !== "vp9" ||
    asset.hdr !== false ||
    !asset.uri.toLowerCase().endsWith(".webm") ||
    typeof asset.frameRate !== "number" ||
    !(asset.frameRate > 0 && asset.frameRate <= 30)
  )
    return false;

  const exif = asset.metadata["openfilm.exif"] as
    { DocType?: unknown; MIMEType?: unknown } | undefined;
  const probe = asset.metadata["openfilm.ffprobe"] as
    { format?: { format_name?: unknown }; streams?: unknown } | undefined;
  const format = probe?.format?.format_name;
  const streams = probe?.streams;
  if (
    exif?.DocType !== "webm" ||
    exif.MIMEType !== "video/webm" ||
    typeof format !== "string" ||
    !format.split(",").includes("webm") ||
    !Array.isArray(streams) ||
    streams.length < 1 ||
    streams.length > 2
  )
    return false;
  const video = streams.find((stream) => stream?.codec_type === "video");
  if (
    video?.codec_name !== "vp9" ||
    video.profile !== "Profile 0" ||
    video.pix_fmt !== "yuv420p" ||
    !Number.isInteger(video.width) ||
    video.width < 1 ||
    video.width > 3840 ||
    !Number.isInteger(video.height) ||
    video.height < 1 ||
    video.height > 2160 ||
    (video.field_order !== undefined && video.field_order !== "progressive") ||
    video.disposition?.attached_pic !== 0 ||
    video.disposition?.still_image === 1 ||
    Object.keys(video.tags ?? {}).some(
      (tag) => tag.toLowerCase() === "alpha_mode",
    )
  )
    return false;
  if (streams.length === 1) return true;
  const audio = streams.find((stream) => stream?.codec_type === "audio");
  return (
    audio?.codec_name === "opus" &&
    [1, 2].includes(audio.channels) &&
    audio.sample_rate === "48000"
  );
}
