import {
  AUDIO_AUTOMATION_PROJECT_SCHEMA_VERSION,
  AUDIO_PROJECT_SCHEMA_VERSION,
  validateAudioTiming,
  resolveAudioTimingRange,
  validateCoverageAudioBindings,
  resolveMappedAutomationWindow,
} from "./audio-policy.js";
import { validateClipCoverage } from "./coverage.js";
import {
  CLIP_ANIMATION_PROJECT_SCHEMA_VERSION,
  clipAnimationMaxFrame,
  promoteClipAnimationProject,
  validateClipAnimation,
} from "./clip-animation.js";
import { MAX_CONTINUITY_RECEIPTS } from "./continuity.js";
import {
  PINNED_PROJECT_SCHEMA_VERSION,
  validateUserOverrideState,
} from "./user-overrides.js";
// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.
import {
  PROJECT_SCHEMA_VERSION,
  CHROMA_KEY_PROJECT_SCHEMA_VERSION,
  PROJECT_CONTENT_LOCALES,
  MAX_SILENCE_APPLY_RECEIPTS,
  MAX_SCENE_DIRECTION_RECEIPTS,
  FILM_LOOK_PRESET_IDS,
  type Composition,
  type Clip,
  type ChromaKeyV1,
  type Job,
  type MediaAsset,
  type OpenFilmProject,
  type Story,
  type PhotoLayout,
  type PhotoMotion,
  type PhotoEasing,
  type TitleStyle,
  type AudioAutomation,
  type FilmLook,
  type PrimaryColorCorrection,
  type CaptionCueSource,
  type CaptionTrack,
  type ProjectSettings,
  type ProjectTimebaseV1,
} from "./models.js";
import { resolveProjectTimebase } from "./timebase.js";
import { validateTitleTextRuns, validateTitleFinishing } from "./title-runs.js";
import {
  isCaptionTextValid,
  MAX_CAPTION_CUE_COUNT,
  MAX_CAPTION_TEXT_CHARACTERS,
  MAX_CAPTION_TIME_MS,
} from "./caption-text.js";
import {
  validateGraphicScenes,
  graphicSceneAssetIds,
} from "./graphic-scenes.js";
import { validateGraphicSceneTemplates } from "./graphic-scene-templates.js";
import { validateStoryGraph } from "./story-graph.js";
import {
  validatePresetSnapshot,
  validatePresetPlanSource,
  validatePresetReceipts,
  projectPresetSnapshots,
  assertPresetJsonData,
} from "./presets.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

/** The failing field is included so callers can display an actionable error. */
export class ProjectValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ProjectValidationError";
    this.issues = [{ path, message }];
  }
}

export interface ProjectValidationOptions {
  /** Optional catalog IDs: project manifests deliberately do not embed assets. */
  assetIds?: Iterable<string>;
}

type ObjectValue = Record<string, unknown>;

function fail(path: string, message: string): never {
  throw new ProjectValidationError(path, message);
}

function object(value: unknown, path: string): ObjectValue {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    fail(path, "expected a plain object");
  }
  return value as ObjectValue;
}

function array(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path, "expected an array");
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i))
      fail(`${path}[${i}]`, "sparse arrays cannot be persisted");
  }
  return value;
}

function string(value: unknown, path: string): string {
  if (typeof value !== "string" || !value.trim())
    fail(path, "expected a non-empty string");
  return value;
}

/** Match the bounded knowledge identifiers without importing its cyclic domain. */
function receiptIdentifier(value: unknown, path: string): void {
  const text = string(value, path);
  if (text.length > 256) fail(path, "expected at most 256 UTF-16 code units");
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (point < 32 || point === 127 || (point >= 0xd800 && point <= 0xdfff))
      fail(path, "expected well-formed Unicode without control characters");
  }
}

function number(
  value: unknown,
  path: string,
  min = -Infinity,
  max = Infinity,
): number {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    value < min ||
    value > max
  ) {
    fail(path, `expected a finite number between ${min} and ${max}`);
  }
  return value;
}

function positive(value: unknown, path: string): number {
  const result = number(value, path, 0);
  if (result === 0) fail(path, "expected a number greater than zero");
  return result;
}

function dimension(value: unknown, path: string): void {
  if (!Number.isInteger(positive(value, path)))
    fail(path, "expected a positive integer");
}

function schemaBefore(current: string, minimum: string): boolean {
  const actual = current.split(".").map(Number);
  const floor = minimum.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    if (actual[index]! < floor[index]!) return true;
    if (actual[index]! > floor[index]!) return false;
  }
  return false;
}

function boolean(value: unknown, path: string): void {
  if (typeof value !== "boolean") fail(path, "expected a boolean");
}

function optional(
  value: ObjectValue,
  key: string,
  path: string,
  check: (v: unknown, p: string) => unknown,
): void {
  if (value[key] !== undefined) check(value[key], `${path}.${key}`);
}

function choice(
  value: unknown,
  path: string,
  values: readonly string[],
): string {
  const result = string(value, path);
  if (!values.includes(result))
    fail(path, `expected one of ${values.join(", ")}`);
  return result;
}

function presentationObject(
  value: unknown,
  path: string,
  keys: string[],
): ObjectValue {
  const data = object(value, path);
  for (const key of Object.keys(data))
    if (!keys.includes(key))
      fail(`${path}.${key}`, "unsupported presentation field");
  return data;
}

function filmLook(value: unknown, path: string): FilmLook {
  assertPresetJsonData(value);
  if (
    value &&
    typeof value === "object" &&
    Object.getOwnPropertyDescriptor(value, "version")?.value === 2
  ) {
    const data = presentationObject(value, path, [
      "version",
      "preset",
      "strength",
      "snapshot",
    ]);
    if (data.preset !== "local")
      fail(`${path}.preset`, "expected local preset discriminator");
    number(data.strength, `${path}.strength`, 0, 1);
    validatePresetSnapshot(data.snapshot, "film-look");
    return data as unknown as FilmLook;
  }
  const data = presentationObject(value, path, [
    "version",
    "preset",
    "strength",
  ]);
  if (data.version !== 1)
    fail(`${path}.version`, "expected supported look version 1");
  choice(data.preset, `${path}.preset`, FILM_LOOK_PRESET_IDS);
  const strength = number(data.strength, `${path}.strength`, 0);
  if (strength > 1)
    fail(`${path}.strength`, "expected a strength between 0 and 1");
  return data as unknown as FilmLook;
}

export function validateFilmLook(value: unknown): FilmLook {
  filmLook(value, "look");
  return copyJson(value, "look") as FilmLook;
}

function primaryColor(value: unknown, path: string): PrimaryColorCorrection {
  const data = presentationObject(value, path, [
    "version",
    "temperature",
    "exposureEv",
    "contrast",
  ]);
  if (data.version !== 1)
    fail(`${path}.version`, "expected supported primary color version 1");
  number(data.temperature, `${path}.temperature`, -1, 1);
  number(data.exposureEv, `${path}.exposureEv`, -2, 2);
  number(data.contrast, `${path}.contrast`, 0.5, 1.5);
  return data as unknown as PrimaryColorCorrection;
}
export function validatePrimaryColorCorrection(
  value: unknown,
): PrimaryColorCorrection {
  primaryColor(value, "primaryColor");
  return copyJson(value, "primaryColor") as PrimaryColorCorrection;
}

