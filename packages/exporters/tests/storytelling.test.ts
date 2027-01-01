// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { Clip, Composition, MediaAsset, Story } from "@openfilm/core";
import {
  buildStorytellingCoverage,
  reviewStorytellingCoverage,
} from "../src/index.js";

function fixture() {
  const asset: MediaAsset = {
    id: "private/video",
    uri: "file:///private/movie.mov",
    name: "private.mov",
    mediaType: "video",
    duration: 4.25,
    contentHash: "private-hash",
    metadata: { path: "/private" },
    state: {},
    tags: ["private-tag"],
  };
  const story: Story = {
    id: "private-story",
    title: "private-title",
    beats: [
      {
        id: "private-b",
        title: "出發 🎥",
        intent: "試著走出去",
        script: { narration: "private", visualDirection: "private" },
      },
      { id: "private-a", title: "Arrival", selectedAssetIds: [asset.id] },
    ],
  };
  const clip: Clip = {
    id: "private-c",
    beatId: story.beats[0]!.id,
    assetId: asset.id,
    timelineStart: 1,
    timelineDuration: 0.2,
    sourceIn: 0.1,
  };
  const composition: Composition = {
    id: "private-cut",
    storyId: story.id,
    duration: 2,
    tracks: [{ id: "private-v", type: "video", clips: [clip] }],
  };
  return { asset, clip, composition, story };
}

