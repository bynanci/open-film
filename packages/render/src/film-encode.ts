// SPDX-License-Identifier: Apache-2.0
import { runProcess } from "@openfilm/media";

const initialLimit = 30 * 60_000;
const maximumLimit = 60 * 60_000;
const stallLimit = 2 * 60_000;

/**
 * Give a sustained, user-requested film time to finish on a slow machine.
 * Internal references, stills, audio and short renders keep the fixed limit.
 * Only advancing timestamps from FFmpeg can keep the encoder alive.
 */
export async function runFilmEncode(
  args: string[],
  options: {
    signal?: AbortSignal;
    cwd: string;
    duration: number;
    followProgress: boolean;
    onProgress?: (fraction: number) => void;
  },
): Promise<void> {
  const { duration, signal } = options;
  const extend =
    options.followProgress && Number.isFinite(duration) && duration >= 60;
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let highWater = 0;
  let advancedAt = -Infinity;
  let advances = 0;
  const check = () => {
    const remaining = stallLimit - (performance.now() - advancedAt);
    if (advances < 2 || highWater < duration * 500_000 || remaining <= 0) {
      deadline.abort();
      return;
    }
    timer = setTimeout(check, Math.ceil(remaining));
    timer.unref();
  };
  if (extend) {
    timer = setTimeout(check, initialLimit);
    timer.unref();
  }
  let buffer = "";
  let lastProgress = -1;
  let ended = false;
  function publish(value: number) {
    const fraction = Math.min(1, Math.max(0, value));
    if (
      fraction <= lastProgress ||
      (fraction < 1 && fraction - lastProgress < 0.01)
    )
      return;
    lastProgress = fraction;
    try {
      options.onProgress?.(fraction);
    } catch {
      // UI callbacks neither own the process nor control its deadline.
    }
  }
  try {
    await runProcess("ffmpeg", args, {
      signal: extend
        ? signal
          ? AbortSignal.any([signal, deadline.signal])
          : deadline.signal
        : signal,
      timeoutMs: extend ? maximumLimit : initialLimit,
      cwd: options.cwd,
      onStdout: (chunk) => {
        const lines = (buffer + chunk.toString("utf8")).split(/\r?\n/u);
        const tail = lines.pop() ?? "";
        buffer = tail.length > 128 ? "!" : tail;
        for (const line of lines) {
          if (ended) break;
          if (line === "progress=end") {
            ended = true;
            publish(1);
            break;
          }
          // out_time_ms is a historical alias in microseconds. It can update
          // the display but cannot establish progress for the deadline.
          const match = /^(out_time_us|out_time_ms)=(\d{1,15})$/u.exec(line);
          if (!match) continue;
          const us = Number(match[2]);
          if (
            match[1] === "out_time_us" &&
            us > highWater &&
            us <= duration * 1_000_000
          ) {
            highWater = us;
            advancedAt = performance.now();
            advances++;
          }
          publish(us / 1_000_000 / duration);
        }
      },
    });
  } catch (cause) {
    if (
      deadline.signal.aborted &&
      !signal?.aborted &&
      cause instanceof Error &&
      cause.name === "AbortError"
    )
      throw new Error("ffmpeg exceeded its time limit", { cause });
    throw cause;
  } finally {
    clearTimeout(timer);
  }
}