function chromaKey(value: unknown, path: string): ChromaKeyV1 {
  const fields = ["version", "color", "similarity", "blend"];
  const data = presentationObject(value, path, fields);
  if (Reflect.ownKeys(data).length !== fields.length)
    fail(path, "expected only version, color, similarity and blend");
  for (const field of fields) {
    const descriptor = Object.getOwnPropertyDescriptor(data, field);
    if (!descriptor?.enumerable || !("value" in descriptor))
      fail(`${path}.${field}`, "expected own JSON data");
  }
  versionOne(data, path);
  const color = string(data.color, `${path}.color`);
  if (!/^#[0-9a-fA-F]{6}$/.test(color))
    fail(`${path}.color`, "expected a #RRGGBB color");
  return {
    version: 1,
    color,
    similarity: number(data.similarity, `${path}.similarity`, 0.01, 1),
    blend: number(data.blend, `${path}.blend`, 0, 1),
  };
}

export function validateChromaKey(value: unknown): ChromaKeyV1 {
  return chromaKey(value, "chromaKey");
}

function checkClipChromaKey(
  clip: object,
  trackType: unknown,
  path: string,
  schemaVersion?: string,
): void {
  const descriptor = Object.getOwnPropertyDescriptor(clip, "chromaKey");
  if (!descriptor?.enumerable || !("value" in descriptor))
    fail(path, "expected own JSON data");
  if (
    schemaVersion &&
    schemaBefore(schemaVersion, CHROMA_KEY_PROJECT_SCHEMA_VERSION)
  )
    fail(path, "requires project schema 1.5.0");
  if (trackType !== "video" && trackType !== "overlay")
    fail(path, "chroma key requires a video or overlay track");
  chromaKey(descriptor.value, path);
}

/** Manifests reference the catalog by ID. Supply a lookup wherever media is available. */
export function assertChromaKeySources(
  composition: Composition,
  lookup?: (assetId: string) => Pick<MediaAsset, "mediaType"> | undefined,
): void {
  const verified = new Set<string>();
  for (const track of composition.tracks) {
    for (const clip of track.clips) {
      if (!("chromaKey" in clip)) continue;
      const path = `clip[${clip.id}].chromaKey`;
      checkClipChromaKey(clip, track.type, path);
      if (!lookup || verified.has(clip.assetId)) continue;
      if (lookup(clip.assetId)?.mediaType !== "video")
        fail(path, "chroma key requires a flat video source");
      verified.add(clip.assetId);
    }
  }
}

/** Promote both visual capabilities on one detached snapshot. Undo never lowers the floor. */
export function promoteVisualProject(
  project: OpenFilmProject,
): OpenFilmProject {
  const next = promoteClipAnimationProject(project);
  if (
    schemaBefore(next.schemaVersion, CHROMA_KEY_PROJECT_SCHEMA_VERSION) &&
    next.timelines.some((composition) =>
      composition.tracks.some((track) =>
        track.clips.some((clip) => Object.hasOwn(clip, "chromaKey")),
      ),
    )
  )
    next.schemaVersion = CHROMA_KEY_PROJECT_SCHEMA_VERSION;
  return next;
}

function versionOne(value: ObjectValue, path: string): void {
  if (value.version !== 1)
    fail(`${path}.version`, "expected supported presentation version 1");
}

function focalPoint(value: unknown, path: string): void {
  const data = presentationObject(value, path, ["x", "y"]);
  number(data.x, `${path}.x`, 0, 1);
  number(data.y, `${path}.y`, 0, 1);
}

function protectedRegion(value: unknown, path: string): void {
  const data = presentationObject(value, path, ["x", "y", "width", "height"]);
  const x = number(data.x, `${path}.x`, 0, 1);
  const y = number(data.y, `${path}.y`, 0, 1);
  const width = positive(data.width, `${path}.width`);
  const height = positive(data.height, `${path}.height`);
  if (x + width > 1 + 1e-9 || y + height > 1 + 1e-9)
    fail(path, "protected region must fit inside the normalized source");
}

function photoLayout(value: unknown, path: string): PhotoLayout {
  const version = object(value, path).version;
  const data = presentationObject(value, path, [
    "version",
    "preset",
    "focalPoint",
    "protectedRegion",
    "secondary",
    "gap",
    ...(version === 2 ? ["fill"] : []),
  ]);
  if (version !== 1 && version !== 2)
    fail(`${path}.version`, "expected supported photo layout version 1 or 2");
  if (version === 2) {
    const fill = presentationObject(data.fill, `${path}.fill`, [
      "version",
      "kind",
      "blurSigma",
      "dim",
    ]);
    versionOne(fill, `${path}.fill`);
    choice(fill.kind, `${path}.fill.kind`, ["ambient"]);
    number(fill.blurSigma, `${path}.fill.blurSigma`, 0, 0.05);
    number(fill.dim, `${path}.fill.dim`, 0, 0.85);
  }
  const preset = choice(data.preset, `${path}.preset`, [
    "contain",
    "hero",
    "diptych",
  ]);
  optional(data, "focalPoint", path, focalPoint);
  optional(data, "protectedRegion", path, protectedRegion);
  optional(data, "gap", path, (v, p) => number(v, p, 0));
  optional(data, "secondary", path, (v, p) => {
    const secondary = presentationObject(v, p, [
      "assetId",
      "focalPoint",
      "protectedRegion",
    ]);
    string(secondary.assetId, `${p}.assetId`);
    optional(secondary, "focalPoint", p, focalPoint);
    optional(secondary, "protectedRegion", p, protectedRegion);
  });
  if (preset === "diptych" && data.secondary === undefined)
    fail(`${path}.secondary`, "diptych requires a second image");
  if (
    preset !== "diptych" &&
    (data.secondary !== undefined || data.gap !== undefined)
  )
    fail(path, "secondary image and gap apply only to diptych");
  return data as unknown as PhotoLayout;
}

export function validatePhotoLayout(value: unknown): PhotoLayout {
  photoLayout(value, "layout");
  return copyJson(value, "layout") as PhotoLayout;
}

function photoBezier(value: unknown, path: string): void {
  const data = presentationObject(value, path, [
    "version",
    "kind",
    "x1",
    "y1",
    "x2",
    "y2",
  ]);
  versionOne(data, path);
  choice(data.kind, `${path}.kind`, ["cubic-bezier"]);
  const x1 = number(data.x1, `${path}.x1`, 0, 1);
  const y1 = number(data.y1, `${path}.y1`, 0, 1);
  const x2 = number(data.x2, `${path}.x2`, 0, 1);
  const y2 = number(data.y2, `${path}.y2`, 0, 1);
  if (x1 > x2 || y1 > y2)
    fail(path, "Bezier control points must be ordered on both axes");
}

export function validatePhotoEasing(value: unknown): PhotoEasing {
  if (typeof value === "string")
    return choice(value, "easing", ["linear", "ease-in-out"]) as PhotoEasing;
  photoBezier(value, "easing");
  return copyJson(value, "easing") as PhotoEasing;
}

function photoMotion(value: unknown, path: string): PhotoMotion {
  const data = presentationObject(value, path, [
    "version",
    "preset",
    "easing",
    "from",
    "to",
  ]);
  if (data.version !== 1 && data.version !== 2)
    fail(`${path}.version`, "expected supported photo motion version 1 or 2");
  choice(data.preset, `${path}.preset`, ["hold", "push-in", "pull-out", "pan"]);
  if (data.version === 1)
    choice(data.easing, `${path}.easing`, ["linear", "ease-in-out"]);
  else photoBezier(data.easing, `${path}.easing`);
  for (const endpoint of ["from", "to"]) {
    const transform = presentationObject(
      data[endpoint],
      `${path}.${endpoint}`,
      ["scale", "x", "y"],
    );
    number(transform.scale, `${path}.${endpoint}.scale`, 1, 10);
    number(transform.x, `${path}.${endpoint}.x`);
    number(transform.y, `${path}.${endpoint}.y`);
  }
  return data as unknown as PhotoMotion;
}

export function validatePhotoMotion(value: unknown): PhotoMotion {
  photoMotion(value, "motion");
  return copyJson(value, "motion") as PhotoMotion;
}

function titleStyle(value: unknown, path: string): TitleStyle {
  const data = presentationObject(value, path, [
    "version",
    "role",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "tracking",
    "maxWidth",
    "align",
    "background",
    "position",
    "fadeOut",
    "bottomSafeMargin",
    "safeArea",
    "finishing",
  ]);
  versionOne(data, path);
  choice(data.role, `${path}.role`, [
    "film-title",
    "scene-statement",
    "subtitle",
  ]);
  optional(data, "fontFamily", path, (v, p) => {
    const family = string(v, p);
    if (
      family.length > 256 ||
      [...family].some((character) => {
        const code = character.codePointAt(0)!;
        return code < 32 || code === 127;
      })
    )
      fail(p, "expected a font family without control characters");
  });
  optional(data, "fontSize", path, (v, p) => {
    positive(v, p);
    number(v, p, 0, 4096);
  });
  optional(data, "maxWidth", path, positive);
  optional(data, "fontWeight", path, (v, p) => {
    if (!Number.isInteger(number(v, p, 100, 900)))
      fail(p, "expected an integer font weight");
  });
  optional(data, "lineHeight", path, (v, p) => number(v, p, 1, 4));
  optional(data, "tracking", path, (v, p) =>
    number(v, p, 0, Math.min(100, Number(data.fontSize ?? 100))),
  );
  optional(data, "align", path, (v, p) =>
    choice(v, p, ["left", "center", "right"]),
  );
  optional(data, "background", path, (v, p) => choice(v, p, ["none", "scrim"]));
  optional(data, "position", path, (v, p) =>
    choice(v, p, ["center", "bottom"]),
  );
  optional(data, "fadeOut", path, (v, p) => number(v, p, 0, 10));
  optional(data, "finishing", path, (v) => {
    validateTitleFinishing(v);
  });
  optional(data, "bottomSafeMargin", path, (v, p) => number(v, p, 0, 0.3));
  optional(data, "safeArea", path, (v, p) => {
    const safe = presentationObject(v, p, ["left", "right", "top", "bottom"]);
    for (const edge of ["left", "right", "top", "bottom"])
      optional(safe, edge, p, (edgeValue, edgePath) =>
        number(edgeValue, edgePath, 0, 0.3),
      );
    if (
      Number(safe.left ?? 0.08) + Number(safe.right ?? 0.08) >= 0.95 ||
      Number(safe.top ?? 0.08) + Number(safe.bottom ?? 0.08) >= 0.95
    )
      fail(p, "safe-area margins leave no usable frame area");
  });
  return data as unknown as TitleStyle;
}

export function validateTitleStyle(value: unknown): TitleStyle {
  titleStyle(value, "titleStyle");
  return copyJson(value, "titleStyle") as TitleStyle;
}

function captionCueSource(value: unknown, path: string): CaptionCueSource {
  const record = object(value, path);
  const kind = choice(record.kind, `${path}.kind`, ["manual", "transcript"]);
  if (kind === "manual") {
    presentationObject(value, path, ["kind"]);
    return { kind };
  }
  const source = presentationObject(value, path, [
    "kind",
    "assetId",
    "transcriptId",
    "transcriptRevisionId",
    "segmentId",
    "clipId",
    "alignment",
    "sourceIn",
    "sourceOut",
  ]);
  for (const field of [
    "assetId",
    "transcriptId",
    "transcriptRevisionId",
    "segmentId",
    "clipId",
  ])
    receiptIdentifier(source[field], `${path}.${field}`);
  choice(source.alignment, `${path}.alignment`, ["segment"]);
  const sourceIn = number(source.sourceIn, `${path}.sourceIn`, 0);
  const sourceOut = positive(source.sourceOut, `${path}.sourceOut`);
  if (sourceOut <= sourceIn)
    fail(`${path}.sourceOut`, "must be greater than sourceIn");
  return source as unknown as CaptionCueSource;
}

function captionTrack(
  value: unknown,
  path: string,
  compositionDuration: number,
): CaptionTrack {
  const data = presentationObject(value, path, [
    "version",
    "id",
    "name",
    "language",
    "style",
    "cues",
  ]);
  versionOne(data, path);
  receiptIdentifier(data.id, `${path}.id`);
  const name = string(data.name, `${path}.name`);
  if (name.length > 256)
    fail(`${path}.name`, "expected at most 256 characters");
  optional(data, "language", path, (v, p) => {
    const language = string(v, p);
    if (
      language.length > 35 ||
      !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u.test(language)
    )
      fail(p, "expected a bounded BCP-47 language tag");
  });
  titleStyle(data.style, `${path}.style`);
  if ((data.style as Record<string, unknown>).role !== "subtitle")
    fail(`${path}.style.role`, "caption tracks require the subtitle role");
  const cues = array(data.cues, `${path}.cues`);
  if (cues.length > MAX_CAPTION_CUE_COUNT)
    fail(`${path}.cues`, `expected at most ${MAX_CAPTION_CUE_COUNT} cues`);
  const cueIds = new Set<string>();
  let textCharacters = 0;
  const maximumEnd = Math.min(
    MAX_CAPTION_TIME_MS,
    Math.floor(compositionDuration * 1000 + 1e-7),
  );
  cues.forEach((entry, index) => {
    const cuePath = `${path}.cues[${index}]`;
    const cue = presentationObject(entry, cuePath, [
      "version",
      "id",
      "startMs",
      "endMs",
      "text",
      "textRuns",
      "source",
      "warnings",
      "manualRevision",
    ]);
    versionOne(cue, cuePath);
    receiptIdentifier(cue.id, `${cuePath}.id`);
    const id = cue.id as string;
    if (cueIds.has(id)) fail(`${cuePath}.id`, `duplicate caption cue ID ${id}`);
    cueIds.add(id);
    const start = number(
      cue.startMs,
      `${cuePath}.startMs`,
      0,
      MAX_CAPTION_TIME_MS,
    );
    const end = number(cue.endMs, `${cuePath}.endMs`, 0, MAX_CAPTION_TIME_MS);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end))
      fail(cuePath, "caption times must be integer milliseconds");
    if (end <= start) fail(`${cuePath}.endMs`, "must follow startMs");
    if (end > maximumEnd)
      fail(`${cuePath}.endMs`, "caption cue extends beyond the composition");
    const text = string(cue.text, `${cuePath}.text`);
    optional(cue, "textRuns", cuePath, (value) => {
      validateTitleTextRuns(value, text);
    });
    if (!text.trim() || !isCaptionTextValid(text))
      fail(`${cuePath}.text`, "expected non-empty safe Unicode caption text");
    textCharacters += text.length;
    if (textCharacters > MAX_CAPTION_TEXT_CHARACTERS)
      fail(`${path}.cues`, "caption text exceeds the composition limit");
    const revision = number(cue.manualRevision, `${cuePath}.manualRevision`, 0);
    if (!Number.isSafeInteger(revision))
      fail(`${cuePath}.manualRevision`, "expected a nonnegative safe integer");
    captionCueSource(cue.source, `${cuePath}.source`);
    optional(cue, "warnings", cuePath, (warnings, warningsPath) => {
      const entries = array(warnings, warningsPath);
      if (entries.length > 2)
        fail(warningsPath, "expected at most two caption review warnings");
      const supported = new Set<string>();
      entries.forEach((warning, warningIndex) => {
        const value = choice(warning, `${warningsPath}[${warningIndex}]`, [
          "timing-estimated",
          "alignment-stale",
        ]);
        if (supported.has(value))
          fail(`${warningsPath}[${warningIndex}]`, "duplicate caption warning");
        supported.add(value);
      });
    });
  });
  return data as unknown as CaptionTrack;
}

