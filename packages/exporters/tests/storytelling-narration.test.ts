// SPDX-License-Identifier: Apache-2.0
import type { Clip, Composition, Story, StoryBeat } from "@openfilm/core";
import { describe, expect, it } from "vitest";
import { buildStorytellingNarration } from "../src/index.js";

function beat(id: string, narration?: string): StoryBeat {
  return {
    id: "private-" + id,
    title: "Private heading " + id,
    intent: "Private intent",
    script:
      narration === undefined
        ? undefined
        : {
            narration,
            visualDirection: "Private camera direction /private/video.mov",
          },
  };
}
function clip(
  id: string,
  timelineStart: number,
  timelineDuration: number,
): Clip {
  return {
    id: "private-clip-" + id + timelineStart,
    beatId: "private-" + id,
    assetId: "private-photo-" + id,
    timelineStart,
    timelineDuration,
  };
}
function fixture() {
  const story: Story = {
    id: "private-story",
    title: "Private heading",
    beats: [
      beat("a", "  這是第一句。\n下一句。🎥  "),
      beat("blank", " \n "),
      beat("missing"),
      beat("b", "Second line."),
      beat("c", "No picture."),
    ],
  };
  const composition: Composition = {
    id: "private-composition",
    storyId: story.id,
    duration: 5,
    tracks: [
      {
        id: "private-primary",
        type: "video",
        clips: [clip("b", 2, 2.125), clip("a", 1, 1), clip("a", 0, 1)],
      },
    ],
  };
  return {
    story,
    composition,
    build: () => buildStorytellingNarration(story, composition),
  };
}

