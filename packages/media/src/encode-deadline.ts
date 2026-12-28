// SPDX-License-Identifier: Apache-2.0
const stallLimitMs = 2 * 60_000;

/**
 * Permit a long encode to use up to twice its normal budget only when FFmpeg
 * is past halfway and still advancing. The child runner owns the hard stop.
 * Callers supply raw out_time_us readings until the terminal progress marker.
 */
export async function withEncodeDeadline(
  options: {
    initialLimitMs: number;
    signal?: AbortSignal;
    duration?: number;
    followProgress: boolean;
  },
  run: (
    limits: { signal?: AbortSignal; timeoutMs: number },
    advance?: (microseconds: number) => void,
  ) => Promise<unknown>,
): Promise<void> {
  const { initialLimitMs, duration, signal } = options;
  if (
    !options.followProgress ||
    duration === undefined ||
    !Number.isFinite(duration) ||
    duration < 60
  ) {
    await run({ signal, timeoutMs: initialLimitMs });
    return;
  }

  const deadline = new AbortController();
  let highWater = 0;
  let advancedAt = -Infinity;
  let advances = 0;
  const advance = (us: number) => {
    if (
      Number.isSafeInteger(us) &&
      us > highWater &&
      us <= duration * 1_000_000
    ) {
      highWater = us;
      advancedAt = performance.now();
      advances++;
    }
  };
  const check = () => {
    const remaining = stallLimitMs - (performance.now() - advancedAt);
    if (advances < 2 || highWater < duration * 500_000 || remaining <= 0) {
      deadline.abort();
      return;
    }
    timer = setTimeout(check, Math.ceil(remaining));
    timer.unref();
  };
  let timer = setTimeout(check, initialLimitMs);
  timer.unref();
  try {
    await run(
      {
        signal: signal
          ? AbortSignal.any([signal, deadline.signal])
          : deadline.signal,
        timeoutMs: initialLimitMs * 2,
      },
      advance,
    );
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