function audioAutomation(
  value: unknown,
  path: string,
  clipDuration = Infinity,
): AudioAutomation {
  const data = presentationObject(value, path, [
    "version",
    "role",
    "fadeIn",
    "fadeOut",
    "points",
    "ducking",
    "timeMap",
  ]);
  if (data.version !== 1 && data.version !== 2)
    fail(`${path}.version`, "expected audio automation version 1 or 2");
  let envelopeDuration = clipDuration;
  if (data.version === 1) {
    if (Object.hasOwn(data, "timeMap"))
      fail(`${path}.timeMap`, "requires audio automation version 2");
  } else {
    if (!Object.hasOwn(data, "timeMap"))
      fail(`${path}.timeMap`, "required for audio automation version 2");
    const timeMap = presentationObject(data.timeMap, `${path}.timeMap`, [
      "version",
      "sampleRate",
      "continuityId",
      "offsetSamples",
      "durationSamples",
      "sourceInSample",
      "sourceOutSample",
      "sourceInSeconds",
      "sourceOutSeconds",
      "timelineOffsetSeconds",
      "speed",
    ]);
    if (timeMap.version !== 1)
      fail(`${path}.timeMap.version`, "unsupported audio clock version");
    if (timeMap.sampleRate !== 48000)
      fail(
        `${path}.timeMap.sampleRate`,
        "expected the canonical 48000 Hz clock",
      );
    const continuityId = string(
        timeMap.continuityId,
        `${path}.timeMap.continuityId`,
      ),
      offsetSamples = number(
        timeMap.offsetSamples,
        `${path}.timeMap.offsetSamples`,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
      durationSamples = number(
        timeMap.durationSamples,
        `${path}.timeMap.durationSamples`,
        1,
        Number.MAX_SAFE_INTEGER,
      ),
      sourceInSample = number(
        timeMap.sourceInSample,
        `${path}.timeMap.sourceInSample`,
        0,
        Number.MAX_SAFE_INTEGER,
      ),
      sourceOutSample = number(
        timeMap.sourceOutSample,
        `${path}.timeMap.sourceOutSample`,
        1,
        Number.MAX_SAFE_INTEGER,
      );
    if (!continuityId.trim() || continuityId.length > 256)
      fail(`${path}.timeMap.continuityId`, "expected a 1–256 character ID");
    for (const [key, sample] of Object.entries({
      offsetSamples,
      durationSamples,
      sourceInSample,
      sourceOutSample,
    }))
      if (!Number.isSafeInteger(sample))
        fail(`${path}.timeMap.${key}`, "expected a safe integer sample");
    if (durationSamples <= 0 || offsetSamples >= durationSamples)
      fail(`${path}.timeMap`, "the automation window must be inside its clock");
    if (sourceOutSample <= sourceInSample)
      fail(`${path}.timeMap.sourceOutSample`, "must follow sourceInSample");
    const sourceInSeconds = number(
        timeMap.sourceInSeconds,
        `${path}.timeMap.sourceInSeconds`,
        0,
      ),
      sourceOutSeconds = number(
        timeMap.sourceOutSeconds,
        `${path}.timeMap.sourceOutSeconds`,
        0,
      );
    if (
      sourceOutSeconds <= sourceInSeconds ||
      Math.round(sourceInSeconds * 48000) !== sourceInSample ||
      Math.round(sourceOutSeconds * 48000) !== sourceOutSample
    )
      fail(
        `${path}.timeMap`,
        "original source seconds must match the canonical source window",
      );
    number(
      timeMap.timelineOffsetSeconds,
      `${path}.timeMap.timelineOffsetSeconds`,
      -0.0005,
      0.0005,
    );
    number(timeMap.speed, `${path}.timeMap.speed`, Number.MIN_VALUE);
    if (Number.isFinite(clipDuration)) {
      const currentClipSamples = Math.round(clipDuration * 48000);
      if (
        !Number.isSafeInteger(currentClipSamples) ||
        offsetSamples + currentClipSamples > durationSamples + 1
      )
        fail(`${path}.timeMap`, "the clip window exceeds its original clock");
    }
    envelopeDuration = durationSamples / 48000;
  }
  choice(data.role, `${path}.role`, [
    "music",
    "narration",
    "ambience",
    "dialogue",
  ]);
  for (const key of ["fadeIn", "fadeOut"])
    optional(data, key, path, (v, p) => number(v, p, 0, envelopeDuration));
  optional(data, "points", path, (v, p) => {
    const points = array(v, p);
    if (points.length > 1000) fail(p, "at most 1000 gain points are supported");
    let previous = -1;
    points.forEach((entry, index) => {
      const pointPath = `${p}[${index}]`;
      const point = presentationObject(entry, pointPath, ["time", "gain"]);
      const time = number(point.time, `${pointPath}.time`, 0, envelopeDuration);
      if (time <= previous)
        fail(
          `${pointPath}.time`,
          "gain points must have strictly increasing times",
        );
      previous = time;
      number(point.gain, `${pointPath}.gain`, 0, 1);
    });
  });
  optional(data, "ducking", path, (v, p) => {
    const regions = array(v, p);
    if (regions.length > 1000)
      fail(p, "at most 1000 ducking regions are supported");
    regions.forEach((entry, index) => {
      const regionPath = `${p}[${index}]`;
      const region = presentationObject(entry, regionPath, [
        "start",
        "end",
        "gain",
        "attack",
        "release",
      ]);
      const start = number(
          region.start,
          `${regionPath}.start`,
          0,
          envelopeDuration,
        ),
        end = number(region.end, `${regionPath}.end`, 0, envelopeDuration);
      if (end <= start)
        fail(`${regionPath}.end`, "ducking end must follow its start");
      number(region.gain, `${regionPath}.gain`, 0, 1);
      const attack = number(
        region.attack,
        `${regionPath}.attack`,
        0,
        end - start,
      );
      const release = number(
        region.release,
        `${regionPath}.release`,
        0,
        end - start,
      );
      if (attack + release > end - start + 1e-9)
        fail(
          regionPath,
          "ducking attack and release must fit within the region",
        );
    });
  });
  return data as unknown as AudioAutomation;
}

export function validateAudioAutomation(
  value: unknown,
  duration?: number,
): AudioAutomation {
  if (duration !== undefined) positive(duration, "audioAutomation.duration");
  audioAutomation(value, "audioAutomation", duration);
  return copyJson(value, "audioAutomation") as AudioAutomation;
}

/** Persist timestamps with a timezone; a date-only or ambiguous local time is invalid. */
function timestamp(value: unknown, path: string): string {
  const result = string(value, path);
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/.exec(
      result,
    );
  if (!match || !Number.isFinite(Date.parse(result)))
    fail(path, "expected an ISO 8601 timestamp with a timezone");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > (days[month - 1] ?? 0) ||
    Number(match[4]) > 23 ||
    Number(match[5]) > 59 ||
    Number(match[6]) > 59 ||
    Number(match[8] ?? 0) > 23 ||
    Number(match[9] ?? 0) > 59
  )
    fail(path, "timestamp contains an invalid calendar date or time");
  return result;
}

function directionText(value: unknown, path: string): void {
  const text = string(value, path);
  if ([...text].length > 8000)
    fail(path, "expected at most 8000 Unicode code points");
  for (const character of text) {
    const point = character.codePointAt(0)!;
    if (
      (point < 32 && ![9, 10, 13].includes(point)) ||
      (point >= 127 && point <= 159) ||
      (point >= 0xd800 && point <= 0xdfff)
    )
      fail(
        path,
        "expected well-formed Unicode text without control characters",
      );
  }
}

function directionDigest(value: unknown, path: string): void {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value))
    fail(path, "expected a 64-character hexadecimal digest");
}

