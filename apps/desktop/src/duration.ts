import type { Clip, Composition } from "@openfilm/core";

/** Preserve track order for the storyboard. Sort only the temporary spans. */
export function indexBeatTimeline(composition: Composition | null | undefined) {
  const entries = new Map<string, { clips: Clip[]; duration: number }>();
  for (const track of composition?.tracks ?? []) {
    for (const clip of track.clips) {
      const id = clip.beatId;
      if (!id) continue;
      const entry = entries.get(id);
      if (entry) entry.clips.push(clip);
      else entries.set(id, { clips: [clip], duration: 0 });
    }
  }
  for (const entry of entries.values())
    entry.duration = coveredDuration(entry.clips);
  return entries;
}

/** Time covered by a beat; simultaneous image/video/audio clips count once. */
function coveredDuration(clips: readonly Clip[]): number {
  const spans = clips
    .filter(
      (clip) =>
        Number.isFinite(clip.timelineStart) &&
        Number.isFinite(clip.timelineDuration) &&
        clip.timelineDuration > 0,
    )
    .map(
      (clip) =>
        [
          clip.timelineStart,
          clip.timelineStart + clip.timelineDuration,
        ] as const,
    )
    .sort((a, b) => a[0] - b[0]);
  let duration = 0;
  let end = -Infinity;
  for (const [start, nextEnd] of spans) {
    if (nextEnd > end) duration += nextEnd - Math.max(start, end);
    end = Math.max(end, nextEnd);
  }
  return duration;
}

export type DurationStatus =
  "ideal" | "near-target" | "near-maximum" | "over-maximum";

/** The final quarter of target-to-maximum headroom is the near-maximum zone. */
export function durationStatus(
  current: number,
  target?: number,
  maximum?: number,
): DurationStatus {
  const valid = (value: number | undefined): value is number =>
    value !== undefined && Number.isFinite(value) && value >= 0;
  const limit = valid(maximum) ? maximum : valid(target) ? target : Infinity;
  const goal = valid(target) ? Math.min(target, limit) : limit;
  if (current > limit + 0.001) return "over-maximum";
  if (current <= goal + 0.001 || !Number.isFinite(current)) return "ideal";
  return current >= goal + (limit - goal) * 0.75
    ? "near-maximum"
    : "near-target";
}
