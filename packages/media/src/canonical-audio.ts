// SPDX-License-Identifier: Apache-2.0
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  type Stats,
} from "node:fs";
import { lstat, open } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { MediaAsset } from "@openfilm/core";
import { checkAbort, localPath, runProcess } from "./index.js";
import { localMediaInputOptions } from "./input-policy.js";
/** Keep source-local initial PTS and fill even sub-100ms internal packet gaps. */
export const CANONICAL_AUDIO_FILTER =
  "aresample=48000:async=1:min_hard_comp=0:first_pts=0";
export interface CanonicalAudioFacts {
  assetId: string;
  sourcePath: string;
  sha256: string;
  lengthSamples: number;
  probe: {
    streams: { codec_type?: string; start_time?: string; duration?: string }[];
    format?: {
      start_time?: string;
      format_name?: string;
      duration?: string;
    };
  };
}
// A substituted FIFO must reach the descriptor check without waiting for a writer.
const READ_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);
const BYTES_CHANGED =
  "Audio source bytes changed during preparation; retry after inspecting the source.";

// Check both the opened file and its path. A rename can otherwise leave the
// reader hashing the original bytes while the path points at another source.
function sourceDigest(before: Stats) {
  if (!before.isFile() || before.isSymbolicLink())
    throw new Error("Audio source changed or is not a regular file.");
  const hash = createHash("sha256");
  const buffer = Buffer.alloc(Math.min(1024 * 1024, Math.max(1, before.size)));
  let total = 0;
  return {
    buffer,
    assertCurrent(after: Stats) {
      if (
        !after.isFile() ||
        after.isSymbolicLink() ||
        before.dev !== after.dev ||
        before.ino !== after.ino ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ctimeMs !== after.ctimeMs
      )
        throw new Error("Audio source changed while checking its bytes.");
    },
    update(bytesRead: number) {
      total += bytesRead;
      if (total > before.size) throw new Error(BYTES_CHANGED);
      hash.update(buffer.subarray(0, bytesRead));
    },
    finish() {
      if (total !== before.size) throw new Error(BYTES_CHANGED);
      return hash.digest("hex");
    },
  };
}

// Preparation can yield to source requests and cancellation between reads.
async function sourceHash(path: string, signal?: AbortSignal): Promise<string> {
  checkAbort(signal);
  const digest = sourceDigest(await lstat(path));
  checkAbort(signal);
  const handle = await open(path, READ_FLAGS);
  try {
    digest.assertCurrent(await handle.stat());
    for (;;) {
      checkAbort(signal);
      const { bytesRead } = await handle.read(digest.buffer);
      if (!bytesRead) break;
      digest.update(bytesRead);
    }
    digest.assertCurrent(await handle.stat());
  } finally {
    await handle.close();
  }
  digest.assertCurrent(await lstat(path));
  checkAbort(signal);
  return digest.finish();
}

