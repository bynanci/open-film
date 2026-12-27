import { TimelineEditor } from "./editor.js";
// Modified by OpenFilm contributors on 2026-10-23. See LICENSE and NOTICE.
import { createHash, randomUUID } from "node:crypto";
import { lstat, readFile, realpath, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  type PipelineRecipe,
  type PipelineRun,
  type PipelineStepAttempt,
  type PipelineInputSnapshot,
  type PipelineStepDefinition,
  type PipelineArtifactRecord,
  type PipelineRunReceipt,
  type PipelineReviewRecord,
  type StepChangeImpact,
  type PipelineChangeImpactReport,
  validatePipelineRecipe,
  validateProject,
  validatePipelineCompositionTarget,
  type PipelineCompositionTarget,
  validatePipelineRun,
  validateChangeImpactReport,
  computeInputSnapshotDigest,
  computeStepConsumedSignature,
  isImpactReportStale,
  isRunOutdated,
} from "@openfilm/core";
import { safeProjectCachePath, checkAbort, hashFile } from "@openfilm/media";
import { RENDERER_VERSION } from "@openfilm/render";
import type { OpenFilmApplication } from "./index.js";
import type { VisualQaReport } from "./visual-qa.js";
import { savedScriptProjectIdentity } from "./scene-script-review.js";
import { createReviewOwner, reviewOwnerState } from "./review-owner.js";

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

class StaleReviewError extends Error {
  constructor() {
    super(
      "Visual QA is stale. Prepare a new preview and review it before export.",
    );
  }
}

/** Never trust a path supplied by a persisted run to point outside its project. */
async function inspectOutput(
  directory: string,
  artifact: PipelineArtifactRecord,
  signal?: AbortSignal,
) {
  if (
    !artifact.path ||
    !["preview-video", "export-file"].includes(artifact.kind)
  )
    throw new Error("Missing pipeline file evidence.");
  const root = join(
    await realpath(directory),
    artifact.kind === "preview-video" ? "cache" : "exports",
  );
  const path = resolve(directory, artifact.path);
  if ((await realpath(dirname(path))) !== root)
    throw new Error("Unexpected pipeline output directory.");
  const inspect = async () => {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile() || !info.size)
      throw new Error(
        "Pipeline output is not a non-empty regular file (corrupted cache).",
      );
    if (
      artifact.sizeBytes !== undefined &&
      Number(info.size) !== artifact.sizeBytes
    )
      throw new Error("Pipeline output size mismatch.");
    return info;
  };
  const before = await inspect();
  const outputHash = await hashFile(path, signal);
  const after = await inspect();
  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    before.size !== after.size ||
    before.ctimeNs !== after.ctimeNs ||
    before.mtimeNs !== after.mtimeNs
  )
    throw new Error("Pipeline output changed during verification.");
  return { outputHash, sizeBytes: Number(after.size) };
}

/** Built-in canonical guided recipe: Assets/Story -> Scenes -> Narration -> Timing/Captions -> Adopt -> Render -> QA -> Export. */
export const guidedStoryToVideoRecipe: PipelineRecipe = {
  schemaVersion: "1.0.0",
  id: "guided-story-to-video",
  version: "1.0.0",
  name: "Guided Story to Video Production",
  description:
    "Standard verified pipeline from story & media selection to scenes, narration, adoption, rendering, QA, and export.",
  steps: [
    {
      id: "step-1",
      type: "story-plan-select",
      name: "Select Story & Assets",
      description:
        "Select canonical story or proposal and resolve candidate assets.",
      inputs: [],
      outputs: [
        { name: "storyId", type: "story-reference" },
        { name: "assetIds", type: "asset-list" },
      ],
    },
    {
      id: "step-2",
      type: "scene-prepare",
      name: "Prepare Scenes & Parallax",
      description:
        "Check PhotoDepth layer fallback and remote motion availability.",
      inputs: [
        { name: "step-1.storyId", type: "story-reference" },
        { name: "step-1.assetIds", type: "asset-list" },
      ],
      outputs: [{ name: "scenePrep", type: "scene-prep-result" }],
    },
    {
      id: "step-3",
      type: "narration",
      name: "Voice Narration",
      description:
        "Attach imported audio, configure remote TTS, or select no-narration.",
      inputs: [{ name: "step-2.scenePrep", type: "scene-prep-result" }],
      outputs: [{ name: "audioSource", type: "audio-source" }],
      requiresReview: true,
    },
    {
      id: "step-4",
      type: "timing-captions",
      name: "Timing & Captions Alignment",
      description:
        "Confirm actual audio duration and synchronize caption track.",
      inputs: [{ name: "step-3.audioSource", type: "audio-source" }],
      outputs: [{ name: "timingResult", type: "timing-result" }],
    },
    {
      id: "step-5",
      type: "composition-adopt",
      name: "Adopt Rough Cut Composition",
      description:
        "Formally adopt rough cut with legal receipt advancing project revision.",
      inputs: [{ name: "step-4.timingResult", type: "timing-result" }],
      outputs: [{ name: "compositionId", type: "composition" }],
    },
    {
      id: "step-6",
      type: "render",
      name: "Render Video",
      description: "Render adopted composition to preview video via FFmpeg.",
      inputs: [{ name: "step-5.compositionId", type: "composition" }],
      outputs: [{ name: "renderPath", type: "render-artifact" }],
    },
    {
      id: "step-7",
      type: "visual-qa",
      name: "Visual QA Inspection",
      description:
        "Verify visual integrity, source stability, and resolution limits.",
      inputs: [{ name: "step-6.renderPath", type: "render-artifact" }],
      outputs: [{ name: "qaReport", type: "qa-report" }],
      requiresReview: true,
    },
    {
      id: "step-8",
      type: "export",
      name: "Final Export",
      description: "Deliver final exported film artifact to export directory.",
      inputs: [{ name: "step-7.qaReport", type: "qa-report" }],
      outputs: [{ name: "exportPath", type: "export-artifact" }],
    },
  ],
};

export interface CreatePipelineRunOptions {
  compositionTarget?: PipelineCompositionTarget;
  storyId?: string;
  storyPlanId?: string;
  assetIds?: string[];
  narration?: PipelineInputSnapshot["narration"];
  exportFormat?: "mp4" | "json" | "otio";
  exportProfileId?: string;
  customParams?: Record<string, unknown>;
}

export interface PipelineServiceCallCounters {
  ttsCalls: number;
  motionCalls: number;
  renderCalls: number;
  qaCalls: number;
  composeCalls: number;
}

export class PipelineService {
  private readonly recipes = new Map<string, PipelineRecipe>();
  private readonly runs = new Map<string, PipelineRun>();
  private readonly abortControllers = new Map<string, AbortController>();
  private heavyLock: Promise<void> = Promise.resolve();

  private serviceCallCounters: PipelineServiceCallCounters = {
    ttsCalls: 0,
    motionCalls: 0,
    renderCalls: 0,
    qaCalls: 0,
    composeCalls: 0,
  };

  constructor(private readonly app: OpenFilmApplication) {
    this.registerRecipe(guidedStoryToVideoRecipe);
  }

  getServiceCallCounters(): PipelineServiceCallCounters {
    return { ...this.serviceCallCounters };
  }

  resetServiceCallCounters(): void {
    this.serviceCallCounters = {
      ttsCalls: 0,
      motionCalls: 0,
      renderCalls: 0,
      qaCalls: 0,
      composeCalls: 0,
    };
  }

