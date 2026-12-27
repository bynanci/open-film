import { compileAudioMixPlan } from "./audio-plan.js";
export { compileAudioMixPlan } from "./audio-plan.js";
import { renderPresetSnapshots } from "./preset-integrity.js";
import { getFilterGraphFileOption } from "./filter-graph-cli.js";
import {
  compileClipOpacityFilters,
  MAX_CLIP_OPACITY_COMMAND_BYTES_PER_RENDER,
  MAX_CLIP_OPACITY_SAMPLES_PER_RENDER,
} from "./clip-opacity.js";
// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.
import { createHash, randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { mkdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  graphicFrameRanges,
  prepareGraphicScenes,
  writeGraphicSequences,
} from "./graphic-scenes.js";
export {
  inspectGraphicImage,
  prepareGraphicScenes,
  graphicFrameRanges,
} from "./graphic-scenes.js";
import {
  photoPresentationFilters,
  preparePhotoInput,
} from "./photo-filters.js";
import { primaryColorFilters } from "./primary-color-filters.js";
export { primaryColorFilters } from "./primary-color-filters.js";
import { preparePhotoAmbientFills } from "./photo-ambient.js";
export {
  preparePhotoAmbientFills,
  type PreparedPhotoAmbientFills,
} from "./photo-ambient.js";
export { photoEasingExpression } from "./photo-easing.js";
import { filmLookFilters } from "./look-filters.js";
import { audioAutomationFilters, audioTempoFilters } from "./audio-filters.js";
import {
  createTitleOverlay,
  type TitleOverlay,
  type TitleFontDiagnostic,
} from "./titles.js";
export type {
  TitleOverlay,
  TitleOverlayInspection,
  TitleOverlayOptions,
  TitleRunFontResult,
  TitleFontDiagnostic,
  TitleFontIdentity,
} from "./titles.js";
import { resolveRenderQuality, type RenderQuality } from "./quality.js";
export {
  resolveRenderQuality,
  type RenderQuality,
  type RenderQualityProfile,
} from "./quality.js";
export {
  publishRenderPair,
  validateRenderTargets,
  RenderPublicationRecoveryError,
} from "./publication.js";
import {
  publishRenderPair,
  validateRenderTargets,
  RenderPublicationRecoveryError,
} from "./publication.js";
import {
  captureRenderSources,
  verifyRenderSources,
  writeRenderManifest,
  canonicalRenderFonts,
  canonicalRenderFontBindings,
  type RenderFontBinding,
  type RenderFontUsage,
  type RenderFontEvidence,
  type RenderProjectEvidence,
  type RenderLookEvidence,
} from "./manifest.js";
export {
  canonicalRenderFonts,
  canonicalRenderFontBindings,
  type RenderFontEvidence,
  type RenderFontBinding,
  type RenderFontUsage,
} from "./manifest.js";
export {
  clearFontCache,
  createTitleOverlay,
  validateTitleOutputDimensions,
  inspectTitleOverlay,
  resolveTitleFont,
  titleOverlayCacheKey,
} from "./titles.js";
import {
  buildAudioMixPlan,
  resolveCompositionCoverageBindings,
  resolveProjectTimebase,
  type AudioMixContext,
  type AudioMixPlan,
  graphicSceneAssetIds,
  projectFrameRate,
  resolveClipSourceRange,
  resolveClipAudioRange,
  resolveClipGeometry,
  resolveFilmLook,
  resolvePrimaryColor,
  assertChromaKeySources,
  assertPrimaryColorSettings,
  validateFilmLook,
  filmLookMatrix,
  CAPTION_LIMITS,
  isCaptionTextValid,
  type FilmLook,
  type ExportProfile,
  validateExportProfile,
  type AudioAutomation,
  frameAlignedDuration,
  captionFrameRange,
  clipAnimationFfmpegExpression,
  clipAnimationMaxFrame,
  validateClipAnimation,
  type ClipAnimationProperty,
  type ChromaKeyV1,
  type Clip,
  type ClipAnimationV1,
  type Composition,
  type MediaAsset,
  type ProjectTimebaseV1,
  type TitleStyle,
} from "@openfilm/core";
import {
  inspectCanonicalAudio,
  assertCanonicalAudioCurrent,
  withCanonicalAudioFacts,
  type CanonicalAudioFacts,
  checkAbort,
  hashFile,
  localPath,
  runProcess,
  previewVideoFilters,
  previewIssue,
  localMediaInputOptions,
} from "@openfilm/media";

export interface RenderSettings {
  width: number;
  height: number;
  frameRate: number;
  timebase?: ProjectTimebaseV1;
}
/** An application-approved immutable plan, checked again at publication. */
export interface RenderSnapshot {
  compositionSha256: string;
  settingsSha256: string;
  assetsSha256: string;
  sources?: ReadonlyArray<{ assetId: string; sha256: string; size: number }>;
  /** A reviewed picture approves visual inputs; a delivered MP4 also captures audio. */
  sourceScope?: "visual";
  /** Actual reviewed font files/faces; paths may change when media is collected. */
  fonts?: ReadonlyArray<RenderFontEvidence>;
  /** Actual file/face for every title, caption cue and scene text node. */
  fontBindings?: ReadonlyArray<RenderFontBinding>;
  assertCurrent: () => void;
}
export interface RenderOptions {
  /** Trusted internal adapter only; never forwarded from generic HTTP input. */
  audioMixContext?: AudioMixContext;
  signal?: AbortSignal;
  /** Application-owned bound for private delivery validation intermediates. */
  maximumOutputBytes?: number;
  onProgress?: (progress: number) => void;
  project?: RenderProjectEvidence;
  /** Null or omitted preserves each clip's saved film, scene and clip choices. */
  lookOverride?: FilmLook | null;
  /** Omitted preserves the existing standard compression profile. */
  quality?: RenderQuality;
  /** Renders one native caption language; omitted selects the first saved track. */
  captionTrackId?: string | null;
  /** Optional package-local font resolver; callers must supply hash-verified paths. */
  fontPathForStyle?: (style: TitleStyle | undefined) => string | undefined;

  /** Render-only output framing; saved Composition geometry is not changed. */
  exportProfile?: ExportProfile;
  /** Exports the exact existing audio mix graph as PCM WAV. */
  audioOnly?: boolean;
  /** Internal picture-only intermediate for frame previews and PNG delivery. */
  videoOnly?: boolean;
  /** Optional role filter for a separate WAV stem. */
  audioRole?: AudioAutomation["role"];
  /** Internal snapshot binding for a reviewed preview and its delivered pixels. */
  snapshot?: RenderSnapshot;
}
/** Increment when rendered bytes change for the same inputs and toolchain. */
export const RENDERER_VERSION = "1.0.2";
export const RENDER_CAPTION_CUE_LIMIT = 5_000;
const defaults: RenderSettings = { width: 1280, height: 720, frameRate: 30 };
const number = (value: number): string => String(Number(value.toFixed(8)));

// OpenFilm writes one static PNG per title or cue. Decode it once, then
// clone the RGBA frame before applying time-dependent fades. Keep one
// guard frame at the exclusive end for framesync; the overlay gates visibility.
function textRasterFilters(frameCount: number): string[] {
  return ["format=rgba", `tpad=stop_mode=clone:stop=${frameCount}`];
}

/**
 * Apply the validated key in decoded SDR RGB, before grading. FFmpeg colorkey
 * replaces alpha. Multiply its matte by the source alpha so a translucent
 * subject stays translucent, then let fades and opacity act on that result.
 * All labels use the renderer's internal sequence number, never a clip ID.
 */
function chromaKeyFilters(
  key: ChromaKeyV1 | undefined,
  suffix: number,
): string[] {
  if (!key) return [];
  const color = `0x${key.color.slice(1)}`;
  return [
    "format=rgba",
    [
      `split=3[foreground${suffix}][alphaSource${suffix}][keySource${suffix}]`,
      `[alphaSource${suffix}]alphaextract[sourceAlpha${suffix}]`,
      `[keySource${suffix}]colorkey=color=${color}:similarity=${number(key.similarity)}:blend=${number(key.blend)},alphaextract[keyAlpha${suffix}]`,
      `[sourceAlpha${suffix}][keyAlpha${suffix}]blend=all_mode=multiply[combinedAlpha${suffix}]`,
      `[foreground${suffix}][combinedAlpha${suffix}]alphamerge`,
    ].join(";"),
  ];
}

function animationHasTrack(
  animation: ClipAnimationV1 | undefined,
  property: ClipAnimationProperty,
): boolean {
  return !!animation?.visualTracks?.some(
    (track) => track.property === property,
  );
}

function animationExpression(
  clip: Clip,
  property: ClipAnimationProperty,
  baseValue: number,
  frameExpression = "n",
): string {
  return clipAnimationFfmpegExpression(
    clip.animation,
    property,
    baseValue,
    frameExpression,
  );
}

function animatedGeometryFilters(
  clip: Clip,
  geometry: ReturnType<typeof resolveClipGeometry>,
  settings: RenderSettings,
): string[] {
  const timebase = resolveProjectTimebase(settings);
  const scaleOnInput = animationExpression(
    clip,
    "scale",
    geometry.scale,
    `round(on*${timebase.rateNumerator}/(${timebase.rateDenominator}*${number(settings.frameRate)}))`,
  );
  const scalePerFrame = animationExpression(
    clip,
    "scale",
    geometry.scale,
    `round(n*${timebase.rateNumerator}/(${timebase.rateDenominator}*${number(settings.frameRate)}))`,
  );
  const rotation = animationExpression(
    clip,
    "rotation",
    geometry.rotation,
    `round(t*${timebase.rateNumerator}/${timebase.rateDenominator})`,
  );
  const downscale = `min(1,${scalePerFrame})`;
  return [
    `pad=${settings.width}:${settings.height}:(ow-iw)/2:(oh-ih)/2:color=black@0`,
    `zoompan=z='max(1,${scaleOnInput})':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${settings.width}x${settings.height}:fps=${number(settings.frameRate)}`,
    `scale=w='max(1,ceil(iw*${downscale}))':h='max(1,ceil(ih*${downscale}))':eval=frame`,
    `pad=${settings.width}:${settings.height}:(ow-iw)/2:(oh-ih)/2:color=black@0:eval=frame`,
    `rotate='(${rotation})*PI/180':ow=${settings.width}:oh=${settings.height}:c=none`,
  ];
}

function finite(value: number, field: string, positive = false): void {
  if (!Number.isFinite(value) || (positive ? value <= 0 : value < 0))
    throw new Error(
      `${field} must be ${positive ? "positive" : "nonnegative"} and finite`,
    );
}

function hasAudio(asset: MediaAsset): boolean {
  if (asset.mediaType === "audio") return true;
  const probe = asset.metadata["openfilm.ffprobe"] as
    { streams?: { codec_type?: string }[] } | undefined;
  return Boolean(
    probe?.streams?.some((stream) => stream.codec_type === "audio"),
  );
}

function clipAudioRole(
  trackType: Composition["tracks"][number]["type"],
  clip: Clip,
): AudioAutomation["role"] {
  return (
    clip.audioAutomation?.role ?? (trackType === "music" ? "music" : "dialogue")
  );
}

/** Sources consumed by the audio graph, shared with application preflight. */
export function audioSourceAssetIds(
  composition: Composition,
  assets: MediaAsset[],
  role?: AudioAutomation["role"],
  context?: AudioMixContext,
): Set<string> {
  const timebase = context?.timebase ?? resolveProjectTimebase(defaults);
  const coverage =
    context?.coverage ??
    resolveCompositionCoverageBindings(composition, timebase);
  if (
    coverage.length ||
    composition.tracks.some((t) =>
      t.clips.some((c) => c.audioTiming || c.audioAutomation),
    )
  ) {
    const plan = buildAudioMixPlan(composition, assets, { timebase, coverage });
    return new Set(
      plan.segments
        .filter(
          (segment) =>
            segment.baseGain !== 0 && (!role || segment.role === role),
        )
        .map((segment) => segment.assetId),
    );
  }
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  const hasSolo = composition.tracks.some((t) => t.solo === true);
  return new Set(
    composition.tracks
      .filter(
        (track) =>
          track.type !== "titles" &&
          !track.muted &&
          (!hasSolo || track.solo === true),
      )
      .flatMap((track) =>
        track.clips.flatMap((clip) => {
          const asset = assetMap.get(clip.assetId);
          return asset &&
            (clip.transform?.volume ?? 1) !== 0 &&
            hasAudio(asset) &&
            (!role || clipAudioRole(track.type, clip) === role)
            ? [clip.assetId]
            : [];
        }),
      ),
  );
}

/** Sources consumed by the picture graph, shared with frame-export preflight. */
export function visualSourceAssetIds(
  composition: Composition,
  assets: MediaAsset[],
): Set<string> {
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  return new Set([
    ...composition.tracks
      .filter(
        (track) =>
          track.type !== "titles" &&
          track.type !== "audio" &&
          track.type !== "music" &&
          track.visible !== false,
      )
      .flatMap((track) =>
        track.clips.flatMap((clip) =>
          assetMap.get(clip.assetId)?.mediaType === "audio"
            ? []
            : [
                clip.assetId,
                ...(clip.layout?.secondary
                  ? [clip.layout.secondary.assetId]
                  : []),
              ],
        ),
      ),
    ...graphicSceneAssetIds(composition.graphicScenes ?? []),
  ]);
}

/** Exact full-output source evidence set; includes muted and hidden clip dependencies. */
export function renderSourceAssetIds(composition: Composition): Set<string> {
  return new Set([
    ...composition.tracks
      .filter((track) => track.type !== "titles")
      .flatMap((track) =>
        track.clips.flatMap((clip) => [
          clip.assetId,
          ...(clip.layout?.secondary ? [clip.layout.secondary.assetId] : []),
        ]),
      ),
    ...graphicSceneAssetIds(composition.graphicScenes ?? []),
  ]);
}

function outputFrameFilters(profile: ExportProfile): string[] {
  if (profile.framing === "contain")
    return [
      `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=decrease`,
      `pad=${profile.width}:${profile.height}:(ow-iw)/2:(oh-ih)/2:color=black`,
      "setsar=1",
    ];
  return [
    `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=increase`,
    `crop=${profile.width}:${profile.height}`,
    "setsar=1",
  ];
}

/** Static source/track capabilities shared by rendering and render-required review. */
export function validateRenderClipCapabilities(
  composition: Composition,
  assets: readonly MediaAsset[],
  options: Pick<
    RenderOptions,
    "audioOnly" | "videoOnly" | "audioRole" | "audioMixContext"
  > = {},
): void {
  const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
  assertChromaKeySources(composition, (id) => assetMap.get(id));
  const timebase =
    options.audioMixContext?.timebase ?? resolveProjectTimebase(defaults);
  const coverage =
    options.audioMixContext?.coverage ??
    resolveCompositionCoverageBindings(composition, timebase);
  const audioPlan =
    coverage.length ||
    composition.tracks.some((t) =>
      t.clips.some((c) => c.audioTiming || c.audioAutomation),
    )
      ? buildAudioMixPlan(
          composition,
          assets,
          options.audioMixContext ?? {
            timebase,
            coverage,
          },
        )
      : undefined;
  const admitted =
    audioPlan &&
    new Set(
      audioPlan.segments
        .filter(
          (s) =>
            s.baseGain !== 0 &&
            (!options.audioRole || s.role === options.audioRole),
        )
        .map((s) => s.clipId),
    );
  for (const track of composition.tracks)
    for (const clip of track.clips) {
      if (options.audioOnly && track.type === "titles") continue;
      if (track.type === "titles") {
        if (clip.layout || clip.motion || clip.audioAutomation)
          throw new Error(
            `Clip ${clip.id}: title tracks do not support photo layout, photo motion or audio automation.`,
          );
        continue;
      }
      const asset = assetMap.get(clip.assetId);
      if (!asset)
        throw new Error(
          `Clip ${clip.id} references missing asset ${clip.assetId}`,
        );
      if (
        options.videoOnly &&
        (track.type === "audio" ||
          track.type === "music" ||
          asset.mediaType === "audio")
      )
        continue;
      if (
        options.audioOnly &&
        (admitted
          ? !admitted.has(clip.id)
          : (clip.transform?.volume ?? 1) === 0 ||
            !hasAudio(asset) ||
            (options.audioRole &&
              clipAudioRole(track.type, clip) !== options.audioRole))
      )
        continue;
      const issue = previewIssue(asset);
      if (issue) throw new Error(`${asset.name}: ${issue}`);
      if (
        (clip.layout || clip.motion) &&
        (asset.mediaType !== "image" || track.type !== "video")
      )
        throw new Error(
          `Clip ${clip.id}: photo layout and motion require a still image on a story video track.`,
        );
      if (clip.audioAutomation && !hasAudio(asset))
        throw new Error(
          `Clip ${clip.id}: audio automation requires an audio stream.`,
        );
    }
}

/** A preview adapter; originals are inputs and all editing is expressed as filters. */
export class FFmpegRenderer {
  async render(
    composition: Composition,
    assets: MediaAsset[],
    outputPath: string,
    settings: RenderSettings = defaults,
    options: RenderOptions = {},
  ): Promise<string> {
    checkAbort(options.signal);
    renderPresetSnapshots(composition, options.lookOverride);
    if (
      options.maximumOutputBytes !== undefined &&
      (!Number.isSafeInteger(options.maximumOutputBytes) ||
        options.maximumOutputBytes < 1)
    )
      throw new Error(
        "Render output byte bound must be a positive safe integer.",
      );
    const normalizedSettings = {
      ...settings,
      frameRate: projectFrameRate(settings),
    };
    graphicFrameRanges(composition, normalizedSettings);
    composition = structuredClone(composition);
    assets = structuredClone(assets);
    settings = { ...settings };
    const snapshot = options.snapshot
      ? {
          ...options.snapshot,
          sources:
            options.snapshot.sources &&
            structuredClone(options.snapshot.sources),
          fonts:
            options.snapshot.fonts && structuredClone(options.snapshot.fonts),
          fontBindings:
            options.snapshot.fontBindings &&
            structuredClone(options.snapshot.fontBindings),
        }
      : undefined;
    snapshot?.assertCurrent();
    if (snapshot?.fonts && !snapshot.fontBindings)
      throw new Error(
        "Crop approval has no font usage bindings; render a new export frame.",
      );
    const sha256 = (value: unknown) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");
    if (
      snapshot &&
      (snapshot.compositionSha256 !== sha256(composition) ||
        snapshot.settingsSha256 !== sha256(settings) ||
        snapshot.assetsSha256 !== sha256(assets))
    )
      throw new Error(
        "Render plan changed after crop approval; review a new export frame.",
      );
    settings = normalizedSettings;
    const exportProfile = options.exportProfile
      ? validateExportProfile(structuredClone(options.exportProfile))
      : undefined;
    const encoding = resolveRenderQuality(
      exportProfile?.quality ?? options.quality,
    );
    const audioOnly = options.audioOnly ?? false;
    const videoOnly = options.videoOnly ?? false;
    if (audioOnly && videoOnly)
      throw new Error("A render cannot be both audio-only and picture-only.");
    if (exportProfile?.format === "png")
      throw new Error(
        "Still PNG export requires an application-selected frame time.",
      );
    if (
      (exportProfile?.format === "wav" ||
        exportProfile?.format === "audio-stems") !== audioOnly
    )
      throw new Error(
        "WAV and stem profiles require the audio-only export path.",
      );
    if (options.audioRole && !audioOnly)
      throw new Error("Audio role filtering is only available for WAV stems.");
    const project = options.project ? { ...options.project } : undefined;
    const lookOverride =
      options.lookOverride == null
        ? null
        : validateFilmLook(structuredClone(options.lookOverride));
    const nativeCaptionTracks = composition.captionTracks ?? [];
    const selectedCaptionTrackId = audioOnly
      ? undefined
      : options.captionTrackId === undefined
        ? nativeCaptionTracks[0]?.id
        : (options.captionTrackId ?? undefined);
    const selectedCaptionTrack = selectedCaptionTrackId
      ? nativeCaptionTracks.find((track) => track.id === selectedCaptionTrackId)
      : undefined;
    if (selectedCaptionTrackId && !selectedCaptionTrack)
      throw new Error(`Caption track ${selectedCaptionTrackId} was not found.`);
    if (selectedCaptionTrack) {
      if (selectedCaptionTrack.style.role !== "subtitle")
        throw new Error(
          "Native caption tracks require the subtitle text role.",
        );
      if (selectedCaptionTrack.cues.length > RENDER_CAPTION_CUE_LIMIT)
        throw new Error(
          `Native caption rendering supports at most ${RENDER_CAPTION_CUE_LIMIT} cues per track.`,
        );
      for (const cue of selectedCaptionTrack.cues)
        if (
          !Number.isSafeInteger(cue.startMs) ||
          !Number.isSafeInteger(cue.endMs) ||
          cue.startMs < 0 ||
          cue.endMs <= cue.startMs ||
          cue.endMs > CAPTION_LIMITS.timeMs ||
          cue.endMs > composition.duration * 1000 + 1e-7 ||
          !isCaptionTextValid(cue.text) ||
          !cue.text.trim()
        )
          throw new Error(`Caption cue ${cue.id} has invalid text or timing.`);
    }
    assertPrimaryColorSettings(composition);
    if (composition.defaultLook) validateFilmLook(composition.defaultLook);
    for (const entry of composition.beatLooks ?? [])
      validateFilmLook(entry.look);
    for (const track of composition.tracks)
      for (const clip of track.clips)
        if (clip.look) validateFilmLook(clip.look);
    const resolvedLooks = new Map<Clip, FilmLook>();
    const looks: RenderLookEvidence[] = [];
    finite(composition.duration, "Composition duration", true);
    for (const key of ["width", "height", "frameRate"] as const)
      finite(settings[key], key, true);
    if (
      !Number.isInteger(settings.width) ||
      !Number.isInteger(settings.height) ||
      settings.width % 2 ||
      settings.height % 2
    )
      throw new Error("Render dimensions must be even integers");
    const outputFrameRate = Number(
      number(exportProfile?.frameRate ?? settings.frameRate),
    );
    const renderFrameRate = settings.frameRate;
    const outputDuration = audioOnly
      ? composition.duration
      : frameAlignedDuration(composition.duration, outputFrameRate);
    if (outputDuration <= 0)
      throw new Error("Composition must last at least one output frame");
    const outputFrameCount = Math.max(
      1,
      Math.round(outputDuration * outputFrameRate),
    );
    const timebase =
      options.audioMixContext?.timebase ?? resolveProjectTimebase(settings);
    const coverage =
      options.audioMixContext?.coverage ??
      resolveCompositionCoverageBindings(composition, timebase);
    const audioContext = {
      timebase: structuredClone(timebase),
      coverage,
    };
    const newAudioPath =
      !videoOnly &&
      (audioContext.coverage.length > 0 ||
        composition.tracks.some((t) =>
          t.clips.some((c) => c.audioTiming || c.audioAutomation),
        ));
    const audioPlan: AudioMixPlan | undefined = newAudioPath
      ? buildAudioMixPlan(composition, assets, audioContext)
      : undefined;
    const admitted =
      audioPlan &&
      new Set(
        audioPlan.segments
          .filter(
            (s) =>
              s.baseGain !== 0 &&
              (!options.audioRole || s.role === options.audioRole),
          )
          .map((s) => s.clipId),
      );
    const assetMap = new Map(assets.map((asset) => [asset.id, asset]));
    for (const track of composition.tracks)
      for (const clip of track.clips) {
        if (!clip.animation) continue;
        const asset = assetMap.get(clip.assetId);
        if (
          track.type === "audio" ||
          track.type === "music" ||
          track.type === "titles" ||
          asset?.mediaType === "audio"
        )
          throw new Error("Clip animation requires a visual media clip.");
        validateClipAnimation(clip.animation, {
          maxFrame: clipAnimationMaxFrame(clip, timebase),
          maxPosition: 4 * Math.max(settings.width, settings.height),
        });
      }
    const usedIds = audioOnly
      ? audioSourceAssetIds(
          composition,
          assets,
          options.audioRole,
          audioContext,
        )
      : videoOnly
        ? visualSourceAssetIds(composition, assets)
        : renderSourceAssetIds(composition);
    if (!audioOnly)
      for (const id of graphicSceneAssetIds(composition.graphicScenes ?? [])) {
        if (!assetMap.has(id))
          throw new Error("Graphic image is unavailable in the local catalog.");
        usedIds.add(id);
      }
    const fonts: RenderFontEvidence[] = [];
    const fontBindings: RenderFontBinding[] = [];
    const warnings: string[] = [];
    const fontDiagnostics: Array<
      TitleFontDiagnostic & { usage: RenderFontUsage }
    > = [];
    const recordTitleFonts = (
      title: TitleOverlay,
      usage: RenderFontUsage,
      bilingual: boolean,
    ) => {
      for (const run of title.runFonts) {
        const font = {
          family: run.font.family,
          postscriptName: run.font.postscriptName,
          sha256: run.font.sha256,
        };
        fonts.push(font);
        fontBindings.push({
          ...font,
          usage,
          ...(bilingual ? { run: run.id } : {}),
        });
        fontDiagnostics.push(
          ...run.diagnostics.map((diagnostic) => ({ ...diagnostic, usage })),
        );
      }
    };
    if (
      assets.some(
        (asset) =>
          usedIds.has(asset.id) &&
          (
            asset.metadata["openfilm.collectDelivery"] as
              { quality?: unknown } | undefined
          )?.quality === "offline-only",
      )
    )
      warnings.push("collect.offline-quality");
    if (!audioOnly && exportProfile) {
      const savedRatio = settings.width / settings.height;
      const outputRatio = exportProfile.width / exportProfile.height;
      if (Math.abs(savedRatio - outputRatio) > 0.00001)
        warnings.push(
          exportProfile.framing === "contain"
            ? "Profile letterboxes the saved Composition frame with black padding."
            : "Explicit center crop may trim protected subjects or subtitle safe areas; review the export frame.",
        );
    }
    const output = resolve(outputPath);
    for (const asset of assets) {
      if (
        [output, `${output}.manifest.json`].includes(
          resolve(localPath(asset.uri)),
        )
      )
        throw new Error("Render output cannot overwrite original media");
    }
    // Capability checks precede source IO, preserving actionable unsupported-360
    // errors even when the original source has not been mounted.
    validateRenderClipCapabilities(composition, assets, {
      audioOnly,
      videoOnly,
      audioRole: options.audioRole,
      audioMixContext: audioContext,
    });
    for (const track of composition.tracks)
      for (const clip of track.clips) {
        if (track.type === "titles") continue;
        const asset = assetMap.get(clip.assetId)!;
        if (
          videoOnly &&
          (track.type === "audio" ||
            track.type === "music" ||
            asset.mediaType === "audio")
        )
          continue;
        if (
          audioOnly &&
          (admitted
            ? !admitted.has(clip.id)
            : (clip.transform?.volume ?? 1) === 0 ||
              !hasAudio(asset) ||
              (options.audioRole &&
                clipAudioRole(track.type, clip) !== options.audioRole))
        )
          continue;
        if (
          track.type !== "audio" &&
          track.type !== "music" &&
          asset.mediaType !== "audio"
        ) {
          const effective = resolveFilmLook(composition, clip, lookOverride);
          resolvedLooks.set(clip, effective.look);
          looks.push({
            clipId: clip.id,
            assetIds: [
              clip.assetId,
              ...(clip.layout?.secondary
                ? [clip.layout.secondary.assetId]
                : []),
            ],
            source: effective.source,
            preset: effective.look.preset,
            strength: effective.look.strength,
            matrix: filmLookMatrix(effective.look),
            ...(effective.look.version === 2
              ? { presetSnapshotSha256: effective.look.snapshot.snapshotSha256 }
              : {}),
          });
        }
      }
    const sources = await captureRenderSources(
      assets.filter((asset) => usedIds.has(asset.id)),
      options.signal,
    );
    // RGB compositing over the synthetic black base can discard a video's
    // transfer and primaries. Only restore an explicit, common SDR encoding
    // when the catalog describes the same bytes captured for this render.
    const bt709Videos = new Set<string>();
    for (const { assetId, sha256, catalogColorMetadata: color } of sources) {
      const asset = assetMap.get(assetId);
      if (
        asset?.mediaType === "video" &&
        asset.contentHash === sha256 &&
        asset.hdr === false &&
        asset.colorSpace === "bt709" &&
        color.primaries === "bt709" &&
        color.transfer === "bt709" &&
        color.matrix === "bt709"
      )
        bt709Videos.add(assetId);
    }
    if (snapshot?.sources) {
      const expected = new Map(
        snapshot.sources.map((source) => [source.assetId, source]),
      );
      const visualIds =
        snapshot.sourceScope === "visual"
          ? visualSourceAssetIds(composition, assets)
          : undefined;
      const approvedSources = visualIds
        ? sources.filter((source) => visualIds.has(source.assetId))
        : sources;
      if (
        expected.size !== snapshot.sources.length ||
        expected.size !== approvedSources.length ||
        approvedSources.some((source) => {
          const approved = expected.get(source.assetId);
          return (
            !approved ||
            approved.sha256 !== source.sha256 ||
            approved.size !== source.size
          );
        })
      )
        throw new Error(
          "Source changed after crop approval; review a new export frame.",
        );
    }
    const audioFacts: CanonicalAudioFacts[] = [];
    if (audioPlan) {
      const soundIds = new Set(
        audioPlan.segments
          .filter(
            (s) =>
              s.baseGain !== 0 &&
              (!options.audioRole || s.role === options.audioRole),
          )
          .map((s) => s.assetId),
      );
      const verified = [...assets];
      for (const id of soundIds) {
        const index = verified.findIndex((a) => a.id === id),
          facts = await inspectCanonicalAudio(verified[index]!, options.signal);
        audioFacts.push(facts);
        verified[index] = withCanonicalAudioFacts(verified[index]!, facts);
      }
      buildAudioMixPlan(composition, verified, audioContext);
      for (const binding of audioContext.coverage)
        for (const clipId of [
          binding.primaryClipId,
          ...(binding.policy.mode === "keep-primary"
            ? []
            : [binding.secondaryClipId]),
        ]) {
          const segment = audioPlan.segments.find((s) => s.clipId === clipId),
            fact =
              segment && audioFacts.find((f) => f.assetId === segment.assetId);
          if (
            segment &&
            fact &&
            Math.round(
              segment.sourceInSeconds * 48000 +
                (binding.endSample - segment.automationStartSample) *
                  segment.speed,
            ) > fact.lengthSamples
          )
            throw new Error(
              "Coverage window exceeds actual decoded source audio.",
            );
        }
      assertCanonicalAudioCurrent(audioFacts);
    }
    snapshot?.assertCurrent();
    await mkdir(dirname(output), { recursive: true });
    await validateRenderTargets(output);
    // Different paths can still name one original file (hard links or a parent
    // directory alias). Check file identity before publishing either output.
    for (const target of [output, `${output}.manifest.json`]) {
      let destination;
      try {
        destination = await stat(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw error;
      }
      for (const asset of assets) {
        const source = localPath(asset.uri);
        try {
          const original = await stat(source);
          if (
            (destination.ino !== 0 &&
              destination.dev === original.dev &&
              destination.ino === original.ino) ||
            (await realpath(target)) === (await realpath(source))
          )
            throw new Error(
              "Render output cannot overwrite original media through a filesystem alias",
            );
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
    const work = join(dirname(output), `.render-${randomUUID()}`);
    await mkdir(work, { mode: 0o700 });
    const temporaryOutput = join(work, audioOnly ? "mix.wav" : "preview.mp4");
    const args: string[] = [
      "-v",
      "error",
      "-nostdin",
      "-threads",
      "1",
      "-progress",
      "pipe:1",
      "-nostats",
    ];
    const filters: string[] = audioOnly
      ? []
      : [
          `color=c=black:s=${settings.width}x${settings.height}:r=${number(settings.frameRate)}:d=${number(composition.duration)},format=rgba[base]`,
        ];
    const audioLabels: string[] = [];
    const audioInputs = new Map<string, number>();
    let videoLabel = "base";
    let inputIndex = 0;
    let sequence = 0;
    let opacitySampleCount = 0;
    let opacityCommandBytes = 0;
    let retainWork = false;
    let hasVisual = false;
    let retainBt709 =
      !selectedCaptionTrack?.cues.length && !composition.graphicScenes?.length;
    const pendingTitles: Array<() => Promise<void>> = [];
    try {
      const photoClips = audioOnly
        ? []
        : composition.tracks
            .filter(
              (track) => track.type === "video" && track.visible !== false,
            )
            .flatMap((track) => track.clips);
      const ambient = await preparePhotoAmbientFills(
        photoClips,
        assets,
        settings,
        work,
        { signal: options.signal },
      );
      const filledPhotoClips = new Map<string, Clip>();
      if (ambient.fills.size)
        for (const clip of photoClips)
          if (!filledPhotoClips.has(clip.id))
            filledPhotoClips.set(clip.id, clip);
      for (const [id, asset] of ambient.assetOverrides) assetMap.set(id, asset);
      // Nearby ranges from one source share a decoder and fan out through split
      // filters. Each branch still applies its own source trim and clip edits.
      const sharedLegacyVisual = new Map<
        Clip,
        { input: number; label: string; sourceIn: number }
      >();
      const sharedLegacyAudio = new Map<
        Clip,
        { input: number; label: string }
      >();
      if (!newAudioPath && !audioOnly && !videoOnly) {
        const clipsByAsset = new Map<
          string,
          {
            asset: MediaAsset;
            clip: Clip;
            sourceIn: number;
            sourceOut: number;
          }[]
        >();
        for (const track of composition.tracks) {
          if (
            track.visible === false ||
            track.type === "audio" ||
            track.type === "music" ||
            track.type === "titles"
          )
            continue;
          for (const clip of track.clips) {
            const asset = assetMap.get(clip.assetId);
            if (!asset || asset.mediaType === "audio") continue;
            if (asset.mediaType === "image") continue;
            validateClip(clip, composition.duration);
            const { sourceIn, sourceOut } = resolveClipSourceRange(clip, asset);
            const clips = clipsByAsset.get(asset.id) ?? [];
            clips.push({ asset, clip, sourceIn, sourceOut });
            clipsByAsset.set(asset.id, clips);
          }
        }
        for (const ranges of clipsByAsset.values()) {
          const clips = ranges.map((range) => range.clip);
          if (clips.length < 2) continue;
          const minSourceIn = Math.min(
            ...ranges.map((range) => range.sourceIn),
          );
          const maxSourceOut = Math.max(
            ...ranges.map((range) => range.sourceOut),
          );
          const selectedDuration = ranges.reduce(
            (total, range) => total + range.sourceOut - range.sourceIn,
            0,
          );
          // Avoid decoding a long gap just to share a decoder for sparse cuts.
          if (maxSourceOut - minSourceIn > selectedDuration * 1.25 + 1)
            continue;
          const asset = ranges[0]!.asset;
          args.push(
            "-threads",
            "1",
            "-an",
            "-accurate_seek",
            ...(minSourceIn > 0 ? ["-ss", number(minSourceIn)] : []),
            "-t",
            number(maxSourceOut - minSourceIn),
            ...(await localMediaInputOptions(
              localPath(asset.uri),
              options.signal,
            )),
            "-i",
            localPath(asset.uri),
          );
          const visualInput = inputIndex++;
          const visualLabels = clips.map(
            (_, index) => `sharedVisual${visualInput}_${index}`,
          );
          filters.push(
            `[${visualInput}:v]split=${clips.length}${visualLabels.map((label) => `[${label}]`).join("")}`,
          );
          ranges.forEach((range, index) =>
            sharedLegacyVisual.set(range.clip, {
              input: visualInput,
              label: visualLabels[index]!,
              sourceIn: minSourceIn,
            }),
          );

          // Even a silent first input can change amix's channel layout. Keep
          // zero-volume visuals (e.g. a video backing plate) out of the mix,
          // and only allocate split outputs that an audible clip will use.
          const audibleClips = clips.filter(
            (clip) => clip.transform?.volume !== 0,
          );
          if (audibleClips.length && hasAudio(asset)) {
            args.push(
              "-threads",
              "1",
              "-vn",
              ...(await localMediaInputOptions(
                localPath(asset.uri),
                options.signal,
              )),
              "-i",
              localPath(asset.uri),
            );
            const audioInput = inputIndex++;
            const audioLabels = audibleClips.map(
              (_, index) => `sharedAudio${audioInput}_${index}`,
            );
            filters.push(
              `[${audioInput}:a]asplit=${audibleClips.length}${audioLabels.map((label) => `[${label}]`).join("")}`,
            );
            audibleClips.forEach((clip, index) =>
              sharedLegacyAudio.set(clip, {
                input: audioInput,
                label: audioLabels[index]!,
              }),
            );
          }
        }
      }
      for (const track of composition.tracks) {
        if (audioOnly && track.type === "titles") continue;
        if (!audioOnly && track.visible === false) continue;
        const clips = [...track.clips].sort(
          (a, b) => a.timelineStart - b.timelineStart,
        );
        for (let clipIndex = 0; clipIndex < clips.length; clipIndex++) {
          const clip = clips[clipIndex]!;
          validateClip(clip, composition.duration);
          const start = clip.timelineStart;
          const startFrame = Math.round(start * renderFrameRate);
          // Gate by rounded output ticks: 111/30 can compare below literal 3.7.
          // FFmpeg 6 evaluates enable on both inputs, whose n counters differ;
          // their shifted timestamps share the same output timeline.
          const outputFrame = `round(t*${number(settings.frameRate)})`;
          const endFrame = (length: number) =>
            startFrame + Math.ceil((length - 1e-9) * renderFrameRate);
          const duration = clip.timelineDuration;
          const suffix = sequence++;
          const addTitle = async () => {
            if (!clip.title) return;
            retainBt709 = false;
            const titleFile = join(work, `title-${suffix}.png`);
            const title = await createTitleOverlay(
              clip.title,
              clip.titleStyle,
              settings,
              titleFile,
              {
                textRuns: clip.titleRuns,
                fontPathForStyle: options.fontPathForStyle,
              },
            );
            recordTitleFonts(
              title,
              ["title", track.id, clip.id],
              !!clip.titleRuns,
            );
            warnings.push(...title.warnings);
            args.push(
              "-framerate",
              number(settings.frameRate),
              "-threads",
              "1",
              "-i",
              titleFile,
            );
            const titleInput = inputIndex++;
            const titleLabel = `title${suffix}`;
            const fadeOut = Math.min(title.layout.style.fadeOut, duration);
            const titleFilters = textRasterFilters(
              endFrame(duration) - startFrame,
            );
            if (fadeOut > 0)
              titleFilters.push(
                `fade=t=out:st=${number(duration - fadeOut)}:d=${number(fadeOut)}:alpha=1`,
              );
            // The title raster contains only glyphs and its optional scrim.
            // Fade in clip-local timeline time before shifting the input onto
            // its rounded output start tick; source media remains untouched.
            titleFilters.push(`setpts=PTS-STARTPTS+${startFrame}`);
            filters.push(
              `[${titleInput}:v]${titleFilters.join(",")}[title-source${suffix}]`,
            );
            filters.push(
              `[${videoLabel}][title-source${suffix}]overlay=x=0:y=0:format=rgb:eval=init:eof_action=pass:repeatlast=0:enable='gte(${outputFrame},${startFrame})*lt(${outputFrame},${endFrame(duration)})'[${titleLabel}]`,
            );
            videoLabel = titleLabel;
          };
          if (track.type === "titles") {
            if (clip.layout || clip.motion || clip.audioAutomation)
              throw new Error(
                `Clip ${clip.id}: title tracks do not support photo layout, photo motion or audio automation.`,
              );
            pendingTitles.push(addTitle);
            continue;
          }
          const asset = assetMap.get(clip.assetId);
          if (!asset)
            throw new Error(
              `Clip ${clip.id} references missing asset ${clip.assetId}`,
            );
          if (
            videoOnly &&
            (track.type === "audio" ||
              track.type === "music" ||
              asset.mediaType === "audio")
          ) {
            pendingTitles.push(addTitle);
            continue;
          }
          if (
            audioOnly &&
            (admitted
              ? !admitted.has(clip.id)
              : (clip.transform?.volume ?? 1) === 0 ||
                !hasAudio(asset) ||
                (options.audioRole &&
                  clipAudioRole(track.type, clip) !== options.audioRole))
          )
            continue;
          const issue = previewIssue(asset);
          if (issue) throw new Error(`${asset.name}: ${issue}`);
          const { sourceIn, sourceOut, speed } = resolveClipSourceRange(
            clip,
            asset,
          );
          const visual =
            !audioOnly &&
            track.type !== "audio" &&
            track.type !== "music" &&
            asset.mediaType !== "audio";
          // Unshared legacy visual inputs seek to their exact source range;
          // dense repeated ranges are handled by one shared source input above.
          // Explicit audio clocks and still images keep their existing mapping.
          const sharedVisual = sharedLegacyVisual.get(clip);
          const seekInputRange =
            !sharedVisual &&
            !newAudioPath &&
            visual &&
            asset.mediaType !== "image";
          // AAC packet seeking can change decoded samples at cut boundaries.
          // Keep audio on an unseeked input while the video decoder seeks.
          // At source time zero both streams can share the bounded input.
          const legacyAudio =
            !audioPlan &&
            !videoOnly &&
            clip.transform?.volume !== 0 &&
            hasAudio(asset);
          const separateAudioInput =
            seekInputRange && sourceIn > 0 && legacyAudio;
          const sharedAudio = sharedLegacyAudio.get(clip);
          const disableVideoInputAudio =
            seekInputRange && (separateAudioInput || !legacyAudio);
          if (
            (clip.layout || clip.motion) &&
            (track.type !== "video" || asset.mediaType !== "image")
          )
            throw new Error(
              `Clip ${clip.id}: photo layout and motion require a still image on a story video track.`,
            );
          if (clip.audioAutomation && !hasAudio(asset))
            throw new Error(
              `Clip ${clip.id}: audio automation requires an audio stream.`,
            );
          const photoInput =
            asset.mediaType === "image"
              ? await preparePhotoInput(
                  localPath(asset.uri),
                  settings.frameRate,
                  options.signal,
                )
              : undefined;
          if (photoInput) args.push(...photoInput.args);
          else if (!sharedVisual)
            args.push(
              "-threads",
              "1",
              ...(await localMediaInputOptions(
                localPath(asset.uri),
                options.signal,
              )),
              ...(seekInputRange
                ? [
                    ...(disableVideoInputAudio ? ["-an"] : []),
                    "-accurate_seek",
                    ...(sourceIn > 0 ? ["-ss", number(sourceIn)] : []),
                    "-t",
                    number(sourceOut - sourceIn),
                  ]
                : []),
              "-i",
              localPath(asset.uri),
            );
          const input = sharedVisual?.input ?? inputIndex++;
          let clipAudioInput = sharedAudio?.input ?? input;
          if (separateAudioInput) {
            args.push(
              "-threads",
              "1",
              "-vn",
              ...(await localMediaInputOptions(
                localPath(asset.uri),
                options.signal,
              )),
              "-i",
              localPath(asset.uri),
            );
            clipAudioInput = inputIndex++;
          }
          if (admitted?.has(clip.id)) audioInputs.set(clip.id, input);
          if (visual) {
            hasVisual = true;
            retainBt709 &&= bt709Videos.has(asset.id);
            const label = `visual${suffix}`;
            const geometry = resolveClipGeometry(clip.transform);
            const presentedPhoto =
              asset.mediaType === "image" && !!(clip.layout || clip.motion);
            const transform: string[] = presentedPhoto
              ? []
              : [
                  ...(await previewVideoFilters(asset, options.signal)),
                  ...chromaKeyFilters(clip.chromaKey, suffix),
                  ...primaryColorFilters(
                    resolvePrimaryColor(composition, clip).correction,
                  ),
                  ...filmLookFilters(resolvedLooks.get(clip)),
                ];
            // Contain-fit the decoded display aspect, including non-square pixels.
            // Missing SAR means square pixels. Explicit dimensions + setsar=1
            // avoid version-specific scale reset_sar and an intermediate resize.
            const displayAspect = "iw/ih*if(gt(sar,0),sar,1)";
            transform.push(
              `scale=w='min(${settings.width},${settings.height}*(${displayAspect}))':h='min(${settings.height},${settings.width}/(${displayAspect}))'`,
            );
            // Rotation must happen in an alpha-capable format. Otherwise transparent
            // rotated corners become black and diverge from the browser preview.
            transform.push("setsar=1", "format=rgba");
            const animatedGeometry =
              animationHasTrack(clip.animation, "scale") ||
              animationHasTrack(clip.animation, "rotation");
            if (animatedGeometry) {
              transform.push(`fps=${number(settings.frameRate)}:round=near`);
              transform.push(
                ...animatedGeometryFilters(clip, geometry, settings),
              );
            } else {
              if (geometry.scale !== 1)
                transform.push(
                  `scale=ceil(iw*${number(geometry.scale)}):ceil(ih*${number(geometry.scale)})`,
                );
              if (geometry.rotation)
                transform.push(
                  `rotate=${number((geometry.rotation * Math.PI) / 180)}:ow=rotw(${number((geometry.rotation * Math.PI) / 180)}):oh=roth(${number((geometry.rotation * Math.PI) / 180)}):c=none`,
                );
              transform.push(`fps=${number(settings.frameRate)}:round=near`);
            }
            const fade = clip.transition?.duration ?? 0;
            // Extending the outgoing frame through the next fade creates a real overlap
            // without shifting the editable timeline or changing its duration.
            const next = clips[clipIndex + 1];
            const isContiguous =
              next && Math.abs(next.timelineStart - start - duration) < 0.05;
            let tailDuration = 0;
            if (isContiguous && next?.transition) {
              if (next.transition.type === "crossfade") {
                tailDuration = next.transition.duration;
              } else if (
                next.transition.type === "dip-to-black" ||
                next.transition.type === "dip-to-white"
              ) {
                tailDuration = next.transition.duration / 2;
              }
            }
            const outgoingTail =
              tailDuration > 0
                ? Math.min(
                    tailDuration,
                    composition.duration - start - duration,
                  )
                : 0;
            const displayedDuration = duration + outgoingTail;
            let visualInput = sharedVisual?.label ?? `${input}:v`;
            const frameFilters = photoInput?.frames(displayedDuration);
            if (frameFilters?.length) {
              const still = `still${suffix}`;
              filters.push(
                `[${visualInput}]${frameFilters.join(",")}[${still}]`,
              );
              visualInput = still;
            }
            if (presentedPhoto) {
              const presentation = await photoPresentationFilters(
                clip,
                assetMap,
                settings,
                {
                  primaryInput: visualInput,
                  nextInput: inputIndex,
                  suffix,
                  duration: displayedDuration,
                  signal: options.signal,
                  look: resolvedLooks.get(clip),
                  primaryColor: resolvePrimaryColor(composition, clip)
                    .correction,
                  ambient: ambient.fills.get(clip.id),
                },
              );
              args.push(...presentation.args);
              inputIndex += presentation.addedInputs;
              filters.push(...presentation.filters);
              warnings.push(...presentation.warnings);
              visualInput = presentation.label;
            }
            if (fade > 0 && clip.transition?.type === "crossfade")
              transform.push(`fade=t=in:st=0:d=${number(fade)}:alpha=1`);
            const opacityPlan = compileClipOpacityFilters(
              clip.animation,
              resolveProjectTimebase(settings),
              `openfilmOpacity${suffix}`,
              MAX_CLIP_OPACITY_SAMPLES_PER_RENDER - opacitySampleCount,
              MAX_CLIP_OPACITY_COMMAND_BYTES_PER_RENDER - opacityCommandBytes,
            );
            opacitySampleCount += opacityPlan.sampleCount;
            opacityCommandBytes += opacityPlan.byteCount;
            if (opacityPlan.filters.length)
              transform.push("format=rgba", ...opacityPlan.filters);
            const trim = sharedVisual
              ? `trim=start=${number(sourceIn - sharedVisual.sourceIn)}:end=${number(sourceOut - sharedVisual.sourceIn)}`
              : asset.mediaType === "image"
                ? `trim=duration=${number(displayedDuration)}`
                : seekInputRange
                  ? `trim=duration=${number(sourceOut - sourceIn)}`
                  : `trim=start=${number(sourceIn)}:end=${number(sourceOut)}`;
            filters.push(
              `[${visualInput}]${trim},settb=AVTB,setpts=(PTS-STARTPTS)/${number(presentedPhoto ? 1 : speed)},${transform.join(",")},tpad=stop_mode=clone:stop_duration=${number(displayedDuration)},trim=duration=${number(displayedDuration)},setpts=PTS-STARTPTS+${startFrame}[${label}]`,
            );
            const merged = `merged${suffix}`;
            const animationTimebase = resolveProjectTimebase(settings);
            const localOutputFrame = `round((t-${number(start)})*${animationTimebase.rateNumerator}/${animationTimebase.rateDenominator})`;
            const animatedPosition =
              animationHasTrack(clip.animation, "x") ||
              animationHasTrack(clip.animation, "y");
            filters.push(
              `[${videoLabel}][${label}]overlay=x='round((W-w)/2+${animationExpression(clip, "x", geometry.x, localOutputFrame)})':y='round((H-h)/2+${animationExpression(clip, "y", geometry.y, localOutputFrame)})':eval=${animatedPosition ? "frame" : "init"}:format=rgb:eof_action=pass:repeatlast=0:enable='gte(${outputFrame},${startFrame})*lt(${outputFrame},${endFrame(displayedDuration)})'[${merged}]`,
            );
            videoLabel = merged;

            if (
              fade > 0 &&
              (clip.transition?.type === "dip-to-black" ||
                clip.transition?.type === "dip-to-white")
            ) {
              const dipColor =
                clip.transition.type === "dip-to-black" ? "black" : "white";
              const dipLabel = `dip${suffix}`;
              const dipHalf = fade / 2;
              const dipEnd = endFrame(fade);
              filters.push(
                `color=c=${dipColor}:s=${settings.width}x${settings.height}:r=${number(settings.frameRate)}:d=${number(fade)},format=rgba,fade=t=in:st=0:d=${number(dipHalf)}:alpha=1,fade=t=out:st=${number(dipHalf)}:d=${number(dipHalf)}:alpha=1,setpts=PTS-STARTPTS+${startFrame}[${dipLabel}]`,
              );
              const dipMerged = `dipmerged${suffix}`;
              filters.push(
                `[${videoLabel}][${dipLabel}]overlay=x=0:y=0:eval=init:format=rgb:eof_action=pass:repeatlast=0:enable='gte(${outputFrame},${startFrame})*lt(${outputFrame},${dipEnd})'[${dipMerged}]`,
              );
              videoLabel = dipMerged;
            }
          }
          if (!audioOnly) pendingTitles.push(addTitle);
          if (legacyAudio) {
            const label = `audio${suffix}`;
            const audioFilters = [
              `atrim=start=${number(sourceIn)}:end=${number(sourceOut)}`,
              "asetpts=PTS-STARTPTS",
              ...audioTempoFilters(speed),
              `volume=${number(clip.transform?.volume ?? 1)}`,
              "apad",
              `atrim=duration=${number(duration)}`,
              ...audioAutomationFilters(clip.audioAutomation, duration),
              `adelay=${resolveClipAudioRange(clip, asset).delayMilliseconds}:all=1`,
            ];
            const audioSource = sharedAudio
              ? `[${sharedAudio.label}]`
              : `[${clipAudioInput}:a]`;
            filters.push(`${audioSource}${audioFilters.join(",")}[${label}]`);
            audioLabels.push(label);
          }
        }
      }
      if (!audioOnly) {
        for (const addTitle of pendingTitles) await addTitle();
        const graphics = await prepareGraphicScenes(
          composition,
          assets,
          settings,
          work,
          {
            signal: options.signal,
            fontPathForStyle: options.fontPathForStyle,
          },
        );
        for (const source of graphics.sources)
          if (
            sources.find((item) => item.assetId === source.assetId)?.sha256 !==
            source.sha256
          )
            throw new Error(
              "Graphic source changed between manifest capture and image preparation.",
            );
        fonts.push(...graphics.fonts);
        fontBindings.push(...graphics.fontBindings);
        warnings.push(...graphics.warnings);
        for (const [index, sequence] of (
          await writeGraphicSequences(graphics, work, options)
        ).entries()) {
          args.push(
            "-framerate",
            number(settings.frameRate),
            "-threads",
            "1",
            "-i",
            sequence.pattern,
          );
          const input = inputIndex++;
          const label = `graphic${index}`;
          filters.push(
            `[${input}:v]format=rgba,setpts=PTS-STARTPTS+${sequence.start}[${label}-source]`,
          );
          filters.push(
            `[${videoLabel}][${label}-source]overlay=x=0:y=0:format=rgb:eval=init:eof_action=pass:repeatlast=0:enable='gte(round(t*${number(settings.frameRate)}),${sequence.start})*lt(round(t*${number(settings.frameRate)}),${sequence.end})'[${label}]`,
          );
          videoLabel = label;
        }
        await graphics.verifySources();
      }
      if (!audioOnly && selectedCaptionTrack) {
        const outputFrame = `round(t*${number(settings.frameRate)})`;
        const cues = [...selectedCaptionTrack.cues].sort(
          (first, second) =>
            first.startMs - second.startMs || first.endMs - second.endMs,
        );
        for (let index = 0; index < cues.length; index++) {
          checkAbort(options.signal);
          const cue = cues[index]!;
          const { startFrame, endFrame } = captionFrameRange(
            cue.startMs,
            cue.endMs,
            settings.frameRate,
          );
          if (endFrame <= startFrame) {
            warnings.push(
              `Caption cue ${cue.id} is shorter than one output frame and was not rendered.`,
            );
            continue;
          }
          const suffix = `caption${index}`;
          const title = await createTitleOverlay(
            cue.text,
            selectedCaptionTrack.style,
            settings,
            join(work, `${suffix}.png`),
            {
              textRuns: cue.textRuns,
              fontPathForStyle: options.fontPathForStyle,
            },
          );
          recordTitleFonts(
            title,
            ["caption", selectedCaptionTrack.id, cue.id],
            !!cue.textRuns,
          );
          warnings.push(...title.warnings);
          for (const warning of cue.warnings ?? [])
            warnings.push(
              warning === "timing-estimated"
                ? `Caption cue ${cue.id} uses estimated segment timing; review its appearance manually.`
                : `Caption cue ${cue.id} has stale transcript alignment; review its appearance manually.`,
            );
          args.push(
            "-framerate",
            number(settings.frameRate),
            "-threads",
            "1",
            "-i",
            title.path,
          );
          const captionInput = inputIndex++;
          const captionFilters = textRasterFilters(endFrame - startFrame);
          filters.push(
            `[${captionInput}:v]${captionFilters.join(",")},setpts=PTS-STARTPTS+${startFrame}[${suffix}-source]`,
          );
          filters.push(
            `[${videoLabel}][${suffix}-source]overlay=x=0:y=0:format=rgb:eval=init:eof_action=pass:repeatlast=0:enable='gte(${outputFrame},${startFrame})*lt(${outputFrame},${endFrame})'[${suffix}]`,
          );
          videoLabel = suffix;
        }
      }
      if (!audioOnly) {
        // The composed frame can inherit full range from a source. Convert its
        // sample values, not just the encoder tag, so independently rendered
        // segments share the same SDR range when joined without re-encoding.
        // Set the actual RGB-to-YUV matrix before signaling it. Unknown and
        // mixed transfers stay on the existing unclassified output path.
        const outputColor =
          hasVisual && retainBt709
            ? [
                "scale=in_range=auto:out_range=tv:out_color_matrix=bt709",
                "format=yuv420p",
                "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
              ]
            : ["scale=in_range=auto:out_range=tv", "format=yuv420p"];
        const finalVideoFilters = exportProfile
          ? [
              // Pad before fps rounds the composed EOF: FFmpeg 6 can otherwise
              // discard the only frame. Trim keeps the exact complete count.
              "tpad=stop_mode=clone:stop=-1",
              `fps=${number(outputFrameRate)}:round=near`,
              ...outputFrameFilters(exportProfile),
              ...outputColor,
              `trim=end_frame=${outputFrameCount}`,
            ]
          : outputColor;
        filters.push(`[${videoLabel}]${finalVideoFilters.join(",")}[vout]`);
      }
      if (audioPlan) {
        const selected = {
          ...audioPlan,
          segments: audioPlan.segments.filter(
            (s) =>
              admitted!.has(s.clipId) &&
              (!options.audioRole || s.role === options.audioRole),
          ),
        };
        const graph = compileAudioMixPlan(selected, composition, audioInputs);
        filters.push(...graph.filters);
        audioLabels.push(...graph.labels);
      }
      if (!videoOnly && audioLabels.length)
        filters.push(
          // Flush and compensate lookahead before the fixed-duration trim so
          // source/record sample positions and the final samples are retained.
          `${audioLabels.map((label) => `[${label}]`).join("")}amix=inputs=${audioLabels.length}:duration=longest:normalize=0,alimiter=limit=0.95:latency=1,apad,atrim=duration=${number(composition.duration)}[aout]`,
        );
      else if (!videoOnly)
        filters.push(
          `anullsrc=r=48000:cl=stereo,atrim=duration=${number(composition.duration)}[aout]`,
        );
      const filterGraph =
        // Output -sws_flags does not reach complex-graph scale filters or
        // their automatically inserted pixel-format conversions. Configure
        // the graph's swscale defaults as well so identical owned PNG inputs
        // use deterministic rounding throughout the composed frame.
        `sws_flags=+accurate_rnd+bitexact;${filters.join(";")}`;
      const filterGraphPath = join(work, "filter-complex.txt");
      await writeFile(filterGraphPath, filterGraph, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      const filterGraphFileOption = await getFilterGraphFileOption();
      args.push(
        "-filter_threads",
        "1",
        "-filter_complex_threads",
        "1",
        filterGraphFileOption,
        filterGraphPath,
      );
      if (options.maximumOutputBytes !== undefined)
        args.push("-fs", String(options.maximumOutputBytes));
      if (!audioOnly)
        args.push(
          "-map",
          "[vout]",
          "-c:v",
          encoding.video,
          "-threads",
          "1",
          ...(encoding.video === "libx264"
            ? ["-x264opts", "threads=1:lookahead_threads=1:sliced_threads=0"]
            : []),
          "-preset",
          encoding.preset,
          "-crf",
          String(encoding.crf),
          "-pix_fmt",
          "yuv420p",
          "-color_range",
          "tv",
          // libx264 can omit the limited-range VUI field when color primaries
          // are unspecified. Signal the converted range without inventing them.
          "-bsf:v",
          "h264_metadata=video_full_range_flag=0",
          "-r",
          number(outputFrameRate),
        );
      if (!videoOnly) args.push("-map", "[aout]");
      if (audioOnly)
        args.push(
          "-vn",
          "-c:a",
          "pcm_s24le",
          "-ar",
          "48000",
          "-ac",
          "2",
          "-t",
          number(outputDuration),
          "-y",
          temporaryOutput,
        );
      else
        args.push(
          ...(videoOnly ? ["-an"] : ["-c:a", "aac", "-ar", "48000"]),
          "-t",
          number(outputDuration),
          "-movflags",
          "+faststart",
          "-y",
          temporaryOutput,
        );
      let progressBuffer = "";
      let lastProgress = -1;
      const publishProgress = (value: number) => {
        const bounded = Math.min(1, Math.max(0, value));
        if (bounded < 1 && bounded - lastProgress < 0.01) return;
        lastProgress = bounded;
        try {
          options.onProgress?.(bounded);
        } catch {
          /* Progress observers do not own the render operation. */
        }
      };
      if (
        snapshot?.fontBindings &&
        sha256(canonicalRenderFontBindings(fontBindings)) !==
          sha256(canonicalRenderFontBindings(snapshot.fontBindings))
      )
        throw new Error(
          "Rendered font assignments changed after crop approval; render a new export frame.",
        );
      if (
        snapshot?.fonts &&
        sha256(canonicalRenderFonts(fonts)) !==
          sha256(canonicalRenderFonts(snapshot.fonts))
      )
        throw new Error(
          "Rendered fonts changed after crop approval; render a new export frame.",
        );
      await runProcess("ffmpeg", args, {
        signal: options.signal,
        timeoutMs: 1800000,
        cwd: work,
        onStdout: (chunk) => {
          progressBuffer += chunk.toString("utf8");
          const lines = progressBuffer.split(/\r?\n/u);
          progressBuffer = lines.pop() ?? "";
          for (const line of lines) {
            const separator = line.indexOf("=");
            if (separator < 0) continue;
            const key = line.slice(0, separator);
            const value = line.slice(separator + 1);
            if (key === "progress" && value === "end") {
              publishProgress(1);
              continue;
            }
            if (key === "out_time_us" || key === "out_time_ms") {
              const microseconds = Number(value);
              if (Number.isFinite(microseconds) && microseconds >= 0)
                publishProgress(microseconds / 1_000_000 / outputDuration);
            }
          }
        },
      });
      checkAbort(options.signal);
      if (
        options.maximumOutputBytes !== undefined &&
        (await stat(temporaryOutput)).size >= options.maximumOutputBytes
      )
        throw new Error("Render output reached its private byte bound.");
      if (audioPlan && audioOnly) {
        const result = await runProcess(
          "ffprobe",
          [
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=duration_ts,time_base,sample_rate,channels,codec_name",
            "-of",
            "json",
            temporaryOutput,
          ],
          { signal: options.signal },
        );
        const stream = JSON.parse(result.stdout.toString("utf8")).streams?.[0];
        const [a = NaN, b = NaN] = String(stream?.time_base)
          .split("/")
          .map(Number);
        if (
          stream?.codec_name !== "pcm_s24le" ||
          Number(stream.sample_rate) !== 48000 ||
          stream.channels !== 2 ||
          Math.round(((Number(stream.duration_ts) * a) / b) * 48000) !==
            audioPlan.durationSamples
        )
          throw new Error(
            "Rendered PCM is truncated or has an invalid audio shape.",
          );
      }
      assertCanonicalAudioCurrent(audioFacts);
      await verifyRenderSources(sources);
      await ambient.verifySources();
      const manifestPath = join(work, "manifest.json");
      await writeRenderManifest(
        manifestPath,
        temporaryOutput,
        composition,
        settings,
        sources,
        fonts,
        warnings,
        options.signal,
        project,
        { override: lookOverride, clips: looks },
        encoding,
        {
          format: audioOnly ? "wav" : "mp4",
          ...(audioPlan
            ? {
                audioPolicy: {
                  version: 1 as const,
                  sampleRate: 48000 as const,
                  planSha256: sha256(audioPlan),
                },
              }
            : {}),
          fontBindings,
          fontDiagnostics,
          ...(videoOnly ? { videoOnly } : {}),
          ...(exportProfile ? { exportProfile } : {}),
          ...(options.audioRole ? { audioRole: options.audioRole } : {}),
          ...(photoClips.some(
            (clip) => clip.layout?.version === 2 || clip.motion?.version === 2,
          )
            ? {
                photoPresentation: {
                  version: 1 as const,
                  bezierBisectionSteps: 24 as const,
                  fills: [...ambient.fills].map(([clipId, fill]) => {
                    const clip = filledPhotoClips.get(clipId)!;
                    const ids = new Set([
                      clip.assetId,
                      ...(clip.layout?.secondary
                        ? [clip.layout.secondary.assetId]
                        : []),
                    ]);
                    return {
                      clipId,
                      sha256: fill.sha256,
                      sources: ambient.sources.filter((source) =>
                        ids.has(source.assetId),
                      ),
                    };
                  }),
                },
              }
            : {}),
        },
      );
      if (snapshot?.sources)
        for (const source of sources)
          if (
            (await hashFile(localPath(source.uri), options.signal)) !==
            source.sha256
          )
            throw new Error(`Source changed during render: ${source.name}`);
      await ambient.assertSourceIdentities();
      await publishRenderPair(temporaryOutput, manifestPath, output, work, {
        assertCurrent:
          snapshot || audioFacts.length
            ? () => {
                checkAbort(options.signal);
                assertCanonicalAudioCurrent(audioFacts);
                snapshot?.assertCurrent();
                for (const source of sources) {
                  const current = statSync(localPath(source.uri));
                  if (
                    current.size !== source.size ||
                    current.mtime.toISOString() !== source.modifiedAt
                  )
                    throw new Error(
                      `Source changed during render: ${source.name}`,
                    );
                }
              }
            : undefined,
      });
      return output;
    } catch (error) {
      retainWork = error instanceof RenderPublicationRecoveryError;
      throw error;
    } finally {
      if (!retainWork) await rm(work, { recursive: true, force: true });
    }
  }
}

function validateClip(clip: Clip, duration: number): void {
  finite(clip.timelineStart, "Clip start");
  finite(clip.timelineDuration, "Clip duration", true);
  if (clip.timelineStart + clip.timelineDuration > duration + 0.00001)
    throw new Error(`Clip ${clip.id} exceeds the composition duration`);
  finite(clip.sourceIn ?? 0, "Source in");
  finite(clip.sourceOut ?? 1, "Source out", true);
  finite(clip.transform?.speed ?? 1, "Speed", true);
  finite(clip.transform?.scale ?? 1, "Scale", true);
  finite(clip.transform?.volume ?? 1, "Volume");
  for (const key of ["x", "y", "rotation"] as const)
    if (
      clip.transform?.[key] !== undefined &&
      !Number.isFinite(clip.transform[key])
    )
      throw new Error(`Transform ${key} must be finite`);
  if (
    clip.transition &&
    ((clip.transition.type !== "crossfade" &&
      clip.transition.type !== "dip-to-black" &&
      clip.transition.type !== "dip-to-white") ||
      !Number.isFinite(clip.transition.duration) ||
      clip.transition.duration < 0 ||
      clip.transition.duration > clip.timelineDuration)
  )
    throw new Error("Transition must fit within the clip duration");
}

export async function renderComposition(
  composition: Composition,
  assets: MediaAsset[],
  outputPath: string,
  settings?: RenderSettings,
  options?: RenderOptions,
): Promise<string> {
  return new FFmpegRenderer().render(
    composition,
    assets,
    outputPath,
    settings,
    options,
  );
}

export * from "./audio-quality.js";

export * from "./primary-color-review.js";
export type { RenderCatalogColorMetadata } from "./manifest.js";