/** Compare validated snapshots by fields so JSON property order has no meaning. */
function sameDirectionSnapshot(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (
    left === null ||
    right === null ||
    typeof left !== "object" ||
    typeof right !== "object"
  )
    return false;
  const leftObject = left as ObjectValue;
  const rightObject = right as ObjectValue;
  const leftKeys = Object.keys(leftObject).filter(
    (key) => leftObject[key] !== undefined,
  );
  const rightKeys = Object.keys(rightObject).filter(
    (key) => rightObject[key] !== undefined,
  );
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(rightObject, key) &&
        sameDirectionSnapshot(leftObject[key], rightObject[key]),
    )
  );
}

function sceneDirectionReceipts(value: unknown, path: string): void {
  const receipts = array(value, path);
  if (receipts.length > MAX_SCENE_DIRECTION_RECEIPTS)
    fail(
      path,
      `at most ${MAX_SCENE_DIRECTION_RECEIPTS} scene direction receipts are supported`,
    );
  const requests = new Set<string>();
  receipts.forEach((entry, index) => {
    const receiptPath = `${path}[${index}]`;
    const receipt = presentationObject(entry, receiptPath, [
      "version",
      "planId",
      "requestId",
      "fingerprint",
      "compositionId",
      "storyId",
      "beatId",
      "baseRevision",
      "contextSignature",
      "acceptedAt",
      "acceptedRevision",
      "sourceText",
      "actions",
    ]);
    versionOne(receipt, receiptPath);
    for (const key of [
      "planId",
      "fingerprint",
      "baseRevision",
      "contextSignature",
      "acceptedRevision",
    ])
      directionDigest(receipt[key], `${receiptPath}.${key}`);
    receiptIdentifier(receipt.requestId, `${receiptPath}.requestId`);
    if (/[\u0080-\u009f]/u.test(String(receipt.requestId)))
      fail(
        `${receiptPath}.requestId`,
        "expected an ID without control characters",
      );
    for (const key of ["compositionId", "storyId", "beatId"])
      string(receipt[key], `${receiptPath}.${key}`);
    const requestId = String(receipt.requestId);
    if (requests.has(requestId))
      fail(`${receiptPath}.requestId`, "duplicate acceptance request receipt");
    requests.add(requestId);
    timestamp(receipt.acceptedAt, `${receiptPath}.acceptedAt`);
    directionText(receipt.sourceText, `${receiptPath}.sourceText`);
    const actionPath = `${receiptPath}.actions`;
    const actions = array(receipt.actions, actionPath);
    if (actions.length < 1 || actions.length > 100)
      fail(actionPath, "expected between 1 and 100 scene direction actions");
    ids(actions, actionPath);
    actions.forEach((entry, index) => {
      const itemPath = `${actionPath}[${index}]`;
      const action = presentationObject(entry, itemPath, [
        "id",
        "clipId",
        "kind",
        "reason",
        "evidence",
        "before",
        "after",
        "command",
      ]);
      const clipId = string(action.clipId, `${itemPath}.clipId`);
      const kind = choice(action.kind, `${itemPath}.kind`, [
        "layout",
        "motion",
      ]);
      const reason = choice(
        action.reason,
        `${itemPath}.reason`,
        kind === "layout" ? ["contain", "hero"] : ["hold", "push-in", "pan"],
      );
      directionText(action.evidence, `${itemPath}.evidence`);
      const check = kind === "layout" ? photoLayout : photoMotion;
      if (action.before !== null) check(action.before, `${itemPath}.before`);
      const after = check(action.after, `${itemPath}.after`);
      if (after.preset !== reason)
        fail(`${itemPath}.reason`, "reason must match the accepted preset");
      const commandPath = `${itemPath}.command`;
      const command = presentationObject(action.command, commandPath, [
        "type",
        "clipId",
        kind,
      ]);
      choice(command.type, `${commandPath}.type`, ["presentation"]);
      if (string(command.clipId, `${commandPath}.clipId`) !== clipId)
        fail(`${commandPath}.clipId`, "command must target the action clip");
      check(command[kind], `${commandPath}.${kind}`);
      if (!sameDirectionSnapshot(action.after, command[kind]))
        fail(
          `${commandPath}.${kind}`,
          "command must match the accepted snapshot",
        );
    });
  });
}

function storyPlanReceipts(value: unknown, path: string): void {
  const receipts = array(value, path);
  if (receipts.length > 10000)
    fail(path, "at most 10000 StoryPlan receipts are supported");
  const plans = new Set<string>();
  const cuts = new Set<string>();
  receipts.forEach((entry, index) => {
    const p = `${path}[${index}]`;
    const r = presentationObject(entry, p, [
      "version",
      "planId",
      "fingerprint",
      "storyId",
      "compositionId",
      "acceptedAt",
      "scenes",
    ]);
    versionOne(r, p);
    for (const key of ["planId", "storyId", "compositionId"])
      receiptIdentifier(r[key], `${p}.${key}`);
    directionDigest(r.fingerprint, `${p}.fingerprint`);
    timestamp(r.acceptedAt, `${p}.acceptedAt`);
    if (plans.has(String(r.planId)) || cuts.has(String(r.compositionId)))
      fail(p, "duplicate StoryPlan receipt");
    plans.add(String(r.planId));
    cuts.add(String(r.compositionId));
    const scenes = array(r.scenes, `${p}.scenes`);
    if (!scenes.length) fail(p, "missing StoryPlan scene mapping");
    const beats = new Set<string>();
    const clips = new Set<string>();
    scenes.forEach((scene, i) => {
      const scenePath = `${p}.scenes[${i}]`;
      const row = presentationObject(scene, scenePath, ["beatId", "clipIds"]);
      receiptIdentifier(row.beatId, `${scenePath}.beatId`);
      if (beats.has(String(row.beatId)))
        fail(scenePath, "duplicate beat mapping");
      beats.add(String(row.beatId));
      array(row.clipIds, `${scenePath}.clipIds`).forEach((id, j) => {
        receiptIdentifier(id, `${scenePath}.clipIds[${j}]`);
        if (clips.has(String(id))) fail(scenePath, "duplicate clip mapping");
        clips.add(String(id));
      });
    });
  });
}

function silenceApplyReceipts(value: unknown, path: string): void {
  const receipts = array(value, path);
  if (receipts.length > MAX_SILENCE_APPLY_RECEIPTS)
    fail(
      path,
      `at most ${MAX_SILENCE_APPLY_RECEIPTS} silence Apply receipts are supported`,
    );
  const jobIds = new Set<string>();
  const requestIds = new Set<string>();
  receipts.forEach((entry, index) => {
    const receiptPath = `${path}[${index}]`;
    const receipt = presentationObject(entry, receiptPath, [
      "version",
      "jobId",
      "requestId",
      "fingerprint",
      "compositionId",
      "reviewId",
      "baseRevision",
      "appliedRevision",
      "appliedAt",
    ]);
    versionOne(receipt, receiptPath);
    for (const key of [
      "fingerprint",
      "reviewId",
      "baseRevision",
      "appliedRevision",
    ])
      directionDigest(receipt[key], `${receiptPath}.${key}`);
    for (const key of ["jobId", "requestId", "compositionId"])
      receiptIdentifier(receipt[key], `${receiptPath}.${key}`);
    const jobId = String(receipt.jobId);
    const requestId = String(receipt.requestId);
    if (jobIds.has(jobId))
      fail(`${receiptPath}.jobId`, "duplicate silence Apply job receipt");
    if (requestIds.has(requestId))
      fail(
        `${receiptPath}.requestId`,
        "duplicate silence Apply request receipt",
      );
    jobIds.add(jobId);
    requestIds.add(requestId);
    timestamp(receipt.appliedAt, `${receiptPath}.appliedAt`);
  });
}

function silenceAnalysisJob(
  value: unknown,
  path: string,
  status: unknown,
): void {
  const job = presentationObject(value, path, [
    "version",
    "projectId",
    "compositionId",
    "baseRevision",
    "requestId",
    "requestFingerprint",
    "options",
    "sourceHash",
    "parentJobId",
    "sourceReviewId",
    "selectedCandidateIds",
    "reviewId",
    "retryRequests",
    "attempt",
    "applyRequestId",
    "applyFingerprint",
    "appliedRevision",
  ]);
  versionOne(job, path);
  for (const key of ["projectId", "compositionId", "requestId"])
    receiptIdentifier(job[key], `${path}.${key}`);
  for (const key of ["baseRevision", "requestFingerprint"])
    directionDigest(job[key], `${path}.${key}`);
  directionDigest(job.sourceHash, `${path}.sourceHash`);
  if (job.parentJobId !== undefined)
    receiptIdentifier(job.parentJobId, `${path}.parentJobId`);
  if (job.sourceReviewId !== undefined)
    directionDigest(job.sourceReviewId, `${path}.sourceReviewId`);
  if (job.selectedCandidateIds !== undefined) {
    const ids = array(job.selectedCandidateIds, `${path}.selectedCandidateIds`);
    if (ids.length > 2000)
      fail(
        `${path}.selectedCandidateIds`,
        "at most 2000 candidates are supported",
      );
    const unique = new Set<string>();
    ids.forEach((id, index) => {
      receiptIdentifier(id, `${path}.selectedCandidateIds[${index}]`);
      if (unique.has(String(id)))
        fail(
          `${path}.selectedCandidateIds[${index}]`,
          "duplicate candidate ID",
        );
      unique.add(String(id));
    });
  }
  if (
    (job.parentJobId === undefined) !== (job.sourceReviewId === undefined) ||
    (job.sourceReviewId === undefined) !==
      (job.selectedCandidateIds === undefined)
  )
    fail(
      path,
      "derived reviews require parent, source Review and selection identities together",
    );
  if (job.reviewId !== undefined)
    directionDigest(job.reviewId, `${path}.reviewId`);
  const options = presentationObject(job.options, `${path}.options`, [
    "thresholdDb",
    "minimumSilenceSeconds",
    "paddingSeconds",
  ]);
  number(options.thresholdDb, `${path}.options.thresholdDb`, -80, -10);
  number(
    options.minimumSilenceSeconds,
    `${path}.options.minimumSilenceSeconds`,
    0.1,
    30,
  );
  number(options.paddingSeconds, `${path}.options.paddingSeconds`, 0, 2);
  if (!Number.isSafeInteger(job.attempt) || Number(job.attempt) < 1)
    fail(`${path}.attempt`, "expected a positive safe integer");
  if (job.retryRequests !== undefined) {
    const requests = array(job.retryRequests, `${path}.retryRequests`);
    if (requests.length > 100)
      fail(`${path}.retryRequests`, "at most 100 retry receipts are supported");
    const requestIds = new Set<string>();
    let previousAttempt = 1;
    requests.forEach((entry, index) => {
      const retryPath = `${path}.retryRequests[${index}]`;
      const retry = presentationObject(entry, retryPath, [
        "requestId",
        "fingerprint",
        "attempt",
      ]);
      receiptIdentifier(retry.requestId, `${retryPath}.requestId`);
      directionDigest(retry.fingerprint, `${retryPath}.fingerprint`);
      if (
        !Number.isSafeInteger(retry.attempt) ||
        Number(retry.attempt) <= previousAttempt ||
        Number(retry.attempt) > Number(job.attempt)
      )
        fail(
          `${retryPath}.attempt`,
          "expected a strictly increasing retry attempt",
        );
      const requestId = String(retry.requestId);
      if (requestIds.has(requestId))
        fail(`${retryPath}.requestId`, "duplicate retry request receipt");
      requestIds.add(requestId);
      previousAttempt = Number(retry.attempt);
    });
  }
  if (
    (job.applyRequestId === undefined) !==
    (job.applyFingerprint === undefined)
  )
    fail(path, "applyRequestId and applyFingerprint must be stored together");
  if (job.applyRequestId !== undefined) {
    receiptIdentifier(job.applyRequestId, `${path}.applyRequestId`);
    directionDigest(job.applyFingerprint, `${path}.applyFingerprint`);
  }
  if (job.appliedRevision !== undefined)
    directionDigest(job.appliedRevision, `${path}.appliedRevision`);
  if (status === "waiting-review" || status === "completed") {
    if (job.sourceHash === undefined)
      fail(`${path}.sourceHash`, "required after analysis completes");
    if (job.reviewId === undefined)
      fail(`${path}.reviewId`, "required while a review is awaiting Apply");
  }
  if (
    (job.appliedRevision !== undefined ||
      job.applyRequestId !== undefined ||
      job.applyFingerprint !== undefined) &&
    (job.appliedRevision === undefined ||
      job.applyRequestId === undefined ||
      job.applyFingerprint === undefined)
  )
    fail(path, "Apply receipt identity and revision must be stored together");
  if (
    status === "completed" &&
    (job.appliedRevision === undefined ||
      job.applyRequestId === undefined ||
      job.applyFingerprint === undefined)
  )
    fail(path, "completed silence jobs require an Apply acknowledgement");
}

