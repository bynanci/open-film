// Modified by OpenFilm contributors on 2026-10-22. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.

import {
  ApplicationError,
  createId,
  validateProject,
  validateStoryPlan,
  assertPresetJsonData,
  canonicalPresetJson,
  validatePresetStoryPlanContext,
  type PresetApplicationReceipt,
  type PresetSnapshot,
  type Composition,
  type MediaAsset,
  type OpenFilmProject,
  type Story,
  type StoryBeat,
  type StoryPlan,
  type StoryPlanAcceptanceMapping,
  type StoryPlanOptions,
  type StoryPlanReceipt,
} from "@openfilm/core";
import { previewIssue } from "@openfilm/media";
import { compose, CompositionConstraintError } from "@openfilm/solver";
import {
  generateStoryPlanFromGraph,
  storyPlanInputRevision,
  storyPlanCutId,
  compilePresetStoryPlan,
  storyFromPresetPlan,
  assertPresetPlanComposition,
} from "@openfilm/story";
import type { OpenFilmApplication } from "./index.js";
import {
  assertPresetSnapshotIntegrity,
  hashPresetData,
} from "./preset-integrity.js";
import { TimelineEditor } from "./editor.js";

function composePresetPlan(
  plan: StoryPlan,
  story: Story,
  assets: MediaAsset[],
): Composition {
  try {
    const composition = compose(story, assets, {
      allowEchoAssetIds: plan.scenes.flatMap((s) =>
        s.assets.filter((a) => a.isEcho).map((a) => a.assetId),
      ),
    });
    assertPresetPlanComposition(plan, story, composition);
    return composition;
  } catch (error) {
    if (error instanceof CompositionConstraintError)
      throw new ApplicationError("presets.conflict", error.message, 409);
    throw error;
  }
}

const presetModelHash = (value: unknown) =>
  hashPresetData(canonicalPresetJson(JSON.parse(JSON.stringify(value))));
