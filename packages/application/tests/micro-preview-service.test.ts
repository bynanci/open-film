// Modified by OpenFilm contributors on 2026-10-31. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApplicationError, type Clip, type GraphicScene } from "@openfilm/core";
import { OpenFilmApplication, TimelineEditor } from "../src/index.js";

function logo(assetId: string): GraphicScene {
  return {
    version: 1,
    id: "scene",
    name: "Scene",
    start: 0,
    duration: 8,
    zIndex: 1,
    nodes: [
      {
        id: "logo",
        type: "image",
        assetId,
        x: 0,
        y: 0,
        width: 32,
        height: 32,
        opacity: 1,
        zIndex: 1,
        start: 0,
        end: 8,
      },
    ],
  };
}

const cleanups: Array<() => unknown | Promise<unknown>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const action of cleanups.splice(0).reverse()) await action();
});

describe("MicroPreviewService", () => {
  let app: OpenFilmApplication;
  const compositionId = "comp-1";

  beforeEach(async () => {
    const root = await mkdtemp(join(tmpdir(), "openfilm-micro-preview-test-"));
    cleanups.push(() => rm(root, { recursive: true, force: true }));

    const projectDir = join(root, "MicroPreviewTest.openfilm");
    app = await OpenFilmApplication.create(
      projectDir,
      "Micro Preview Test Project",
      {
        projectContentLocale: "zh-TW",
      },
    );
    cleanups.push(async () => {
      app.close();
    });

    // Seed assets into catalog
    app.catalog.upsertAsset({
      id: "asset-1",
      uri: "file:///media/a.mp4",
      mediaType: "video",
      name: "Asset A",
      duration: 10,
      tags: [],
      state: { locked: false, favorite: false },
      metadata: {},
    });
    app.catalog.upsertAsset({
      id: "asset-2",
      uri: "file:///media/b.mp4",
      mediaType: "video",
      name: "Asset B",
      duration: 10,
      tags: [],
      state: { locked: false, favorite: false },
      metadata: {},
    });

    // Seed story
    app.project.stories.push({
      id: "story-1",
      title: "Story",
      beats: [
        { id: "b1", title: "Scene 1", targetDuration: 4 },
        { id: "b2", title: "Scene 2", targetDuration: 4 },
      ],
    });

    // Seed composition with two contiguous clips
    app.project.timelines.push({
      id: compositionId,
      storyId: "story-1",
      duration: 8.0,
      tracks: [
        {
          id: "track-1",
          type: "video",
          clips: [
            {
              id: "c1",
              assetId: "asset-1",
              beatId: "b1",
              timelineStart: 0,
              timelineDuration: 4.0,
              sourceIn: 0,
              sourceOut: 4.0,
            } as Clip,
            {
              id: "c2",
              assetId: "asset-2",
              beatId: "b2",
              timelineStart: 4.0,
              timelineDuration: 4.0,
              sourceIn: 0,
              sourceOut: 4.0,
            } as Clip,
          ],
        },
      ],
    });
  });

  it("creates ephemeral micro-preview proposal without modifying saved project", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "dip-to-black",
      duration: 1.0,
    });

    expect(proposal).toBeDefined();
    expect(proposal.targetClipId).toBe("c2");
    expect(proposal.cutTime).toBe(4.0);
    expect(proposal.previewStart).toBe(2.0);
    expect(proposal.previewEnd).toBe(7.0);

    // Verify saved project remains completely untouched (no transition applied yet)
    const editor = new TimelineEditor(app);
    const clip = editor
      .get(compositionId)
      .composition.tracks[0]?.clips.find((c) => c.id === "c2");
    expect(clip?.transition).toBeUndefined();
  });

  it("seeks frames accurately within the micro-preview window", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "dip-to-white",
      duration: 1.0,
    });

    // Seek at start of preview window (offset = 0 -> timeline 2.0s)
    const frame0 = await app.microPreview.seek(proposal.id, 0);
    expect(frame0.primary?.clip.id).toBe("c1");
    expect(frame0.transitionOverlay).toBeUndefined();

    // Seek at cut time (offset = 2.0s -> timeline 4.0s, transition start is 4.0s)
    // At delta = 0.5s into transition (offset = 2.5s -> timeline 4.5s)
    // Dip transition reaches 100% white at midpoint
    const midFrame = await app.microPreview.seek(proposal.id, 2.5);
    expect(midFrame.transitionOverlay?.color).toBe("white");
    expect(midFrame.transitionOverlay?.opacity).toBe(1.0);
  });

  it("reads only the current cut dependencies and honors muted, hidden and title tracks", async () => {
    const source = app.catalog.getAsset("asset-1")!;
    for (const id of [
      "photo",
      "right",
      "graphic",
      "overlay",
      "hidden",
      "music",
      "muted",
      "unrelated",
    ]) {
      app.catalog.upsertAsset({
        ...source,
        id,
        uri: `file:///test/${id}`,
        mediaType: ["music", "muted", "unrelated"].includes(id)
          ? "audio"
          : "image",
        state: { locked: id === "unrelated" },
        metadata: { privateValue: `private-${id}` },
      });
    }
    const composition = app.project.timelines[0]!;
    const clip = (id: string): Clip => ({
      id: `clip-${id}`,
      assetId: id,
      timelineStart: 0,
      timelineDuration: 8,
      sourceIn: 0,
      sourceOut: 8,
    });
    composition.tracks.push(
      { id: "overlay", type: "overlay", clips: [clip("overlay")] },
      {
        id: "hidden",
        type: "overlay",
        visible: false,
        clips: [clip("hidden")],
      },
      {
        id: "diptych",
        type: "overlay",
        clips: [
          {
            ...clip("photo"),
            layout: {
              version: 1,
              preset: "diptych",
              secondary: { assetId: "right" },
            },
          },
        ],
      },
      { id: "music", type: "music", clips: [clip("music")] },
      { id: "muted", type: "audio", muted: true, clips: [clip("muted")] },
      {
        id: "title",
        type: "titles",
        clips: [{ ...clip("title-placeholder"), title: "Opening" }],
      },
    );
    composition.graphicScenes = [logo("graphic")];
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "crossfade",
      duration: 1,
    });
    const scan = vi.spyOn(app.catalog, "iterateAssetSummaries");
    const lookup = vi.spyOn(app.catalog, "getAssetsByIds");
    const frame = await app.microPreview.seek(proposal.id, 2.5);
    expect(frame.visual.map((entry) => entry.asset.id)).toEqual([
      "asset-1",
      "asset-2",
      "overlay",
      "photo",
    ]);
    expect(frame.audible.map((entry) => entry.asset.id)).toEqual(["music"]);
    expect(JSON.stringify(frame)).not.toMatch(
      /private-(unrelated|muted|hidden)/,
    );
    expect(scan).not.toHaveBeenCalled();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(
      new Set([
        "asset-1",
        "asset-2",
        "overlay",
        "photo",
        "right",
        "graphic",
        "music",
        "hidden",
        "muted",
      ]),
    );
    app.catalog.upsertAsset({ ...source, name: "Latest catalog name" });
    expect(
      (await app.microPreview.seek(proposal.id, 0)).primary?.asset.name,
    ).toBe("Latest catalog name");
  });

  it("does not fall through to the first cut when an explicit target is absent", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "crossfade",
      duration: 1,
    });
    const lookup = vi.spyOn(app.catalog, "getAssetsByIds");
    await expect(
      app.microPreview.seek(proposal.id, 0, "other-cut"),
    ).rejects.toMatchObject({
      code: "request.notFound",
      status: 404,
    });
    expect(lookup).not.toHaveBeenCalled();
  });

  it.each(["primary", "secondary", "graphic"])(
    "rejects missing %s media before returning a partial frame",
    async (source) => {
      const composition = app.project.timelines[0]!;
      const first = composition.tracks[0]!.clips[0]!;
      if (source === "primary") first.assetId = "missing";
      if (source === "secondary") {
        app.catalog.upsertAsset({
          ...app.catalog.getAsset(first.assetId)!,
          mediaType: "image",
        });
        first.layout = {
          version: 1,
          preset: "diptych",
          secondary: { assetId: "missing" },
        };
      }
      if (source === "graphic") composition.graphicScenes = [logo("missing")];
      const proposal = await app.microPreview.previewAdjacentScenes("c2", {
        type: "crossfade",
        duration: 1,
      });
      await expect(app.microPreview.seek(proposal.id, 0)).rejects.toMatchObject(
        {
          code: "media.notFound",
          status: 404,
        },
      );
    },
  );

  it("applies candidate transition in a single atomic history step", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "dip-to-black",
      duration: 1.0,
    });

    const editor = new TimelineEditor(app);
    await app.microPreview.apply(proposal.id, { editor });

    const updatedClip = editor
      .get(compositionId)
      .composition.tracks[0]?.clips.find((c) => c.id === "c2");
    expect(updatedClip?.transition).toEqual({
      type: "dip-to-black",
      duration: 1.0,
    });

    // A single undo returns it to cut
    const currentState = editor.get(compositionId);
    await editor.undo(compositionId, currentState.revision);
    const undoneClip = editor
      .get(compositionId)
      .composition.tracks[0]?.clips.find((c) => c.id === "c2");
    expect(undoneClip?.transition).toBeUndefined();
  });

  it("fails closed on stale proposal when project changes", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "crossfade",
      duration: 0.5,
    });

    // Modify project timeline externally
    const editor = new TimelineEditor(app);
    const state = editor.get(compositionId);
    await editor.edit(compositionId, {
      baseRevision: state.revision,
      commands: [
        {
          type: "lock",
          clipId: "c1",
          locked: true,
        },
      ],
    });

    // Attempting to seek or apply the stale proposal should reject with 409
    await expect(app.microPreview.seek(proposal.id, 1.0)).rejects.toThrow(
      ApplicationError,
    );
    await expect(app.microPreview.apply(proposal.id)).rejects.toThrow(
      ApplicationError,
    );
  });

  it("bounds retained cuts while keeping recently scrubbed and reopened proposals", async () => {
    const preview = (index: number) =>
      app.microPreview.previewAdjacentScenes("c2", {
        type: "dip-to-black",
        duration: index / 10,
      });
    const first = await preview(1);
    const reopened = await preview(2);
    const evicted = await preview(3);
    for (let i = 4; i <= 8; i++) await preview(i);
    await app.microPreview.seek(first.id, 0);
    expect((await preview(2)).id).toBe(reopened.id);
    const newest = await preview(9);
    for (const proposal of [first, reopened, newest])
      await expect(
        app.microPreview.seek(proposal.id, 0),
      ).resolves.toBeDefined();
    const stale = { code: "microPreview.staleProposal", status: 409 };
    await expect(app.microPreview.seek(evicted.id, 0)).rejects.toMatchObject(
      stale,
    );
    await expect(app.microPreview.apply(evicted.id)).rejects.toMatchObject(
      stale,
    );
    expect(
      app.project.timelines[0]!.tracks[0]!.clips[1]!.transition,
    ).toBeUndefined();
  });

  it("clears only the owning project and invalidates handles even on identical restores", async () => {
    const preview = () =>
      app.microPreview.previewAdjacentScenes("c2", {
        type: "dip-to-white",
        duration: 1,
      });
    const proposal = await preview();
    app.microPreview.clearProject("other-project");
    await expect(app.microPreview.seek(proposal.id, 0)).resolves.toBeDefined();
    app.microPreview.clearProject(app.project.id);
    const stale = { code: "microPreview.staleProposal", status: 409 };
    await expect(app.microPreview.seek(proposal.id, 0)).rejects.toMatchObject(
      stale,
    );
    const reopened = await preview();
    app.acceptRestoredProject(structuredClone(app.project));
    await expect(app.microPreview.apply(reopened.id)).rejects.toMatchObject(
      stale,
    );
  });

  it("does not retire a same-id preview reopened during an apply", async () => {
    const preview = () =>
      app.microPreview.previewAdjacentScenes("c2", {
        type: "crossfade",
        duration: 1,
      });
    const editor = new TimelineEditor(app);
    // Simulate a no-op acknowledgement that leaves the base revision unchanged.
    vi.spyOn(editor, "edit").mockResolvedValueOnce(editor.get(compositionId));
    const original = await preview();
    const pending = app.microPreview.apply(original.id, { editor });
    const reopened = await preview();
    await pending;
    expect(reopened.id).toBe(original.id);
    await expect(app.microPreview.seek(reopened.id, 0)).resolves.toBeDefined();
  });

  it("cancels ephemeral proposal and frees cached proposals on project clear", async () => {
    const proposal = await app.microPreview.previewAdjacentScenes("c2", {
      type: "dip-to-black",
      duration: 1.0,
    });

    app.microPreview.cancel(proposal.id);

    await expect(app.microPreview.seek(proposal.id, 1.0)).rejects.toThrow(
      ApplicationError,
    );

    // Recreate and test clear
    const p2 = await app.microPreview.previewAdjacentScenes("c2", {
      type: "dip-to-white",
      duration: 1.0,
    });
    app.microPreview.clear();
    await expect(app.microPreview.seek(p2.id, 1.0)).rejects.toThrow(
      ApplicationError,
    );
  });
});