function continuityReceiptsValidation(value: unknown, path: string): void {
  const receipts = array(value, path);
  if (receipts.length > MAX_CONTINUITY_RECEIPTS)
    fail(
      path,
      `at most ${MAX_CONTINUITY_RECEIPTS} continuity receipts are supported`,
    );
  const requests = new Set<string>();
  receipts.forEach((entry, index) => {
    const receiptPath = `${path}[${index}]`;
    const receipt = presentationObject(entry, receiptPath, [
      "version",
      "proposalId",
      "requestId",
      "fingerprint",
      "compositionId",
      "storyId",
      "baseRevision",
      "contextSignature",
      "acceptedAt",
      "acceptedRevision",
      "overrides",
      "diagnosticsCount",
    ]);
    versionOne(receipt, receiptPath);
    for (const key of [
      "proposalId",
      "fingerprint",
      "baseRevision",
      "contextSignature",
      "acceptedRevision",
    ])
      directionDigest(receipt[key], `${receiptPath}.${key}`);
    receiptIdentifier(receipt.requestId, `${receiptPath}.requestId`);
    if (/[\u0080-\u009f]/u.test(String(receipt.requestId)))
      fail(
        `${receiptPath}.requestId`,
        "expected an ID without control characters",
      );
    for (const key of ["compositionId", "storyId"])
      string(receipt[key], `${receiptPath}.${key}`);
    const requestId = String(receipt.requestId);
    if (requests.has(requestId))
      fail(`${receiptPath}.requestId`, "duplicate acceptance request receipt");
    requests.add(requestId);
    timestamp(receipt.acceptedAt, `${receiptPath}.acceptedAt`);
    number(receipt.diagnosticsCount, `${receiptPath}.diagnosticsCount`);
    const overridePath = `${receiptPath}.overrides`;
    const overrides = array(receipt.overrides, overridePath);
    overrides.forEach((item, itemIndex) => {
      const itemPath = `${overridePath}[${itemIndex}]`;
      const override = presentationObject(item, itemPath, [
        "diagnosticId",
        "action",
        "userNote",
        "suggestedDirection",
      ]);
      string(override.diagnosticId, `${itemPath}.diagnosticId`);
      choice(override.action, `${itemPath}.action`, [
        "override",
        "dismiss",
        "accept-direction",
      ]);
      if (override.userNote !== undefined)
        string(override.userNote, `${itemPath}.userNote`);
      if (override.suggestedDirection !== undefined)
        choice(override.suggestedDirection, `${itemPath}.suggestedDirection`, [
          "contain",
          "hero",
          "hold",
          "push-in",
          "pan",
        ]);
    });
  });
}

function strings(value: unknown, path: string, unique = false): string[] {
  const values = array(value, path).map((item, i) =>
    string(item, `${path}[${i}]`),
  );
  if (unique && new Set(values).size !== values.length)
    fail(path, "IDs must be unique");
  return values;
}

function ids(values: unknown[], path: string): Set<string> {
  const found = new Set<string>();
  values.forEach((item, i) => {
    const id = string(object(item, `${path}[${i}]`).id, `${path}[${i}].id`);
    if (found.has(id)) fail(`${path}[${i}].id`, `duplicate ID ${id}`);
    found.add(id);
  });
  return found;
}

function checkAssetIds(
  values: string[],
  path: string,
  known?: ReadonlySet<string>,
): void {
  if (!known) return;
  values.forEach((id, i) => {
    if (!known.has(id)) fail(`${path}[${i}]`, `unknown asset ID ${id}`);
  });
}

/** JSON-compatible copy avoids returning a mutable alias or accepting unserializable metadata. */
function copyJson(
  value: unknown,
  path: string,
  ancestors = new WeakSet<object>(),
): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number") return number(value, path);
  if (typeof value !== "object") fail(path, "expected JSON-compatible data");
  if (ancestors.has(value)) fail(path, "cyclic values cannot be persisted");
  ancestors.add(value);
  let result: unknown;
  if (Array.isArray(value)) {
    result = array(value, path).map((entry, i) =>
      copyJson(entry, `${path}[${i}]`, ancestors),
    );
  } else {
    const record = object(value, path);
    result = Object.fromEntries(
      Object.entries(record)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [
          key,
          copyJson(entry, `${path}.${key}`, ancestors),
        ]),
    );
  }
  ancestors.delete(value);
  return result;
}

function geo(value: unknown, path: string): void {
  const data = object(value, path);
  number(data.latitude, `${path}.latitude`, -90, 90);
  number(data.longitude, `${path}.longitude`, -180, 180);
}

export function validateMediaAsset(value: unknown): MediaAsset {
  const path = "asset";
  const data = object(value, path);
  for (const key of ["id", "uri", "name"]) string(data[key], `${path}.${key}`);
  choice(data.mediaType, `${path}.mediaType`, [
    "image",
    "video",
    "audio",
    "360-video",
  ]);
  strings(data.tags, `${path}.tags`);
  const state = object(data.state, `${path}.state`);
  for (const key of ["favorite", "rejected", "locked"])
    optional(state, key, `${path}.state`, boolean);
  object(data.metadata, `${path}.metadata`);
  optional(data, "capturedAt", path, timestamp);
  optional(data, "capturedAtConfidence", path, (v, p) => number(v, p, 0, 1));
  optional(data, "rating", path, (v, p) => number(v, p, 0, 5));
  for (const key of ["duration", "frameRate"])
    optional(data, key, path, positive);
  for (const key of [
    "capturedAtSource",
    "timezone",
    "codec",
    "colorSpace",
    "contentHash",
    "perceptualHash",
    "thumbnailUri",
    "proxyUri",
  ])
    optional(data, key, path, string);
  optional(data, "hdr", path, boolean);
  optional(data, "gps", path, geo);
  optional(data, "source", path, (v, p) => {
    const source = object(v, p);
    for (const key of ["device", "manufacturer", "application"])
      optional(source, key, p, string);
  });
  optional(data, "dimensions", path, (v, p) => {
    const size = object(v, p);
    dimension(size.width, `${p}.width`);
    dimension(size.height, `${p}.height`);
  });
  return copyJson(value, path) as MediaAsset;
}

