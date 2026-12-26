// Modified by OpenFilm contributors on 2026-10-22. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenFilmApplication } from "../src/index.js";
import {
  migrateProject,
  validateProject,
  type MediaAsset,
  type Story,
} from "@openfilm/core";

describe("StoryPlanService Application Integration", () => {
  let projectDir: string;
  let app: OpenFilmApplication;
  const photoA: MediaAsset = {
    id: "photo-a",
    uri: "file:///test/photo_a.jpg",
    mediaType: "image",
    name: "Campfire Dawn",
    tags: ["travel"],
    state: {},
    metadata: {},
    capturedAt: "2026-06-01T06:00:00Z",
  };
  const photoB: MediaAsset = {
    id: "photo-b",
    uri: "file:///test/photo_b.jpg",
    mediaType: "image",
    name: "Summit Ridge",
    tags: ["travel"],
    state: {},
    metadata: {},
    capturedAt: "2026-06-01T12:00:00Z",
  };

  beforeEach(async () => {
    projectDir = await mkdtemp(join(tmpdir(), "openfilm-storyplan-test-"));
    app = await OpenFilmApplication.create(projectDir, "Story Plan Test Film");
    app.catalog.upsertAsset(photoA);
    app.catalog.upsertAsset(photoB);
  });

  afterEach(async () => {
    await app.close();
    await rm(projectDir, { recursive: true, force: true });
  });

  it("previewPlan generates a proposal and composition preview without mutating original story or timelines", async () => {
    const originalStory: Story = {
      id: "orig-story",
      title: "Original Cut",
      targetDuration: 12,
      maxDuration: 15,
      beats: [
        {
          id: "beat-1",
          title: "Dawn",
          selectedAssetIds: ["photo-a"],
          targetDuration: 6,
        },
        {
          id: "beat-2",
          title: "Summit",
          selectedAssetIds: ["photo-b"],
          targetDuration: 6,
        },
      ],
    };
    app.project = {
      ...app.project,
      stories: [originalStory],
    };

    const initialStoryCount = app.project.stories.length;
    const initialTimelineCount = app.project.timelines.length;
    const before = structuredClone(app.project);

    // Graph initialization and planning must share a single catalog snapshot.
    const read = vi.spyOn(app.catalog, "listAssets");
    const { plan, compositionPreview } =
      app.storyPlan.previewPlan("orig-story");

    expect(read).toHaveBeenCalledTimes(1);
    expect(plan.version).toBe(1);
    expect(plan.storyId).toBe("orig-story");
    expect(plan.scenes).toHaveLength(2);
    expect(compositionPreview.duration).toBeGreaterThan(0);

    // CRITICAL: Preview MUST NOT mutate original story or add timelines to project
    expect(app.project.stories.length).toBe(initialStoryCount);
    expect(app.project.timelines.length).toBe(initialTimelineCount);
    expect(app.project.stories[0]?.title).toBe("Original Cut");
    expect(app.project).toEqual(before);
  });

  it("applies authored coverage and media-balance constraints in the Story Plan preview", async () => {
    const originalStory: Story = {
      id: "story-plan-constraints",
      title: "Constraint Preview",
      targetDuration: 6,
      maxDuration: 6,
      beats: [
        {
          id: "beat-constraint",
          title: "Gathering",
          selectedAssetIds: ["photo-a"],
          candidateAssetIds: ["photo-a", "photo-b"],
          targetDuration: 6,
          constraints: [
            {
              type: "coverage-group",
              version: 1,
              kind: "event",
              groupId: "event:gathering",
              label: "Gathering",
              assetIds: ["photo-a"],
              minimumCount: 1,
            },
            {
              type: "media-balance",
              version: 1,
              minImages: 1,
              maxImages: 1,
            },
          ],
        },
      ],
    };
    app.project = { ...app.project, stories: [originalStory] };

    const { compositionPreview } = app.storyPlan.previewPlan(originalStory.id);

    expect(
      compositionPreview.tracks
        .flatMap((track) => track.clips)
        .map((clip) => clip.assetId),
    ).toContain("photo-a");

    app.project.stories[0]!.beats[0]!.constraints![1] = {
      type: "media-balance",
      version: 1,
      maxImages: 0,
    };
    expect(() => app.storyPlan.previewPlan(originalStory.id)).toThrow(
      /selected image clips above its media maximum/i,
    );
  });

  it("carries source-beat constraints into the accepted rough cut", async () => {
    const sourceConstraints = [
      {
        type: "coverage-group" as const,
        version: 1 as const,
        kind: "person" as const,
        groupId: "person:host",
        label: "Host",
        assetIds: ["photo-a"],
        minimumCount: 1,
      },
      {
        type: "media-balance" as const,
        version: 1 as const,
        minImages: 1,
        maxImages: 1,
      },
    ];
    const originalStory: Story = {
      id: "story-plan-accept-constraints",
      title: "Constraint Acceptance",
      targetDuration: 6,
      maxDuration: 6,
      beats: [
        {
          id: "beat-constraint",
          title: "Gathering",
          selectedAssetIds: ["photo-a"],
          candidateAssetIds: ["photo-a"],
          targetDuration: 6,
          constraints: sourceConstraints,
        },
      ],
    };
    app.project = { ...app.project, stories: [originalStory] };

    const { plan } = app.storyPlan.previewPlan(originalStory.id);
    const accepted = app.storyPlan.acceptPlan(originalStory.id, plan);

    expect(accepted.story.beats[0]!.constraints).toEqual(sourceConstraints);
  });

  it("acceptPlan creates a new rough cut (新試剪) while preserving the original manual edit untouched", async () => {
    const originalStory: Story = {
      id: "orig-story-manual",
      title: "My Manual Cut",
      targetDuration: 12,
      maxDuration: 15,
      beats: [
        {
          id: "beat-1",
          title: "Dawn",
          selectedAssetIds: ["photo-a"],
          targetDuration: 6,
        },
        {
          id: "beat-2",
          title: "Summit",
          selectedAssetIds: ["photo-b"],
          targetDuration: 6,
        },
      ],
    };
    app.project = {
      ...app.project,
      stories: [originalStory],
    };

    const { plan } = app.storyPlan.previewPlan("orig-story-manual");

    // Adopt the plan
    const {
      story: newRoughCut,
      composition,
      acceptanceMapping,
    } = app.storyPlan.acceptPlan("orig-story-manual", plan);

    // Verifications:
    // 1. Original manual story is still intact in project
    const foundOriginal = app.project.stories.find(
      (s) => s.id === "orig-story-manual",
    );
    expect(foundOriginal).toBeDefined();
    expect(foundOriginal?.title).toBe("My Manual Cut");

    // 2. New rough cut exists
    expect(newRoughCut.id).not.toBe("orig-story-manual");
    expect(newRoughCut.title).toContain("(Story Plan Cut)");
    expect(composition.storyId).toBe(newRoughCut.id);
    expect(app.project.timelines.some((t) => t.id === composition.id)).toBe(
      true,
    );

    // 3. Acceptance mapping links scenes to new beats and clips
    expect(acceptanceMapping.storyId).toBe(newRoughCut.id);
    expect(acceptanceMapping.compositionId).toBe(composition.id);
    expect(Object.keys(acceptanceMapping.sceneToBeatId)).toHaveLength(2);
    expect(Object.keys(acceptanceMapping.sceneToClipIds)).toHaveLength(2);
  });

  it("rejects stale plan when underlying story or graph changes after preview was generated", async () => {
    const story: Story = {
      id: "stale-story",
      title: "Stale Test",
      beats: [{ id: "b1", title: "Beat 1", selectedAssetIds: ["photo-a"] }],
    };
    app.project = {
      ...app.project,
      stories: [story],
    };

    const { plan } = app.storyPlan.previewPlan("stale-story");

    // Mutate the story in project after preview
    app.project = {
      ...app.project,
      stories: [
        {
          ...story,
          beats: [
            ...story.beats,
            {
              id: "b2",
              title: "Beat 2 (Added after preview)",
              selectedAssetIds: ["photo-b"],
            },
          ],
        },
      ],
    };

    // Attempting to accept stale plan must throw 409 planStale
    expect(() => app.storyPlan.acceptPlan("stale-story", plan)).toThrowError(
      /changed after this plan was generated/,
    );
  });

  function previewForRetry() {
    const story: Story = {
      id: "retry-story",
      title: "Retry Test",
      beats: [{ id: "b1", title: "Beat 1", selectedAssetIds: ["photo-a"] }],
    };
    app.project = {
      ...app.project,
      stories: [story],
    };

    app.catalog.upsertAsset({ ...photoA, contentHash: "a".repeat(64) });
    return app.storyPlan.previewPlan(story.id, {
      targetDuration: 12,
      transition: "crossfade",
      brief: "A private planning note",
    }).plan;
  }

  it("rejects a same-ID source replacement before adoption and on retry", () => {
    const plan = previewForRetry();
    const replace = () =>
      app.catalog.upsertAsset({ ...photoA, contentHash: "b".repeat(64) });
    const adopt = () => app.storyPlan.acceptPlan(plan.storyId, plan);
    replace();
    expect(adopt).toThrowError(
      expect.objectContaining({ code: "story.planStale", status: 409 }),
    );
    expect(app.project.timelines).toHaveLength(0);
    app.catalog.upsertAsset({ ...photoA, contentHash: "a".repeat(64) });
    adopt();
    replace();
    expect(adopt).toThrowError(
      expect.objectContaining({ code: "story.planStale", status: 409 }),
    );
    expect(app.project.timelines).toHaveLength(1);
  });

  it("rechecks catalog identity inside the publication transaction", () => {
    const plan = previewForRetry();
    const before = structuredClone(app.project);
    const write = app.catalog.withProjectWrite.bind(app.catalog);
    vi.spyOn(app.catalog, "withProjectWrite").mockImplementationOnce((fn) => {
      app.catalog.upsertAsset({ ...photoA, contentHash: "b".repeat(64) });
      return write(fn);
    });
    expect(() => app.storyPlan.acceptPlan(plan.storyId, plan)).toThrowError(
      expect.objectContaining({ code: "story.planStale", status: 409 }),
    );
    expect(app.project).toEqual(before);
  });

  it("rejects changes to the preview payload, route or replay mapping", () => {
    const plan = previewForRetry();
    const modified = structuredClone(plan);
    modified.scenes[0]!.narration = "Unreviewed narration";
    const stale = expect.objectContaining({ status: 409 });
    expect(() => app.storyPlan.acceptPlan(plan.storyId, modified)).toThrowError(
      stale,
    );
    expect(() => app.storyPlan.acceptPlan("another-story", plan)).toThrowError(
      stale,
    );
    expect(app.project.timelines).toHaveLength(0);
    const { acceptanceMapping } = app.storyPlan.acceptPlan(plan.storyId, plan);
    expect(() => app.storyPlan.acceptPlan(plan.storyId, modified)).toThrowError(
      stale,
    );
    expect(() =>
      app.storyPlan.acceptPlan(plan.storyId, {
        ...plan,
        acceptanceMapping: { ...acceptanceMapping, sceneToBeatId: {} },
      }),
    ).toThrowError(stale);
    expect(app.project.timelines).toHaveLength(1);
  });

  it("restores the original mapping and timestamp after a lost response and reopen", async () => {
    const plan = previewForRetry();
    const json = JSON.stringify(plan);
    const first = app.storyPlan.acceptPlan(plan.storyId, plan);
    const original = structuredClone(first);
    expect(Object.keys(original.acceptanceMapping.sceneToBeatId)).toHaveLength(
      1,
    );
    expect(
      Object.values(original.acceptanceMapping.sceneToClipIds).flat(),
    ).toHaveLength(1);
    first.acceptanceMapping.sceneToBeatId = {};
    const retry = () =>
      app.storyPlan.acceptPlan(plan.storyId, JSON.parse(json));
    expect(retry()).toEqual(original);
    app.close();
    app = await OpenFilmApplication.open(projectDir);
    const saved = structuredClone(app.project);
    const reopened = retry();
    expect(reopened).toEqual(original);
    reopened.acceptanceMapping.sceneToClipIds = {};
    expect(retry().acceptanceMapping).toEqual(original.acceptanceMapping);
    expect(app.project).toEqual(saved);
    expect(app.project.timelines).toHaveLength(1);
  });

  it("keeps legacy projects readable and rejects missing, corrupt or duplicate receipts", () => {
    const plan = previewForRetry();
    expect(migrateProject(app.project)).not.toHaveProperty("storyPlanReceipts");
    const adopt = () => app.storyPlan.acceptPlan(plan.storyId, plan);
    adopt();
    const receipt = app.project.storyPlanReceipts![0]!;
    const serialized = JSON.stringify(receipt);
    for (const value of [
      photoA.uri,
      photoA.name,
      "A private planning note",
      "a".repeat(64),
    ])
      expect(serialized).not.toContain(value);
    expect(() =>
      validateProject({
        ...app.project,
        storyPlanReceipts: [receipt, receipt],
      }),
    ).toThrow(/duplicate StoryPlan receipt/);
    expect(() =>
      validateProject({
        ...app.project,
        storyPlanReceipts: [{ ...receipt, scenes: [] }],
      }),
    ).toThrow(/missing StoryPlan scene mapping/);
    const conflict = expect.objectContaining({
      code: "story.planConflict",
      status: 409,
    });
    receipt.scenes[0]!.clipIds[0] = "another-clip";
    expect(adopt).toThrowError(conflict);
    delete app.project.storyPlanReceipts;
    expect(adopt).toThrowError(conflict);
    expect(app.project.timelines).toHaveLength(1);
  });

  it("rejects acceptance if plan contains cyclic dependencies or unresolved alternatives", async () => {
    const story: Story = {
      id: "conflict-story",
      title: "Conflict Test",
      beats: [{ id: "b1", title: "Beat 1", selectedAssetIds: ["photo-a"] }],
    };
    app.project = {
      ...app.project,
      stories: [story],
    };

    const { plan } = app.storyPlan.previewPlan("conflict-story");

    // Invalidate plan with a detected cycle
    const cyclePlan = {
      ...plan,
      path: {
        ...plan.path,
        cycleDetected: ["node-1", "node-2", "node-1"],
      },
    };

    expect(() =>
      app.storyPlan.acceptPlan("conflict-story", cyclePlan),
    ).toThrowError(/cyclic narrative dependencies/);

    // Invalidate plan with unresolved alternatives
    const altPlan = {
      ...plan,
      path: {
        ...plan.path,
        unresolvedAlternatives: [
          { fromNodeId: "node-1", candidates: ["node-2", "node-3"] },
        ],
      },
    };

    expect(() =>
      app.storyPlan.acceptPlan("conflict-story", altPlan),
    ).toThrowError(/unresolved alternative paths/);
  });
});
