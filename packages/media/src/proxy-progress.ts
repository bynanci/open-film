// SPDX-License-Identifier: Apache-2.0
/** FFmpeg emits microseconds on a separate pipe, possibly split across reads. */
export function proxyProgress(
  duration: number | undefined,
  report?: (fraction: number) => void,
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
      const match = /^out_time_us=(\d{1,15})\r?$/u.exec(line);
      if (!match) continue;
      const fraction = Math.min(1, Number(match[1]) / 1_000_000 / duration);
      if (fraction <= previous) continue;
      previous = fraction;
      report(fraction);
    }
  };
}