function story(
  value: unknown,
  path: string,
  knownAssets?: ReadonlySet<string>,
): Story {
  const data = object(value, path);
  optional(data, "presetSnapshot", path, (value) =>
    validatePresetSnapshot(value, "story"),
  );
  optional(data, "presetPlanSource", path, (value) =>
    validatePresetPlanSource(value),
  );
  string(data.id, `${path}.id`);
  string(data.title, `${path}.title`);
  optional(data, "template", path, string);
  for (const key of ["targetDuration", "maxDuration"])
    optional(data, key, path, positive);
  if (
    data.targetDuration !== undefined &&
    data.maxDuration !== undefined &&
    Number(data.targetDuration) > Number(data.maxDuration)
  )
    fail(`${path}.targetDuration`, "target duration exceeds maximum duration");
  const beats = array(data.beats, `${path}.beats`);
  const beatIds = ids(beats, `${path}.beats`);
  beats.forEach((entry, i) => {
    const beatPath = `${path}.beats[${i}]`;
    const beat = object(entry, beatPath);
    string(beat.title, `${beatPath}.title`);
    optional(beat, "intent", beatPath, string);
    optional(beat, "script", beatPath, (value, path) => {
      const script = object(value, path);
      for (const field of ["narration", "visualDirection"]) {
        const text = script[field];
        if (typeof text !== "string" || [...text].length > 8000)
          fail(
            `${path}.${field}`,
            "expected a string of at most 8000 characters",
          );
      }
    });
    optional(beat, "templateBeatKey", beatPath, string);
    for (const key of ["titleSource", "intentSource"])
      optional(beat, key, beatPath, (v, p) =>
        choice(v, p, ["template", "user"]),
      );
    if (
      (beat.titleSource === "template" || beat.intentSource === "template") &&
      beat.templateBeatKey === undefined
    )
      fail(
        `${beatPath}.templateBeatKey`,
        "template text requires a stable beat key",
      );
    optional(beat, "minDuration", beatPath, (v, p) => number(v, p, 0));
    for (const key of ["targetDuration", "maxDuration"])
      optional(beat, key, beatPath, positive);
    const minimum = Number(beat.minDuration ?? 0);
    const maximum = Number(beat.maxDuration ?? Infinity);
    if (minimum > maximum)
      fail(
        `${beatPath}.minDuration`,
        "minimum duration exceeds maximum duration",
      );
    if (
      beat.targetDuration !== undefined &&
      (Number(beat.targetDuration) < minimum ||
        Number(beat.targetDuration) > maximum)
    )
      fail(
        `${beatPath}.targetDuration`,
        "target duration must lie within the beat duration bounds",
      );
    for (const key of ["candidateAssetIds", "selectedAssetIds"])
      optional(beat, key, beatPath, (v, p) =>
        checkAssetIds(strings(v, p, true), p, knownAssets),
      );
    optional(beat, "constraints", beatPath, (v, p) => {
      const coverageGroupIds = new Set<string>();
      array(v, p).forEach((constraintEntry, j) => {
        const constraintPath = `${p}[${j}]`;
        const constraint = object(constraintEntry, constraintPath);
        const type = choice(constraint.type, `${constraintPath}.type`, [
          "must-include",
          "must-exclude",
          "chronological",
          "asset-order",
          "coverage-group",
          "media-balance",
        ]);
        if (type === "chronological") {
          optional(constraint, "enabled", constraintPath, boolean);
        } else if (type === "coverage-group") {
          for (const key of Object.keys(constraint))
            if (
              ![
                "type",
                "version",
                "kind",
                "groupId",
                "label",
                "assetIds",
                "minimumCount",
              ].includes(key)
            )
              fail(`${constraintPath}.${key}`, "unsupported constraint field");
          if (constraint.version !== 1)
            fail(`${constraintPath}.version`, "expected version 1");
          choice(constraint.kind, `${constraintPath}.kind`, [
            "event",
            "person",
          ]);
          const groupId = string(
            constraint.groupId,
            `${constraintPath}.groupId`,
          );
          receiptIdentifier(groupId, `${constraintPath}.groupId`);
          if (coverageGroupIds.has(groupId))
            fail(`${constraintPath}.groupId`, "duplicate coverage group ID");
          coverageGroupIds.add(groupId);
          const label = string(constraint.label, `${constraintPath}.label`);
          if (!label.trim())
            fail(`${constraintPath}.label`, "expected a non-empty label");
          if ([...label].length > 160)
            fail(`${constraintPath}.label`, "expected at most 160 characters");
          const assetIds = strings(
            constraint.assetIds,
            `${constraintPath}.assetIds`,
            true,
          );
          if (!assetIds.length)
            fail(
              `${constraintPath}.assetIds`,
              "expected at least one asset ID",
            );
          checkAssetIds(assetIds, `${constraintPath}.assetIds`, knownAssets);
          dimension(constraint.minimumCount, `${constraintPath}.minimumCount`);
          if (Number(constraint.minimumCount) > assetIds.length)
            fail(
              `${constraintPath}.minimumCount`,
              "minimum count exceeds the explicit group size",
            );
        } else if (type === "media-balance") {
          for (const key of Object.keys(constraint))
            if (
              ![
                "type",
                "version",
                "minImages",
                "maxImages",
                "minVideos",
                "maxVideos",
              ].includes(key)
            )
              fail(`${constraintPath}.${key}`, "unsupported constraint field");
          if (constraint.version !== 1)
            fail(`${constraintPath}.version`, "expected version 1");
          const bounds = [
            "minImages",
            "maxImages",
            "minVideos",
            "maxVideos",
          ] as const;
          if (!bounds.some((key) => constraint[key] !== undefined))
            fail(constraintPath, "expected at least one media count bound");
          for (const key of bounds)
            optional(constraint, key, constraintPath, (value, path) => {
              const result = number(value, path, 0);
              if (!Number.isInteger(result))
                fail(path, "expected a non-negative integer count");
            });
          if (
            constraint.minImages !== undefined &&
            constraint.maxImages !== undefined &&
            Number(constraint.minImages) > Number(constraint.maxImages)
          )
            fail(`${constraintPath}.maxImages`, "maximum is below minimum");
          if (
            constraint.minVideos !== undefined &&
            constraint.maxVideos !== undefined &&
            Number(constraint.minVideos) > Number(constraint.maxVideos)
          )
            fail(`${constraintPath}.maxVideos`, "maximum is below minimum");
        } else {
          checkAssetIds(
            strings(constraint.assetIds, `${constraintPath}.assetIds`, true),
            `${constraintPath}.assetIds`,
            knownAssets,
          );
        }
      });
    });
  });
  optional(data, "graph", path, (v, p) => {
    try {
      validateStoryGraph(v, beatIds, knownAssets);
    } catch (err) {
      fail(p, err instanceof Error ? err.message : String(err));
    }
  });
  return data as unknown as Story;
}

export function validateStory(
  value: unknown,
  options: ProjectValidationOptions = {},
): Story {
  story(
    value,
    "story",
    options.assetIds ? new Set(options.assetIds) : undefined,
  );
  return copyJson(value, "story") as Story;
}

