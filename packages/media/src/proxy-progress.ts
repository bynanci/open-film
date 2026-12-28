// SPDX-License-Identifier: Apache-2.0
/** FFmpeg emits microseconds on a separate pipe, possibly split across reads. */
export function proxyProgress(
  duration: number | undefined,
  report?: (fraction: number) => void,
  advance?: (microseconds: number) => void,
) {
  if (!report || !duration || !Number.isFinite(duration) || duration <= 0)
    return;
  let rest = "";
  let previous = 0;
  return (chunk: Buffer) => {
    const lines = (rest + chunk.toString("utf8")).split("\n");
    const tail = lines.pop()!;
    // Invalid records stay invalid until the next newline.
    rest = tail.length > 128 ? "!" : tail;
    for (const line of lines) {
      // Keep display behavior separate from the encoder deadline. No clock
      // readings after the final progress block can keep a child alive.
      if (line === "progress=end" || line === "progress=end\r") {
        advance = undefined;
        continue;
      }
      const match = /^out_time_us=(\d{1,15})\r?$/u.exec(line);
      if (!match) continue;
      const us = Number(match[1]);
      advance?.(us);
      const fraction = Math.min(1, us / 1_000_000 / duration);
      if (fraction <= previous) continue;
      previous = fraction;
      try {
        report(fraction);
      } catch {
        // A UI error cannot discard later timestamps in this pipe read.
      }
    }
  };
}