  /**
   * Checks if a catalog asset is referenced by any pipeline run or artifact.
   * Referenced assets are protected from accidental pruning or deletion.
   */
  isAssetReferencedByPipeline(assetId: string): boolean {
    for (const run of this.runs.values()) {
      if (run.inputSnapshot.assetIds.includes(assetId)) {
        return true;
      }
      if (
        run.inputSnapshot.narration?.type === "voice-import" &&
        run.inputSnapshot.narration.assetId === assetId
      ) {
        return true;
      }
      for (const art of run.artifacts) {
        if (art.metadata?.assetId === assetId) {
          return true;
        }
      }
    }
    return false;
  }

  registerRecipe(recipe: PipelineRecipe): void {
    const validated = validatePipelineRecipe(recipe);
    this.recipes.set(validated.id, validated);
  }

  listRecipes(): PipelineRecipe[] {
    return Array.from(this.recipes.values());
  }

  getRecipe(recipeId: string): PipelineRecipe {
    const recipe = this.recipes.get(recipeId);
    if (!recipe) {
      throw new Error(`Pipeline recipe not found: '${recipeId}'.`);
    }
    return recipe;
  }

  /** Read pipeline runs from project cache on startup or reopen. */
  async init(): Promise<void> {
    try {
      const cachePath = await safeProjectCachePath(
        this.app.directory,
        "pipeline-runs.json",
      );
      const content = await readFile(cachePath, "utf8");
      const list = JSON.parse(content) as unknown[];
      if (Array.isArray(list)) {
        for (const item of list) {
          try {
            const run = validatePipelineRun(item);
            // Reconcile owner state on startup:
            // Do NOT mark another active process dead simply because the UI reopened!
            for (const attempt of run.stepAttempts) {
              if (attempt.status === "running" && attempt.owner) {
                const state = reviewOwnerState(attempt.owner);
                if (state === "dead") {
                  attempt.status = "failed";
                  attempt.error = {
                    message:
                      "Execution worker process terminated unexpectedly.",
                    code: "WORKER_DEAD",
                  };
                  if (run.status === "running") {
                    run.status = "failed";
                  }
                }
              }
            }
            this.runs.set(run.id, run);
          } catch {
            // Ignore malformed run entries
          }
        }
      }
    } catch {
      // File does not exist yet or is empty
    }
  }

  private async persistRuns(): Promise<void> {
    try {
      const cachePath = await safeProjectCachePath(
        this.app.directory,
        "pipeline-runs.json",
      );
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(
        cachePath,
        JSON.stringify(Array.from(this.runs.values()), null, 2),
        "utf8",
      );
    } catch {
      // Persistence error in read-only environment
    }
  }

  getCurrentProjectRevision(): string {
    return savedScriptProjectIdentity(this.app.project);
  }

  /** Pure read-only status query. Polling this method never spawns jobs or changes state. */
  getRun(runId: string): PipelineRun {
    const run = this.runs.get(runId);
    if (!run) {
      throw new Error(`Pipeline run not found: '${runId}'.`);
    }
    // Check if external modifications to project revision make this run outdated
    const projectRev = this.getCurrentProjectRevision();
    run.freshness = isRunOutdated(run, projectRev) ? "outdated" : "current";
    return run;
  }

  /** Pure read-only list. */
  listRuns(): PipelineRun[] {
    const projectRev = this.getCurrentProjectRevision();
    return Array.from(this.runs.values()).map((run) => {
      run.freshness = isRunOutdated(run, projectRev) ? "outdated" : "current";
      return run;
    });
  }

