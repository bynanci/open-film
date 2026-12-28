// SPDX-License-Identifier: Apache-2.0
import { runProcess, withEncodeDeadline } from "@openfilm/media";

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
  await withEncodeDeadline(
    {
      signal,
      duration,
      initialLimitMs: 30 * 60_000,
      followProgress: options.followProgress,
    },
    (limits, advance) =>
      runProcess("ffmpeg", args, {
        ...limits,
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
            if (match[1] === "out_time_us") advance?.(us);
            publish(us / 1_000_000 / duration);
          }
        },
      }),
  );
}