describe("Storytelling N-09 narration handoff", () => {
  it("keeps exact authored speech in story order and exposes private metadata only to local rows", async () => {
    const { story, composition, build } = fixture();
    const before = structuredClone({ story, composition });
    const result = await build();
    expect({ story, composition }).toEqual(before);
    expect(await build()).toEqual(result);
    const { document, sheet, rows } = result;
    expect(rows).toEqual([
      {
        beatId: "private-a",
        title: "Private heading a",
        text: story.beats[0]!.script!.narration,
        startMs: 0,
        endMs: 2000,
      },
      {
        beatId: "private-b",
        title: "Private heading b",
        text: "Second line.",
        startMs: 2000,
        endMs: 4125,
      },
      { beatId: "private-c", title: "Private heading c", text: "No picture." },
    ]);
    expect(JSON.stringify([document, sheet])).not.toMatch(/private|\.mov/iu);
    expect(document.document_id).toMatch(/^[a-z0-9._-]+[a-f0-9]{64}$/u);
    expect(sheet.cue_sheet_id).toMatch(/^[a-z0-9._-]+[a-f0-9]{64}$/u);
    expect(document.units.map(({ text }) => text)).toEqual(
      rows.map(({ text }) => text),
    );
    expect(sheet).toMatchObject({
      schema_version: 1,
      cue_sheet_revision: 1,
      document_id: document.document_id,
      document_revision: document.document_revision,
      variant_id: document.variants[0].id,
      time_unit: "milliseconds",
      assets: [],
      tracks: [{ id: "voice", channel: "voice", policy: "exclusive" }],
    });
    expect(sheet.cues).toHaveLength(rows.length);
    for (const [index, row] of rows.entries()) {
      const unit = document.units[index]!;
      const spoken = document.variants[0].beats[index]!;
      expect(spoken).toMatchObject({
        text: row.text,
        unit_ref: { unit_id: unit.id, revision: unit.revision },
      });
      expect(sheet.cues[index]).toMatchObject({
        kind: "narration",
        order: index + 1,
        track_id: "voice",
        source: {
          kind: "narrative_beat",
          variant_id: sheet.variant_id,
          beat_id: spoken.id,
          unit_id: unit.id,
          revision: unit.revision,
        },
        timing:
          row.startMs === undefined
            ? { kind: "unknown", reason: expect.any(String) }
            : {
                kind: "absolute",
                status: "estimated",
                start_ms: row.startMs,
                end_ms: row.endMs,
              },
      });
    }
  });

  it("binds both records to authored text and timing, excluding private metadata and mid-hash edits", async () => {
    const { story, composition, build } = fixture();
    const first = await build();
    story.beats[0]!.title = "A changed private title";
    story.beats[0]!.script!.visualDirection = "A changed private direction";
    const inFlight = build();
    story.beats[0]!.script!.narration = "New words.";
    expect(await inFlight).toMatchObject({
      document: first.document,
      sheet: first.sheet,
    });
    const changed = await build();
    expect(changed.sheet.document_id).not.toBe(first.document.document_id);
    expect(changed.sheet.cue_sheet_id).not.toBe(first.sheet.cue_sheet_id);
    composition.tracks[0]!.clips[0]!.timelineDuration = 1;
    const retimed = await build();
    expect(retimed.document.document_id).not.toBe(changed.document.document_id);
    expect(retimed.sheet.cue_sheet_id).not.toBe(changed.sheet.cue_sheet_id);
  });

  it("uses only the visible primary edit, ignoring overlays, audio, source clocks and secondary video", async () => {
    const { composition, build } = fixture();
    const primary = composition.tracks[0]!;
    primary.clips[1]!.transform = { speed: 2 };
    primary.clips[1]!.sourceIn = 10;
    composition.tracks.unshift(
      { id: "audio", type: "audio", clips: [clip("c", 0, 1)] },
      { id: "overlay", type: "overlay", clips: [clip("c", 0, 1)] },
      {
        id: "layer",
        type: "video",
        timing: "overlay",
        clips: [clip("c", 0, 1)],
      },
    );
    composition.tracks.push({
      id: "secondary",
      type: "video",
      clips: [clip("c", 4.5, 0.25)],
    });
    expect((await build()).rows.map(({ startMs }) => startMs)).toEqual([
      0,
      2000,
      undefined,
    ]);
    primary.visible = false;
    expect((await build()).sheet.cues.map(({ timing }) => timing.kind)).toEqual(
      ["unknown", "unknown", "unknown"],
    );
  });

  it.each([
    [clip("a", 0, 1), clip("a", 1.0001, 0.5)],
    [clip("a", 0, 1), clip("a", 0.9999, 0.5)],
    [clip("a", -0.1, 1)],
    [clip("a", 4, 1.0001)],
    [clip("a", 1, Number.NaN)],
    [clip("a", 1, 0.00001)],
    [clip("a", 1, 0)],
    [clip("a", 1, Infinity)],
  ])(
    "keeps ambiguous or invalid picture edits unresolved %#",
    async (...clips) => {
      const { composition, build } = fixture();
      composition.tracks[0]!.clips = clips;
      const result = await build();
      expect(result.rows[0]).not.toHaveProperty("startMs");
      expect(result.rows[0]).not.toHaveProperty("endMs");
      expect(result.sheet.cues[0]!.timing.kind).toBe("unknown");
    },
  );

  it.each(["blank", "missing", "unlinked"])(
    "detects %s picture conflicts without creating a silent cue",
    async (id) => {
      const { composition, build } = fixture();
      const silent = clip(id, 1, 1);
      if (id === "unlinked") delete silent.beatId;
      composition.tracks[0]!.clips = [silent, clip("a", 0, 3), clip("b", 3, 1)];
      const result = await build();
      expect(result.rows[0]).not.toHaveProperty("startMs");
      expect(result.sheet.cues.map(({ timing }) => timing.kind)).toEqual([
        "unknown",
        "absolute",
        "unknown",
      ]);
      silent.timelineStart = 0;
      silent.timelineDuration = 3.1;
      expect((await build()).rows[1]).not.toHaveProperty("endMs");
      silent.timelineStart = 4;
      silent.timelineDuration = 1;
      expect((await build()).rows.map(({ endMs }) => endMs)).toEqual([
        3000,
        4000,
        undefined,
      ]);
    },
  );

  it("marks both sides of every overlap unknown, including nested and sub-millisecond conflicts", async () => {
    const { composition, build } = fixture();
    composition.tracks[0]!.clips = [
      clip("a", 0, 3),
      clip("b", 1, 1),
      clip("c", 2.9999, 1),
    ];
    expect((await build()).sheet.cues.map(({ timing }) => timing.kind)).toEqual(
      ["unknown", "unknown", "unknown"],
    );
    composition.tracks[0]!.clips = [
      clip("a", 0.1, 0.2),
      clip("b", 0.3, 0.7),
      clip("c", 1, 1),
    ];
    expect(
      (await build()).rows.map(({ startMs, endMs }) => [startMs, endMs]),
    ).toEqual([
      [100, 300],
      [300, 1000],
      [1000, 2000],
    ]);
  });

  it("keeps exclusive cues conflict-free across a half-millisecond rounding boundary", async () => {
    const { composition, build } = fixture();
    composition.tracks[0]!.clips = [
      clip("a", 0, 0.0015),
      clip("b", 0.0014999999999999998, 1),
      clip("c", 2, 1),
    ];
    expect((await build()).sheet.cues.map(({ timing }) => timing.kind)).toEqual(
      ["unknown", "unknown", "absolute"],
    );
  });

  it("limits actual cues, Unicode scalar count and encoded document bytes", async () => {
    const { story, build } = fixture();
    story.beats = [beat("a", "🎥".repeat(8192))];
    expect((await build()).rows).toHaveLength(1);
    story.beats = Array.from({ length: 512 }, (_, i) => beat(String(i), "句"));
    story.beats.push(beat("silent"));
    expect((await build()).sheet.cues).toHaveLength(512);
    story.beats.push(beat("extra", "Extra"));
    await expect(build()).rejects.toThrow(/512/u);
    story.beats = Array.from({ length: 512 }, (_, i) =>
      beat(String(i), "句".repeat(350)),
    );
    await expect(build()).rejects.toThrow(/1 MiB/u);
  });

  it.each([
    "/private/file.mov",
    "C:\\private",
    "https://private.invalid",
    "file:private",
    "Contact MAILTO:private@example.org",
    "Attachment DaTa:,private",
    "private\u001b[31m",
    "private/record",
    "private\ud800",
    "private\u0000",
    "🎥".repeat(8193),
  ])(
    "rejects unsafe or excessive narration without echoing it %#",
    async (text) => {
      const { story, build } = fixture();
      story.beats = [beat("a", text)];
      await expect(build()).rejects.toThrow(/unsafe|limit/iu);
      await expect(build()).rejects.not.toThrow(/private|🎥/iu);
    },
  );
  it("rejects empty narration, ambiguous beat identities and a mismatched story", async () => {
    const { story, composition, build } = fixture();
    story.beats = [beat("a"), beat("b", " ")];
    await expect(build()).rejects.toThrow(/narration/iu);
    story.beats = [beat("a", "one"), beat("a", "two")];
    await expect(build()).rejects.toThrow(/unique/iu);
    composition.storyId = "unrelated";
    await expect(build()).rejects.toThrow(/own story/iu);
  });
});
