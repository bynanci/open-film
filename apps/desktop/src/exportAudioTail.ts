// SPDX-License-Identifier: Apache-2.0
import type { FrameAlignedAudioTail } from "@openfilm/core";

const RATE = 48_000;
const STRIDE = 6; // Two signed 24-bit little-endian samples per frame.
const HEADER_LIMIT = 4096;

async function range(
  url: string,
  offset: number,
  size: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const response = await fetch(url, {
    headers: { Range: `bytes=${offset}-${offset + size - 1}` },
    credentials: "omit",
    redirect: "error",
    signal,
  });
  const count = Number(response.headers.get("Content-Length"));
  // Content-Range is not exposed to cross-origin native shells. The local
  // endpoint always supplies Content-Length, including for a short last read.
  const bounds = response.headers.get("Content-Range");
  if (
    response.status !== 206 ||
    response.headers.get("Content-Type") !== "audio/wav" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > size ||
    (bounds !== null &&
      !bounds.startsWith(`bytes ${offset}-${offset + count - 1}/`))
  ) {
    await response.body?.cancel();
    throw new Error("A bounded WAV range is required.");
  }
  const data = await response.arrayBuffer();
  if (data.byteLength !== count) throw new Error("Incomplete WAV range.");
  return new DataView(data);
}

// Only accept the renderer's RIFF stereo PCM layout. Metadata (including
// WAVE_FORMAT_EXTENSIBLE) may shift the data chunk beyond the usual 44 bytes.
function pcmOffset(view: DataView, samples: number) {
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const tag = (i: number) => view.getUint32(i, false);
  if (tag(0) !== 0x52494646 || tag(8) !== 0x57415645)
    throw new Error("Invalid RIFF/WAVE.");
  let pcm = false;
  for (let i = 12; i + 8 <= view.byteLength;) {
    const length = u32(i + 4),
      start = i + 8;
    if (tag(i) === 0x666d7420) {
      // fmt
      const extensible =
        length === 40 &&
        u16(start) === 0xfffe &&
        u16(start + 16) === 22 &&
        u16(start + 18) === 24 &&
        u32(start + 24) === 1 &&
        tag(start + 28) === 0x00001000 &&
        tag(start + 32) === 0x800000aa &&
        tag(start + 36) === 0x00389b71;
      if (
        pcm ||
        !((length === 16 && u16(start) === 1) || extensible) ||
        u16(start + 2) !== 2 ||
        u32(start + 4) !== RATE ||
        u32(start + 8) !== RATE * STRIDE ||
        u16(start + 12) !== STRIDE ||
        u16(start + 14) !== 24
      )
        break;
      pcm = true;
    }
    if (tag(i) === 0x64617461) {
      // data
      if (pcm && length === samples * STRIDE && start + length === u32(4) + 8)
        return start;
      break;
    }
    i = start + length + (length % 2);
  }
  throw new Error("The WAV does not match this mix.");
}

/** One click plays two PCM windows with the same start and a half-second gap.
 * The second stops at the MP4 frame boundary. No codec or timer approximation.
 */
export async function compareExportAudioTail(
  url: string,
  tail: FrameAlignedAudioTail,
  signal: AbortSignal,
  volume = 1,
) {
  const end = tail.fullMixSampleCount,
    count = Math.min(end, RATE * 1.5);
  const start = end - count,
    shortened = tail.frameAlignedSampleCount - start;
  if (
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(shortened) ||
    shortened <= 0 ||
    shortened >= count
  )
    throw new Error("Invalid ending window.");
  signal.throwIfAborted();
  const context = new AudioContext({ sampleRate: RATE });
  const source = context.createBufferSource();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  signal.addEventListener("abort", finish, { once: true });
  try {
    if (context.state === "suspended")
      await Promise.race([context.resume(), done]);
    const header = await range(url, 0, HEADER_LIMIT, signal);
    const offset = pcmOffset(header, end) + start * STRIDE;
    const pcm = await range(url, offset, count * STRIDE, signal);
    signal.throwIfAborted();
    if (pcm.byteLength !== count * STRIDE)
      throw new Error("Incomplete mix ending.");
    const second = count + RATE / 2;
    const buffer = context.createBuffer(2, second + shortened, RATE);
    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < count; i++) {
        const j = i * STRIDE + channel * 3;
        data[i] = (pcm.getUint8(j) + pcm.getInt16(j + 1, true) * 256) / 8388608;
      }
      data.copyWithin(second, 0, shortened);
    }
    source.buffer = buffer;
    const gain = context.createGain();
    gain.gain.value = volume;
    source.connect(gain);
    gain.connect(context.destination);
    source.onended = finish;
    source.start();
    await done;
  } finally {
    signal.removeEventListener("abort", finish);
    source.onended = null;
    source.disconnect();
    await context.close();
  }
}