function composition(
  value: unknown,
  path: string,
  knownAssets?: ReadonlySet<string>,
  beatIds?: ReadonlySet<string>,
  context?: {
    schemaVersion?: string;
    settings?: ProjectSettings;
    timebase?: ProjectTimebaseV1;
  },
): Composition {
  const data = object(value, path);
  string(data.id, `${path}.id`);
  string(data.storyId, `${path}.storyId`);
  optional(data, "storyPresetSnapshot", path, (value) =>
    validatePresetSnapshot(value, "story"),
  );
  const duration = number(data.duration, `${path}.duration`, 0);
  const tracks = array(data.tracks, `${path}.tracks`);
  ids(tracks, `${path}.tracks`);
  const clipIds = new Set<string>();
  optional(data, "graphicScenes", path, (value) => {
    const scenes = validateGraphicScenes(value, duration);
    if (knownAssets)
      for (const id of graphicSceneAssetIds(scenes))
        if (!knownAssets.has(id))
          fail(`${path}.graphicScenes`, `unknown graphic image asset ${id}`);
  });
  optional(data, "graphicSceneTemplates", path, (value) => {
    const scenes = validateGraphicScenes(data.graphicScenes ?? [], duration);
    validateGraphicSceneTemplates(
      value,
      scenes,
      knownAssets ? [...knownAssets] : undefined,
    );
  });
  optional(data, "defaultPrimaryColor", path, primaryColor);
  optional(data, "beatPrimaryColors", path, (value, entryPath) => {
    const entries = array(value, entryPath);
    if (entries.length > 1000)
      fail(entryPath, "expected at most 1000 scene primary color overrides");
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const p = `${entryPath}[${index}]`;
      const item = presentationObject(entry, p, ["beatId", "correction"]);
      receiptIdentifier(item.beatId, `${p}.beatId`);
      const id = item.beatId as string;
      if (seen.has(id) || (beatIds && !beatIds.has(id)))
        fail(`${p}.beatId`, "duplicate or unknown scene primary color beat");
      seen.add(id);
      primaryColor(item.correction, `${p}.correction`);
    });
  });
  optional(data, "defaultLook", path, filmLook);
  optional(data, "beatLooks", path, (value, beatPath) => {
    const entries = array(value, beatPath);
    if (entries.length > 1000)
      fail(beatPath, "expected at most 1000 scene look overrides");
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const entryPath = `${beatPath}[${index}]`;
      const item = presentationObject(entry, entryPath, ["beatId", "look"]);
      receiptIdentifier(item.beatId, `${entryPath}.beatId`);
      const id = item.beatId as string;
      if (seen.has(id))
        fail(`${entryPath}.beatId`, `duplicate scene look for ${id}`);
      if (beatIds && !beatIds.has(id))
        fail(
          `${entryPath}.beatId`,
          `unknown beat ID ${id} for this composition's story`,
        );
      seen.add(id);
      filmLook(item.look, `${entryPath}.look`);
    });
  });
  optional(data, "captionTracks", path, (value, captionPath) => {
    const tracks = array(value, captionPath);
    if (tracks.length > 100)
      fail(captionPath, "expected at most 100 native caption tracks");
    const trackIds = new Set<string>();
    tracks.forEach((entry, index) => {
      const validated = captionTrack(
        entry,
        `${captionPath}[${index}]`,
        duration,
      );
      if (trackIds.has(validated.id))
        fail(
          `${captionPath}[${index}].id`,
          `duplicate caption track ID ${validated.id}`,
        );
      trackIds.add(validated.id);
    });
  });
  optional(data, "coverageAudioBindings", path, (value) => {
    validateCoverageAudioBindings(value);
  });
  tracks.forEach((entry, i) => {
    const trackPath = `${path}.tracks[${i}]`;
    const track = object(entry, trackPath);
    choice(track.type, `${trackPath}.type`, [
      "video",
      "audio",
      "music",
      "titles",
      "overlay",
    ]);
    optional(track, "timing", trackPath, (v, p) => choice(v, p, ["overlay"]));
    optional(track, "locked", trackPath, (v, p) => boolean(v, p));
    optional(track, "target", trackPath, (v, p) => boolean(v, p));
    optional(track, "muted", trackPath, (v, p) => boolean(v, p));
    optional(track, "solo", trackPath, (v, p) => boolean(v, p));
    optional(track, "visible", trackPath, (v, p) => boolean(v, p));
    array(track.clips, `${trackPath}.clips`).forEach((clipEntry, j) => {
      const clipPath = `${trackPath}.clips[${j}]`;
      const clip = object(clipEntry, clipPath);
      optional(clip, "userOverrides", clipPath, (v, p) => {
        try {
          validateUserOverrideState(v, "clip");
        } catch (error) {
          if (error instanceof ProjectValidationError)
            fail(
              error.issues[0]!.path.replace("userOverrides", p),
              error.issues[0]!.message,
            );
          throw error;
        }
      });
      const id = string(clip.id, `${clipPath}.id`);
      if (clipIds.has(id)) fail(`${clipPath}.id`, `duplicate clip ID ${id}`);
      clipIds.add(id);
      const assetId = string(clip.assetId, `${clipPath}.assetId`);
      if (knownAssets && !knownAssets.has(assetId))
        fail(`${clipPath}.assetId`, `unknown asset ID ${assetId}`);
      optional(clip, "beatId", clipPath, (v, p) => {
        const beatId = string(v, p);
        if (beatIds && !beatIds.has(beatId))
          fail(p, `unknown beat ID ${beatId} for this composition's story`);
      });
      const start = number(clip.timelineStart, `${clipPath}.timelineStart`, 0);
      const length = positive(
        clip.timelineDuration,
        `${clipPath}.timelineDuration`,
      );
      if (start + length > duration + 1e-7)
        fail(
          `${clipPath}.timelineDuration`,
          "clip extends beyond the composition duration",
        );
      optional(clip, "sourceIn", clipPath, (v, p) => number(v, p, 0));
      optional(clip, "sourceOut", clipPath, positive);
      if (
        clip.sourceOut !== undefined &&
        Number(clip.sourceOut) <= Number(clip.sourceIn ?? 0)
      )
        fail(
          `${clipPath}.sourceOut`,
          "source out must be greater than source in",
        );
      optional(clip, "title", clipPath, string);
      optional(clip, "titleRuns", clipPath, (value) => {
        validateTitleTextRuns(value, clip.title as string);
      });
      optional(clip, "layout", clipPath, (v, p) => {
        const layout = photoLayout(v, p);
        const secondary = layout.secondary?.assetId;
        if (secondary && knownAssets && !knownAssets.has(secondary))
          fail(`${p}.secondary.assetId`, `unknown asset ID ${secondary}`);
      });
      optional(clip, "motion", clipPath, photoMotion);
      optional(clip, "titleStyle", clipPath, titleStyle);
      let soundDuration = length;
      if (Object.hasOwn(clip, "audioTiming")) {
        const descriptor = Object.getOwnPropertyDescriptor(
          clip,
          "audioTiming",
        )!;
        if (!descriptor.enumerable || !("value" in descriptor))
          fail(`${clipPath}.audioTiming`, "expected own JSON data");
        const timing = validateAudioTiming(descriptor.value);
        const speed = Number(
          (clip.transform as Record<string, unknown> | undefined)?.speed ?? 1,
        );
        let samples: number;
        try {
          samples = resolveAudioTimingRange(
            timing,
            speed,
            duration,
          ).lengthSamples;
        } catch {
          fail(
            `${clipPath}.audioTiming`,
            "independent sound exceeds composition bounds",
          );
        }
        soundDuration = samples / 48000;
      }
      optional(clip, "titlePresetSnapshot", clipPath, (value) =>
        validatePresetSnapshot(value, "title"),
      );
      optional(clip, "audioAutomation", clipPath, (v, p) =>
        audioAutomation(v, p, soundDuration),
      );
      optional(clip, "coverage", clipPath, (v, p) => {
        validateClipCoverage(v, p);
      });
      optional(clip, "look", clipPath, filmLook);
      optional(clip, "primaryColor", clipPath, primaryColor);
      if ("chromaKey" in clip)
        checkClipChromaKey(
          clip,
          track.type,
          `${clipPath}.chromaKey`,
          context?.schemaVersion,
        );
      if (
        clip.look !== undefined &&
        (track.type === "audio" ||
          track.type === "music" ||
          track.type === "titles")
      )
        fail(
          `${clipPath}.look`,
          "creative looks require a visual media track, not audio or titles",
        );
      optional(clip, "locked", clipPath, boolean);
      optional(clip, "transform", clipPath, (v, p) => {
        const transform = object(v, p);
        for (const key of ["scale", "speed"])
          optional(transform, key, p, positive);
        optional(transform, "volume", p, (v, p) => number(v, p, 0));
        for (const key of ["x", "y", "rotation"])
          optional(transform, key, p, number);
      });
      optional(clip, "animation", clipPath, (value, p) => {
        if (track.type === "audio" || track.type === "music")
          fail(p, "visual animation requires a visual track");
        if (
          context?.schemaVersion &&
          schemaBefore(
            context.schemaVersion,
            CLIP_ANIMATION_PROJECT_SCHEMA_VERSION,
          )
        )
          fail(p, "requires project schema 1.4.0");
        try {
          validateClipAnimation(value, {
            ...(context?.timebase
              ? {
                  maxFrame: clipAnimationMaxFrame(
                    clip as unknown as Clip,
                    context.timebase,
                  ),
                }
              : {}),
            ...(context?.settings
              ? {
                  maxPosition:
                    4 *
                    Math.max(context.settings.width, context.settings.height),
                }
              : {}),
          });
        } catch (error) {
          fail(p, error instanceof Error ? error.message : "invalid animation");
        }
      });
      const automation = clip.audioAutomation as ObjectValue | undefined;
      if (automation?.version === 2) {
        if (Object.hasOwn(clip, "audioTiming"))
          fail(
            `${clipPath}.audioTiming`,
            "mapped automation cannot use independent sound timing; reset its automation first",
          );
        const map = object(
            automation.timeMap,
            `${clipPath}.audioAutomation.timeMap`,
          ),
          speed = Number(
            (clip.transform as ObjectValue | undefined)?.speed ?? 1,
          ),
          offsetSamples = Number(map.offsetSamples),
          durationSamples = Number(map.durationSamples),
          sourceOutSample = Number(map.sourceOutSample),
          clipSamples = Math.round(length * 48000),
          actualSourceIn = Math.round(Number(clip.sourceIn ?? 0) * 48000),
          actualSourceOut = Math.round(
            Number(
              clip.sourceOut ?? Number(clip.sourceIn ?? 0) + length * speed,
            ) * 48000,
          ),
          expectedSourceIn = Math.round(
            (Number(map.sourceInSeconds) + (offsetSamples / 48000) * speed) *
              48000,
          ),
          expectedSourceOut = Math.round(
            (Number(map.sourceInSeconds) +
              ((offsetSamples + clipSamples) / 48000) * speed) *
              48000,
          );
        if (
          !Number.isSafeInteger(clipSamples) ||
          !Number.isSafeInteger(actualSourceIn) ||
          !Number.isSafeInteger(actualSourceOut) ||
          !Number.isSafeInteger(expectedSourceIn) ||
          !Number.isSafeInteger(expectedSourceOut) ||
          Math.abs(actualSourceIn - expectedSourceIn) > 1 ||
          Math.abs(speed - Number(map.speed)) > 1e-12 ||
          actualSourceOut < expectedSourceOut - 1 ||
          actualSourceOut > sourceOutSample + 1 ||
          offsetSamples + clipSamples > durationSamples + 1
        )
          fail(
            `${clipPath}.audioAutomation.timeMap`,
            "clip source bounds and speed must match the mapped automation clock",
          );
        resolveMappedAutomationWindow(
          clip as unknown as Clip,
          Math.min(
            length,
            (Number(
              clip.sourceOut ?? Number(clip.sourceIn ?? 0) + length * speed,
            ) -
              Number(clip.sourceIn ?? 0)) /
              speed,
          ),
        );
      }
      optional(clip, "transition", clipPath, (v, p) => {
        const transition = object(v, p);
        choice(transition.type, `${p}.type`, [
          "crossfade",
          "dip-to-black",
          "dip-to-white",
        ]);
        if (positive(transition.duration, `${p}.duration`) > length)
          fail(`${p}.duration`, "transition duration exceeds clip duration");
      });
    });
  });
  return data as unknown as Composition;
}

export function validateComposition(
  value: unknown,
  options: ProjectValidationOptions = {},
): Composition {
  composition(
    value,
    "composition",
    options.assetIds ? new Set(options.assetIds) : undefined,
  );
  return copyJson(value, "composition") as Composition;
}