describe("Storytelling N-10 video coverage", () => {
  it("links each selected replay to its first use without adding a gap or changing the handoff document", () => {
    const { story, clip, composition, asset } = fixture();
    story.beats.push(
      { id: "short", title: "Cutaway" },
      { id: "third", title: "Return" },
    );
    const clips = composition.tracks[0]!.clips;
    const first = story.beats[0]!.id;
    const second = story.beats[1]!.id;
    clips.push(
      {
        ...clip,
        beatId: second,
        id: "replay",
        timelineStart: 0,
        sourceOut: 0.3,
      },
      { ...clip, beatId: "third", id: "return", timelineStart: 1.5 },
    );
    const review = reviewStorytellingCoverage(story, composition, [asset]);
    expect(review.rows.map((row) => row.replayOf)).toEqual([
      undefined,
      0,
      undefined,
      0,
    ]);
    expect(review.rows.map((row) => row.beatId)).toEqual([
      first,
      second,
      "short",
      "third",
    ]);
    expect(
      review.rows.filter((row) => row.reason).map((row) => row.reason),
    ).toEqual(["missing"]);
    expect(review).toMatchObject({ mapped: 3, unresolved: 1 });
    expect(review.document.mappings.map((m) => m.status)).toEqual([
      "mapped",
      "mapped",
      "unresolved",
      "mapped",
    ]);
    expect(JSON.stringify(review.document)).not.toMatch(/replayOf|private/u);
  });

  it("ignores partial overlaps, equal rounded times and a different asset, then follows an explicit choice", () => {
    const { story, clip, composition, asset } = fixture();
    const clips = composition.tracks[0]!.clips;
    const beatId = story.beats[1]!.id;
    const other = { ...asset, id: "other" };
    clips.push(
      { ...clip, beatId, id: "same", timelineStart: 0 },
      { ...clip, beatId, id: "overlap", timelineStart: 0.25, sourceIn: 0.2 },
      {
        ...clip,
        beatId,
        id: "shorter",
        timelineStart: 0.5,
        timelineDuration: 0.19999,
      },
      {
        ...clip,
        beatId,
        id: "different",
        timelineStart: 0.75,
        assetId: other.id,
      },
    );
    const review = (choice?: string) =>
      reviewStorytellingCoverage(
        story,
        composition,
        [asset, other],
        choice ? new Map([[beatId, choice]]) : undefined,
      );
    expect(review().rows[1]?.reason).toBe("choose");
    expect(review("same").rows[1]?.replayOf).toBe(0);
    for (const option of [undefined, "overlap", "shorter", "different"]) {
      expect(review(option).rows[1]?.replayOf).toBeUndefined();
    }
    expect(review().unresolved).toBe(1);
  });

  it.each([
    [13, 14.5, "under", "1.5"],
    [15.001, 15, "over", "0.001"],
    [1.75, 1.5, "over", "0.25"],
    [2.3, 2.1, "over", "0.2"],
    [2, 2.0001, "under", "1/10000"],
  ] as const)(
    "compares saved seconds %s with target %s without rounding away a difference",
    (cut, target, kind, difference) => {
      const { story, composition, asset } = fixture();
      composition.duration = cut;
      story.targetDuration = target;
      const result = reviewStorytellingCoverage(story, composition, [asset]);
      expect(result.durationGap).toMatchObject({
        kind,
        difference,
        cut: String(cut),
        target: target === 2.0001 ? "20001/10000" : String(target),
      });
      expect(result.unresolved).toBe(1);
      const delivered = buildStorytellingCoverage(story, composition, [asset]);
      expect(delivered).toEqual({
        document: result.document,
        mapped: 1,
        unresolved: 1,
      });
      delete story.targetDuration;
      expect(buildStorytellingCoverage(story, composition, [asset])).toEqual(
        delivered,
      );
    },
  );

  it("leaves matching, missing and unsupported duration targets alone", () => {
    const { story, composition, asset } = fixture();
    const review = () =>
      reviewStorytellingCoverage(story, composition, [asset]).durationGap;
    expect(review()).toBeUndefined();
    for (const target of [0, -1, 2, Number.NaN, Infinity, Number.MIN_VALUE]) {
      story.targetDuration = target;
      expect(review()).toBeUndefined();
    }
  });

  it.each([
    "Contact MAILTO:private@example.org",
    "Attachment DaTa:,private",
    "private\u001b[31m",
    "private\u0000",
    "private/record",
  ])(
    "rejects unsafe titles and intent without echoing their contents %#",
    (value) => {
      for (const field of ["title", "intent"] as const) {
        const { story, composition, asset } = fixture();
        story.beats[0]![field] = value;
        const review = () =>
          reviewStorytellingCoverage(story, composition, [asset]);
        expect(review).toThrow(/unsafe/iu);
        expect(review).not.toThrow(/private/iu);
      }
    },
  );

  it("previews exactly the title and intent sent to both coverage fields", () => {
    const { story, composition, asset } = fixture();
    story.beats[0]!.intent = "  場景\n下一行\t🎥  ";
    story.beats[1]!.intent = " \n ";
    const { rows, document } = reviewStorytellingCoverage(story, composition, [
      asset,
    ]);
    expect(rows[0]!.intent).toBe(story.beats[0]!.intent);
    expect(rows[1]!.intent).toBeUndefined();
    const preview = rows.map(({ title, intent }) =>
      intent ? [title, intent].join("\n") : title,
    );
    const narrative = document.narrative_document;
    expect(narrative.units.map((unit) => unit.text)).toEqual(preview);
    expect(narrative.variants[0].beats.map((beat) => beat.text)).toEqual(
      preview,
    );
  });

  it("keeps every authored beat, hides source identities and never guesses from asset selection", () => {
    const input = fixture();
    const original = structuredClone(input);
    const { story, composition, asset } = input;
    const result = buildStorytellingCoverage(story, composition, [asset]);
    expect(result).toEqual(
      buildStorytellingCoverage(story, composition, [asset]),
    );
    expect(input).toEqual(original);
    const { document } = result;
    expect(result.mapped).toBe(1);
    expect(result.unresolved).toBe(1);
    expect(JSON.stringify(document)).not.toContain("private");
    expect(document).not.toHaveProperty("ready_for_planning");
    expect(document).not.toHaveProperty("export_ready");
    expect(document.narrative_document.units.map((unit) => unit.text)).toEqual([
      "出發 🎥\n試著走出去",
      "Arrival",
    ]);
    expect(
      document.narrative_document.variants[0].beats.map(
        (beat) => beat.unit_ref,
      ),
    ).toEqual(document.selected_unit_refs);
    expect(document.asset_catalog.assets).toEqual([
      {
        asset_id: "video-1",
        revision: 1,
        duration: { numerator: "17", denominator: "4" },
      },
    ]);
    expect(document.mappings).toEqual([
      {
        unit_ref: { unit_id: "unit-1", revision: 1 },
        status: "mapped",
        asset_ref: { asset_id: "video-1", revision: 1 },
        source_range: {
          start: { numerator: "1", denominator: "10" },
          end: { numerator: "3", denominator: "10" },
        },
      },
      {
        unit_ref: { unit_id: "unit-2", revision: 1 },
        status: "unresolved",
        reason: expect.any(String),
      },
    ]);
  });

  it("preserves story order, reuses aliases and serializes zero and scientific notation exactly", () => {
    const { story, composition, asset, clip } = fixture();
    clip.sourceOut = 0.3;
    composition.tracks[0]!.clips.unshift({
      id: "second",
      assetId: asset.id,
      beatId: story.beats[1]!.id,
      timelineStart: 0,
      timelineDuration: 1e-7,
      sourceOut: 1e-7,
    });
    const result = buildStorytellingCoverage(story, composition, [asset]);
    expect(result).toMatchObject({ mapped: 2, unresolved: 0 });
    expect(result.document.asset_catalog.assets).toHaveLength(1);
    expect(result.document.mappings[1]).toMatchObject({
      asset_ref: { asset_id: "video-1" },
      source_range: {
        start: { numerator: "0", denominator: "1" },
        end: { numerator: "1", denominator: "10000000" },
      },
    });
  });

  it.each([
    [0.1, 0.3, "3", "10"],
    [0.1, 0.4, "2", "5"],
    [0.2, 0.7, "7", "10"],
  ] as const)(
    "accepts the editor's normal-speed subtraction from %s to %s and exports the declared endpoints",
    (start, end, numerator, denominator) => {
      const { story, composition, asset, clip } = fixture();
      clip.sourceIn = start;
      clip.sourceOut = end;
      clip.timelineDuration = end - start;
      asset.duration = end;
      const declaration = buildStorytellingCoverage(story, composition, [
        asset,
      ]);
      expect(declaration.mapped).toBe(1);
      expect(declaration.document.mappings[0]).toMatchObject({
        source_range: {
          start: { numerator: "1", denominator: start === 0.2 ? "5" : "10" },
          end: { numerator, denominator },
        },
      });
      asset.duration = end - Number.EPSILON;
      expect(
        buildStorytellingCoverage(story, composition, [asset]).mapped,
      ).toBe(0);
    },
  );

  it("honors a final shot ending at the editor's rounded boundary but rejects a shorter timeline", () => {
    const { story, composition, asset, clip } = fixture();
    clip.timelineStart = 0.7;
    clip.timelineDuration = 0.1;
    composition.duration = clip.timelineStart + clip.timelineDuration;
    expect(composition.duration).toBeLessThan(0.8);
    const review = () =>
      reviewStorytellingCoverage(story, composition, [asset]);
    expect(review().document.mappings[0]).toMatchObject({
      status: "mapped",
      source_range: {
        start: { numerator: "1", denominator: "10" },
        end: { numerator: "1", denominator: "5" },
      },
    });
    composition.duration -= Number.EPSILON / 2;
    expect(review().rows[0]?.reason).toBe("range");
    clip.timelineStart = 1;
    clip.timelineDuration = Number.EPSILON / 4;
    composition.duration = 1;
    expect(review().rows[0]?.reason).toBe("range");
  });

  it.each([
    { sourceIn: -1 },
    { sourceIn: NaN },
    { sourceIn: 1e-20 },
    { sourceOut: 0.30000000000000004 },
    { sourceOut: 0.1 },
    { sourceIn: 4.1 },
    { timelineStart: 1.9 },
    { timelineDuration: 0 },
    { transform: { speed: 2 } },
    { beatId: undefined },
    { assetId: "missing" },
  ])(
    "keeps ambiguous or unsupported source fields unresolved (%j)",
    (change) => {
      const { story, composition, asset, clip } = fixture();
      Object.assign(clip, change);
      const result = buildStorytellingCoverage(story, composition, [asset]);
      expect(result).toMatchObject({ mapped: 0, unresolved: 2 });
      expect(result.document.asset_catalog.assets).toEqual([]);
    },
  );

  it("leaves photos, absent footage and duplicate catalog identities unresolved", () => {
    const { story, composition, asset } = fixture();
    for (const assets of [
      [],
      [asset, asset],
      [{ ...asset, mediaType: "image" as const }],
      [{ ...asset, mediaType: "360-video" as const }],
      [{ ...asset, duration: Infinity }],
      [{ ...asset, duration: 1e20 }],
      [{ ...asset, duration: undefined }],
    ]) {
      expect(buildStorytellingCoverage(story, composition, assets).mapped).toBe(
        0,
      );
    }
  });

  it("ignores sound and hidden clips, and refuses multiple visible clips or an overlay alone", () => {
    const { story, composition, asset, clip } = fixture();
    const count = () =>
      buildStorytellingCoverage(story, composition, [asset]).mapped;
    composition.tracks.push(
      { id: "sound", type: "audio", clips: [{ ...clip, id: "sound-clip" }] },
      {
        id: "second",
        type: "overlay",
        visible: false,
        clips: [{ ...clip, id: "other" }],
      },
    );
    expect(count()).toBe(1);
    composition.tracks[2]!.visible = true;
    expect(count()).toBe(0);
    composition.tracks[0]!.visible = false;
    expect(count()).toBe(0);
    composition.tracks[2]!.type = "video";
    expect(count()).toBe(1);
    composition.tracks[2]!.clips.push({ ...clip, id: "third" });
    expect(count()).toBe(0);
  });

  it("fails closed on mismatched stories, duplicate units, unsafe text or exceeded limits", () => {
    const { story, composition } = fixture();
    const build = () => buildStorytellingCoverage(story, composition, []);
    const beats = story.beats;
    story.beats = [];
    expect(build).toThrow(/512/);
    story.beats = [beats[0]!, beats[0]!];
    expect(build).toThrow(/unique/);
    story.beats = Array.from({ length: 512 }, (_, i) => ({
      id: String(i),
      title: "旅程",
    }));
    expect(build().unresolved).toBe(512);
    story.beats.push(beats[0]!);
    expect(build).toThrow(/512/);
    story.beats.pop();
    for (const beat of story.beats) beat.title = "地".repeat(400);
    expect(build).toThrow(/1 MiB/);
    story.beats = beats;
    for (const intent of [
      "/home/private",
      "C:\\private",
      "file:///private",
      "\ud800",
      "🎥".repeat(8192),
    ]) {
      story.beats[0]!.intent = intent;
      expect(build).toThrow(/unsafe/);
    }
    story.id = "another-story";
    expect(build).toThrow(/own story/);
  });
});

