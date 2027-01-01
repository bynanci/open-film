import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  unlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaptionTrack, MediaAsset } from "@openfilm/core";
import { ProjectCatalog } from "@openfilm/catalog";
import { applyTimelineCommand, type TimelineCommand } from "@openfilm/solver";
import {
  OpenFilmApplication,
  TimelineEditor,
  type TimelineEditInput,
} from "../src/index.js";

const applications = new Set<OpenFilmApplication>();
const directories: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const app of applications) app.close();
  applications.clear();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "openfilm-editor-"));
  directories.push(directory);
  const app = await OpenFilmApplication.create(
    join(directory, "film.openfilm"),
    "Editing session",
  );
  applications.add(app);
  const assets: MediaAsset[] = [
    {
      id: "video",
      uri: "file:///originals/video.mp4",
      mediaType: "video",
      name: "Video",
      duration: 20,
      tags: ["retain"],
      rating: 4,
      state: {},
      metadata: { "test.original": "retained" },
    },
    {
      id: "photo",
      uri: "file:///originals/photo.jpg",
      mediaType: "image",
      name: "Photo",
      tags: [],
      state: {},
      metadata: {},
    },
    {
      id: "spare",
      uri: "file:///originals/spare.jpg",
      mediaType: "image",
      name: "Spare",
      tags: [],
      state: {},
      metadata: {},
    },
    {
      id: "outside",
      uri: "file:///originals/outside.jpg",
      mediaType: "image",
      name: "Outside",
      tags: [],
      state: {},
      metadata: {},
    },
  ];
  for (const asset of assets) app.catalog.upsertAsset(asset);
  app.project.mediaLibraries.push({
    id: "library",
    name: "Originals",
    uri: "file:///originals",
  });
  app.project.stories.push(
    {
      id: "story",
      title: "Selected story",
      targetDuration: 12,
      maxDuration: 20,
      beats: [
        {
          id: "beat",
          title: "Opening",
          candidateAssetIds: ["video", "photo", "spare"],
        },
      ],
    },
    {
      id: "other-story",
      title: "Other story",
      beats: [
        { id: "other-beat", title: "Unchanged", candidateAssetIds: ["spare"] },
      ],
    },
  );
  app.project.timelines.push(
    {
      id: "timeline",
      storyId: "story",
      duration: 12,
      tracks: [
        {
          id: "track",
          type: "video",
          clips: [
            {
              id: "video-clip",
              assetId: "video",
              beatId: "beat",
              sourceIn: 1,
              sourceOut: 9,
              timelineStart: 0,
              timelineDuration: 8,
              title: "Keep title",
              transform: { x: 0.2 },
            },
            {
              id: "photo-clip",
              assetId: "photo",
              beatId: "beat",
              sourceIn: 0,
              sourceOut: 4,
              timelineStart: 8,
              timelineDuration: 4,
            },
          ],
        },
      ],
    },
    {
      id: "other-timeline",
      storyId: "other-story",
      duration: 4,
      tracks: [
        {
          id: "other-track",
          type: "video",
          clips: [
            {
              id: "other-clip",
              assetId: "spare",
              beatId: "other-beat",
              timelineStart: 0,
              timelineDuration: 4,
            },
          ],
        },
      ],
    },
  );
  await app.save();
  const editor = new TimelineEditor(app);
  return { app, editor, path: join(app.directory, "project.json") };
}