// Publication cannot yield between the final verification and the write.
function sourceHashSync(path: string): string {
  const digest = sourceDigest(lstatSync(path));
  const handle = openSync(path, READ_FLAGS);
  try {
    digest.assertCurrent(fstatSync(handle));
    for (;;) {
      const bytes = readSync(handle, digest.buffer);
      if (!bytes) break;
      digest.update(bytes);
    }
    digest.assertCurrent(fstatSync(handle));
  } finally {
    closeSync(handle);
  }
  digest.assertCurrent(lstatSync(path));
  return digest.finish();
}
/** Exact first-stream decoded end after the same timestamp normalization used by render. */
export async function inspectCanonicalAudio(
  asset: MediaAsset,
  signal?: AbortSignal,
): Promise<CanonicalAudioFacts> {
  const path = localPath(asset.uri),
    sha256 = await sourceHash(path, signal);
  if (asset.contentHash && asset.contentHash !== sha256)
    throw new Error(
      "Audio source bytes changed; inspect or relink before editing.",
    );
  const input = await localMediaInputOptions(path, signal);
  const output = await runProcess(
    "ffprobe",
    [
      "-v",
      "error",
      ...input,
      "-show_streams",
      "-show_format",
      "-of",
      "json",
      path,
    ],
    { signal, maxOutputBytes: 1024 * 1024 },
  );
  const probe = JSON.parse(
    output.stdout.toString("utf8"),
  ) as CanonicalAudioFacts["probe"];
  const stream = probe.streams?.find((stream) => stream.codec_type === "audio");
  if (!stream) throw new Error("Source has no decodable first audio stream.");
  for (const origin of [probe.format?.start_time, stream.start_time])
    if (origin !== undefined && !Number.isFinite(Number(origin)))
      throw new Error("Audio timestamp origin cannot be reconciled.");
  if (
    probe.format?.start_time === undefined &&
    stream.start_time === undefined &&
    !/^(wav|flac|mp3|aiff|ogg)/.test(probe.format?.format_name ?? "")
  )
    throw new Error(
      "Audio timestamp origin is unknown; inspect or relink the source.",
    );
  const decoded = await runProcess(
    "ffmpeg",
    [
      "-nostdin",
      "-threads",
      "1",
      ...input,
      "-i",
      path,
      "-map",
      "0:a:0",
      "-vn",
      "-af",
      `${CANONICAL_AUDIO_FILTER},astats=measure_perchannel=none:measure_overall=Number_of_samples`,
      "-c:a",
      "pcm_s24le",
      "-progress",
      "pipe:1",
      "-nostats",
      "-f",
      "null",
      "-",
    ],
    { signal, timeoutMs: 900000, maxOutputBytes: 1024 * 1024 },
  );
  const astatsMatch = decoded.stderr.match(/Number of samples:\s*(\d+)/);
  const parsedSamples = astatsMatch ? Number(astatsMatch[1]) : undefined;
  const ends = [
    ...decoded.stdout.toString("utf8").matchAll(/^out_time_us=(\d+)$/gm),
  ];
  const microseconds = Number(ends.at(-1)?.[1]);
  let lengthSamples =
    parsedSamples !== undefined &&
    Number.isSafeInteger(parsedSamples) &&
    parsedSamples > 0
      ? parsedSamples
      : Math.round((microseconds * 48000) / 1000000);
  const declaredCandidate = (val: unknown): number | undefined => {
    if (val === undefined || val === null || val === "N/A") return undefined;
    const num = Number(val);
    return Number.isFinite(num) && num > 0 ? num : undefined;
  };
  const declaredSeconds =
    declaredCandidate(stream.duration) ??
    declaredCandidate(probe.format?.duration) ??
    declaredCandidate(asset.duration);
  const declaredSamples =
    declaredSeconds !== undefined
      ? Math.round(declaredSeconds * 48000)
      : undefined;
  if (
    parsedSamples === undefined &&
    declaredSamples !== undefined &&
    Math.abs(declaredSamples - lengthSamples) <= 1024
  ) {
    lengthSamples = declaredSamples;
  }
  if (
    !Number.isSafeInteger(lengthSamples) ||
    lengthSamples <= 0 ||
    !decoded.stdout.includes("progress=end")
  )
    throw new Error("Decoded audio source duration could not be verified.");
  const facts = {
    assetId: asset.id,
    sourcePath: path,
    sha256,
    lengthSamples,
    probe,
  };
  if ((await sourceHash(path, signal)) !== sha256)
    throw new Error(BYTES_CHANGED);
  return facts;
}
/** Runs inside the existing synchronous project publication lock, with bounded memory. */
export function assertCanonicalAudioCurrent(
  facts: readonly CanonicalAudioFacts[],
): void {
  for (const source of facts)
    if (sourceHashSync(source.sourcePath) !== source.sha256)
      throw new Error(BYTES_CHANGED);
}
/** Ephemeral server facts; never written to the asset catalog. */
export function withCanonicalAudioFacts(
  asset: MediaAsset,
  facts: CanonicalAudioFacts,
): MediaAsset {
  return {
    ...structuredClone(asset),
    metadata: {
      ...structuredClone(asset.metadata),
      "openfilm.ffprobe": structuredClone(facts.probe),
      "openfilm.audio.canonical": {
        version: 1,
        lengthSamples: facts.lengthSamples,
      },
    },
  };
}