function sourceFacts(assets: MediaAsset[]): string {
  return hashPresetData(
    canonical(
      assets
        .map((a) => ({
          id: a.id,
          name: a.name,
          capturedAt: a.capturedAt,
          capturedAtConfidence: a.capturedAtConfidence,
          rating: a.rating,
          frameRate: a.frameRate,
          photoDepth: Boolean(a.metadata["openfilm.depth"]),
          contentHash: a.contentHash ?? null,
          uri: a.uri,
          state: a.state,
          duration: a.duration ?? null,
          dimensions: a.dimensions ?? null,
          mediaType: a.mediaType,
        }))
        .sort((a, b) => (a.id < b.id ? -1 : 1)),
    ),
  );
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** Bind the exact JSON proposal to this project and its eligible catalog.
 * No private briefs, source paths or raw catalog metadata enter the receipt. */
function reviewedPlanSignature(
  projectId: string,
  plan: StoryPlan,
  sources: string,
): string {
  const { sourceSignature: _signature, ...proposal } = plan;
  return hashPresetData(canonical({ projectId, proposal, sources }));
}

function receiptFingerprint(
  plan: StoryPlan,
  receipt: Omit<StoryPlanReceipt, "fingerprint">,
): string {
  return hashPresetData(
    canonical({ signature: plan.sourceSignature, receipt }),
  );
}

function acceptanceMappingFor(
  plan: StoryPlan,
  receipt: Omit<StoryPlanReceipt, "fingerprint">,
): StoryPlanAcceptanceMapping {
  return {
    storyId: receipt.storyId,
    compositionId: receipt.compositionId,
    acceptedAt: receipt.acceptedAt,
    sceneToBeatId: Object.fromEntries(
      plan.scenes.map((scene, i) => [scene.sceneId, receipt.scenes[i]!.beatId]),
    ),
    sceneToClipIds: Object.fromEntries(
      plan.scenes.map((scene, i) => [
        scene.sceneId,
        [...receipt.scenes[i]!.clipIds],
      ]),
    ),
  };
}

/** Preview and adoption must solve the same authored constraints. */
function beatsFromPlan(
  story: Story,
  plan: StoryPlan,
  preview: boolean,
): StoryBeat[] {
  const byId = new Map(story.beats.map((beat) => [beat.id, beat]));
  return plan.scenes.map((scene) => {
    const source = scene.beatId ? byId.get(scene.beatId) : undefined;
    const assets = scene.assets.map((a) => a.assetId);
    return {
      id: preview ? scene.beatId || scene.sceneId : createId("beat"),
      title: scene.title,
      intent: scene.intent,
      targetDuration: scene.targetDuration,
      candidateAssetIds: assets,
      selectedAssetIds: [...assets],
      ...(source?.constraints
        ? { constraints: structuredClone(source.constraints) }
        : {}),
      script: {
        narration: scene.narration || "",
        visualDirection: scene.visualDirection,
      },
    };
  });
}

function filterUsableAssets(assets: MediaAsset[]): MediaAsset[] {
  return assets.filter(
    (asset) =>
      ["image", "video"].includes(asset.mediaType) &&
      !asset.state.rejected &&
      !previewIssue(asset),
  );
}

export class StoryPlanService {
  constructor(
    private readonly app: OpenFilmApplication,
    private readonly publishProject: (
      next: OpenFilmProject,
      assertCurrent?: () => void,
    ) => void,
  ) {}

  /**
   * Generates a reviewable Storyboard proposal (StoryPlan) and an informational
   * solved preview composition.
   * STRICT SAFETY RULE: Preview NEVER mutates the original Story or Composition!
   * Render/provider calls are 0.
   */
  previewPlan(
    storyId: string,
    options: StoryPlanOptions = {},
  ): { plan: StoryPlan; compositionPreview: Composition } {
    const { plan, compositionPreview, usableAssets } = this.buildPreview(
      storyId,
      options,
    );
    plan.sourceSignature = reviewedPlanSignature(
      this.app.project.id,
      plan,
      sourceFacts(usableAssets),
    );
    return { plan, compositionPreview };
  }

  private buildPreview(storyId: string, options: StoryPlanOptions) {
    const story = this.app.project.stories.find((s) => s.id === storyId);
    if (!story) {
      throw new ApplicationError(
        "request.notFound",
        `Story '${storyId}' not found.`,
        404,
      );
    }

    const allAssets = this.app.catalog.listAssets({ limit: 2000 });
    const graph = this.app.storyGraph.previewGraph(storyId, allAssets);
    const usableAssets = filterUsableAssets(allAssets);

    if (usableAssets.length === 0) {
      throw new ApplicationError(
        "story.mediaRequired",
        "Add supported photos or videos to the media catalog before planning scenes.",
        400,
      );
    }

    const plan = generateStoryPlanFromGraph(
      story,
      graph,
      usableAssets,
      options,
    );

    // Build draft Story for preview without mutating the project
    const previewBeats = beatsFromPlan(story, plan, true);

    const previewStory: Story = {
      id: `preview-story-${plan.id}`,
      title: `${plan.title} (Preview)`,
      targetDuration: plan.targetDuration,
      maxDuration: plan.maxDuration,
      beats: previewBeats,
    };

    // Explicit echo assets
    const echoAssetIds = plan.scenes.flatMap((s) =>
      s.assets.filter((a) => a.isEcho).map((a) => a.assetId),
    );

    const composition = compose(previewStory, usableAssets, {
      allowEchoAssetIds: echoAssetIds,
    });
    composition.id = `preview-comp-${plan.id}`;
    composition.storyId = story.id;

    return {
      plan,
      compositionPreview: composition,
      usableAssets,
      allAssets,
    };
  }

  previewPresetPlan(
    storyId: string,
    snapshot: PresetSnapshot<"story">,
    bindings: { recipeBeatKey: string; beatId: string }[],
    options: Pick<
      StoryPlanOptions,
      "targetDuration" | "maxDuration" | "transition"
    > = {},
  ): { plan: StoryPlan; compositionPreview: Composition } {
    assertPresetSnapshotIntegrity(snapshot);
    if (this.app.catalog.countAssets() > 2000)
      throw new ApplicationError(
        "story.scopeTooLarge",
        "A preset plan supports at most 2000 catalog sources.",
      );
    const revision = this.app.versions.currentRevision(),
      source = this.app.project.stories.find((s) => s.id === storyId);
    if (!source)
      throw new ApplicationError(
        "request.notFound",
        "The authored source story was not found.",
        404,
      );
    const normalized = {
      targetDuration:
        options.targetDuration ?? snapshot.recipe.defaults.targetDuration,
      maxDuration: options.maxDuration ?? snapshot.recipe.defaults.maxDuration,
      transition: options.transition ?? ("cut" as const),
    };
    const { plan: base, allAssets: assets } = this.buildPreview(
      storyId,
      normalized,
    );
    const compiled = compilePresetStoryPlan(
      base,
      source,
      snapshot,
      bindings,
      this.app.project.projectContentLocale ?? "en-US",
    );
    // Existing trusted StoryPlan builders include optional undefined properties;
    // normalize their output, never imported unknown values, to transport JSON.
    const plan = JSON.parse(JSON.stringify(compiled)) as StoryPlan;
    const referenced = new Set(
      plan.scenes.flatMap((s) => s.assets.map((a) => a.assetId)),
    );
    if (
      assets.some(
        (a) => a.state.locked && (!referenced.has(a.id) || a.state.rejected),
      )
    )
      throw new ApplicationError(
        "presets.conflict",
        "Every locked source must remain assigned and eligible in the authored plan.",
        409,
      );
    const { id: _id, createdAt: _at, ...stable } = plan;
    const guard = presetModelHash({
      plan: stable,
      bindings,
      snapshotSha256: snapshot.snapshotSha256,
      revision,
      sources: sourceFacts(assets),
      source,
    });
    plan.id = `preset-plan-${guard.slice(0, 32)}`;
    plan.createdAt = this.app.project.updatedAt;
    plan.sourceSignature = guard;
    plan.presetContext = {
      version: 1,
      snapshot: structuredClone(snapshot),
      bindings: structuredClone(bindings),
      baseProjectRevision: revision,
      sourceGuardSha256: guard,
    };
    const previewStory = storyFromPresetPlan(
      plan,
      source,
      snapshot,
      `preview-story-${plan.id}`,
      plan.scenes.map((s, i) => `preview-beat-${i}-${s.sceneId}`),
    );
    const composition = composePresetPlan(
      plan,
      previewStory,
      filterUsableAssets(assets),
    );
    composition.id = `preview-comp-${plan.id}`;
    composition.storyId = previewStory.id;
    return { plan: validateStoryPlan(plan), compositionPreview: composition };
  }

  acceptPresetPlan(
    storyId: string,
    plan: StoryPlan,
    receipt: PresetApplicationReceipt,
  ): {
    story: Story;
    composition: Composition;
    acceptanceMapping: StoryPlanAcceptanceMapping;
  } {
    assertPresetJsonData(plan, { depth: 16, tokens: 100000, text: 4194304 });
    const context = validatePresetStoryPlanContext(plan.presetContext);
    if (context.baseProjectRevision !== this.app.versions.currentRevision())
      throw new ApplicationError(
        "presets.stale",
        "Story sources or project changed since preset review.",
        409,
      );
    const expected = this.previewPresetPlan(
      storyId,
      context.snapshot,
      context.bindings,
      {
        targetDuration: plan.targetDuration,
        maxDuration: plan.maxDuration,
        transition: plan.transition,
      },
    );
    if (
      presetModelHash(expected.plan) !== presetModelHash(plan) ||
      receipt.snapshotSha256 !== context.snapshot.snapshotSha256 ||
      receipt.packageSha256 !== context.snapshot.packageSha256 ||
      receipt.canonicalId !== context.snapshot.canonicalId ||
      receipt.kind !== "story"
    )
      throw new ApplicationError(
        "presets.stale",
        "The exact authored preset plan changed before acceptance.",
        409,
      );
    return this.acceptPlanInternal(storyId, expected.plan, receipt);
  }

  /**
   * Explicitly adopts a reviewed StoryPlan into a new rough cut (新試剪).
   * STRICT GUARANTEES:
   * 1. Preserves existing manual edits (does NOT overwrite original Story or Composition).
   * 2. Binds strictly to current input signature (rejects stale plans with 409).
   * 3. Rejects plans with unresolved alternatives or cycles with 409.
   * 4. Idempotent: Lost-response retries do not produce duplicate timelines.
   */
  acceptPlan(
    storyId: string,
    planInput: StoryPlan,
  ): {
    story: Story;
    composition: Composition;
    acceptanceMapping: StoryPlanAcceptanceMapping;
  } {
    if (planInput.presetContext)
      throw new ApplicationError(
        "presets.invalid",
        "Use the reviewed preset acceptance owner for a preset plan.",
      );
    return this.acceptPlanInternal(storyId, planInput);
  }

  private acceptPlanInternal(
    storyId: string,
    planInput: StoryPlan,
    presetReceipt?: PresetApplicationReceipt,
  ): {
    story: Story;
    composition: Composition;
    acceptanceMapping: StoryPlanAcceptanceMapping;
  } {
    const plan = validateStoryPlan(planInput);

    if (plan.storyId !== storyId || plan.acceptanceMapping !== undefined)
      throw new ApplicationError(
        "story.planConflict",
        "Adopt the original preview for this story without an acceptance mapping.",
        409,
      );
    const baseStory = this.app.project.stories.find((s) => s.id === storyId);
    if (!baseStory) {
      throw new ApplicationError(
        "request.notFound",
        `Story '${storyId}' not found.`,
        404,
      );
    }

    // 1. Check for blocking conflicts
    if (plan.path.cycleDetected && plan.path.cycleDetected.length > 0) {
      throw new ApplicationError(
        "story.planConflict",
        "Cannot adopt story plan with cyclic narrative dependencies. Resolve cycle first.",
        409,
      );
    }
    if (
      plan.path.unresolvedAlternatives &&
      plan.path.unresolvedAlternatives.length > 0
    ) {
      throw new ApplicationError(
        "story.planConflict",
        "Cannot adopt story plan with unresolved alternative paths. Select explicit branches first.",
        409,
      );
    }

    // 2. Stale Plan Protection: verify input revision
    const allAssets = this.app.catalog.listAssets({ limit: 2000 });
    const currentGraph = this.app.storyGraph.previewGraph(
      baseStory.id,
      allAssets,
    );
    const currentRevision = storyPlanInputRevision(baseStory, currentGraph);
    if (currentRevision !== plan.inputRevision) {
      throw new ApplicationError(
        "story.planStale",
        "The story or graph structure changed after this plan was generated. Please generate a new preview before adopting.",
        409,
      );
    }

    const usableAssets = filterUsableAssets(allAssets);
    const sourceFingerprint = sourceFacts(
      presetReceipt ? allAssets : usableAssets,
    );
    if (
      !presetReceipt &&
      reviewedPlanSignature(this.app.project.id, plan, sourceFingerprint) !==
        plan.sourceSignature
    )
      throw new ApplicationError(
        "story.planStale",
        "The sources or proposal changed after this plan was generated. Please review a new preview.",
        409,
      );

    // 3. Recover only the atomic receipt from the original adoption. A later
    // manual edit may reorder beats or clips, so never infer the old mapping.
    const cutCompId = storyPlanCutId(plan);
    const existingComp = this.app.project.timelines.find(
      (t) => t.id === cutCompId,
    );
    const previous = this.app.project.storyPlanReceipts?.find(
      (r) => r.planId === plan.id,
    );
    if (previous) {
      const { fingerprint, ...receipt } = previous;
      const existingStory = this.app.project.stories.find(
        (s) => s.id === receipt.storyId,
      );
      if (
        !presetReceipt &&
        existingStory &&
        existingComp?.storyId === receipt.storyId &&
        existingComp.id === receipt.compositionId &&
        receipt.scenes.length === plan.scenes.length &&
        fingerprint === receiptFingerprint(plan, receipt)
      ) {
        return {
          story: structuredClone(existingStory),
          composition: structuredClone(existingComp),
          acceptanceMapping: acceptanceMappingFor(plan, receipt),
        };
      }
    }
    if (previous || existingComp)
      throw new ApplicationError(
        "story.planConflict",
        "The previous adoption cannot be verified. Check the existing cut before trying again.",
        409,
      );

    // 4. Create New Rough Cut (新試剪) preserving original edit
    const newStoryId = createId("story");

    const newBeats = beatsFromPlan(baseStory, plan, false);

    let newStory: Story = {
      id: newStoryId,
      title: `${baseStory.title} (Story Plan Cut)`,
      targetDuration: plan.targetDuration,
      maxDuration: plan.maxDuration,
      beats: newBeats,
    };
    if (presetReceipt && plan.presetContext) {
      const context = plan.presetContext;
      newStory = storyFromPresetPlan(
        plan,
        baseStory,
        context.snapshot,
        newStoryId,
        newBeats.map((beat) => beat.id),
      );
      newStory.presetPlanSource = {
        version: 1,
        storyId: baseStory.id,
        planId: plan.id,
        sourceGuardSha256: context.sourceGuardSha256,
        bindings: context.bindings.map((b, i) => ({
          recipeBeatKey: b.recipeBeatKey,
          sourceBeatId: b.beatId,
          beatId: newStory.beats[i]!.id,
        })),
      };
    }

    // Explicit echo assets
    const echoAssetIds = plan.scenes.flatMap((s) =>
      s.assets.filter((a) => a.isEcho).map((a) => a.assetId),
    );

    const newComposition = presetReceipt
      ? composePresetPlan(plan, newStory, usableAssets)
      : compose(newStory, usableAssets, { allowEchoAssetIds: echoAssetIds });
    newComposition.id = cutCompId;
    newComposition.storyId = newStoryId;

    // Capture each occurrence once, including echoes and beats without clips.
    const clipsByBeat = new Map(
      newStory.beats.map((beat) => [beat.id, [] as string[]]),
    );
    for (const track of newComposition.tracks) {
      for (const clip of track.clips) {
        if (clip.beatId) clipsByBeat.get(clip.beatId)?.push(clip.id);
      }
    }
    const receipt = {
      version: 1 as const,
      planId: plan.id,
      storyId: newStoryId,
      compositionId: newComposition.id,
      acceptedAt: new Date().toISOString(),
      scenes: newStory.beats.map(({ id }) => ({
        beatId: id,
        clipIds: clipsByBeat.get(id)!,
      })),
    };

    // Transactionally append newStory and newComposition to project
    const previousProject = this.app.project;
    if (presetReceipt) {
      presetReceipt = {
        ...presetReceipt,
        result: { storyId: newStory.id, compositionId: newComposition.id },
        acceptedRevision: new TimelineEditor(this.app).revisionForDocument({
          story: newStory,
          composition: newComposition,
        }),
      };
    }
    const nextProject = validateProject({
      ...previousProject,
      ...(presetReceipt
        ? {
            presetApplicationReceipts: this.app.presets.appendReceipt(
              previousProject,
              presetReceipt,
            ),
          }
        : {
            storyPlanReceipts: [
              ...(previousProject.storyPlanReceipts ?? []),
              {
                ...receipt,
                fingerprint: receiptFingerprint(plan, receipt),
              },
            ],
          }),
      stories: [...previousProject.stories, newStory],
      timelines: [...previousProject.timelines, newComposition],
    });

    this.publishProject(nextProject, () => {
      const current = this.app.catalog.listAssets({ limit: 2000 });
      if (
        sourceFacts(presetReceipt ? current : filterUsableAssets(current)) !==
        sourceFingerprint
      )
        throw new ApplicationError(
          presetReceipt ? "presets.stale" : "story.planStale",
          "Story sources changed before publication.",
          409,
        );
    });

    return {
      story: newStory,
      composition: newComposition,
      acceptanceMapping: acceptanceMappingFor(plan, receipt),
    };
  }
}
