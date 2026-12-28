// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import { frameAlignedAudioTail } from "@openfilm/core";
import { compareExportAudioTail } from "../../apps/desktop/src/exportAudioTail";

afterEach(() => vi.unstubAllGlobals());

function fixture(seconds = 194.085) {
  const tail = frameAlignedAudioTail(seconds, 25)!;
  const frames = Math.min(tail.fullMixSampleCount, 72_000);
  // An odd-sized JUNK chunk exercises padding without allocating a long WAV.
  const header = Buffer.alloc(4096);
  const offset = 54,
    size = offset + tail.fullMixSampleCount * 6;
  header.write("RIFF");
  header.writeUInt32LE(size - 8, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(288000, 28);
  header.writeUInt16LE(6, 32);
  header.writeUInt16LE(24, 34);
  header.write("JUNK", 36);
  header.writeUInt32LE(1, 40);
  header.write("data", 46);
  header.writeUInt32LE(size - offset, 50);
  const pcm = Buffer.alloc(frames * 6);
  pcm.writeIntLE(-8388608, 0, 3);
  pcm.writeIntLE(8388607, 3, 3);
  pcm.writeIntLE(17, (frames - 241) * 6, 3);
  pcm.writeIntLE(-19, (frames - 240) * 6, 3);
  pcm.writeIntLE(3, (frames - 1) * 6, 3);
  function response(data: Buffer, start: number) {
    return new Response(new Uint8Array(data), {
      status: 206,
      headers: {
        "content-type": "audio/wav",
        "content-length": String(data.length),
        "content-range": `bytes ${start}-${start + data.length - 1}/${size}`,
      },
    });
  }
  const requests = vi.fn(async (_url: string, opts: RequestInit) => {
    const range = new Headers(opts.headers).get("Range");
    if (range === "bytes=0-4095") return response(header, 0);
    expect(range).toBe(`bytes=${size - pcm.length}-${size - 1}`);
    return response(pcm, size - pcm.length);
  });
  vi.stubGlobal("fetch", requests);
  const left = new Float32Array(frames * 2 - 240 + 24_000);
  const right = new Float32Array(left.length);
  const source = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onended: null as (() => void) | null,
    start: vi.fn(() => source.onended?.()),
  };
  const close = vi.fn();
  const gain = { gain: { value: 0 }, connect: vi.fn() };
  vi.stubGlobal(
    "AudioContext",
    class {
      close = close;
      createBufferSource = () => source;
      createGain = () => gain;
      createBuffer(channels: number, count: number, rate: number) {
        expect([channels, count, rate]).toEqual([2, left.length, 48000]);
        return { getChannelData: (i: number) => (i === 0 ? left : right) };
      }
    },
  );
  const controller = new AbortController();
  const play = () =>
    compareExportAudioTail("/mix", tail, controller.signal, 0.25);
  return {
    play,
    left,
    right,
    frames,
    header,
    requests,
    source,
    close,
    controller,
    gain,
  };
}

it.each([194.085, 0.085])(
  "plays the same PCM start twice and drops exactly 240 frames from the second ending (%s s)",
  async (seconds) => {
    const { play, frames, requests, source, left, right, close, gain } =
      fixture(seconds);
    await play();
    expect(requests).toHaveBeenCalledTimes(2);
    expect(source.start).toHaveBeenCalledOnce();
    expect(gain.gain.value).toBe(0.25);
    const second = frames + 24000;
    expect(left[0]).toBe(-1);
    expect(right[0]).toBe(8388607 / 8388608);
    expect(left[frames - 240]).toBe(-19 / 8388608);
    expect(left[frames - 1]).toBe(3 / 8388608);
    expect(left.subarray(frames, second).every((v) => v === 0)).toBe(true);
    for (const channel of [left, right]) {
      expect(Buffer.from(channel.buffer, second * 4)).toEqual(
        Buffer.from(channel.buffer, 0, (frames - 240) * 4),
      );
    }
    expect(left.at(-1)).toBe(17 / 8388608);
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  },
);

it("rejects a full-file fallback before reading its body", async () => {
  const { requests, source, play, close } = fixture();
  const response = new Response("full WAV", { status: 200 });
  const read = vi.spyOn(response, "arrayBuffer");
  requests.mockResolvedValueOnce(response);
  await expect(play()).rejects.toThrow("bounded");
  expect(read).not.toHaveBeenCalled();
  expect(source.start).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it.each([0, 22, 24, 34, 50])(
  "rejects stale or unsupported WAV header field at %i",
  async (index) => {
    const { requests, header, source, play, close } = fixture();
    header[index] = header[index]! ^ 1;
    await expect(play()).rejects.toThrow();
    expect(requests).toHaveBeenCalledOnce();
    expect(source.start).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  },
);

it("disposes the comparison on abort during playback", async () => {
  const { source, controller, play, close } = fixture();
  source.start.mockImplementationOnce(() => controller.abort());
  await play();
  expect(source.disconnect).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it("drops a late response after cancellation before reading any PCM", async () => {
  const { controller, requests, source, play, close } = fixture();
  const pending = play();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(requests).toHaveBeenCalledOnce();
  expect(source.start).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});