describe("durable timeline editor", () => {
  it("keeps existing revisions across repeated and changing metadata fields", async () => {
    const { app, editor } = await fixture();
    const asset = app.catalog.getAsset("video")!;
    function revision(rows: object[]) {
      app.catalog.upsertAsset({ ...asset, metadata: { rows } });
      const current = editor.get("timeline");
      // An independent reference performs the original sort for every object.
      const assets = current.assets.map((source) => {
        const metadata = { ...source.metadata };
        delete metadata["openfilm.reference"];
        const editing: Record<string, unknown> = { ...source, metadata };
        for (const key of ["name", "uri", "thumbnailUri", "proxyUri"])
          delete editing[key];
        return editing;
      });
      const json = JSON.stringify(
        { composition: current.composition, story: current.story, assets },
        (_, value: unknown) =>
          value !== null && typeof value === "object" && !Array.isArray(value)
            ? Object.fromEntries(
                Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
              )
            : value,
      );
      expect(current.revision).toBe(
        createHash("sha256").update(json).digest("hex"),
      );
      return current.revision;
    }
    const repeated = [
      { shot: 1, title: "A", take: 1 },
      { shot: 2, title: "B", take: 2 },
      { shot: 3, take: 3, title: "C" },
      { shot: 4, take: 1, scene: "D" },
      { shot: 5, "\u00e9": 1, "e\u0301": 2 },
      { shot: 6, "e\u0301": 3, "\u00e9": 4 },
      { "10": "ten", "2": "two", "a\u0000b": true },
    ];
    const read = (note: string) =>
      revision([...repeated, { shot: 7, ["__proto__"]: { note } }]);
    const first = read("first");
    expect(read("changed")).not.toBe(first);
    expect(read("first")).toBe(first);
    expect(revision(repeated)).not.toBe(first);
  });

  it("hydrates the exact editing pool in bulk and preserves revision order", async () => {
    const { app, editor } = await fixture();
    const originalStory = app.project.stories[0]!;
    const originalCut = app.project.timelines[0]!;
    const story = structuredClone(originalStory);
    const cut = structuredClone(originalCut);
    const candidateIds = ["spare", "\u{1f3ac}", "\ue000"];
    const extraIds = [
      "selected",
      "constraint",
      "secondary",
      "audio",
      "locked",
      ...candidateIds.slice(1),
    ];
    for (const id of extraIds) {
      app.catalog.upsertAsset({
        id,
        name: id,
        uri: `file:///originals/${encodeURIComponent(id)}.bin`,
        mediaType: id === "audio" ? "audio" : "image",
        state: { locked: id === "locked" },
        tags: [],
        metadata: { "test.original": id },
      });
    }
    story.beats[0]!.candidateAssetIds = candidateIds;
    story.beats[0]!.selectedAssetIds = ["selected", "spare"];
    story.beats[0]!.constraints = [
      { type: "must-exclude", assetIds: ["constraint"] },
      { type: "chronological" },
    ];
    cut.tracks[0]!.clips[1]!.layout = {
      version: 1,
      preset: "diptych",
      secondary: { assetId: "secondary" },
    };
    app.project.stories[0] = story;
    app.project.timelines[0] = cut;
    try {
      const ids = ["video", "photo", "spare", ...extraIds].sort();
      const expected = ids.map((id) => app.catalog.getAsset(id)!);
      const summaries = vi.spyOn(app.catalog, "iterateAssetSummaries");
      const single = vi.spyOn(app.catalog, "getAsset");
      const explicit = editor.get("timeline");
      expect(explicit.assets).toEqual(expected);
      expect(editor.revisionForDocument({ composition: cut, story })).toBe(
        explicit.revision,
      );
      delete story.beats[0]!.candidateAssetIds;
      const implicit = editor.get("timeline");
      expect(implicit.assets.map(({ id }) => id)).toEqual(
        [...ids, "outside"].sort(),
      );
      expect(implicit.revision).not.toBe(explicit.revision);
      story.beats[0]!.candidateAssetIds = candidateIds;
      expect(editor.get("timeline")).toEqual(explicit);
      expect(summaries).not.toHaveBeenCalled();
      expect(single).not.toHaveBeenCalled();
    } finally {
      app.project.stories[0] = originalStory;
      app.project.timelines[0] = originalCut;
    }
  });

  it.each(["explicit", "implicit"])(
    "owns fresh assets from each %s editing pool without copying them twice",
    async (pool) => {
      const { app, editor } = await fixture();
      if (pool === "implicit")
        delete app.project.stories[0]!.beats[0]!.candidateAssetIds;
      const hydrate = vi.spyOn(app.catalog, "getEditorAssets");
      const first = editor.get("timeline");
      const spare = first.assets.find((asset) => asset.id === "spare")!;
      const read = hydrate.mock.results[0]!;
      expect(read.type === "return" && read.value.get("spare")).toBe(spare);
      const expected = structuredClone(first);
      const other = editor.get("other-timeline");

      spare.tags.push("local");
      spare.state.locked = true;
      spare.metadata["test.local"] = true;
      first.story.beats[0]!.title = "Local title";
      first.composition.tracks[0]!.clips[0]!.transform!.x = 0.5;
      expect(other.assets).toEqual([app.catalog.getAsset("spare")]);
      expect(editor.get("timeline")).toEqual(expected);

      // A rename must be visible even though the edit revision stays the same.
      const renamed = { ...app.catalog.getAsset("spare")!, name: "New name" };
      app.catalog.upsertAsset(renamed);
      const current = editor.get("timeline");
      expect(current.revision).toBe(expected.revision);
      expect(current.assets).toEqual(
        expected.assets.map((asset) =>
          asset.id === "spare" ? renamed : asset,
        ),
      );
      expect(hydrate).toHaveBeenCalledTimes(4);
    },
  );

  it("isolates reads made during a save from the committed edit and its history", async () => {
    const { app, editor } = await fixture();
    const before = editor.get("timeline");
    const save = app.save.bind(app);
    vi.spyOn(app, "save").mockImplementationOnce((assertCurrent) => {
      const concurrent = editor.get("timeline");
      concurrent.assets[0]!.tags.push("local");
      concurrent.story.beats.length = 0;
      concurrent.composition.tracks.length = 0;
      return save(assertCurrent);
    });
    const saved = await editor.edit("timeline", {
      baseRevision: before.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 5 }],
    });
    expect(app.save).toHaveBeenCalledTimes(1);
    expect(saved.assets).toEqual(before.assets);
    expect(saved.story).toEqual(before.story);
    expect(saved.composition.tracks[0]!.clips[1]!.timelineDuration).toBe(5);
    expect(await editor.undo("timeline", saved.revision)).toEqual({
      ...before,
      canRedo: true,
    });
  });

  it("reports the first sorted missing asset with explicit and implicit pools", async () => {
    const { editor } = await fixture();
    const document = editor.get("timeline");
    document.story.beats[0]!.selectedAssetIds = ["missing-z", "missing-a"];
    for (const implicit of [false, true]) {
      if (implicit) delete document.story.beats[0]!.candidateAssetIds;
      expect(() => editor.revisionForDocument(document)).toThrow(
        expect.objectContaining({
          status: 404,
          message: "Timeline or story asset not found: missing-a",
        }),
      );
    }
  });

  it("adds a catalog photo outside the beat as a separate retry-safe background edit", async () => {
    const { app, editor } = await fixture();
    const keyed = await editor.edit("timeline", {
      baseRevision: editor.get("timeline").revision,
      commands: [
        {
          type: "clip.chromaKey.set",
          clipId: "video-clip",
          chromaKey: {
            version: 1,
            color: "#00ff00",
            similarity: 0.25,
            blend: 0.08,
          },
        },
      ],
    });
    expect(keyed.assets.some((a) => a.id === "outside")).toBe(false);
    const request = {
      baseRevision: keyed.revision,
      requestId: "add-photo-behind-speaker",
      commands: [
        {
          type: "chromaKey.background.add" as const,
          clipId: "backdrop",
          foregroundClipId: "video-clip",
          assetId: "outside",
        },
      ],
    };
    const saved = await editor.edit("timeline", request);
    expect((await editor.edit("timeline", request)).composition).toEqual(
      saved.composition,
    );
    expect(saved.composition.tracks[0]).toMatchObject({
      type: "overlay",
      timing: "overlay",
      clips: [
        {
          id: "backdrop",
          assetId: "outside",
          timelineStart: 0,
          timelineDuration: 8,
        },
      ],
    });
    expect(saved.composition.tracks.slice(1)).toEqual(keyed.composition.tracks);
    expect(saved.story).toEqual(keyed.story);
    const undone = await editor.undo("timeline", saved.revision);
    expect(undone.composition).toEqual(keyed.composition);
    const redone = await editor.redo("timeline", undone.revision);
    expect(redone.composition).toEqual(saved.composition);
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    expect(new TimelineEditor(reopened).get("timeline").composition).toEqual(
      saved.composition,
    );
  });

  it("persists keyed video, undoes and redoes it, and clears only the key after reopening", async () => {
    const { app, editor, path } = await fixture();
    const before = editor.get("timeline");
    const chromaKey = {
      version: 1,
      color: "#11aA33",
      similarity: 0.12,
      blend: 0.04,
    } as const;
    const command = {
      type: "clip.chromaKey.set",
      clipId: "video-clip",
      chromaKey,
    } as const;
    const saved = await editor.edit("timeline", {
      baseRevision: before.revision,
      commands: [command],
    });
    expect(app.project.schemaVersion).toBe("1.5.0");
    expect(saved.composition.tracks[0]!.clips[0]).toMatchObject({
      ...before.composition.tracks[0]!.clips[0],
      chromaKey,
      userOverrides: { isUserPinned: true },
    });
    expect(saved.assets).toEqual(before.assets);
    const bytes = await readFile(path);
    await expect(
      editor.edit("timeline", {
        baseRevision: saved.revision,
        commands: [{ type: "replace", clipId: "video-clip", assetId: "photo" }],
      }),
    ).rejects.toThrow(/chroma key/i);
    expect(await readFile(path)).toEqual(bytes);

    const undone = await editor.undo("timeline", saved.revision);
    expect(undone.composition).toEqual(before.composition);
    expect(app.project.schemaVersion).toBe("1.5.0");
    const redone = await editor.redo("timeline", undone.revision);
    expect(redone.composition).toEqual(saved.composition);
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    const newEditor = new TimelineEditor(reopened);
    const restored = newEditor.get("timeline");
    expect(restored.composition).toEqual(saved.composition);
    const cleared = await newEditor.edit("timeline", {
      baseRevision: restored.revision,
      commands: [{ ...command, chromaKey: null }],
    });
    expect(cleared.composition.tracks[0]!.clips[0]).not.toHaveProperty(
      "chromaKey",
    );
    expect(cleared.composition.tracks[0]!.clips[0]).toMatchObject(
      before.composition.tracks[0]!.clips[0]!,
    );
    const disk = JSON.parse(await readFile(path, "utf8"));
    expect(disk.schemaVersion).toBe("1.5.0");
    expect(disk.timelines[0]).toEqual(cleared.composition);
  });

  it("checks keyed clips against catalog media on save and reopen", async () => {
    const { app, path } = await fixture();
    const bytes = await readFile(path);
    app.project.schemaVersion = "1.5.0";
    const track = app.project.timelines[0]!.tracks[0]!;
    const key = {
      version: 1,
      color: "#00ff00",
      similarity: 0.13,
      blend: 0.05,
    } as const;
    track.clips[1]!.chromaKey = key;
    await expect(app.save()).rejects.toThrow(/flat video source/);
    expect(await readFile(path)).toEqual(bytes);
    delete track.clips[1]!.chromaKey;
    track.clips[0]!.chromaKey = key;
    await app.save();
    app.close();
    applications.delete(app);
    const keyedBytes = await readFile(path);
    const catalog = new ProjectCatalog(app.directory);
    try {
      catalog.upsertAsset({
        ...catalog.getAsset("video")!,
        mediaType: "image",
      });
    } finally {
      catalog.close();
    }
    await expect(OpenFilmApplication.open(app.directory)).rejects.toThrow(
      /flat video source/,
    );
    expect(await readFile(path)).toEqual(keyedBytes);
  });

  it("accepts and durably persists validated visual keyframe edits", async () => {
    const { app, editor, path } = await fixture();
    const before = editor.get("timeline");
    const animation = {
      version: 1 as const,
      visualTracks: [
        {
          property: "x" as const,
          keys: [
            { frame: 0, value: 24, interpolation: "linear" as const },
            { frame: 90, value: 72, interpolation: "hold" as const },
          ],
        },
      ],
    };
    const saved = await editor.edit("timeline", {
      baseRevision: before.revision,
      commands: [
        { type: "clip.animation.set", clipId: "photo-clip", animation },
      ],
    });

    expect(
      saved.composition.tracks[0]!.clips.find(
        (clip) => clip.id === "photo-clip",
      )?.animation,
    ).toEqual(animation);
    expect(JSON.parse(await readFile(path, "utf8")).schemaVersion).toBe(
      "1.4.0",
    );
    expect(
      JSON.parse(await readFile(path, "utf8")).timelines[0].tracks[0].clips[1]
        .animation,
    ).toEqual(animation);

    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    expect(
      new TimelineEditor(reopened)
        .get("timeline")
        .composition.tracks[0]!.clips.find((clip) => clip.id === "photo-clip")
        ?.animation,
    ).toEqual(animation);
  });

  it.each<[string, TimelineCommand]>([
    ["trim", { type: "trim", clipId: "video-clip", sourceIn: 1, sourceOut: 5 }],
    ["speed", { type: "speed", clipId: "video-clip", speed: 2 }],
    ["delete", { type: "delete", clipId: "photo-clip" }],
    ["duration", { type: "duration", clipId: "photo-clip", duration: 2 }],
    [
      "regenerate",
      { type: "regenerate-beat", beatId: "beat", mode: "shorten" },
    ],
  ])(
    "rejects %s before enqueueing if it would exclude saved captions, then saves after an explicit cue edit",
    async (_name, command) => {
      const { app, editor, path } = await fixture();
      const track: CaptionTrack = {
        version: 1,
        id: "tail-captions",
        name: "Manual captions",
        style: { version: 1, role: "subtitle" },
        cues: [
          {
            version: 1,
            id: "tail-cue",
            startMs: 10_000,
            endMs: 12_000,
            text: "保留手動字幕",
            source: { kind: "manual" },
            manualRevision: 0,
          },
        ],
      };
      const saved = await editor.edit("timeline", {
        baseRevision: editor.get("timeline").revision,
        commands: [{ type: "caption.track.add", track }],
      });
      const bytes = await readFile(path, "utf8");
      expect(() => applyTimelineCommand(saved, saved.assets, command)).toThrow(
        /saved captions/iu,
      );
      await expect(
        editor.edit("timeline", {
          baseRevision: saved.revision,
          commands: [command],
        }),
      ).rejects.toMatchObject({ code: "timeline.captionRangeConflict" });
      expect(await readFile(path, "utf8")).toBe(bytes);
      expect(editor.get("timeline").revision).toBe(saved.revision);
      const adjusted = await editor.edit("timeline", {
        baseRevision: saved.revision,
        commands: [
          {
            type: "caption.cue.update",
            trackId: track.id,
            cueId: "tail-cue",
            patch: { startMs: 1_000, endMs: 2_000 },
          },
          command,
        ],
      });
      expect(adjusted.composition.duration).toBeLessThan(12);
      expect(adjusted.composition.captionTracks?.[0]?.cues[0]).toMatchObject({
        id: "tail-cue",
        startMs: 1_000,
        endMs: 2_000,
        text: "保留手動字幕",
        manualRevision: 1,
      });
      const undone = await editor.undo("timeline", adjusted.revision);
      expect(undone.composition).toEqual(saved.composition);
      const redone = await editor.redo("timeline", undone.revision);
      expect(redone.composition).toEqual(adjusted.composition);
      app.close();
      applications.delete(app);
      const reopened = await OpenFilmApplication.open(app.directory);
      applications.add(reopened);
      expect(new TimelineEditor(reopened).get("timeline").composition).toEqual(
        adjusted.composition,
      );
    },
  );

  it("autosaves, undoes, redoes and reopens a versioned native caption track", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const track: CaptionTrack = {
      version: 1,
      id: "captions-zh-tw",
      name: "繁體中文",
      language: "zh-TW",
      style: {
        version: 1,
        role: "subtitle",
        fontFamily: "Noto Sans CJK TC",
        safeArea: { left: 0.08, right: 0.08, top: 0.08, bottom: 0.12 },
      },
      cues: [],
    };
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      requestId: "caption-track-and-cue",
      commands: [
        { type: "caption.track.add", track },
        {
          type: "caption.cue.add",
          trackId: track.id,
          cue: {
            version: 1,
            id: "cue-1",
            startMs: 1_000,
            endMs: 2_500,
            text: "原始字幕",
            source: { kind: "manual" },
            manualRevision: 0,
          },
        },
        {
          type: "caption.cue.update",
          trackId: track.id,
          cueId: "cue-1",
          patch: { text: "手動修訂\n繁體字幕", startMs: 1_250 },
        },
        {
          type: "caption.track.style",
          trackId: track.id,
          style: { ...track.style, fontSize: 52 },
        },
      ],
    });
    expect(saved.composition.captionTracks?.[0]?.cues[0]).toMatchObject({
      id: "cue-1",
      startMs: 1_250,
      endMs: 2_500,
      text: "手動修訂\n繁體字幕",
      manualRevision: 1,
      source: { kind: "manual" },
    });
    expect(saved.composition.captionTracks?.[0]?.style.fontSize).toBe(52);
    expect(JSON.parse(await readFile(path, "utf8")).schemaVersion).toBe(
      "1.0.0",
    );
    const undone = await editor.undo("timeline", saved.revision);
    expect(undone.composition.captionTracks).toBeUndefined();
    const redone = await editor.redo("timeline", undone.revision);
    expect(redone.composition.captionTracks).toEqual(
      saved.composition.captionTracks,
    );
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    expect(
      new TimelineEditor(reopened).get("timeline").composition.captionTracks,
    ).toEqual(saved.composition.captionTracks);
  });

  it("saves all manual fields in the selected story and timeline and reopens a real SQLite project", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const otherStory = structuredClone(app.project.stories[1]);
    const otherTimeline = structuredClone(app.project.timelines[1]);
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [
        { type: "trim", clipId: "video-clip", sourceIn: 2, sourceOut: 10 },
        { type: "speed", clipId: "video-clip", speed: 2 },
        { type: "volume", clipId: "video-clip", volume: 0.35 },
        {
          type: "transform",
          clipId: "video-clip",
          scale: 1.2,
          rotation: 12,
          x: 0.1,
          y: -0.2,
        },
        {
          type: "transition",
          clipId: "video-clip",
          transition: "crossfade",
          duration: 0.5,
        },
        { type: "duration", clipId: "photo-clip", duration: 6 },
        { type: "reorder", clipId: "photo-clip", toIndex: 0 },
        { type: "lock", clipId: "video-clip", locked: true },
        {
          type: "beat",
          beatId: "beat",
          patch: {
            title: "New opening",
            intent: "Two lines\nof intent",
            minDuration: 3,
            targetDuration: 10,
            maxDuration: 15,
          },
        },
      ],
    });
    expect(saved.revision).not.toBe(initial.revision);
    expect(saved.canUndo).toBe(true);
    expect(saved.canRedo).toBe(false);
    expect(saved.composition.tracks[0]!.clips.map((clip) => clip.id)).toEqual([
      "photo-clip",
      "video-clip",
    ]);
    expect(saved.composition.tracks[0]!.clips[1]).toMatchObject({
      sourceIn: 2,
      sourceOut: 10,
      timelineStart: 6,
      timelineDuration: 4,
      title: "Keep title",
      locked: true,
      transform: {
        speed: 2,
        volume: 0.35,
        scale: 1.2,
        rotation: 12,
        x: 0.1,
        y: -0.2,
      },
      transition: { type: "crossfade", duration: 0.5 },
    });
    expect(app.project.stories[1]).toEqual(otherStory);
    expect(app.project.timelines[1]).toEqual(otherTimeline);
    const disk = JSON.parse(await readFile(path, "utf8"));
    expect(disk.timelines[0]).toEqual(saved.composition);
    expect(disk.stories[0]).toEqual(saved.story);
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    const reopenedState = new TimelineEditor(reopened).get("timeline");
    expect(reopenedState).toEqual({ ...saved, canUndo: false });
    expect(reopened.catalog.getAsset("video")).toEqual(
      initial.assets.find((asset) => asset.id === "video"),
    );
    expect(reopened.project.mediaLibraries).toEqual(app.project.mediaLibraries);
  });

  it("persists clearing optional beat intent while requiring a nonempty title", async () => {
    const { app, editor, path } = await fixture();
    const withIntent = await editor.edit("timeline", {
      baseRevision: editor.get("timeline").revision,
      commands: [
        { type: "beat", beatId: "beat", patch: { intent: "A quiet opening" } },
      ],
    });
    const cleared = await editor.edit("timeline", {
      baseRevision: withIntent.revision,
      commands: [{ type: "beat", beatId: "beat", patch: { intent: "" } }],
    });
    expect(cleared.story.beats[0]!.intent).toBeUndefined();
    expect(
      JSON.parse(await readFile(path, "utf8")).stories[0].beats[0].intent,
    ).toBeUndefined();
    const bytes = await readFile(path);
    await expect(
      editor.edit("timeline", {
        baseRevision: cleared.revision,
        commands: [{ type: "beat", beatId: "beat", patch: { title: "  " } }],
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(editor.get("timeline")).toEqual(cleared);
    expect(await readFile(path)).toEqual(bytes);
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    expect(
      new TimelineEditor(reopened).get("timeline").story.beats[0]!.intent,
    ).toBeUndefined();
  });

  it("rejects malformed runtime JSON and invalid command batches without changing disk or state", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const bytes = await readFile(path);
    const project = app.project;
    const invalidInputs: unknown[] = [
      null,
      [],
      {},
      { baseRevision: initial.revision, commands: [] },
      { baseRevision: initial.revision, commands: "trim" },
      {
        baseRevision: initial.revision,
        commands: [{ type: "delete", clipId: "photo-clip", unexpected: true }],
      },
      {
        baseRevision: initial.revision,
        requestId: {},
        commands: [{ type: "delete", clipId: "photo-clip" }],
      },
      ...[
        null,
        { type: "missing", clipId: "video-clip" },
        { type: "volume", clipId: "video-clip", volume: "0.5" },
        { type: "volume", clipId: "video-clip", volume: 1.1 },
        { type: "speed", clipId: "video-clip", speed: Infinity },
        { type: "speed", clipId: "video-clip", speed: 0 },
        { type: "duration", clipId: "photo-clip", duration: NaN },
        { type: "lock", clipId: "video-clip", locked: "true" },
        { type: "trim", clipId: "video-clip", sourceIn: 2, sourceOut: 99 },
        { type: "transform", clipId: "video-clip", scale: -1 },
        { type: "transform", clipId: "video-clip" },
        { type: "clip.chromaKey.set", clipId: "video-clip" },
        {
          type: "clip.chromaKey.set",
          clipId: "video-clip",
          chromaKey: null,
          unexpected: true,
        },
        {
          type: "clip.chromaKey.set",
          clipId: "photo-clip",
          chromaKey: {
            version: 1,
            color: "#00ff00",
            similarity: 0.1,
            blend: 0.05,
          },
        },
        {
          type: "clip.chromaKey.set",
          clipId: "video-clip",
          chromaKey: {
            version: 1,
            color: "#00ff00",
            similarity: 0.1,
            blend: 0.05,
            unexpected: true,
          },
        },
        {
          type: "clip.animation.set",
          clipId: "photo-clip",
          animation: {
            version: 1,
            visualTracks: [
              {
                property: "x",
                keys: [{ frame: 0, value: 24, unexpected: true }],
              },
            ],
          },
        },
        { type: "reorder", clipId: "video-clip", toIndex: 0.5 },
        { type: "transition", clipId: "video-clip", transition: "dissolve" },
        {
          type: "beat",
          beatId: "beat",
          patch: { candidateAssetIds: ["outside"] },
        },
        {
          type: "beat",
          beatId: "beat",
          patch: { minDuration: 10, maxDuration: 4 },
        },
        { type: "regenerate-beat", beatId: "beat", mode: "random" },
        { type: "duration", clipId: "other-clip", duration: 2 },
        { type: "beat", beatId: "other-beat", patch: { title: "No" } },
      ].map((item) => ({ baseRevision: initial.revision, commands: [item] })),
      {
        baseRevision: initial.revision,
        commands: [
          { type: "duration", clipId: "photo-clip", duration: 3 },
          { type: "trim", clipId: "video-clip", sourceIn: 2, sourceOut: 99 },
        ],
      },
    ];
    for (const input of invalidInputs) {
      await expect(
        editor.edit("timeline", input as TimelineEditInput),
      ).rejects.toMatchObject({ status: 400 });
      expect(editor.get("timeline")).toEqual(initial);
      expect(app.project).toBe(project);
      expect(await readFile(path)).toEqual(bytes);
    }
  });

  it("rejects stale concurrent writes and exact missing IDs without changing the acknowledged result", async () => {
    const { editor, path } = await fixture();
    const initial = editor.get("timeline");
    const first = editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 5 }],
    });
    const second = editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.5 }],
    });
    const saved = await first;
    await expect(second).rejects.toMatchObject({ status: 409 });
    const bytes = await readFile(path);
    await expect(
      editor.undo("timeline", initial.revision),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      editor.redo("timeline", initial.revision),
    ).rejects.toMatchObject({ status: 409 });
    expect(() => editor.get("unknown")).toThrow("Timeline not found");
    await expect(
      editor.edit("unknown", {
        baseRevision: saved.revision,
        commands: [{ type: "delete", clipId: "photo-clip" }],
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(editor.get("timeline")).toEqual(saved);
    expect(await readFile(path)).toEqual(bytes);
  });

  it("undoes and redoes persisted snapshots and discards redo after a new edit", async () => {
    const { editor, path } = await fixture();
    const initial = editor.get("timeline");
    const first = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 7 }],
    });
    const undone = await editor.undo("timeline", first.revision);
    expect(undone).toEqual({ ...initial, canRedo: true });
    expect(JSON.parse(await readFile(path, "utf8")).timelines[0]).toEqual(
      initial.composition,
    );
    const redone = await editor.redo("timeline", undone.revision);
    expect(redone).toEqual(first);
    const secondUndo = await editor.undo("timeline", redone.revision);
    const replacement = await editor.edit("timeline", {
      baseRevision: secondUndo.revision,
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.1 }],
    });
    expect(replacement.canRedo).toBe(false);
    await expect(
      editor.redo("timeline", replacement.revision),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("deduplicates retries, rejects request ID reuse and keeps later acknowledged edits", async () => {
    const { editor, path } = await fixture();
    const initial = editor.get("timeline");
    const input: TimelineEditInput = {
      baseRevision: initial.revision,
      requestId: "retry-1",
      commands: [{ type: "duration", clipId: "photo-clip", duration: 5 }],
    };
    const first = await editor.edit("timeline", input);
    const firstBytes = await readFile(path);
    const replayed = await editor.edit("timeline", input);
    expect(replayed).toMatchObject(first);
    expect(replayed.acknowledgedRevision).toBe(first.revision);
    expect(await readFile(path)).toEqual(firstBytes);
    const second = await editor.edit("timeline", {
      baseRevision: first.revision,
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.7 }],
    });
    const replayedAfterLaterEdit = await editor.edit("timeline", {
      commands: [{ duration: 5, clipId: "photo-clip", type: "duration" }],
      requestId: "retry-1",
      baseRevision: initial.revision,
    });
    expect(replayedAfterLaterEdit).toMatchObject(second);
    expect(replayedAfterLaterEdit.acknowledgedRevision).toBe(first.revision);
    await expect(
      editor.edit("timeline", {
        ...input,
        commands: [{ type: "duration", clipId: "photo-clip", duration: 6 }],
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await editor.undo("timeline", second.revision)).composition,
    ).toEqual(first.composition);
  });

  it("keeps one professional batch as one session Undo entry across lost-response retries", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const baseline = await editor.edit("timeline", {
      baseRevision: initial.revision,
      requestId: "older-coalesced-edit",
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.7 }],
    });
    const input: TimelineEditInput = {
      baseRevision: baseline.revision,
      requestId: "professional-gesture",
      commands: [
        { type: "duration", clipId: "photo-clip", duration: 6 },
        { type: "transform", clipId: "photo-clip", x: 0.4 },
      ],
    };
    // The caller loses this response; the exact retry must acknowledge it.
    const accepted = await editor.edit("timeline", input);
    const bytes = await readFile(path);
    const receipt = await editor.edit("timeline", input);
    expect(receipt.acknowledgedRevision).toBe(accepted.revision);
    expect(await readFile(path)).toEqual(bytes);
    const later = await editor.edit("timeline", {
      baseRevision: accepted.revision,
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.2 }],
    });
    const laterReceipt = await editor.edit("timeline", input);
    expect(laterReceipt.revision).toBe(later.revision);
    expect(laterReceipt.acknowledgedRevision).toBe(accepted.revision);
    const undoLater = await editor.undo("timeline", later.revision);
    expect(undoLater.composition).toEqual(accepted.composition);
    const undoGesture = await editor.undo("timeline", undoLater.revision);
    expect(undoGesture.composition).toEqual(baseline.composition);
    const undoOlder = await editor.undo("timeline", undoGesture.revision);
    expect(undoOlder.composition).toEqual(initial.composition);
    expect(undoOlder.canUndo).toBe(false);
    const redoOlder = await editor.redo("timeline", undoOlder.revision);
    const redoGesture = await editor.redo("timeline", redoOlder.revision);
    expect(redoGesture.composition).toEqual(accepted.composition);

    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    const reconstructed = new TimelineEditor(reopened);
    const saved = reconstructed.get("timeline");
    expect(saved.composition).toEqual(accepted.composition);
    expect(saved.canUndo).toBe(false);
    expect(saved.canRedo).toBe(false);
    const reopenedBytes = await readFile(path);
    await expect(reconstructed.edit("timeline", input)).rejects.toMatchObject({
      status: 409,
    });
    expect(reconstructed.get("timeline")).toEqual(saved);
    expect(await readFile(path)).toEqual(reopenedBytes);
  });

  it("keeps reconstructed matching-revision history empty until an explicit new-session reapply", async () => {
    const { app, editor, path } = await fixture();
    const base = editor.get("timeline");
    const request: TimelineEditInput = {
      baseRevision: base.revision,
      requestId: "lost-then-undone-before-reconstruction",
      commands: [
        { type: "duration", clipId: "photo-clip", duration: 6 },
        { type: "transform", clipId: "photo-clip", x: 0.4 },
      ],
    };
    const accepted = await editor.edit("timeline", request);
    expect((await editor.undo("timeline", accepted.revision)).revision).toBe(
      base.revision,
    );
    app.close();
    applications.delete(app);
    const reopened = await OpenFilmApplication.open(app.directory);
    applications.add(reopened);
    const reconstructed = new TimelineEditor(reopened);
    const bytes = await readFile(path);
    const saved = reconstructed.get("timeline");
    expect(saved.revision).toBe(request.baseRevision);
    expect(saved.composition).toEqual(base.composition);
    expect(saved.canUndo).toBe(false);
    expect(saved.canRedo).toBe(false);
    expect(await readFile(path)).toEqual(bytes);
    // Only an explicit new-session Reapply is permitted to submit this again.
    const reapplied = await reconstructed.edit("timeline", request);
    expect(reapplied.composition).toEqual(accepted.composition);
    expect(reapplied.canUndo).toBe(true);
    const undone = await reconstructed.undo("timeline", reapplied.revision);
    expect(undone.composition).toEqual(base.composition);
    expect(undone.canUndo).toBe(false);
  });

  it("protects locked clips, allows explicit unlocking, and persists manual over-limit cuts", async () => {
    const { editor, path } = await fixture();
    let state = await editor.edit("timeline", {
      baseRevision: editor.get("timeline").revision,
      commands: [{ type: "lock", clipId: "video-clip", locked: true }],
    });
    const bytes = await readFile(path);
    const blocked: TimelineCommand[] = [
      { type: "delete", clipId: "video-clip" },
      { type: "replace", clipId: "video-clip", assetId: "spare" },
      { type: "trim", clipId: "video-clip", sourceIn: 2, sourceOut: 8 },
      { type: "volume", clipId: "video-clip", volume: 0.4 },
    ];
    for (const command of blocked)
      await expect(
        editor.edit("timeline", {
          baseRevision: state.revision,
          commands: [command],
        }),
      ).rejects.toThrow(/lock/i);
    expect(await readFile(path)).toEqual(bytes);
    state = await editor.edit("timeline", {
      baseRevision: state.revision,
      commands: [
        { type: "lock", clipId: "video-clip", locked: false },
        { type: "volume", clipId: "video-clip", volume: 0.4 },
        { type: "duration", clipId: "photo-clip", duration: 30 },
      ],
    });
    expect(state.composition.duration).toBeGreaterThan(
      state.story.maxDuration!,
    );
    expect(JSON.parse(await readFile(path, "utf8")).timelines[0]).toEqual(
      state.composition,
    );
  });

  it("rolls back memory, history and retry records when the atomic writer rejects storage", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 6 }],
    });
    const previousProject = app.project;
    const bytes = await readFile(path);
    const input: TimelineEditInput = {
      baseRevision: saved.revision,
      requestId: "retry-after-disk-error",
      commands: [{ type: "volume", clipId: "video-clip", volume: 0.2 }],
    };
    const backup = `${path}.backup`;
    await rename(path, backup);
    await symlink(backup, path);
    try {
      await expect(editor.edit("timeline", input)).rejects.toThrow(
        "Project file must be regular",
      );
      expect(app.project).toBe(previousProject);
      expect(editor.get("timeline")).toEqual(saved);
      expect(await readFile(path)).toEqual(bytes);
      await expect(editor.undo("timeline", saved.revision)).rejects.toThrow(
        "Project file must be regular",
      );
      expect(editor.get("timeline")).toEqual(saved);
      expect(app.project).toBe(previousProject);
    } finally {
      await unlink(path);
      await rename(backup, path);
    }
    const retried = await editor.edit("timeline", input);
    expect(retried.composition.tracks[0]!.clips[0]!.transform?.volume).toBe(
      0.2,
    );
    expect(
      (await editor.undo("timeline", retried.revision)).composition,
    ).toEqual(saved.composition);
  });

  it("rolls back redo history on a failed save and allows the same redo after recovery", async () => {
    const { app, editor, path } = await fixture();
    const initial = editor.get("timeline");
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 6 }],
    });
    const undone = await editor.undo("timeline", saved.revision);
    const bytes = await readFile(path);
    const failing = vi
      .spyOn(app, "save")
      .mockRejectedValueOnce(new Error("Disk unavailable"));
    await expect(editor.redo("timeline", undone.revision)).rejects.toThrow(
      "Disk unavailable",
    );
    expect(editor.get("timeline")).toEqual(undone);
    expect(await readFile(path)).toEqual(bytes);
    failing.mockRestore();
    expect(await editor.redo("timeline", undone.revision)).toEqual(saved);
  });

  it("detects source catalog changes and prevents old history from replacing external changes", async () => {
    const { app, editor } = await fixture();
    const initial = editor.get("timeline");
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "duration", clipId: "photo-clip", duration: 6 }],
    });
    app.catalog.updateAsset("video", { state: { locked: true } });
    const changed = editor.get("timeline");
    expect(changed.revision).not.toBe(saved.revision);
    expect(changed.canUndo).toBe(false);
    await expect(editor.undo("timeline", saved.revision)).rejects.toMatchObject(
      { status: 409 },
    );
    await expect(
      editor.undo("timeline", changed.revision),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("returns isolated state copies and supports replacements outside the original story pool", async () => {
    const { editor } = await fixture();
    const initial = editor.get("timeline");
    const changed = editor.get("timeline");
    changed.story.title = "Mutated";
    changed.composition.tracks[0]!.clips[0]!.sourceIn = 99;
    changed.assets[0]!.state.locked = true;
    expect(editor.get("timeline")).toEqual(initial);
    const saved = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [{ type: "replace", clipId: "photo-clip", assetId: "outside" }],
    });
    expect(saved.composition.tracks[0]!.clips[1]!.assetId).toBe("outside");
    expect(saved.assets.some((asset) => asset.id === "outside")).toBe(true);
  });

  it("isolates a multilingual story and exact clip values on both sides of an edit", async () => {
    const { app, editor } = await fixture();
    app.project.timelines[0]!.tracks[0]!.clips[0]!.transform = { x: -0 };
    const initial = editor.get("timeline");
    const first = await editor.edit("timeline", {
      baseRevision: initial.revision,
      commands: [
        {
          type: "beat",
          beatId: "beat",
          patch: { intent: "雨後の橋\n轉身 🎬" },
        },
        { type: "volume", clipId: "video-clip", volume: 1 / 3 },
      ],
    });
    const expected = structuredClone(first);
    first.story.beats[0]!.intent = "uncommitted";
    first.composition.tracks[0]!.clips[0]!.transform!.volume = 1;
    const undone = await editor.undo("timeline", first.revision);
    expect(undone).toStrictEqual({ ...initial, canRedo: true });
    expect(undone.composition.tracks[0]!.clips[0]!.transform?.x).toBe(-0);
    expect(Object.hasOwn(undone.story.beats[0]!, "intent")).toBe(false);
    undone.story.beats[0]!.intent = "scratch";
    const redone = await editor.redo("timeline", undone.revision);
    expect(redone).toStrictEqual(expected);
    expect(await editor.undo("timeline", redone.revision)).toStrictEqual({
      ...initial,
      canRedo: true,
    });
  });

  it("bounds undo history to the latest 100 edits", async () => {
    const { editor } = await fixture();
    let state = editor.get("timeline");
    for (let i = 1; i <= 102; i++)
      state = await editor.edit("timeline", {
        baseRevision: state.revision,
        commands: [{ type: "volume", clipId: "video-clip", volume: i / 103 }],
      });
    for (let i = 0; i < 100; i++)
      state = await editor.undo("timeline", state.revision);
    expect(state.canUndo).toBe(false);
    expect(state.canRedo).toBe(true);
    expect(state.composition.tracks[0]!.clips[0]!.transform?.volume).toBe(
      2 / 103,
    );
    await expect(editor.undo("timeline", state.revision)).rejects.toMatchObject(
      { status: 409 },
    );
  });
});
