// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { MediaAsset, ProjectTimebaseV1, Track } from "@openfilm/core";
import { applyTimelineCommand, type EditorDocument } from "../src/index.js";

const timebase: ProjectTimebaseV1 = {
  version: 1,
  rateNumerator: 30,
  rateDenominator: 1,
  dropFrame: false,
};
const context = { origin: "direct" as const, timebase };
const video: MediaAsset = {
  id: "source",
  name: "Green screen",
  uri: "file:///synthetic.mp4",
  mediaType: "video",
  duration: 5,
  tags: [],
  state: {},
  metadata: {},
};
const set = {
  type: "clip.chromaKey.set",
  clipId: "clip",
  chromaKey: { version: 1, color: "#00FF00", similarity: 0.15, blend: 0.07 },
} as const;
const clear = { ...set, chromaKey: null };

function document(type: Track["type"] = "video"): EditorDocument {
  return {
    story: { id: "story", title: "Story", beats: [] },
    composition: {
      id: "cut",
      storyId: "story",
      duration: 3,
      tracks: [
        {
          id: "track",
          type,
          ...(type === "overlay" ? { timing: "overlay" } : {}),
          clips: [
            {
              id: "clip",
              assetId: video.id,
              sourceIn: 1,
              sourceOut: 4,
              timelineStart: 0,
              timelineDuration: 3,
              transform: { scale: 1.3, volume: 0.6 },
            },
          ],
        },
      ],
    },
  };
}