export function validateProject(
  value: unknown,
  options: ProjectValidationOptions = {},
): OpenFilmProject {
  const path = "project";
  const data = object(value, path);
  const schemaVersion = string(data.schemaVersion, `${path}.schemaVersion`);
  const supportedSchemaVersions = new Set<string>([
    PROJECT_SCHEMA_VERSION,
    PINNED_PROJECT_SCHEMA_VERSION,
    AUDIO_PROJECT_SCHEMA_VERSION,
    AUDIO_AUTOMATION_PROJECT_SCHEMA_VERSION,
    CLIP_ANIMATION_PROJECT_SCHEMA_VERSION,
    CHROMA_KEY_PROJECT_SCHEMA_VERSION,
  ]);
  if (!supportedSchemaVersions.has(schemaVersion)) {
    if (!/^\d+\.\d+\.\d+$/.test(String(data.schemaVersion)))
      fail(
        `${path}.schemaVersion`,
        "expected a semantic schema version such as 1.0.0",
      );
    fail(
      `${path}.schemaVersion`,
      `unsupported schema version ${String(data.schemaVersion)}; this application supports ${PROJECT_SCHEMA_VERSION}. Use migrateProject for a documented older version.`,
    );
  }
  if (
    schemaBefore(schemaVersion, AUDIO_PROJECT_SCHEMA_VERSION) &&
    Array.isArray(data.timelines)
  ) {
    data.timelines.forEach((raw, i) => {
      const cut = object(raw, `project.timelines[${i}]`);
      if (Object.hasOwn(cut, "coverageAudioBindings"))
        fail(
          `project.timelines[${i}].coverageAudioBindings`,
          "requires project schema 1.2.0",
        );
      if (Array.isArray(cut.tracks))
        cut.tracks.forEach((raw, j) => {
          const track = object(raw, `project.timelines[${i}].tracks[${j}]`);
          if (Array.isArray(track.clips))
            track.clips.forEach((raw, k) => {
              const clip = object(raw, "clip");
              if (Object.hasOwn(clip, "audioTiming"))
                fail(
                  `project.timelines[${i}].tracks[${j}].clips[${k}].audioTiming`,
                  "requires project schema 1.2.0",
                );
              if (Object.hasOwn(clip, "coverage"))
                fail(
                  `project.timelines[${i}].tracks[${j}].clips[${k}].coverage`,
                  "requires project schema 1.2.0",
                );
            });
        });
    });
  }
  if (
    schemaBefore(schemaVersion, AUDIO_AUTOMATION_PROJECT_SCHEMA_VERSION) &&
    Array.isArray(data.timelines)
  )
    data.timelines.forEach((raw, i) => {
      const cut = object(raw, `project.timelines[${i}]`);
      if (Array.isArray(cut.tracks))
        cut.tracks.forEach((rawTrack, j) => {
          const track = object(
            rawTrack,
            `project.timelines[${i}].tracks[${j}]`,
          );
          if (Array.isArray(track.clips))
            track.clips.forEach((rawClip, k) => {
              const clip = object(rawClip, "clip");
              if (
                clip.audioAutomation &&
                typeof clip.audioAutomation === "object" &&
                !Array.isArray(clip.audioAutomation) &&
                (clip.audioAutomation as Record<string, unknown>).version === 2
              )
                fail(
                  `project.timelines[${i}].tracks[${j}].clips[${k}].audioAutomation`,
                  "requires project schema 1.3.0",
                );
            });
        });
    });
  if (
    schemaBefore(schemaVersion, CLIP_ANIMATION_PROJECT_SCHEMA_VERSION) &&
    Array.isArray(data.timelines)
  )
    data.timelines.forEach((raw, i) => {
      const cut = object(raw, `project.timelines[${i}]`);
      if (!Array.isArray(cut.tracks)) return;
      cut.tracks.forEach((rawTrack, j) => {
        const track = object(rawTrack, `project.timelines[${i}].tracks[${j}]`);
        if (!Array.isArray(track.clips)) return;
        track.clips.forEach((rawClip, k) => {
          const clip = object(rawClip, "clip");
          if (Object.hasOwn(clip, "animation"))
            fail(
              `project.timelines[${i}].tracks[${j}].clips[${k}].animation`,
              "requires project schema 1.4.0",
            );
        });
      });
    });
  if (
    data.schemaVersion === PROJECT_SCHEMA_VERSION &&
    Array.isArray(data.timelines)
  ) {
    data.timelines.forEach((raw, i) => {
      const cut = object(raw, `project.timelines[${i}]`);
      if (Array.isArray(cut.tracks))
        cut.tracks.forEach((raw, j) => {
          const track = object(raw, `project.timelines[${i}].tracks[${j}]`);
          if (Array.isArray(track.clips))
            track.clips.forEach((raw, k) => {
              if (Object.hasOwn(object(raw, "clip"), "userOverrides"))
                fail(
                  `project.timelines[${i}].tracks[${j}].clips[${k}].userOverrides`,
                  "requires project schema 1.1.0",
                );
            });
        });
      if (Array.isArray(cut.graphicScenes))
        cut.graphicScenes.forEach((raw, j) => {
          if (Object.hasOwn(object(raw, "graphicScene"), "userOverrides"))
            fail(
              `project.timelines[${i}].graphicScenes[${j}].userOverrides`,
              "requires project schema 1.1.0",
            );
        });
    });
  }
  for (const key of ["id", "title"]) string(data[key], `${path}.${key}`);
  optional(data, "projectContentLocale", path, (v, p) =>
    choice(v, p, PROJECT_CONTENT_LOCALES),
  );
  optional(data, "filmSettings", path, (v, p) => {
    const settings = object(v, p);
    string(settings.templateId, `${p}.templateId`);
    positive(settings.targetDuration, `${p}.targetDuration`);
    positive(settings.maxDuration, `${p}.maxDuration`);
    if (Number(settings.targetDuration) > Number(settings.maxDuration))
      fail(`${p}.targetDuration`, "target duration exceeds maximum duration");
  });
  timestamp(data.createdAt, `${path}.createdAt`);
  timestamp(data.updatedAt, `${path}.updatedAt`);
  if (Date.parse(String(data.updatedAt)) < Date.parse(String(data.createdAt)))
    fail(`${path}.updatedAt`, "updatedAt precedes createdAt");
  const libraries = array(data.mediaLibraries, `${path}.mediaLibraries`);
  ids(libraries, `${path}.mediaLibraries`);
  libraries.forEach((entry, i) => {
    const libraryPath = `${path}.mediaLibraries[${i}]`;
    const library = object(entry, libraryPath);
    string(library.name, `${libraryPath}.name`);
    string(library.uri, `${libraryPath}.uri`);
  });
  const settings = object(data.settings, `${path}.settings`);
  for (const key of ["width", "height"])
    dimension(settings[key], `${path}.settings.${key}`);
  positive(settings.frameRate, `${path}.settings.frameRate`);
  if (settings.timebase !== undefined) {
    try {
      resolveProjectTimebase(settings as unknown as ProjectSettings);
    } catch (error) {
      fail(
        `${path}.settings`,
        error instanceof Error ? error.message : "invalid timebase",
      );
    }
  }
  const knownAssets = options.assetIds ? new Set(options.assetIds) : undefined;
  optional(data, "sceneScriptReviewReceipts", path, (value, receiptPath) => {
    const receipts = array(value, receiptPath);
    if (receipts.length > 10000)
      fail(receiptPath, "at most 10000 script review receipts are supported");
    const seen = new Set<string>();
    const requests = new Set<string>();
    receipts.forEach((value, index) => {
      const itemPath = `${receiptPath}[${index}]`;
      const receipt = object(value, itemPath);
      for (const key of [
        "suggestionId",
        "requestId",
        "evidenceHash",
        "acceptedRevisionId",
      ])
        receiptIdentifier(receipt[key], `${itemPath}.${key}`);
      const id = String(receipt.suggestionId);
      if (seen.has(id))
        fail(`${itemPath}.suggestionId`, "duplicate suggestion receipt");
      seen.add(id);
      const requestId = String(receipt.requestId);
      if (requests.has(requestId))
        fail(`${itemPath}.requestId`, "duplicate acceptance request receipt");
      requests.add(requestId);
      timestamp(receipt.acceptedAt, `${itemPath}.acceptedAt`);
    });
  });
  optional(data, "sceneDirectionReceipts", path, sceneDirectionReceipts);
  optional(data, "storyPlanReceipts", path, storyPlanReceipts);
  optional(data, "silenceApplyReceipts", path, silenceApplyReceipts);
  optional(data, "continuityReceipts", path, continuityReceiptsValidation);
  optional(data, "presetApplicationReceipts", path, (value) =>
    validatePresetReceipts(value, String(data.id)),
  );
  const stories = array(data.stories, `${path}.stories`);
  const storyIds = ids(stories, `${path}.stories`);
  const storiesById = new Map<string, Story>();
  stories.forEach((entry, i) => {
    const validated = story(entry, `${path}.stories[${i}]`, knownAssets);
    storiesById.set(validated.id, validated);
  });
  const timelines = array(data.timelines, `${path}.timelines`);
  ids(timelines, `${path}.timelines`);
  timelines.forEach((entry, i) => {
    const timelinePath = `${path}.timelines[${i}]`;
    const timeline = object(entry, timelinePath);
    const storyId = string(timeline.storyId, `${timelinePath}.storyId`);
    if (!storyIds.has(storyId))
      fail(`${timelinePath}.storyId`, `unknown story ID ${storyId}`);
    const beatIds = new Set(
      storiesById.get(storyId)?.beats.map((beat) => beat.id),
    );
    composition(entry, timelinePath, knownAssets, beatIds, {
      schemaVersion,
      settings: settings as unknown as ProjectSettings,
      timebase: resolveProjectTimebase(settings as unknown as ProjectSettings),
    });
  });
  projectPresetSnapshots(data as unknown as OpenFilmProject);
  return copyJson(value, path) as OpenFilmProject;
}

export function validateJob(value: unknown): Job {
  const path = "job";
  const data = object(value, path);
  for (const key of ["id", "type"]) string(data[key], `${path}.${key}`);
  choice(data.status, `${path}.status`, [
    "queued",
    "running",
    "waiting-review",
    "completed",
    "failed",
    "cancelled",
  ]);
  if (data.status === "waiting-review" && data.type !== "silence-analysis")
    fail(
      `${path}.status`,
      "waiting-review is only supported by silence analysis",
    );
  if (data.type === "silence-analysis") {
    receiptIdentifier(data.assetId, `${path}.assetId`);
    silenceAnalysisJob(
      data.silenceAnalysis,
      `${path}.silenceAnalysis`,
      data.status,
    );
    const owner = object(data.analysisOwner, `${path}.analysisOwner`);
    receiptIdentifier(owner.host, `${path}.analysisOwner.host`);
    receiptIdentifier(owner.token, `${path}.analysisOwner.token`);
    if (
      !Number.isSafeInteger(owner.pid) ||
      Number(owner.pid) < 1 ||
      Number(owner.pid) > 2147483647
    )
      fail(`${path}.analysisOwner.pid`, "expected a positive process ID");
  } else if (Object.hasOwn(data, "silenceAnalysis")) {
    fail(`${path}.silenceAnalysis`, "only valid on silence-analysis jobs");
  }
  optional(data, "progress", path, (v, p) => number(v, p, 0, 1));
  for (const key of ["storyId", "beatId"]) optional(data, key, path, string);
  optional(data, "scriptField", path, (value, fieldPath) =>
    choice(value, fieldPath, ["narration", "visualDirection"]),
  );
  for (const key of ["createdAt", "updatedAt"])
    optional(data, key, path, timestamp);
  optional(data, "errors", path, (v, p) => {
    array(v, p).forEach((entry, i) => {
      const error = object(entry, `${p}[${i}]`);
      for (const key of ["uri", "stage", "message"])
        string(error[key], `${p}[${i}].${key}`);
      for (const key of ["code", "detail"])
        optional(error, key, `${p}[${i}]`, string);
      optional(error, "params", `${p}[${i}]`, (value, paramsPath) => {
        const params = object(value, paramsPath);
        for (const [key, parameter] of Object.entries(params)) {
          if (typeof parameter === "number")
            number(parameter, `${paramsPath}.${key}`);
          else if (typeof parameter !== "string")
            fail(`${paramsPath}.${key}`, "expected a string or finite number");
        }
      });
    });
  });
  return copyJson(value, path) as Job;
}
