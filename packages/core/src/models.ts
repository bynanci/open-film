import type { AudioTimingV1 } from "./audio-policy.js";
import type { UserOverrideState } from "./user-overrides.js";
// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.
/** All timeline and source durations use seconds. Source files remain immutable. */
export type MediaType = "image" | "video" | "audio" | "360-video";

export interface MediaReference {
  id: string;
  uri: string;
  type: "file" | "volume" | "external";
  relativePath?: string;
  contentHash?: string;
}

export interface GeoPoint {
  latitude: number;
  longitude: number;
}

export interface GeoRegion extends GeoPoint {
  radiusKm?: number;
  name?: string;
}

export interface MediaAsset {
  id: string;
  uri: string;
  mediaType: MediaType;
  name: string;
  source?: { device?: string; manufacturer?: string; application?: string };
  capturedAt?: string;
  capturedAtConfidence?: number;
  capturedAtSource?: string;
  timezone?: string;
  duration?: number;
  dimensions?: { width: number; height: number };
  frameRate?: number;
  codec?: string;
  colorSpace?: string;
  hdr?: boolean;
  contentHash?: string;
  perceptualHash?: string;
  tags: string[];
  rating?: number;
  state: { favorite?: boolean; rejected?: boolean; locked?: boolean };
  /** Extension keys should be namespaced, e.g. openfilm.audio.transcript. */
  metadata: Record<string, unknown>;
  thumbnailUri?: string;
  proxyUri?: string;
  gps?: GeoPoint;
}

export interface MediaLibrary {
  id: string;
  uri: string;
  name: string;
}

export interface ProjectTimebaseV1 {
  version: 1;
  rateNumerator: number;
  rateDenominator: number;
  dropFrame: boolean;
}

export interface ProjectSettings {
  width: number;
  height: number;
  frameRate: number;
  /** Absent in legacy schema-1 projects; derive without persisting on read. */
  timebase?: ProjectTimebaseV1;
}

/** Render-only output intent; never persisted in project settings or edit history. */
export interface ExportProfile {
  version: 1;
  ratio: "16:9" | "9:16" | "1:1";
  width: number;
  height: number;
  frameRate: number;
  framing: "contain" | "crop";
  /** Crop explicitly requests human review because captions may leave the safe area. */
  subtitleStrategy: "preserve" | "review-crop";
  format: "mp4" | "png" | "wav" | "audio-stems";
  quality: "standard" | "high-detail";
}

/** Film content is independent of the desktop interface language. */
export const PROJECT_CONTENT_LOCALES = ["en-US", "zh-TW", "ja-JP"] as const;
export type ProjectContentLocale = (typeof PROJECT_CONTENT_LOCALES)[number];
export type TextSource = "template" | "user";

/** Persisted creation defaults; templates remain external to the core model. */
export interface FilmSettings {
  templateId: string;
  targetDuration: number;
  maxDuration: number;
}

/** Saved with the script itself so a retry can reconcile catalog commit ambiguity. */
export interface SceneScriptReviewReceipt {
  suggestionId: string;
  requestId: string;
  evidenceHash: string;
  acceptedRevisionId: string;
  acceptedAt: string;
}

export interface StoryCoverageGroupConstraintV1 {
  type: "coverage-group";
  version: 1;
  /** Membership is explicitly curated by the user; no identity inference is implied. */
  kind: "event" | "person";
  groupId: string;
  label: string;
  assetIds: string[];
  minimumCount: number;
}

export interface StoryMediaBalanceConstraintV1 {
  type: "media-balance";
  version: 1;
  /** Counts unique visual source clips in the beat, not their timeline duration. */
  minImages?: number;
  maxImages?: number;
  minVideos?: number;
  maxVideos?: number;
}

export type StoryConstraint =
  | { type: "must-include" | "must-exclude"; assetIds: string[] }
  | { type: "chronological"; enabled?: boolean }
  | { type: "asset-order"; assetIds: string[] }
  | StoryCoverageGroupConstraintV1
  | StoryMediaBalanceConstraintV1;

export interface StoryBeat {
  id: string;
  title: string;
  intent?: string;
  /** Editable planning text; never a claim that narration or motion was rendered. */
  script?: { narration: string; visualDirection: string };
  /** Stable content identity; never derive this from the displayed title. */
  templateBeatKey?: string;
  /** Absent provenance is legacy/user content and must remain unchanged. */
  titleSource?: TextSource;
  intentSource?: TextSource;
  targetDuration?: number;
  minDuration?: number;
  maxDuration?: number;
  candidateAssetIds?: string[];
  selectedAssetIds?: string[];
  constraints?: StoryConstraint[];
}