describe("clip chroma key edits", () => {
  const addBackground = {
    type: "chromaKey.background.add",
    clipId: "underlay",
    assetId: "backdrop",
    foregroundClipId: "clip",
  } as const;
  const background = { ...video, id: addBackground.assetId, duration: 3 };

  it.each(["image", "video"] as const)(
    "inserts an independent silent %s behind a nonzero cut without rippling or rewriting it",
    (mediaType) => {
      const input = document();
      input.composition.duration = 5;
      input.composition.tracks[0]!.clips[0]!.timelineStart = 2;
      const assets = [video, { ...background, mediaType }];
      const keyed = applyTimelineCommand(input, assets, set, context);
      const result = applyTimelineCommand(
        keyed,
        assets,
        addBackground,
        context,
      );
      const { tracks, duration } = result.composition;
      expect(result.story).toEqual(input.story);
      expect(duration).toBe(5);
      expect(tracks).toHaveLength(2);
      expect(tracks[1]).toEqual(keyed.composition.tracks[0]);
      expect(tracks[0]).toMatchObject({
        type: "overlay",
        timing: "overlay",
        clips: [
          {
            id: "underlay",
            assetId: "backdrop",
            sourceIn: 0,
            sourceOut: 3,
            timelineStart: 2,
            timelineDuration: 3,
            userOverrides: { isUserPinned: true },
          },
        ],
      });
      expect(tracks[0]!.clips[0]!.transform?.volume).toBe(
        mediaType === "video" ? 0 : undefined,
      );
      expect(() =>
        applyTimelineCommand(
          result,
          assets,
          { ...addBackground, clipId: "duplicate" },
          context,
        ),
      ).toThrow(/overlaps/);
      const removed = applyTimelineCommand(
        result,
        assets,
        { type: "delete", clipId: "underlay" },
        context,
      );
      expect(removed).toEqual(keyed);
    },
  );

  it("preserves a lower layer sharing just one rounded output frame", () => {
    const assets = [video, background];
    const keyed = applyTimelineCommand(document(), assets, set, context);
    const clip = keyed.composition.tracks[0]!.clips[0]!;
    clip.timelineStart = 1.001;
    clip.timelineDuration = 1;
    clip.sourceOut = 2;
    const lower = {
      id: "lower",
      assetId: background.id,
      timelineStart: 0,
      timelineDuration: 1.001,
      locked: true,
    };
    keyed.composition.tracks.unshift({
      id: "existing",
      type: "overlay",
      clips: [lower],
    });
    expect(() =>
      applyTimelineCommand(keyed, assets, addBackground, context),
    ).toThrow(/overlaps/);
    lower.timelineDuration = 1;
    expect(
      applyTimelineCommand(keyed, assets, addBackground, context).composition
        .tracks[0]!.clips[0],
    ).toEqual(lower);
  });

  it("requires a keyed visible foreground, a unique ID and an eligible full-length background", () => {
    const assets = [video, background];
    expect(() =>
      applyTimelineCommand(document(), assets, addBackground, context),
    ).toThrow(/chroma key/);
    const keyed = applyTimelineCommand(document(), assets, set, context);
    for (const patch of [{ visible: false }, { locked: true }]) {
      const copy = structuredClone(keyed);
      Object.assign(copy.composition.tracks[0]!, patch);
      expect(() =>
        applyTimelineCommand(copy, assets, addBackground, context),
      ).toThrow(/unlocked/);
    }
    expect(() =>
      applyTimelineCommand(
        keyed,
        assets,
        { ...addBackground, clipId: "clip" },
        context,
      ),
    ).toThrow(/unique/);
    expect(() =>
      applyTimelineCommand(
        keyed,
        assets,
        { ...addBackground, assetId: video.id },
        context,
      ),
    ).toThrow(/different/);
    for (const patch of [
      { mediaType: "audio" as const },
      { mediaType: "360-video" as const },
      { state: { locked: true } },
      { state: { rejected: true } },
      { metadata: { "openfilm.preview": { supported: false } } },
      { duration: 2.999 },
      { duration: undefined },
      { duration: Infinity },
    ]) {
      expect(() =>
        applyTimelineCommand(
          keyed,
          [video, { ...background, ...patch }],
          addBackground,
          context,
        ),
      ).toThrow(/supported video/);
    }
    expect(keyed.composition.tracks).toHaveLength(1);
  });

  it.each(["video", "overlay"] as const)(
    "pins the %s clip, preserves timing, permits direct removal and blocks automatic changes",
    (type) => {
      const input = document(type);
      const next = applyTimelineCommand(input, [video], set, context);
      const keyed = next.composition.tracks[0]!.clips[0]!;
      expect(keyed.chromaKey).toEqual(set.chromaKey);
      expect(keyed.chromaKey).not.toBe(set.chromaKey);
      expect(keyed.userOverrides?.isUserPinned).toBe(true);
      expect(keyed).toMatchObject(input.composition.tracks[0]!.clips[0]!);
      expect(input.composition.tracks[0]!.clips[0]).not.toHaveProperty(
        "chromaKey",
      );
      expect(() =>
        applyTimelineCommand(next, [video], clear, {
          origin: "automatic",
          timebase,
        }),
      ).toThrow(/pin/i);
      const reset = applyTimelineCommand(next, [video], clear, context);
      expect(reset.composition.tracks[0]!.clips[0]).not.toHaveProperty(
        "chromaKey",
      );
      expect(keyed.chromaKey).toEqual(set.chromaKey);
    },
  );

  it("respects track, clip and source locks, rejected media and unavailable previews", () => {
    for (const owner of ["track", "clip", "source"] as const) {
      const input = document();
      const track = input.composition.tracks[0]!;
      const source = structuredClone(video);
      const target = { track, clip: track.clips[0]!, source: source.state }[
        owner
      ];
      target.locked = true;
      expect(() => applyTimelineCommand(input, [source], set, context)).toThrow(
        /locked/i,
      );
      track.clips[0]!.chromaKey = set.chromaKey;
      expect(() =>
        applyTimelineCommand(input, [source], clear, context),
      ).toThrow(/locked/i);
    }
    for (const source of [
      { ...video, state: { rejected: true } },
      { ...video, metadata: { "openfilm.preview": { supported: false } } },
    ])
      expect(() =>
        applyTimelineCommand(document(), [source], set, context),
      ).toThrow(/supported/i);
  });

  it("requires flat video for both initial edits and replacements", () => {
    for (const type of ["audio", "music", "titles"] as const)
      expect(() =>
        applyTimelineCommand(document(type), [video], set, context),
      ).toThrow(/video/i);
    const keyed = applyTimelineCommand(document(), [video], set, context);
    const replace = {
      type: "replace" as const,
      clipId: "clip",
      assetId: "replacement",
    };
    for (const mediaType of ["audio", "image", "360-video"] as const) {
      const incompatible = { ...video, mediaType };
      expect(() =>
        applyTimelineCommand(document(), [incompatible], set, context),
      ).toThrow(/video/i);
      expect(() =>
        applyTimelineCommand(
          keyed,
          [video, { ...incompatible, id: replace.assetId }],
          replace,
          context,
        ),
      ).toThrow(/chroma key|flat export/i);
    }
    expect(() =>
      applyTimelineCommand(
        keyed,
        [video, { ...video, id: replace.assetId, state: { locked: true } }],
        replace,
        context,
      ),
    ).toThrow(/locked/i);
    const substituted = applyTimelineCommand(
      keyed,
      [video, { ...video, id: replace.assetId }],
      replace,
      context,
    );
    expect(substituted.composition.tracks[0]!.clips[0]).toMatchObject({
      assetId: replace.assetId,
      chromaKey: set.chromaKey,
    });
  });

  it("copies the key independently to both sides of a split", () => {
    const keyed = applyTimelineCommand(document(), [video], set, context);
    const split = applyTimelineCommand(
      keyed,
      [video],
      { type: "clip.split", clipId: "clip", sourceTime: 2 },
      context,
    );
    const clips = split.composition.tracks[0]!.clips;
    expect(clips.map((clip) => clip.chromaKey)).toEqual([
      set.chromaKey,
      set.chromaKey,
    ]);
    expect(clips[0]!.chromaKey).not.toBe(clips[1]!.chromaKey);
    expect(clips.map((clip) => clip.timelineDuration)).toEqual([1, 2]);
  });
});