describe("Storytelling shot review", () => {
  it("waits for a deliberate montage choice and exports only the selected source range", () => {
    const { story, composition, asset, clip } = fixture();
    composition.tracks[0]!.clips.push({
      ...clip,
      id: "private-first",
      sourceIn: 2,
      sourceOut: 2.2,
      timelineStart: 0,
    });
    const original = structuredClone(composition);
    const before = reviewStorytellingCoverage(story, composition, [asset]);
    const beat = story.beats[0]!.id;
    expect(before.mapped).toBe(0);
    expect(before.rows.map((row) => row.reason)).toEqual(["choose", "missing"]);
    expect(before.rows[0]!.choices.map((entry) => entry.clipId)).toEqual([
      "private-first",
      clip.id,
    ]);
    const review = reviewStorytellingCoverage(
      story,
      composition,
      [asset],
      new Map([[beat, "private-first"]]),
    );
    expect(review).toMatchObject({ mapped: 1, unresolved: 1 });
    expect(review.document.mappings[0]).toMatchObject({
      status: "mapped",
      source_range: {
        start: { numerator: "2", denominator: "1" },
        end: { numerator: "11", denominator: "5" },
      },
    });
    expect(JSON.stringify(review.document)).not.toContain("private");
    expect(buildStorytellingCoverage(story, composition, [asset]).mapped).toBe(
      0,
    );
    expect(composition).toEqual(original);
  });

  it("never uses a stale, ambiguous or ineligible choice to unlock a mapping", () => {
    const { story, composition, asset, clip } = fixture();
    const clips = composition.tracks[0]!.clips;
    const other = { ...clip, id: "other", timelineStart: 0 };
    clips.push(other);
    function choose(id: string, beatId = clip.beatId!) {
      return reviewStorytellingCoverage(
        story,
        composition,
        [asset],
        new Map([[beatId, id]]),
      );
    }
    expect(() => choose("deleted")).toThrow(/choice/u);
    expect(() => choose("other", "unknown-beat")).toThrow(/choice/u);
    other.transform = { speed: 2 };
    expect(() => choose("other")).toThrow(/choice/u);
    expect(choose(clip.id).mapped).toBe(1);
    other.id = clip.id;
    expect(() => choose(clip.id)).toThrow(/choice/u);
    clips.pop();
    composition.tracks.push({
      type: "overlay",
      id: "layer",
      clips: [{ ...clip, id: "layer-clip" }],
    });
    expect(() => choose(clip.id)).toThrow(/choice/u);
    expect(
      reviewStorytellingCoverage(story, composition, [asset]).rows[0]?.reason,
    ).toBe("layered");
  });

  it("distinguishes missing footage, stills, retiming, composites and invalid trim windows", () => {
    const { story, composition, asset, clip } = fixture();
    const reason = () =>
      reviewStorytellingCoverage(story, composition, [asset]).rows[0]?.reason;
    expect(reason()).toBeUndefined();
    asset.mediaType = "image";
    expect(reason()).toBe("media");
    asset.mediaType = "video";
    clip.transform = { speed: 0.5 };
    expect(reason()).toBe("speed");
    delete clip.transform;
    clip.sourceOut = 4;
    expect(reason()).toBe("range");
    composition.tracks[0]!.visible = false;
    expect(reason()).toBe("missing");
  });
});