export interface Story {
  id: string;
  title: string;
  template?: string;
  targetDuration?: number;
  maxDuration?: number;
  beats: StoryBeat[];
  /** Optional Story Graph perspective content. */
  graph?: import("./story-graph.js").StoryGraph;
  presetSnapshot?: import("./presets.js").PresetSnapshot<"story">;
  presetPlanSource?: import("./presets.js").PresetPlanSource;
}

export interface ClipTransform {
  /**
   * Visual geometry follows the shared OpenFilm geometry contract:
   * contain-fit source -> scale -> clockwise rotation -> frame-pixel x/y -> clip.
   */
  scale?: number;
  rotation?: number;
  x?: number;
  y?: number;
  speed?: number;
  volume?: number;
}

/** Coordinates are normalized against the decoded display-oriented source. */
export interface PhotoFocalPoint {
  x: number;
  y: number;
}
export interface PhotoProtectedRegion extends PhotoFocalPoint {
  width: number;
  height: number;
}
export interface PhotoLayoutV1 {
  version: 1;
  preset: "contain" | "hero" | "diptych";
  focalPoint?: PhotoFocalPoint;
  protectedRegion?: PhotoProtectedRegion;
  secondary?: {
    assetId: string;
    focalPoint?: PhotoFocalPoint;
    protectedRegion?: PhotoProtectedRegion;
  };
  /** Space between diptych cells, in composition pixels. */
  gap?: number;
}
export interface PhotoAmbientFillV1 {
  version: 1;
  kind: "ambient";
  /** Gaussian sigma relative to the composition's shorter edge; 0..0.05. */
  blurSigma: number;
  /** Encoded SDR RGB is multiplied by 1 - dim; 0..0.85. */
  dim: number;
}
export interface PhotoLayoutV2 extends Omit<PhotoLayoutV1, "version"> {
  version: 2;
  fill: PhotoAmbientFillV1;
}
export type PhotoLayout = PhotoLayoutV1 | PhotoLayoutV2;
export interface PhotoMotionTransform {
  /** Supported zoom range is 1–10, matching the deterministic renderer adapter. */
  scale: number;
  /** Composition-frame pixels, applied around the frame center. */
  x: number;
  y: number;
}
export interface PhotoMotionV1 {
  version: 1;
  preset: "hold" | "push-in" | "pull-out" | "pan";
  easing: "linear" | "ease-in-out";
  from: PhotoMotionTransform;
  to: PhotoMotionTransform;
}
export interface PhotoBezierEasingV1 {
  version: 1;
  kind: "cubic-bezier";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export interface PhotoMotionV2 extends Omit<
  PhotoMotionV1,
  "version" | "easing"
> {
  version: 2;
  easing: PhotoBezierEasingV1;
}
export type PhotoMotion = PhotoMotionV1 | PhotoMotionV2;
export type PhotoEasing = PhotoMotion["easing"];

export type ClipAnimationProperty =
  "x" | "y" | "scale" | "rotation" | "opacity";
export type ClipAnimationEasing =
  | "hold"
  | "linear"
  | {
      kind: "cubic-bezier";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    };
export interface ClipAnimationKeyV1 {
  frame: number;
  value: number;
  interpolation?: ClipAnimationEasing;
}
export interface ClipAnimationTrackV1 {
  property: ClipAnimationProperty;
  keys: ClipAnimationKeyV1[];
}
/** Declarative, clip-local visual animation; evaluated from integer output frames. */
export interface ClipAnimationV1 {
  version: 1;
  visualTracks?: ClipAnimationTrackV1[];
}

/** Accepted direction evidence is retained in a bounded project history. */
export const MAX_SCENE_DIRECTION_RECEIPTS = 100;
/** Durable Apply acknowledgements are bounded inside the project manifest. */
export const MAX_SILENCE_APPLY_RECEIPTS = 200;

export interface SilenceAnalysisJobDataV1 {
  version: 1;
  projectId: string;
  compositionId: string;
  baseRevision: string;
  requestId: string;
  requestFingerprint: string;
  options: {
    thresholdDb: number;
    minimumSilenceSeconds: number;
    paddingSeconds: number;
  };
  sourceHash: string;
  /** Identity for a selection-only review derived from an immutable parent. */
  parentJobId?: string;
  sourceReviewId?: string;
  selectedCandidateIds?: string[];
  reviewId?: string;
  retryRequests?: { requestId: string; fingerprint: string; attempt: number }[];
  attempt: number;
  applyRequestId?: string;
  applyFingerprint?: string;
  appliedRevision?: string;
}

export interface SilenceApplyReceiptV1 {
  version: 1;
  jobId: string;
  requestId: string;
  fingerprint: string;
  compositionId: string;
  reviewId: string;
  baseRevision: string;
  appliedRevision: string;
  appliedAt: string;
}

interface SceneDirectionReceiptActionBase {
  id: string;
  clipId: string;
  evidence: string;
}

/** Each action stores one presentation change and its exact before/after evidence. */
export type SceneDirectionReceiptAction = SceneDirectionReceiptActionBase &
  (
    | {
        kind: "layout";
        reason: "contain" | "hero";
        before: PhotoLayout | null;
        after: PhotoLayout;
        command: {
          type: "presentation";
          clipId: string;
          layout: PhotoLayout;
          motion?: never;
        };
      }
    | {
        kind: "motion";
        reason: "hold" | "push-in" | "pan";
        before: PhotoMotion | null;
        after: PhotoMotion;
        command: {
          type: "presentation";
          clipId: string;
          layout?: never;
          motion: PhotoMotion;
        };
      }
  );

/** A durable acceptance receipt also reconciles retries after ambiguous catalog writes. */
export interface SceneDirectionReceipt {
  version: 1;
  /** A deterministic preview may be accepted again through a new request after Undo. */
  planId: string;
  requestId: string;
  fingerprint: string;
  compositionId: string;
  storyId: string;
  beatId: string;
  baseRevision: string;
  contextSignature: string;
  acceptedAt: string;
  acceptedRevision: string;
  sourceText: string;
  actions: SceneDirectionReceiptAction[];
}

export interface TitleStyle {
  version: 1;
  role: "film-title" | "scene-statement" | "subtitle";
  fontFamily?: string;
  /** Font dimensions, tracking and maximum width use composition pixels. */
  fontSize?: number;
  fontWeight?: number;
  lineHeight?: number;
  tracking?: number;
  maxWidth?: number;
  align?: "left" | "center" | "right";
  background?: "none" | "scrim";
  position?: "center" | "bottom";
  /** Fade the title and its scrim over the final local timeline seconds; 0..10. */
  fadeOut?: number;
  /** Visible title/scrim distance above the frame bottom as a fraction; 0..0.3. */
  bottomSafeMargin?: number;
  /** Optional fractional safe-frame margins; absent values retain title defaults. */
  safeArea?: { left?: number; right?: number; top?: number; bottom?: number };
  finishing?: import("./title-runs.js").TitleFinishing;
}

export type CaptionCueSource =
  | { kind: "manual" }
  | {
      kind: "transcript";
      assetId: string;
      transcriptId: string;
      transcriptRevisionId: string;
      segmentId: string;
      clipId: string;
      /** Transcript-derived timing remains segment-aligned, never word-inferred. */
      alignment: "segment";
      sourceIn: number;
      sourceOut: number;
    };
export type CaptionCueWarning = "timing-estimated" | "alignment-stale";

export interface CaptionCue {
  version: 1;
  /** Stable identity survives text/time/style edits and transcript refreshes. */
  id: string;
  /** Composition time in integer milliseconds. */
  startMs: number;
  endMs: number;
  text: string;
  textRuns?: import("./title-runs.js").TitleTextRuns;
  source: CaptionCueSource;
  /** Explicit manual-review reasons inherited from transcript mapping. */
  warnings?: CaptionCueWarning[];
  /** Incremented for each manual text or timing revision. */
  manualRevision: number;
}

export interface CaptionTrack {
  version: 1;
  id: string;
  name: string;
  language?: string;
  style: TitleStyle;
  cues: CaptionCue[];
}
export interface AudioAutomationTimeMapV1 {
  version: 1;
  sampleRate: 48000;
  /** Stable source-clip identity shared by fragments with one DSP history. */
  continuityId: string;
  /** First local output sample's position in the original automation clock. */
  offsetSamples: number;
  /** Original clip-local output duration after speed adjustment. */
  durationSamples: number;
  /** Canonical 48 kHz source window used to keep tempo/DSP phase continuous. */
  sourceInSample: number;
  sourceOutSample: number;
  /** Exact original legacy trim; retained before tempo/DSP processing. */
  sourceInSeconds: number;
  sourceOutSeconds: number;
  /** Preserve the original millisecond delivery origin during sample placement. */
  timelineOffsetSeconds: number;
  speed: number;
}

export interface AudioAutomationV1 {
  version: 1;
  role: "music" | "narration" | "ambience" | "dialogue";
  /** Times use local timeline seconds; all gains are linear values from 0 to 1. */
  fadeIn?: number;
  fadeOut?: number;
  points?: { time: number; gain: number }[];
  /** Attack and release are included inside each ducking region. */
  ducking?: {
    start: number;
    end: number;
    gain: number;
    attack: number;
    release: number;
  }[];
}

/** Ripple fragments retain their original post-speed clock and source DSP context. */
export interface AudioAutomationV2 extends Omit<AudioAutomationV1, "version"> {
  version: 2;
  timeMap: AudioAutomationTimeMapV1;
}

export type AudioAutomation = AudioAutomationV1 | AudioAutomationV2;

/** Stable creative recipes; names shown in the product are translated separately. */
export const FILM_LOOK_PRESET_IDS = [
  "none",
  "soft-film",
  "americana",
  "clean-camera",
  "retro",
  "natural",
  "sport",
] as const;
export interface BuiltinFilmLook {
  version: 1;
  preset: (typeof FILM_LOOK_PRESET_IDS)[number];
  /** Recipe-strength interpolation on decoded, encoded-SDR RGB, not linear-light color management. */
  strength: number;
}
export interface LocalFilmLook {
  version: 2;
  preset: "local";
  strength: number;
  snapshot: import("./presets.js").PresetSnapshot<"film-look">;
}
export type FilmLook = BuiltinFilmLook | LocalFilmLook;

/** Bounded primary correction in encoded SDR RGB; not calibrated scene-linear exposure. */
export interface PrimaryColorCorrection {
  version: 1;
  temperature: number;
  exposureEv: number;
  contrast: number;
}

/** Clip-local key for a flat video source. Absence keeps the original alpha. */
export interface ChromaKeyV1 {
  version: 1;
  /** RGB key color in #RRGGBB form. */
  color: string;
  /** Inclusive 0.01..1. */
  similarity: number;
  /** Inclusive 0..1. Zero produces a hard edge. */
  blend: number;
}

export type TransitionType = "crossfade" | "dip-to-black" | "dip-to-white";

export interface Clip {
  userOverrides?: UserOverrideState;
  id: string;
  assetId: string;
  beatId?: string;
  sourceIn?: number;
  sourceOut?: number;
  timelineStart: number;
  timelineDuration: number;
  transform?: ClipTransform;
  /** Optional frame-addressed visual properties. Absent keeps legacy geometry. */
  animation?: ClipAnimationV1;
  title?: string;
  titleRuns?: import("./title-runs.js").TitleTextRuns;
  layout?: PhotoLayout;
  motion?: PhotoMotion;
  titleStyle?: TitleStyle;
  titlePresetSnapshot?: import("./presets.js").PresetSnapshot<"title">;
  audioAutomation?: AudioAutomation;
  audioTiming?: AudioTimingV1;
  coverage?: import("./coverage.js").ClipCoverage;
  /** Absent inherits the scene/film look; explicit `none` preserves original color. */
  look?: FilmLook;
  primaryColor?: PrimaryColorCorrection;
  chromaKey?: ChromaKeyV1;
  /** Protect source selection and edits; ripple timeline positioning remains allowed. */
  locked?: boolean;
  transition?: { type: TransitionType; duration: number };
}

export interface Track {
  id: string;
  type: "video" | "audio" | "music" | "titles" | "overlay";
  /** Overlay tracks never ripple the visual story when their clips change. */
  timing?: "overlay";
  clips: Clip[];
  /** When true, edits on this track are rejected and clips cannot be modified. */
  locked?: boolean;
  /** Target track for new clip insertions or overwrites. */
  target?: boolean;
  /** When true, track audio is muted during playback and render export. */
  muted?: boolean;
  /** When true, only soloed audio tracks are mixed during playback and render export. */
  solo?: boolean;
  /** When false, track visual content is omitted from playback and render output. Default true. */
  visible?: boolean;
}

export interface Composition {
  id: string;
  storyId: string;
  /** Self-contained StoryPlan preset provenance travels with timeline exports. */
  storyPresetSnapshot?: import("./presets.js").PresetSnapshot<"story">;
  duration: number;
  tracks: Track[];
  defaultLook?: FilmLook;
  defaultPrimaryColor?: PrimaryColorCorrection;
  beatPrimaryColors?: { beatId: string; correction: PrimaryColorCorrection }[];
  /** Stable scene IDs keep localized or user-authored titles out of lookup state. */
  beatLooks?: { beatId: string; look: FilmLook }[];
  /** Composition-time captions are optional so legacy schema-1 projects stay valid. */
  captionTracks?: CaptionTrack[];
  /** Declarative Composition-time graphics; absent in legacy schema-1 projects. */
  graphicScenes?: import("./graphic-scenes.js").GraphicScene[];
  /** Optional provenance bindings for editable GraphicScene story templates. */
  graphicSceneTemplates?: import("./graphic-scene-templates.js").GraphicSceneTemplateRecord[];
  /** Audio coverage bindings between primary narrative clips and secondary B-roll clips. */
  coverageAudioBindings?: readonly import("./audio-policy.js").CoverageAudioBindingV1[];
}

export const PROJECT_SCHEMA_VERSION = "1.0.0" as const;
export const CHROMA_KEY_PROJECT_SCHEMA_VERSION = "1.5.0" as const;

export interface OpenFilmProject {
  schemaVersion:
    | typeof PROJECT_SCHEMA_VERSION
    | "1.1.0"
    | "1.2.0"
    | "1.3.0"
    | "1.4.0"
    | typeof CHROMA_KEY_PROJECT_SCHEMA_VERSION;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  mediaLibraries: MediaLibrary[];
  stories: Story[];
  timelines: Composition[];
  settings: ProjectSettings;
  /** Legacy projects without this field use en-US for newly generated text. */
  projectContentLocale?: ProjectContentLocale;
  filmSettings?: FilmSettings;
  sceneScriptReviewReceipts?: SceneScriptReviewReceipt[];
  sceneDirectionReceipts?: SceneDirectionReceipt[];
  /** Ordinary StoryPlan adoptions, persisted atomically with each rough cut. */
  storyPlanReceipts?: import("./story-plan.js").StoryPlanReceipt[];
  /** Idempotency receipts for explicitly accepted silence edits. */
  silenceApplyReceipts?: SilenceApplyReceiptV1[];
  continuityReceipts?: import("./continuity.js").ContinuityReceipt[];
  presetApplicationReceipts?: import("./presets.js").PresetApplicationReceipt[];
}

export interface Event {
  id: string;
  startAt?: string;
  endAt?: string;
  assetIds: string[];
  labels: string[];
  confidence?: number;
  location?: GeoRegion;
}

export interface SimilarityGroup {
  id: string;
  kind: "exact" | "perceptual";
  assetIds: string[];
  confidence: number;
}

export type JobStatus =
  | "queued"
  | "running"
  | "waiting-review"
  | "completed"
  | "failed"
  | "cancelled";

/** Local review execution identity; unknown or foreign owners are never assumed dead. */
export interface ReviewExecutionOwner {
  host: string;
  pid: number;
  token: string;
}

export interface Job {
  id: string;
  type: string;
  status: JobStatus;
  progress?: number;
  /** Source-scoped analysis jobs share the same durable Activity model. */
  assetId?: string;
  storyId?: string;
  beatId?: string;
  scriptField?: "narration" | "visualDirection";
  stage?: string;
  execution?: "cpu" | "gpu";
  model?: string;
  language?: string;
  fallbackReason?: string;
  reviewOwner?: ReviewExecutionOwner;
  /** Local execution identity for transcription, waveform and scene analysis. */
  analysisOwner?: ReviewExecutionOwner;
  /** Durable lifecycle and identities for review-first silence analysis. */
  silenceAnalysis?: SilenceAnalysisJobDataV1;
  /** Durable, project-local attempt state; removed from portable project packages. */
  attempt?: import("./multi-source.js").JobAttempt;
  /** Project-private preview preparation; excluded from portable catalogs. */
  proxyCache?: import("./proxy-cache.js").ProxyCacheTask;
  errors?: {
    uri: string;
    stage: string;
    message: string;
    code?: string;
    params?: Record<string, string | number>;
    detail?: string;
  }[];
  createdAt?: string;
  updatedAt?: string;
}

export interface ScoreResult {
  score: number;
  factors: { id: string; score: number; reason?: string }[];
}

export interface StoryContext {
  assets?: MediaAsset[];
  preferredTags?: string[];
  eventAssetIds?: string[];
  weights?: Record<string, number>;
}

/** Browser-safe ID generation; adapters may supply their own IDs. */
export function createId(prefix = ""): string {
  const id =
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  return prefix ? `${prefix}-${id}` : id;
}

export function createProject(title: string): OpenFilmProject {
  if (typeof title !== "string" || !title.trim()) {
    throw new Error("Project title must be a non-empty string.");
  }
  const now = new Date().toISOString();
  return {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    id: createId("project"),
    title: title.trim(),
    createdAt: now,
    updatedAt: now,
    mediaLibraries: [],
    stories: [],
    timelines: [],
    settings: {
      width: 1920,
      height: 1080,
      frameRate: 30,
      timebase: {
        version: 1,
        rateNumerator: 30,
        rateDenominator: 1,
        dropFrame: false,
      },
    },
  };
}