  /** Creates a brand new pipeline run with an immutable input snapshot. */
  async createRun(
    recipeId: string,
    options: CreatePipelineRunOptions = {},
  ): Promise<PipelineRun> {
    const compositionTarget = validatePipelineCompositionTarget(
      options.compositionTarget,
    );
    if (compositionTarget.mode === "resolve") {
      const state = new TimelineEditor(this.app).get(
        compositionTarget.compositionId,
      );
      if (
        state.revision !== compositionTarget.baseRevision ||
        state.story.id !== (options.storyId ?? this.app.project.stories[0]?.id)
      )
        throw new Error("The resolve target revision or story changed.");
    }
    const recipe = this.getRecipe(recipeId);
    const projectRev = this.getCurrentProjectRevision();

    const rawSnapshot: Omit<PipelineInputSnapshot, "inputDigest"> = {
      compositionTarget: validatePipelineCompositionTarget(
        options.compositionTarget ?? { version: 1, mode: "new-cut" },
      ),
      projectRevision: projectRev,
      storyId: options.storyId ?? this.app.project.stories[0]?.id,
      storyPlanId: options.storyPlanId,
      assetIds: options.assetIds ?? [],
      narration: options.narration ?? { type: "none" },
      exportFormat: options.exportFormat ?? "mp4",
      exportProfileId: options.exportProfileId,
      customParams: options.customParams,
    };

    const inputSnapshot: PipelineInputSnapshot = structuredClone({
      ...rawSnapshot,
      inputDigest: computeInputSnapshotDigest(rawSnapshot),
    });

    const runId = `run_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const now = new Date().toISOString();

    const stepAttempts: PipelineStepAttempt[] = recipe.steps.map((step) => ({
      stepId: step.id,
      attemptNumber: 1,
      status: "pending",
    }));

    const run: PipelineRun = {
      schemaVersion: "1.0.0",
      id: runId,
      recipeId: recipe.id,
      recipeVersion: recipe.version,
      projectId: this.app.project.id,
      inputSnapshot,
      expectedRevision: projectRev,
      status: "idle",
      freshness: "current",
      currentStepIndex: 0,
      stepAttempts,
      receipts: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now,
    };

    this.runs.set(run.id, run);
    await this.persistRuns();
    return run;
  }

  /** Collects concrete consumed inputs for a step to determine cache validity. */
  async getStepConsumedInputs(
    step: PipelineStepDefinition,
    runInputs: PipelineInputSnapshot,
  ): Promise<Record<string, unknown>> {
    switch (step.type) {
      case "story-plan-select": {
        const storyId = runInputs.storyId ?? this.app.project.stories[0]?.id;
        const story = this.app.project.stories.find((s) => s.id === storyId);
        return {
          storyId: story?.id ?? null,
          storyTitle: story?.title ?? null,
          beats:
            story?.beats.map((b) => ({
              id: b.id,
              title: b.title,
              intent: b.intent ?? null,
              candidateAssetIds: [...(b.candidateAssetIds ?? [])].sort(),
            })) ?? [],
          assetIds: [...runInputs.assetIds].sort(),
        };
      }

      case "scene-prepare": {
        const assetContentHashes: Record<string, string> = {};
        for (const assetId of runInputs.assetIds) {
          const asset = this.app.catalog.getAsset(assetId);
          assetContentHashes[assetId] = asset?.contentHash ?? "missing";
        }
        const motionList = this.app.motionGeneration?.list?.() ?? [];
        const remoteMotionAvailable = motionList.some(
          (m: { execution?: string }) => m.execution === "remote",
        );
        return {
          assetIds: [...runInputs.assetIds].sort(),
          assetContentHashes,
          photoDepthMode: "standard-hold",
          remoteMotionStatus: remoteMotionAvailable
            ? "available"
            : "unavailable",
          adapterVersion: "1.0.0",
        };
      }

      case "narration": {
        const narration = runInputs.narration;
        let audioContentHash: string | null = null;
        if (narration.type === "voice-import") {
          const asset = this.app.catalog.getAsset(narration.assetId);
          audioContentHash = asset?.contentHash ?? "missing";
        }
        const story = this.app.project.stories.find(
          (s) =>
            s.id === (runInputs.storyId ?? this.app.project.stories[0]?.id),
        );
        const scriptText =
          (runInputs.customParams?.scriptText as string) ??
          story?.beats.map((b) => b.intent ?? b.title).join(" ") ??
          "";
        return {
          narrationType: narration.type,
          audioAssetId:
            narration.type === "voice-import" ? narration.assetId : null,
          audioContentHash,
          providerId:
            narration.type === "configured-tts" ? narration.providerId : null,
          voice:
            narration.type === "configured-tts"
              ? (narration.voice ?? "default")
              : null,
          speechConsent:
            narration.type === "configured-tts"
              ? Boolean(narration.speechConsent)
              : true,
          scriptText,
          adapterVersion: "1.0.0",
        };
      }

      case "timing-captions": {
        const story = this.app.project.stories.find(
          (s) =>
            s.id === (runInputs.storyId ?? this.app.project.stories[0]?.id),
        );
        let audioDuration = 0;
        let audioAssetId: string | null = null;
        if (runInputs.narration.type === "voice-import") {
          const asset = this.app.catalog.getAsset(runInputs.narration.assetId);
          audioDuration = asset?.duration ?? 0;
          audioAssetId = asset?.id ?? null;
        }
        const subtitleText =
          (runInputs.customParams?.subtitleText as string) ??
          story?.beats.map((b) => b.title).join(" | ") ??
          "";
        const subtitleStyle = (runInputs.customParams?.subtitleStyle as Record<
          string,
          unknown
        >) ?? {
          fontSize: 24,
          fontColor: "#ffffff",
        };
        const fontFamily =
          (runInputs.customParams?.fontFamily as string) ?? "Inter";
        return {
          narrationType: runInputs.narration.type,
          audioAssetId,
          audioDuration,
          targetDuration: story?.targetDuration ?? 30,
          subtitleText,
          subtitleStyle,
          fontFamily,
        };
      }

      case "composition-adopt": {
        const story = this.app.project.stories.find(
          (s) =>
            s.id === (runInputs.storyId ?? this.app.project.stories[0]?.id),
        );
        const subtitleText =
          (runInputs.customParams?.subtitleText as string) ?? "";
        return {
          storyId: story?.id ?? null,
          beats:
            story?.beats.map((b) => ({
              id: b.id,
              title: b.title,
              candidateAssetIds: [...(b.candidateAssetIds ?? [])].sort(),
            })) ?? [],
          subtitleText,
          assetIds: [...runInputs.assetIds].sort(),
          compositionRules: "solver-v1",
          compositionTarget: runInputs.compositionTarget ?? {
            version: 1,
            mode: "new-cut",
          },
          ...(runInputs.compositionTarget?.mode === "resolve"
            ? {
                pinDigest: this.pinDigest(
                  runInputs.compositionTarget.compositionId,
                ),
              }
            : {}),
        };
      }

      case "render": {
        const story = this.app.project.stories.find(
          (s) =>
            s.id === (runInputs.storyId ?? this.app.project.stories[0]?.id),
        );
        const subtitleText =
          (runInputs.customParams?.subtitleText as string) ?? "";
        const aspectRatio =
          (runInputs.customParams?.aspectRatio as string) ?? "16:9";
        const fontFamily =
          (runInputs.customParams?.fontFamily as string) ?? "Inter";
        const assetContentHashes: Record<string, string> = {};
        for (const assetId of runInputs.assetIds) {
          const asset = this.app.catalog.getAsset(assetId);
          assetContentHashes[assetId] = asset?.contentHash ?? "missing";
        }
        return {
          storyId: story?.id ?? null,
          subtitleText,
          aspectRatio,
          dimensions: this.app.project.settings,
          assetContentHashes,
          fontFamily,
          rendererVersion: RENDERER_VERSION,
        };
      }

      case "visual-qa": {
        const aspectRatio =
          (runInputs.customParams?.aspectRatio as string) ?? "16:9";
        return {
          storyId: runInputs.storyId ?? null,
          aspectRatio,
          qaRulesVersion: "1.0.0",
        };
      }

      case "export": {
        const format = runInputs.exportFormat ?? "mp4";
        const exportProfileId = runInputs.exportProfileId ?? "default-1080p";
        const aspectRatio =
          (runInputs.customParams?.aspectRatio as string) ?? "16:9";
        return {
          format,
          exportProfileId,
          aspectRatio,
        };
      }

      default:
        return {};
    }
  }

  /** Verify the original report, including findings, sources and its separate QA render. */
  private async reviewedReport(
    run: PipelineRun,
    signal?: AbortSignal,
  ): Promise<VisualQaReport> {
    const qa = run.artifacts.findLast((item) => item.kind === "qa-report");
    const preview = run.artifacts.findLast(
      (item) => item.kind === "preview-video",
    );
    const reportId = qa?.metadata?.reportId;
    const review = run.stepAttempts.find(
      (step) => step.stepId === qa?.stepId,
    )?.reviewRecord;
    if (
      !qa ||
      !preview?.outputHash ||
      qa.metadata?.previewSha256 !== preview.outputHash ||
      qa.metadata.projectRevisionSha256 !==
        digest(this.getCurrentProjectRevision()) ||
      typeof reportId !== "string"
    )
      throw new StaleReviewError();

    const report = await this.app.visualQa.readReport(reportId, {
      verifyOutput: true,
      signal,
    });
    checkAbort(signal);
    if (
      !report ||
      report.status !== "complete" ||
      !report.output ||
      report.id !== reportId ||
      report.projectId !== run.projectId ||
      report.compositionId !==
        run.stepAttempts.find((s) => s.stepId === "step-5")?.outputs
          ?.compositionId ||
      report.output.sha256 !== qa.metadata.outputSha256 ||
      report.sources.some((source) => {
        const current = this.app.catalog.getAsset(source.assetId);
        return (
          !current ||
          (current.contentHash && current.contentHash !== source.sha256)
        );
      }) ||
      (report.issues.length > 0 &&
        (review?.reportSha256 !== qa.outputHash ||
          !["accepted", "skipped"].includes(review?.decision ?? ""))) ||
      digest(report) !== qa.outputHash ||
      isRunOutdated(run, this.getCurrentProjectRevision())
    )
      throw new StaleReviewError();
    return report;
  }

  /**
   * Verifies that a cached artifact from a previous run is strictly valid:
   * non-empty on disk, matches size/hash, referenced assets exist in catalog, and required consent is held.
   */
  async verifyArtifactForReuse(
    step: PipelineStepDefinition,
    baseRun: PipelineRun,
    currentSignature: string,
    runInputs: PipelineInputSnapshot,
    signal?: AbortSignal,
  ): Promise<{
    ok: boolean;
    reason: string;
    artifact?: PipelineArtifactRecord;
  }> {
    const attempt = baseRun.stepAttempts.find((s) => s.stepId === step.id);
    if (!attempt) {
      return {
        ok: false,
        reason: `Step '${step.id}' was not found in previous run.`,
      };
    }
    if (attempt.status !== "succeeded") {
      return {
        ok: false,
        reason: `Previous run step was not successful (status: '${attempt.status}').`,
      };
    }
    if (attempt.inputSignature && attempt.inputSignature !== currentSignature) {
      return { ok: false, reason: "Consumed input signature changed." };
    }

    // Verify referenced source assets exist in catalog
    for (const assetId of runInputs.assetIds) {
      const asset = this.app.catalog.getAsset(assetId);
      if (!asset) {
        return {
          ok: false,
          reason: `Referenced asset '${assetId}' was removed from catalog.`,
        };
      }
    }

    // Verify narration voice asset exists if voice-import
    if (runInputs.narration.type === "voice-import") {
      const asset = this.app.catalog.getAsset(runInputs.narration.assetId);
      if (!asset) {
        return {
          ok: false,
          reason: `Narration voice asset '${runInputs.narration.assetId}' was removed from catalog.`,
        };
      }
    }

    // Verify consent for configured-tts
    if (
      runInputs.narration.type === "configured-tts" &&
      step.type === "narration"
    ) {
      if (!runInputs.narration.speechConsent) {
        return {
          ok: false,
          reason: "External TTS speech consent is required.",
        };
      }
    }

    const artifact = baseRun.artifacts.findLast((a) => a.stepId === step.id);
    // Files from releases without a digest are cache misses, even at the same size.
    if (step.type === "render" || step.type === "export") {
      if (isRunOutdated(baseRun, this.getCurrentProjectRevision()))
        return {
          ok: false,
          reason: "The saved project changed since rendering.",
        };
      const kind = step.type === "render" ? "preview-video" : "export-file";
      if (
        artifact?.kind !== kind ||
        !artifact.outputHash ||
        !artifact.sizeBytes
      )
        return { ok: false, reason: "Missing pipeline output evidence." };
      try {
        const file = await inspectOutput(this.app.directory, artifact, signal);
        if (file.outputHash !== artifact.outputHash)
          return {
            ok: false,
            reason: "Pipeline output hash mismatch (corrupted cache).",
          };
      } catch {
        return { ok: false, reason: "Missing or corrupted pipeline output." };
      }
    } else if (step.type === "visual-qa") {
      try {
        await this.reviewedReport(baseRun, signal);
      } catch {
        return {
          ok: false,
          reason: "Visual QA evidence changed or is unavailable.",
        };
      }
    }

    return {
      ok: true,
      reason: `Inputs unchanged; verified artifact from run '${baseRun.id}'.`,
      artifact,
    };
  }

  /**
   * Previews the impact of current draft and input modifications against a base run.
   * Reports rerun, reuse, needs-review, or unavailable status for each pipeline step.
   */
  async analyzeChangeImpact(
    recipeId: string,
    options: CreatePipelineRunOptions & { baseRunId?: string } = {},
  ): Promise<PipelineChangeImpactReport> {
    const recipe = this.getRecipe(recipeId);
    const projectRev = this.getCurrentProjectRevision();

    // Resolve base run
    let baseRun: PipelineRun | undefined;
    if (options.baseRunId) {
      baseRun = this.runs.get(options.baseRunId);
    } else {
      const allRuns = Array.from(this.runs.values()).filter(
        (r) => r.recipeId === recipeId,
      );
      baseRun =
        allRuns.filter((r) => r.status === "succeeded").pop() ??
        allRuns[allRuns.length - 1];
    }

    const rawSnapshot: Omit<PipelineInputSnapshot, "inputDigest"> = {
      compositionTarget: validatePipelineCompositionTarget(
        options.compositionTarget ?? { version: 1, mode: "new-cut" },
      ),
      projectRevision: projectRev,
      storyId: options.storyId ?? this.app.project.stories[0]?.id,
      storyPlanId: options.storyPlanId,
      assetIds: options.assetIds ?? [],
      narration: options.narration ?? { type: "none" },
      exportFormat: options.exportFormat ?? "mp4",
      exportProfileId: options.exportProfileId,
      customParams: options.customParams,
    };
    const currentSnapshot: PipelineInputSnapshot = {
      ...rawSnapshot,
      inputDigest: computeInputSnapshotDigest(rawSnapshot),
    };

    const stepsImpact: StepChangeImpact[] = [];
    let reusableCount = 0;
    let rerunCount = 0;
    let needsReviewCount = 0;
    let unavailableCount = 0;

    for (const step of recipe.steps) {
      const consumedInputs = await this.getStepConsumedInputs(
        step,
        currentSnapshot,
      );
      const currentSig = computeStepConsumedSignature(
        step.type,
        consumedInputs,
      );

      if (!baseRun) {
        const isReview = Boolean(step.requiresReview);
        stepsImpact.push({
          stepId: step.id,
          stepType: step.type,
          stepName: step.name,
          status: isReview ? "needs-review" : "rerun",
          reason: "Initial run; no previous execution artifact exists.",
          inputsChanged: Object.keys(consumedInputs),
          currentSignature: currentSig,
        });
        if (isReview) needsReviewCount++;
        else rerunCount++;
        continue;
      }

      const baseAttempt = baseRun.stepAttempts.find(
        (s) => s.stepId === step.id,
      );
      const baseSig = baseAttempt?.inputSignature;

      // A replacement cut, preview or QA decision invalidates the exact
      // evidence consumed downstream, even if local options did not change.
      const upstreamChanged =
        ["render", "visual-qa", "export"].includes(step.type) &&
        step.inputs.some((input) =>
          stepsImpact.some(
            (prior) =>
              prior.stepId === input.name.split(".")[0] &&
              prior.status !== "reuse",
          ),
        );
      if (
        !upstreamChanged &&
        baseSig &&
        baseSig === currentSig &&
        baseAttempt?.status === "succeeded"
      ) {
        const verification = await this.verifyArtifactForReuse(
          step,
          baseRun,
          currentSig,
          currentSnapshot,
        );
        if (verification.ok) {
          stepsImpact.push({
            stepId: step.id,
            stepType: step.type,
            stepName: step.name,
            status: "reuse",
            reason: verification.reason,
            reusableArtifactId: verification.artifact?.id,
            reusableRunId: baseRun.id,
            inputsChanged: [],
            currentSignature: currentSig,
            baseSignature: baseSig,
          });
          reusableCount++;
        } else {
          stepsImpact.push({
            stepId: step.id,
            stepType: step.type,
            stepName: step.name,
            status: step.requiresReview ? "needs-review" : "rerun",
            reason: verification.reason,
            inputsChanged: ["artifact-invalidated"],
            currentSignature: currentSig,
            baseSignature: baseSig,
          });
          if (step.requiresReview) needsReviewCount++;
          else rerunCount++;
        }
      } else {
        const inputsChanged: string[] = [];
        if (baseAttempt?.inputs) {
          for (const [k, v] of Object.entries(consumedInputs)) {
            if (JSON.stringify(baseAttempt.inputs[k]) !== JSON.stringify(v)) {
              inputsChanged.push(k);
            }
          }
        } else {
          inputsChanged.push(...Object.keys(consumedInputs));
        }

        if (step.type === "scene-prepare") {
          const motionList = this.app.motionGeneration?.list?.() ?? [];
          const hasRemote = motionList.some(
            (m: { execution?: string }) => m.execution === "remote",
          );
          if (
            !hasRemote &&
            currentSnapshot.customParams?.requireRemoteMotion === true
          ) {
            stepsImpact.push({
              stepId: step.id,
              stepType: step.type,
              stepName: step.name,
              status: "unavailable",
              reason: "Remote motion provider is unavailable.",
              inputsChanged,
              currentSignature: currentSig,
              baseSignature: baseSig,
            });
            unavailableCount++;
            continue;
          }
        }

        if (step.requiresReview) {
          stepsImpact.push({
            stepId: step.id,
            stepType: step.type,
            stepName: step.name,
            status: "needs-review",
            reason: `Consumed inputs changed (${inputsChanged.length > 0 ? inputsChanged.join(", ") : "upstream"}); requires reviewer inspection.`,
            inputsChanged,
            currentSignature: currentSig,
            baseSignature: baseSig,
          });
          needsReviewCount++;
        } else {
          stepsImpact.push({
            stepId: step.id,
            stepType: step.type,
            stepName: step.name,
            status: "rerun",
            reason: `Consumed inputs changed (${inputsChanged.length > 0 ? inputsChanged.join(", ") : "upstream"}).`,
            inputsChanged,
            currentSignature: currentSig,
            baseSignature: baseSig,
          });
          rerunCount++;
        }
      }
    }

    let renderMode: "incremental" | "full-render-fallback" = "incremental";
    let renderFallbackReason: string | undefined = undefined;
    const renderStep = stepsImpact.find((s) => s.stepId === "step-6");
    if (renderStep && renderStep.status !== "reuse") {
      renderMode = "full-render-fallback";
      renderFallbackReason =
        "Renderer requires full composition rasterization; in-place MP4 frame patching is not supported.";
    }

    const report: PipelineChangeImpactReport = {
      schemaVersion: "1.0.0",
      recipeId,
      baseRunId: baseRun?.id,
      projectRevision: projectRev,
      steps: stepsImpact,
      summary: {
        totalSteps: recipe.steps.length,
        reusableSteps: reusableCount,
        rerunSteps: rerunCount,
        needsReviewSteps: needsReviewCount,
        unavailableSteps: unavailableCount,
      },
      renderMode,
      renderFallbackReason,
      createdAt: new Date().toISOString(),
    };

    return validateChangeImpactReport(report);
  }

  /**
   * Creates a new incremental run reusing verified artifacts from a previous run.
   * Preserves previous runs, receipts, and artifacts immutably.
   */
  async createIncrementalRun(
    recipeId: string,
    options: CreatePipelineRunOptions & {
      baseRunId?: string;
      impactReport?: PipelineChangeImpactReport;
    } = {},
  ): Promise<PipelineRun> {
    const recipe = this.getRecipe(recipeId);
    const prior = options.impactReport;
    if (
      prior &&
      (prior.recipeId !== recipeId ||
        (options.baseRunId !== undefined &&
          prior.baseRunId !== options.baseRunId) ||
        isImpactReportStale(prior, this.getCurrentProjectRevision()))
    )
      throw new Error(
        "Impact report is stale. Analyze the current revision again.",
      );

    // A client-supplied impact report is advisory. Files and options may
    // have changed since it was displayed without a project revision change.
    const impactReport = await this.analyzeChangeImpact(recipeId, {
      ...options,
      baseRunId: options.baseRunId ?? prior?.baseRunId,
    });
    if (isImpactReportStale(impactReport, this.getCurrentProjectRevision()))
      throw new Error(
        "Impact report is stale. Analyze the current revision again.",
      );

    // Create a new run with fresh snapshot and current expectedRevision
    const newRun = await this.createRun(recipeId, options);

    if (impactReport.baseRunId) {
      const baseRun = this.getRun(impactReport.baseRunId);
      for (let i = 0; i < recipe.steps.length; i++) {
        const step = recipe.steps[i]!;
        const stepImpact = impactReport.steps.find((s) => s.stepId === step.id);
        if (stepImpact && stepImpact.status === "reuse") {
          const baseAttempt = baseRun.stepAttempts.find(
            (s) => s.stepId === step.id,
          );
          const newAttempt = newRun.stepAttempts[i]!;

          newAttempt.status = "succeeded";
          newAttempt.inputs = structuredClone(baseAttempt?.inputs);
          newAttempt.outputs = structuredClone(baseAttempt?.outputs);
          newAttempt.reviewRecord = structuredClone(baseAttempt?.reviewRecord);
          newAttempt.inputSignature = stepImpact.currentSignature;
          newAttempt.reuseSource = {
            runId: baseRun.id,
            stepId: step.id,
            reason: stepImpact.reason,
          };
          newAttempt.completedAt = new Date().toISOString();

          // Clone artifacts from base run
          const baseArtifacts = baseRun.artifacts.filter(
            (a) => a.stepId === step.id,
          );
          for (const baseArt of baseArtifacts) {
            newRun.artifacts.push({
              ...baseArt,
              id: `art_${randomUUID().slice(0, 8)}`,
              inputSignature: stepImpact.currentSignature,
              metadata: {
                ...baseArt.metadata,
                reusedFromRun: baseRun.id,
                reusedFromArtifact: baseArt.id,
              },
            });
          }

          // Preserve receipt if step had one
          const baseReceipt = baseRun.receipts.find(
            (r) => r.stepId === step.id,
          );
          if (baseReceipt) {
            newRun.receipts.push({ ...baseReceipt });
          }
        }
      }
    }

    // Advance currentStepIndex to the first step not succeeded
    const firstPendingIdx = newRun.stepAttempts.findIndex(
      (s) => s.status !== "succeeded",
    );
    newRun.currentStepIndex =
      firstPendingIdx === -1 ? recipe.steps.length : firstPendingIdx;

    await this.persistRuns();
    return newRun;
  }

  private resetMediaSteps(run: PipelineRun, first: number): void {
    const replaced = new Set<string>();
    for (let index = first; index < run.stepAttempts.length; index++) {
      const previous = run.stepAttempts[index]!;
      replaced.add(previous.stepId);
      run.stepAttempts[index] = {
        stepId: previous.stepId,
        attemptNumber: previous.attemptNumber + (previous.startedAt ? 1 : 0),
        status: "pending",
      };
    }
    run.artifacts = run.artifacts.filter((item) => !replaced.has(item.stepId));
    run.currentStepIndex = Math.min(first, run.currentStepIndex);
  }

  /** Fully reused runs can sit idle or be reopened before the user starts them. */
  private async recheckReusedDelivery(
    run: PipelineRun,
    recipe: PipelineRecipe,
    signal: AbortSignal,
  ) {
    if (
      !recipe.steps.some(
        (step, index) =>
          step.type === "export" && run.stepAttempts[index]?.reuseSource,
      )
    )
      return;
    for (const [index, step] of recipe.steps.entries()) {
      if (!["render", "visual-qa", "export"].includes(step.type)) continue;
      const attempt = run.stepAttempts[index]!;
      checkAbort(signal);
      const result = await this.verifyArtifactForReuse(
        step,
        run,
        attempt.inputSignature ?? "",
        run.inputSnapshot,
        signal,
      );
      checkAbort(signal);
      if (!result.ok) {
        this.resetMediaSteps(run, index);
        return;
      }
    }
  }

  /** Starts or resumes execution of a run. */
  async startRun(
    runId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<PipelineRun> {
    const run = this.getRun(runId);
    const recipe = this.getRecipe(run.recipeId);

    if (run.status === "succeeded") {
      return run;
    }

    // Check freshness: if project was modified externally, warn or update freshness
    const projectRev = this.getCurrentProjectRevision();
    if (isRunOutdated(run, projectRev)) {
      run.freshness = "outdated";
      // We still allow user to run or retry if explicitly instructed, but track status
    }

    const abortController = new AbortController();
    this.abortControllers.set(run.id, abortController);

    const mergedSignal = options.signal
      ? AbortSignal.any([options.signal, abortController.signal])
      : abortController.signal;

    run.status = "running";
    run.updatedAt = new Date().toISOString();
    await this.persistRuns();

    // Heavy operations serialize with concurrency = 1
    const execute = async () => {
      try {
        await this.recheckReusedDelivery(run, recipe, mergedSignal);
        checkAbort(mergedSignal);
        for (let idx = run.currentStepIndex; idx < recipe.steps.length; idx++) {
          checkAbort(mergedSignal);
          run.currentStepIndex = idx;
          const step = recipe.steps[idx]!;
          const attempt = run.stepAttempts[idx]!;

          // If step was already marked succeeded via incremental reuse, skip execution!
          if (attempt.status === "succeeded") {
            continue;
          }

          attempt.status = "running";
          attempt.owner = createReviewOwner();
          attempt.startedAt = new Date().toISOString();
          run.updatedAt = new Date().toISOString();
          await this.persistRuns();

          // Execute step logic
          const stepResult = await this.executeStep(step, run, mergedSignal);
          checkAbort(mergedSignal);

          attempt.outputs = stepResult.outputs;
          attempt.completedAt = new Date().toISOString();

          // If step created artifacts, attach them
          if (stepResult.artifacts) {
            run.artifacts.push(...stepResult.artifacts);
          }

          // If step created an adoption receipt, advance expected revision
          if (stepResult.receipt) {
            run.receipts.push(stepResult.receipt);
            run.expectedRevision = stepResult.receipt.producedRevision;
          }

          // Check if step requires human review before advancing
          if (step.requiresReview && !stepResult.skipReview) {
            attempt.status = "waiting-review";
            run.status = "waiting-review";
            run.updatedAt = new Date().toISOString();
            await this.persistRuns();
            // Waiting review does NOT hold locks or background processes
            return run;
          }

          attempt.status = "succeeded";
          run.updatedAt = new Date().toISOString();
          await this.persistRuns();
        }

        run.status = "succeeded";
        run.updatedAt = new Date().toISOString();
        await this.persistRuns();
        return run;
      } catch (err: unknown) {
        if (mergedSignal.aborted) {
          const attempt = run.stepAttempts[run.currentStepIndex];
          if (attempt) attempt.status = "cancelled";
          run.status = "cancelled";
        } else if (err instanceof StaleReviewError) {
          // A failed publication must not leave an accepted, reusable review.
          const reviewIndex = recipe.steps.findIndex(
            (step) => step.type === "visual-qa",
          );
          const review =
            run.stepAttempts[reviewIndex] ??
            run.stepAttempts[run.currentStepIndex]!;
          const current = run.stepAttempts[run.currentStepIndex]!;
          current.status = "pending";
          review.status = "failed";
          review.reviewRecord = undefined;
          review.error = { code: "STALE_REVIEW", message: err.message };
          if (reviewIndex >= 0) run.currentStepIndex = reviewIndex;
          run.status = "failed";
          run.freshness = isRunOutdated(run, this.getCurrentProjectRevision())
            ? "outdated"
            : "current";
        } else {
          const attempt = run.stepAttempts[run.currentStepIndex];
          if (attempt) {
            attempt.status = "failed";
            attempt.error = {
              message: (err as Error)?.message ?? "Step execution failed.",
              detail: String(err),
            };
          }
          run.status = "failed";
        }
        run.updatedAt = new Date().toISOString();
        await this.persistRuns();
        return run;
      } finally {
        this.abortControllers.delete(run.id);
      }
    };

    // Serialize through heavy lock
    const currentLock = this.heavyLock;
    let releaseLock: () => void = () => {};
    this.heavyLock = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await currentLock;
    try {
      return await execute();
    } finally {
      releaseLock();
    }
  }

  /** Cancel an active run; abort signal propagates to child work and late results are discarded. */
  async cancelRun(runId: string): Promise<PipelineRun> {
    const run = this.getRun(runId);
    const controller = this.abortControllers.get(runId);
    if (controller) {
      controller.abort();
    }
    if (run.status === "running" || run.status === "waiting-review") {
      run.status = "cancelled";
      const attempt = run.stepAttempts[run.currentStepIndex];
      if (attempt && attempt.status === "running") {
        attempt.status = "cancelled";
      }
      run.updatedAt = new Date().toISOString();
      await this.persistRuns();
    }
    return run;
  }

  /** Submit review decision for a step currently in 'waiting-review'. */
  async submitReview(
    runId: string,
    stepId: string,
    decision: "accepted" | "rejected" | "skipped",
    reviewData?: { notes?: string; adjustedOutputs?: Record<string, unknown> },
  ): Promise<PipelineRun> {
    const run = this.getRun(runId);
    const stepIdx = run.stepAttempts.findIndex((s) => s.stepId === stepId);
    if (stepIdx === -1) {
      throw new Error(`Step '${stepId}' not found in run.`);
    }
    const attempt = run.stepAttempts[stepIdx]!;
    if (
      run.status !== "waiting-review" ||
      run.currentStepIndex !== stepIdx ||
      attempt.status !== "waiting-review"
    ) {
      throw new Error(
        `Step '${stepId}' is not in 'waiting-review' (current status: '${attempt.status}').`,
      );
    }

    const qa = run.artifacts.findLast(
      (item) => item.stepId === stepId && item.kind === "qa-report",
    );
    if (
      decision !== "rejected" &&
      qa &&
      (run.freshness !== "current" || !qa.outputHash)
    ) {
      attempt.status = "failed";
      attempt.error = {
        code: "STALE_REVIEW",
        message: new StaleReviewError().message,
      };
      run.status = "failed";
      run.updatedAt = new Date().toISOString();
      await this.persistRuns();
      return run;
    }
    const reviewRecord: PipelineReviewRecord = {
      stepId,
      decision,
      reviewedAt: new Date().toISOString(),
      ...(qa?.outputHash ? { reportSha256: qa.outputHash } : {}),
      notes: reviewData?.notes,
      adjustedOutputs: reviewData?.adjustedOutputs,
    };
    attempt.reviewRecord = reviewRecord;

    if (decision === "accepted" || decision === "skipped") {
      attempt.status = decision === "accepted" ? "succeeded" : "skipped";
      run.currentStepIndex = stepIdx + 1;
      run.status = "idle";
      run.updatedAt = new Date().toISOString();
      await this.persistRuns();

      // Automatically resume remaining steps
      return this.startRun(runId);
    } else {
      attempt.status = "failed";
      attempt.error = {
        message: `Step rejected by reviewer: ${reviewData?.notes ?? "No reason given."}`,
        code: "REVIEW_REJECTED",
      };
      run.status = "failed";
      run.updatedAt = new Date().toISOString();
      await this.persistRuns();
      return run;
    }
  }

  /** Retries a failed or cancelled run with the SAME immutable input snapshot. */
  async retryRun(runId: string): Promise<PipelineRun> {
    const run = this.getRun(runId);
    if (run.status !== "failed" && run.status !== "cancelled") {
      throw new Error(
        `Only failed or cancelled runs can be retried (current status: '${run.status}').`,
      );
    }

    // Never retry a stale review as an export-only operation. Refresh both
    // preview and QA when the same saved edit is still current.
    const attempt = run.stepAttempts[run.currentStepIndex];
    if (attempt?.error?.code === "STALE_REVIEW") {
      if (run.freshness !== "current") return run;
      const renderIndex = this.getRecipe(run.recipeId).steps.findIndex(
        (step) => step.type === "render",
      );
      if (renderIndex < 0) return run;
      this.resetMediaSteps(run, renderIndex);
    } else if (attempt) {
      attempt.status = "pending";
      attempt.attemptNumber++;
      attempt.error = undefined;
    }
    run.status = "idle";
    run.updatedAt = new Date().toISOString();
    await this.persistRuns();

    return this.startRun(runId);
  }

  private pinDigest(compositionId: string): string {
    const composition = this.app.project.timelines.find(
      (c) => c.id === compositionId,
    );
    return createHash("sha256")
      .update(
        JSON.stringify(
          composition
            ? {
                clips: composition.tracks.flatMap((t) =>
                  t.clips
                    .filter((c) => c.userOverrides?.isUserPinned)
                    .map((c) => ({ trackId: t.id, clip: c })),
                ),
                scenes:
                  composition.graphicScenes?.filter(
                    (s) => s.userOverrides?.isUserPinned,
                  ) ?? [],
              }
            : null,
        ),
      )
      .digest("hex");
  }

  /** Step execution engine implementing the 8 canonical steps. */
  private async executeStep(
    step: PipelineStepDefinition,
    run: PipelineRun,
    signal: AbortSignal,
  ): Promise<{
    outputs: Record<string, unknown>;
    artifacts?: PipelineArtifactRecord[];
    receipt?: PipelineRunReceipt;
    skipReview?: boolean;
  }> {
    checkAbort(signal);

    const consumedInputs = await this.getStepConsumedInputs(
      step,
      run.inputSnapshot,
    );
    const inputSignature = computeStepConsumedSignature(
      step.type,
      consumedInputs,
    );
    const attempt = run.stepAttempts.find((s) => s.stepId === step.id);
    if (attempt) {
      attempt.inputs = consumedInputs;
      attempt.inputSignature = inputSignature;
    }

    const stepResult = await (async (): Promise<{
      outputs: Record<string, unknown>;
      artifacts?: PipelineArtifactRecord[];
      receipt?: PipelineRunReceipt;
      skipReview?: boolean;
    }> => {
      switch (step.type) {
        case "story-plan-select": {
          const storyId =
            run.inputSnapshot.storyId ?? this.app.project.stories[0]?.id;
          const story = this.app.project.stories.find((s) => s.id === storyId);
          if (!story) {
            throw new Error(
              `Selected story '${storyId}' not found in project.`,
            );
          }
          const candidateAssetIds =
            run.inputSnapshot.assetIds.length > 0
              ? run.inputSnapshot.assetIds
              : story.beats.flatMap((b) => b.candidateAssetIds ?? []);

          return {
            outputs: {
              storyId: story.id,
              storyTitle: story.title,
              assetIds: candidateAssetIds,
            },
          };
        }

        case "scene-prepare": {
          this.serviceCallCounters.motionCalls++;
          const motionList = this.app.motionGeneration?.list?.() ?? [];
          const remoteMotionAvailable = motionList.some(
            (m: { execution?: string }) => m.execution === "remote",
          );
          const remoteMotionStatus = remoteMotionAvailable
            ? "available"
            : "unavailable";

          const photoDepthFallbacks: Array<{ assetId: string; mode: string }> =
            [];
          for (const assetId of run.inputSnapshot.assetIds) {
            photoDepthFallbacks.push({
              assetId,
              mode: "standard-hold",
            });
          }

          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "scene-prep",
            metadata: {
              photoDepthFallbacks,
              remoteMotionStatus,
            },
          };

          return {
            outputs: {
              scenePrep: true,
              photoDepthFallbacks,
              remoteMotionStatus,
            },
            artifacts: [artifact],
          };
        }

        case "narration": {
          const narration = run.inputSnapshot.narration;

          if (narration.type === "none") {
            return {
              outputs: {
                narrationType: "none",
                audioAssetId: null,
                duration: 0,
              },
              skipReview: true,
            };
          }

          if (narration.type === "voice-import") {
            const asset = this.app.catalog.getAsset(narration.assetId);
            if (!asset) {
              throw new Error(
                `Imported voice asset '${narration.assetId}' not found in catalog.`,
              );
            }
            const artifact: PipelineArtifactRecord = {
              id: `art_${randomUUID().slice(0, 8)}`,
              stepId: step.id,
              kind: "audio-file",
              uri: `asset://${asset.id}`,
              metadata: {
                assetId: asset.id,
                duration: asset.duration ?? 0,
              },
            };
            return {
              outputs: {
                narrationType: "voice-import",
                audioAssetId: asset.id,
                duration: asset.duration ?? 0,
              },
              artifacts: [artifact],
            };
          }

          if (narration.type === "configured-tts") {
            if (
              narration.providerId === "local-audio-mock" ||
              narration.providerId.includes("mock")
            ) {
              throw new Error(
                "Tone mock (local-audio-mock) produces synthetic tone only and cannot masquerade as speech narration. Select real voice import, configured TTS, or 'none'.",
              );
            }

            if (!narration.speechConsent) {
              throw new Error(
                "Configured TTS requires explicit speech generation consent.",
              );
            }

            this.serviceCallCounters.ttsCalls++;

            const artifact: PipelineArtifactRecord = {
              id: `art_${randomUUID().slice(0, 8)}`,
              stepId: step.id,
              kind: "audio-file",
              uri: `tts://${narration.providerId}/${narration.voice ?? "default"}`,
              metadata: {
                providerId: narration.providerId,
                voice: narration.voice ?? "default",
              },
            };

            return {
              outputs: {
                narrationType: "configured-tts",
                providerId: narration.providerId,
                voice: narration.voice ?? "default",
              },
              artifacts: [artifact],
            };
          }

          throw new Error(
            `Unsupported narration option type: '${(narration as { type: string }).type}'.`,
          );
        }

        case "timing-captions": {
          const step3Outputs =
            run.stepAttempts.find((s) => s.stepId === "step-3")?.outputs ?? {};
          const audioDuration = Number(step3Outputs.duration ?? 0);

          const story = this.app.project.stories.find(
            (s) => s.id === run.inputSnapshot.storyId,
          );
          const storyTarget = story?.targetDuration ?? 30;
          const confirmedDuration = Math.max(storyTarget, audioDuration);

          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "timing-result",
            metadata: {
              confirmedDuration,
              audioDuration,
              captionTrackAttached: Boolean(step3Outputs.audioAssetId),
            },
          };

          return {
            outputs: {
              confirmedDuration,
              audioDuration,
              captionTrackAttached: Boolean(step3Outputs.audioAssetId),
            },
            artifacts: [artifact],
          };
        }

        case "composition-adopt": {
          this.serviceCallCounters.composeCalls++;
          const oldRev = this.getCurrentProjectRevision();
          const story = this.app.project.stories.find(
            (s) => s.id === run.inputSnapshot.storyId,
          );
          if (!story) {
            throw new Error("Story not found for composition adoption.");
          }

          const target = run.inputSnapshot.compositionTarget ?? {
            version: 1 as const,
            mode: "new-cut" as const,
          };
          const adoptedId = `pipeline:${run.id}:${createHash("sha256").update(step.id).digest("hex").slice(0, 16)}`;
          const existing =
            target.mode === "new-cut"
              ? this.app.project.timelines.find((c) => c.id === adoptedId)
              : undefined;
          if (!existing && String(oldRev) !== String(run.expectedRevision))
            throw new Error(
              "The project changed after pipeline preparation. Prepare a new run.",
            );
          const baseRevision =
            target.mode === "resolve"
              ? target.baseRevision
              : createHash("sha256")
                  .update(String(run.expectedRevision))
                  .digest("hex");
          let composition;
          if (target.mode === "resolve") {
            if (run.inputSnapshot.customParams?.subtitleText)
              throw new Error(
                "Resolve cannot replace saved captions automatically. Edit captions explicitly.",
              );
            const state = await new TimelineEditor(this.app).resolve(
              target.compositionId,
              {
                baseRevision: target.baseRevision,
                requestId: `pipeline:${run.id}:${step.id}`,
                scope: { kind: "composition" },
                mode: "regenerate",
              },
            );
            if (state.story.id !== story.id)
              throw new Error("The resolve target belongs to another story.");
            composition = state.composition;
          } else {
            composition = existing
              ? structuredClone(existing)
              : this.app.prepareComposition(story.id);
            if (!existing) composition.id = adoptedId;
          }
          const subtitleText = run.inputSnapshot.customParams?.subtitleText as
            string | undefined;
          if (subtitleText && !existing && target.mode === "new-cut") {
            const endMs = Math.max(1, Math.floor(composition.duration * 1000));
            composition.captionTracks = [
              {
                version: 1,
                id: `captions_${randomUUID().slice(0, 8)}`,
                name: "Subtitles",
                style: {
                  version: 1,
                  role: "subtitle",
                  fontSize: 24,
                  fontFamily: "Inter",
                  fontWeight: 400,
                  background: "scrim",
                  position: "bottom",
                  maxWidth: 1000,
                  safeArea: {
                    left: 0.08,
                    right: 0.08,
                    top: 0.08,
                    bottom: 0.12,
                  },
                },
                cues: [
                  {
                    version: 1,
                    id: `cue_${randomUUID().slice(0, 8)}`,
                    startMs: 0,
                    endMs,
                    text: subtitleText,
                    manualRevision: 0,
                    source: { kind: "manual" },
                  },
                ],
              },
            ];
          }
          if (target.mode === "new-cut" && !existing) {
            const previous = this.app.project;
            const candidate = validateProject({
              ...previous,
              timelines: [...previous.timelines, composition],
            });
            if (String(this.getCurrentProjectRevision()) !== String(oldRev))
              throw new Error("The project changed before pipeline adoption.");
            this.app.project = candidate;
            try {
              await this.app.save();
            } catch (error) {
              this.app.project = previous;
              throw error;
            }
          }

          const newRev = this.getCurrentProjectRevision();

          const receipt: PipelineRunReceipt = {
            stepId: step.id,
            action: "composition-adopt",
            sourceRevision: oldRev,
            producedRevision: newRev,
            timestamp: new Date().toISOString(),
          };

          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "rough-cut-composition",
            uri: `composition://${composition.id}`,
            metadata: {
              targetMode: target.mode,
              compositionId: composition.id,
              baseRevision,
              producedRevision: new TimelineEditor(this.app).get(composition.id)
                .revision,
              pinDigest: this.pinDigest(composition.id),
              duration: composition.duration,
            },
          };

          return {
            outputs: {
              compositionId: composition.id,
              duration: composition.duration,
            },
            artifacts: [artifact],
            receipt,
          };
        }

        case "render": {
          this.serviceCallCounters.renderCalls++;
          const step5Outputs =
            run.stepAttempts.find((s) => s.stepId === "step-5")?.outputs ?? {};
          const compositionId = String(step5Outputs.compositionId ?? "");

          // Only the renderer may produce video bytes. Errors and cancellation
          // must reach the run state machine, never become placeholder media.
          const renderPath = await this.app.render(compositionId, { signal });
          checkAbort(signal);

          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "preview-video",
            path: renderPath,
          };

          return {
            outputs: { renderPath },
            artifacts: [artifact],
          };
        }

        case "visual-qa": {
          this.serviceCallCounters.qaCalls++;
          const step5Outputs =
            run.stepAttempts.find((s) => s.stepId === "step-5")?.outputs ?? {};
          const compositionId = String(step5Outputs.compositionId ?? "");

          const preview = run.artifacts.findLast(
            (a) => a.kind === "preview-video",
          );
          const revision = this.getCurrentProjectRevision();
          if (!preview?.outputHash || isRunOutdated(run, revision))
            throw new StaleReviewError();
          const report = await this.app.visualQa.run(compositionId, { signal });
          checkAbort(signal);
          if (report.status !== "complete" || !report.output) {
            throw new Error(
              `Visual QA did not complete with output evidence (${report.status}).`,
            );
          }

          if (
            report.projectId !== run.projectId ||
            report.compositionId !== compositionId ||
            revision !== this.getCurrentProjectRevision()
          )
            throw new StaleReviewError();
          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "qa-report",
            outputHash: digest(report),
            metadata: {
              status: report.status,
              issuesCount: report.issues?.length ?? 0,
              reportId: report.id,
              projectRevisionSha256: digest(revision),
              compositionRevision: report.compositionRevision,
              previewSha256: preview.outputHash,
              outputSha256: report.output.sha256,
            },
          };

          return {
            outputs: {
              reportId: report.id,
              qaStatus: report.status,
              issuesCount: report.issues?.length ?? 0,
            },
            artifacts: [artifact],
            skipReview: (report.issues?.length ?? 0) === 0,
          };
        }

        case "export": {
          const step5Outputs =
            run.stepAttempts.find((s) => s.stepId === "step-5")?.outputs ?? {};
          const compositionId = String(step5Outputs.compositionId ?? "");
          const format = run.inputSnapshot.exportFormat ?? "mp4";

          // Execute this check inside the serialized task, including automatic
          // approvals, explicit skips, reopened runs and export retries.
          const assertCurrent = () => {
            checkAbort(signal);
            if (isRunOutdated(run, this.getCurrentProjectRevision()))
              throw new StaleReviewError();
          };
          assertCurrent();
          const preview = run.artifacts.findLast(
            (a) => a.kind === "preview-video",
          );
          if (!preview?.outputHash) throw new StaleReviewError();
          const verified = await inspectOutput(
            this.app.directory,
            preview,
            signal,
          ).catch(() => undefined);
          checkAbort(signal);
          if (verified?.outputHash !== preview.outputHash)
            throw new StaleReviewError();
          const report = await this.reviewedReport(run, signal);
          assertCurrent();
          // Reuse the atomic, source-preserving application exporters. A path
          // label is not evidence that an export completed successfully.
          const exportPath =
            format === "mp4"
              ? (
                  await this.app.exportMp4(
                    compositionId,
                    { signal },
                    { report, assertCurrent },
                  )
                ).path
              : await this.app.export(format, compositionId, assertCurrent);
          checkAbort(signal);

          const artifact: PipelineArtifactRecord = {
            id: `art_${randomUUID().slice(0, 8)}`,
            stepId: step.id,
            kind: "export-file",
            path: exportPath,
          };

          return {
            outputs: { exportPath, format },
            artifacts: [artifact],
          };
        }

        default:
          throw new Error(`Unhandled pipeline step type: '${step.type}'.`);
      }
    })();

    if (stepResult.artifacts) {
      for (const art of stepResult.artifacts) {
        art.inputSignature = inputSignature;
        art.adapterVersion = "1.0.0";
        if (art.path) {
          Object.assign(
            art,
            await inspectOutput(this.app.directory, art, signal),
          );
        }
        checkAbort(signal);
        art.verifiedAt = new Date().toISOString();
      }
    }

    return stepResult;
  }
}
