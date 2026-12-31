<script setup lang="ts">
// Modified by OpenFilm contributors on 2026-10-26. See LICENSE/NOTICE.
import { useI18n } from "vue-i18n";
import {
  createRecordAudioPlayback,
  recordFrameStartSample,
  type RecordAudioPlayback,
  type RecordAudioPlaybackState,
} from "../recordAudioPlayback";
import type { RecordAudioPreviewDescriptor } from "@openfilm/application";
import {
  computed,
  onBeforeUnmount,
  shallowReactive,
  shallowRef,
  useId,
  watch,
} from "vue";
import {
  assetDisplayDimensions,
  evaluateAudioGain,
  primaryEditFrames,
  resolveClipFrameRange,
  resolveClipSourceRange,
  prepareCompositionFrames,
  type ResolvedSequenceFrame,
  resolveFilmLook,
  resolvePrimaryColor,
  resolvePreviewClipGeometry,
  resolveProjectTimebase,
  sequenceFrameAt,
  sequenceTimeAt,
  timebaseKey,
  timebaseRate,
  type ChromaKeyV1,
  type Clip,
  type ClipAnimationV1,
  type Composition,
  type MediaAsset,
  type ProjectSettings,
  type ResolvedSequenceClip,
} from "@openfilm/core";
import { api, sourceUrl, titlePreviewUrl, type SourceStatus } from "../api";
import { useRecordTransport } from "../composables/useRecordTransport";
import { releasePreviewPlayer } from "../monitor";
import PhotoPresentationPreview from "./PhotoPresentationPreview.vue";
import NativeTitlePreview from "./NativeTitlePreview.vue";
import NativeCaptionPreview from "./NativeCaptionPreview.vue";
import GraphicScenePreview from "./GraphicScenePreview.vue";
import ChromaKeyFilter from "./ChromaKeyFilter.vue";
import PrimaryColorFilter from "./PrimaryColorFilter.vue";
import { sourceColorStyle } from "../source-color";
import FilmLookFilter from "./FilmLookFilter.vue";
import {
  FRAME_SCOPE_MAX_DIMENSION,
  type DecodedFrameSample,
} from "../frame-scopes";

const props = defineProps<{
  projectId: string;
  composition: Composition;
  assets: readonly MediaAsset[];
  revision: string;
  settings: ProjectSettings;
  sourceStatuses?: Record<string, SourceStatus>;
  sourceVersion?: number;
  active: boolean;
  /** Paused, picture-only inspector preview, independent of the main transport. */
  previewFrame?: number;
  /** Diagnostic preview only. Never enters media ownership or saved state. */
  bypassLook?: boolean;
  /** Optional Film Look bypass view clipped to the left side of the Record preview. */
  splitWipePercent?: number;
  captionTrackId?: string | null;
  /** A draft changes only the Record composite. Decoding and playback keep their owners. */
  chromaKeyPreview?: {
    clipId: string;
    chromaKey: ChromaKeyV1 | null;
  } | null;
  /** Ephemeral inspector preview; never mutates or persists the saved Composition. */
  clipAnimationPreview?: {
    clipId: string;
    animation: ClipAnimationV1 | null;
  } | null;
}>();
const compositionForResolve = computed(() => {
  const preview = props.clipAnimationPreview;
  if (!preview) return props.composition;
  let found = false;
  const tracks = props.composition.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip) => {
      if (clip.id !== preview.clipId) return clip;
      found = true;
      if (preview.animation) return { ...clip, animation: preview.animation };
      const withoutAnimation = { ...clip };
      delete withoutAnimation.animation;
      return withoutAnimation;
    }),
  }));
  return found ? { ...props.composition, tracks } : props.composition;
});
type IssueCode =
  | "record.not-ready"
  | "record.source-missing"
  | "record.source-inaccessible"
  | "record.decode-failed"
  | "record.invalid-composition"
  | "record.audio-gain-unavailable";
interface MonitorIssue {
  code: IssueCode;
  clipId?: string;
  assetId?: string;
  trackId?: string;
  requestedGain?: number;
  frame: number;
  ownerKey: string;
}
const emit = defineEmits<{
  frame: [frame: number];
  playing: [playing: boolean];
  selectClip: [clipId: string];
  split: [split: { clipId: string; sourceTime: number }];
  issue: [issue: MonitorIssue];
}>();
const timebase = computed(() => resolveProjectTimebase(props.settings));
const ownerKey = computed(() =>
  JSON.stringify([
    props.projectId,
    props.composition.id,
    props.revision,
    timebaseKey(timebase.value),
  ]),
);
// Availability generations do not own the clock: only this owner's play intent
// may survive a reconnect. Every generation gets fresh DOM event targets.
const assetGeneration = shallowRef(0);
watch(
  () => props.assets.map((asset) => [asset.id, asset.uri]),
  () => {
    assetGeneration.value++;
  },
  { flush: "sync" },
);
const resourceOwner = computed(() =>
  JSON.stringify([
    ownerKey.value,
    props.sourceVersion ?? 0,
    assetGeneration.value,
  ]),
);
const { t } = useI18n();
const pcmEnabled = computed(
  () =>
    props.previewFrame === undefined &&
    props.composition.tracks.some((track) =>
      track.clips.some((clip) => !!clip.audioTiming),
    ),
);
const pcmSample = shallowRef(0),
  pcmState = shallowRef<RecordAudioPlaybackState | "idle">("idle"),
  pcmDiagnostic = shallowRef("editor.soundTiming.idle"),
  pcmDescriptor = shallowRef<RecordAudioPreviewDescriptor>();
const pictureHeld = shallowRef(false);
let pcmContext: AudioContext | undefined,
  pcmPlayback: RecordAudioPlayback | undefined,
  pcmPreparation: AbortController | undefined,
  pcmGeneration = 0,
  pcmLoading = false,
  pcmFreshPreparation = false,
  pcmObservedAt = 0,
  gestureResume: Promise<void> | undefined;
const verifiedSignals = new WeakSet<AbortSignal>();
const transport = useRecordTransport({
  composition: () => props.composition,
  timebase,
  active: () => props.active,
  ownerKey,
  continuousSample: () => (pcmEnabled.value ? pcmSample.value : undefined),
});
function soundHold() {
  // A late first tick may finish a short tail before "playing" is observed.
  // Release the sound hold so the transport can publish its last frame and stop.
  if (
    pcmState.value === "ready" &&
    pcmSample.value === pcmDescriptor.value?.lengthSamples
  )
    return false;
  return (
    pcmEnabled.value &&
    transport.playing.value &&
    transport.shuttleRate.value === 1 &&
    pcmState.value !== "playing"
  );
}
function updateHold() {
  transport.buffering.value = pictureHeld.value || soundHold();
}
function ensurePcm() {
  if (pcmPlayback) return pcmPlayback;
  const Constructor =
    globalThis.AudioContext ??
    (
      globalThis as typeof globalThis & {
        webkitAudioContext?: typeof AudioContext;
      }
    ).webkitAudioContext;
  if (!Constructor) throw new Error("editor.soundTiming.unsupported");
  pcmContext = new Constructor({ sampleRate: 48000 });
  gestureResume =
    pcmContext.state === "suspended" ? pcmContext.resume() : Promise.resolve();
  const owner = resourceOwner.value;
  pcmPlayback = createRecordAudioPlayback({
    context: pcmContext,
    readPcm: async (id, start, count, signal) => {
      signal.throwIfAborted();
      if (owner !== resourceOwner.value)
        throw new DOMException("Record owner changed.", "AbortError");
      if (!verifiedSignals.has(signal)) {
        if (pcmFreshPreparation) pcmFreshPreparation = false;
        else {
          const current = await api.prepareRecordAudioPreview(
            props.composition.id,
            props.revision,
            signal,
          );
          if (
            current.id !== id ||
            current.revision !== pcmDescriptor.value?.revision ||
            current.sourceKeyDigest !== pcmDescriptor.value?.sourceKeyDigest
          )
            throw new Error("Record PCM generation changed.");
        }
        signal.throwIfAborted();
        if (owner !== resourceOwner.value)
          throw new DOMException("Record owner changed.", "AbortError");
        verifiedSignals.add(signal);
      }
      return api.recordAudioPcm(id, start, count, signal);
    },
    onTime: (sample) => {
      if (!disposed && !pcmLoading && owner === resourceOwner.value) {
        pcmObservedAt = pcmContext?.currentTime ?? 0;
        pcmSample.value = sample;
      }
    },
    onState: (state, key) => {
      if (disposed || owner !== resourceOwner.value) return;
      pcmState.value = state;
      pcmDiagnostic.value = key ?? `editor.soundTiming.${state}`;
      updateHold();
      if (state === "failed") transport.pause();
    },
  });
  return pcmPlayback;
}
async function startPcm(sample = pcmSample.value) {
  const stamp = ++pcmGeneration,
    owner = resourceOwner.value;
  pcmPreparation?.abort();
  const controller = new AbortController();
  pcmPreparation = controller;
  pcmState.value = "preparing";
  pcmDiagnostic.value = "editor.soundTiming.preparing";
  updateHold();
  try {
    const playback = ensurePcm();
    await gestureResume;
    controller.signal.throwIfAborted();
    const descriptor = await api.prepareRecordAudioPreview(
      props.composition.id,
      props.revision,
      controller.signal,
    );
    if (
      disposed ||
      stamp !== pcmGeneration ||
      owner !== resourceOwner.value ||
      controller.signal.aborted
    )
      return;
    if (descriptor.revision !== props.revision)
      throw new Error("Record PCM revision changed.");
    pcmDescriptor.value = descriptor;
    if (pictureHeld.value) {
      pcmState.value = "ready";
      pcmDiagnostic.value = "editor.soundTiming.ready";
      updateHold();
      return;
    }
    pcmLoading = true;
    try {
      playback.load(descriptor);
    } finally {
      pcmLoading = false;
    }
    pcmFreshPreparation = true;
    await playback.play(
      Math.max(0, Math.min(descriptor.lengthSamples, sample)),
    );
  } catch (error) {
    if (
      disposed ||
      stamp !== pcmGeneration ||
      controller.signal.aborted ||
      owner !== resourceOwner.value
    )
      return;
    pcmState.value = "failed";
    pcmDiagnostic.value =
      error instanceof Error &&
      error.message === "editor.soundTiming.unsupported"
        ? "editor.soundTiming.unsupported"
        : pcmContext?.state === "suspended"
          ? "editor.soundTiming.resumeRequired"
          : "editor.soundTiming.previewFailed";
    transport.pause();
    updateHold();
  } finally {
    if (pcmPreparation === controller) {
      pcmPreparation = undefined;
      if (
        !disposed &&
        stamp === pcmGeneration &&
        owner === resourceOwner.value &&
        !controller.signal.aborted &&
        !pictureHeld.value &&
        transport.playing.value &&
        transport.shuttleRate.value === 1 &&
        pcmState.value === "ready"
      )
        void startPcm(pcmSample.value);
    }
  }
}
function cancelPcm() {
  pcmGeneration++;
  pcmPreparation?.abort();
  pcmPreparation = undefined;
  pcmPlayback?.pause();
  if (pcmState.value !== "failed") {
    pcmState.value = pcmDescriptor.value ? "ready" : "idle";
    pcmDiagnostic.value = `editor.soundTiming.${pcmState.value}`;
  }
  updateHold();
}
function resetPcm() {
  cancelPcm();
  pcmPlayback?.dispose();
  pcmPlayback = undefined;
  if (pcmContext) void pcmContext.close().catch(() => {});
  pcmContext = undefined;
  gestureResume = undefined;
  pcmDescriptor.value = undefined;
  pcmSample.value = 0;
  pcmState.value = "idle";
  pcmDiagnostic.value = "editor.soundTiming.idle";
}
// Undo can refresh the media while retaining the current frame. Align
// before the transport reads the sound clock on the first tick of Play.
function alignPcmSample() {
  if (transport.playing.value && transport.shuttleRate.value === 1) return;
  // Match the transport's last complete picture, including the remaining
  // PCM fraction and the exact end. Only an explicit seek restarts that tail.
  const final = Math.max(
    0,
    sequenceFrameAt(props.composition.duration, timebase.value, "floor") - 1,
  );
  if (
    Math.min(
      final,
      sequenceFrameAt(pcmSample.value / 48000, timebase.value, "floor"),
    ) !== transport.frame.value
  )
    pcmSample.value = recordFrameStartSample(
      transport.frame.value,
      timebase.value,
    );
}
function play() {
  if (!pcmEnabled.value) {
    transport.play();
    return;
  }
  try {
    ensurePcm();
  } catch {
    pcmState.value = "failed";
    pcmDiagnostic.value = "editor.soundTiming.unsupported";
    transport.pause();
    return;
  }
  alignPcmSample();
  transport.play();
}
function pause() {
  if (pcmEnabled.value) cancelPcm();
  transport.pause();
}
async function captureDecodedFrame(
  clipId: string,
): Promise<
  (DecodedFrameSample & { assetId: string; clipId: string }) | undefined
> {
  const resource = [...pictures.values()].find(
    (candidate) =>
      candidate.entry.clip.id === clipId &&
      layers.value.includes(candidate) &&
      candidate.ready,
  );
  if (!resource) return undefined;
  const element = resource.element;
  let source: CanvasImageSource;
  let sourceWidth: number;
  let sourceHeight: number;
  let mediaTime: number;
  if (element instanceof HTMLVideoElement) {
    if (
      element.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !element.videoWidth ||
      !element.videoHeight
    )
      return undefined;
    source = element;
    sourceWidth = element.videoWidth;
    sourceHeight = element.videoHeight;
    mediaTime = element.currentTime;
  } else if (resource.entry.asset.mediaType === "image") {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.src = sourceUrl(resource.entry.asset.id, resource.key);
    try {
      await image.decode();
    } catch {
      return undefined;
    }
    if (
      !valid(resource) ||
      !resource.ready ||
      !layers.value.includes(resource) ||
      !image.naturalWidth ||
      !image.naturalHeight
    )
      return undefined;
    source = image;
    sourceWidth = image.naturalWidth;
    sourceHeight = image.naturalHeight;
    mediaTime = 0;
  } else return undefined;

  const scale = Math.min(
    1,
    FRAME_SCOPE_MAX_DIMENSION / sourceWidth,
    FRAME_SCOPE_MAX_DIMENSION / sourceHeight,
  );
  const width = Math.max(1, Math.floor(sourceWidth * scale));
  const height = Math.max(1, Math.floor(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  try {
    context.drawImage(source, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    return {
      width,
      height,
      sourceWidth,
      sourceHeight,
      mediaTime,
      pixels: new Uint8ClampedArray(pixels),
      assetId: resource.entry.asset.id,
      clipId: resource.entry.clip.id,
    };
  } catch {
    // A decode or canvas-origin failure is surfaced by the scopes panel.
    return undefined;
  }
}
function shuttle(direction: -1 | 1) {
  if (pcmEnabled.value) alignPcmSample();
  transport.shuttle(direction);
}
const resolved = shallowRef<ResolvedSequenceFrame>();
interface Resource {
  key: string;
  owner: string;
  entry: ResolvedSequenceClip;
  element: HTMLMediaElement | HTMLImageElement | null;
  comparison?: HTMLVideoElement;
  ready: boolean;
  failed: boolean;
  running: boolean;
  playGeneration: number;
  pcmSeekTarget?: number;
}
const pictures = new Map<string, Resource>();
const sounds = new Map<string, Resource>();
const banks = shallowRef<Resource[]>([]);
const layers = shallowRef<Resource[]>([]);
const audible = shallowRef<Resource[]>([]);
const chromaFilterId = `record-chroma-${useId().replaceAll(":", "")}`;
const primaryFilterId = `record-primary-${useId().replaceAll(":", "")}`;
const filterId = `record-look-${useId().replaceAll(":", "")}`;
let disposed = false;
let reconciling = false;
type ReconcileCause = "clock" | "command" | "lifecycle";
let queuedReconcile:
  | {
      owner: string;
      frame: number;
      crossing: boolean;
      force: boolean;
      cause: ReconcileCause;
    }
  | undefined;
let lastPublication: { owner: string; frame: number } | undefined;
let previousFrame = 0;
let explicitSeek = false;
const graphicSeekGeneration = shallowRef(0);
let lastIssue = "";
const gainIssues = new Set<string>();

function id(entry: ResolvedSequenceClip) {
  return `${entry.trackIndex}:${entry.clipIndex}:${entry.clip.id}`;
}
function mediaKey(entry: ResolvedSequenceClip) {
  return `${resourceOwner.value}:${id(entry)}:${props.sourceStatuses?.[entry.asset.id]?.status ?? "available"}`;
}
function media(resource: Resource): HTMLMediaElement | undefined {
  return resource.entry.asset.mediaType !== "image"
    ? (resource.element as HTMLMediaElement | undefined)
    : undefined;
}
function releaseComparison(resource: Resource) {
  if (!resource.comparison) return;
  releasePreviewPlayer(resource.comparison);
  resource.comparison = undefined;
}
function release(resource: Resource) {
  releaseComparison(resource);
  const element = media(resource);
  if (element) {
    element.muted = true;
    releasePreviewPlayer(element);
  }
  resource.element = null;
  resource.running = false;
  resource.playGeneration++;
}
function clearResources() {
  for (const resource of [...pictures.values(), ...sounds.values()])
    release(resource);
  pictures.clear();
  sounds.clear();
  banks.value = [];
  layers.value = [];
  audible.value = [];
}
function resourceFor(
  entry: ResolvedSequenceClip,
  collection = pictures,
): Resource {
  const key = mediaKey(entry);
  let resource = collection.get(key);
  if (!resource) {
    resource = shallowReactive({
      key,
      owner: resourceOwner.value,
      entry,
      element: null,
      ready: false,
      failed: false,
      running: false,
      playGeneration: 0,
    });
    collection.set(key, resource);
  } else resource.entry = entry;
  return resource;
}
function valid(resource: Resource, event?: Event) {
  return (
    !disposed &&
    props.active &&
    resource.owner === resourceOwner.value &&
    resource.key === mediaKey(resource.entry) &&
    (pictures.get(resource.key) === resource ||
      sounds.get(resource.key) === resource) &&
    (!event || event.currentTarget === resource.element)
  );
}
function availability(entry: ResolvedSequenceClip): IssueCode | undefined {
  const status = props.sourceStatuses?.[entry.asset.id]?.status;
  return status === "missing"
    ? "record.source-missing"
    : status === "inaccessible"
      ? "record.source-inaccessible"
      : undefined;
}
function issueFor(entry: ResolvedSequenceClip): IssueCode | undefined {
  const unavailable = availability(entry);
  if (unavailable) return unavailable;
  const resource = pictures.get(mediaKey(entry));
  return resource?.failed
    ? "record.decode-failed"
    : !resource?.ready
      ? "record.not-ready"
      : undefined;
}
function publishIssue(code: IssueCode, entry?: ResolvedSequenceClip) {
  const key = `${resourceOwner.value}:${code}:${entry ? id(entry) : ""}`;
  if (key === lastIssue || disposed) return;
  lastIssue = key;
  emit("issue", {
    code,
    clipId: entry?.clip.id,
    assetId: entry?.asset.id,
    frame: transport.frame.value,
    ownerKey: ownerKey.value,
  });
}
// A source reconnect or a revision on a shallow snapshot can invalidate
// prepared timing without replacing the composition object.
const sequence = computed(() => {
  void resourceOwner.value;
  try {
    return prepareCompositionFrames(
      compositionForResolve.value,
      props.assets,
      timebase.value,
    );
  } catch {
    return undefined;
  }
});
function resolve(frame: number) {
  const readFrame = sequence.value;
  if (!readFrame) throw new Error("Invalid record composition");
  return readFrame(frame);
}
const edits = computed(() => {
  void ownerKey.value;
  return primaryEditFrames(props.composition, timebase.value);
});
// First cut strictly after the current frame, including a cut at the
// destination when shuttling forwards.
function afterEdit(frame: number) {
  const cuts = edits.value;
  let low = 0;
  let high = cuts.length;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (cuts[mid]! <= frame) low = mid + 1;
    else high = mid;
  }
  return low;
}
function nextPrimary(frame: number, current?: ResolvedSequenceClip) {
  const cuts = edits.value;
  for (let index = afterEdit(frame); index < cuts.length; index++) {
    const next = resolve(cuts[index]!).primary;
    if (next && (!current || id(next) !== id(current))) return next;
  }
}
function trim(collection: Map<string, Resource>, retained: Resource[]) {
  const keys = new Set(retained.map((resource) => resource.key));
  for (const [key, resource] of collection)
    if (!keys.has(key)) {
      release(resource);
      collection.delete(key);
    }
}
function reconcile(
  requested = transport.frame.value,
  crossing = false,
  force = false,
  cause: ReconcileCause = "lifecycle",
  nested = false,
) {
  if (disposed) return;
  const owner = resourceOwner.value;
  if (reconciling) {
    const previous = queuedReconcile;
    const sameTarget =
      previous?.owner === owner && previous.frame === requested;
    // A same-target media callback cannot erase a queued position command.
    queuedReconcile = {
      owner,
      frame: requested,
      crossing: crossing || (sameTarget && previous.crossing),
      force: force || (sameTarget && previous.force),
      cause: sameTarget && previous.cause === "command" ? "command" : cause,
    };
    return;
  }
  reconciling = true;
  try {
    if (!props.active) {
      clearResources();
      return;
    }
    let frame = requested;
    if (crossing && transport.playing.value && !force) {
      const boundaries =
        transport.shuttleRate.value > 0
          ? edits.value.slice(afterEdit(previousFrame), afterEdit(requested))
          : edits.value
              .slice(afterEdit(requested), afterEdit(previousFrame))
              .reverse()
              .map((edit) => edit - 1);
      for (const boundary of boundaries) {
        const primary = resolve(boundary).primary;
        if (primary && issueFor(primary)) {
          frame = boundary;
          break;
        }
      }
    }
    if (frame !== requested) {
      transport.buffering.value = true;
      transport.seek(frame);
    }
    const result = resolve(frame);
    const primary = result.primary;
    // The paused inspector needs the visible transition layers only.
    const next =
      props.previewFrame === undefined
        ? nextPrimary(frame, primary)
        : undefined;
    banks.value = [primary, next]
      .filter((entry): entry is ResolvedSequenceClip => !!entry)
      .map((entry) => resourceFor(entry));
    layers.value = result.visual.map((entry) => resourceFor(entry));
    // Updating an outgoing tail must not overwrite the current bank's exact time.
    trim(pictures, [...banks.value, ...layers.value]);
    audible.value =
      pcmEnabled.value || props.previewFrame !== undefined
        ? []
        : result.audible
            .filter((entry) => !availability(entry))
            .map((entry) => resourceFor(entry, sounds));
    trim(sounds, audible.value);
    resolved.value = result;
    const issue = primary ? issueFor(primary) : undefined;
    pictureHeld.value = issue !== undefined;
    transport.buffering.value = issue !== undefined || soundHold();
    if (issue) {
      if (issue !== "record.not-ready") transport.pause();
      publishIssue(issue, primary);
    } else lastIssue = "";
    if (disposed || owner !== resourceOwner.value) return;
    previousFrame = frame;
    syncMedia(force);
    // Readiness/media lifecycle is not a sequence-position publication. An
    // external command may republish an unchanged frame, but its nested echo
    // and the native callbacks caused by its resync must stay silent.
    if (
      lastPublication?.owner !== owner ||
      lastPublication.frame !== frame ||
      (cause === "command" && !nested)
    ) {
      lastPublication = { owner, frame };
      emit("frame", frame);
    }
  } catch {
    transport.pause();
    transport.buffering.value = true;
    clearResources();
    resolved.value = undefined;
    publishIssue("record.invalid-composition");
  } finally {
    reconciling = false;
    const queued = queuedReconcile;
    queuedReconcile = undefined;
    if (queued)
      reconcile(
        queued.frame,
        queued.crossing,
        queued.force,
        queued.cause,
        true,
      );
  }
}
const forward = computed(
  () =>
    props.active &&
    transport.playing.value &&
    transport.shuttleRate.value > 0 &&
    !transport.buffering.value,
);
function syncPosition(resource: Resource, force: boolean) {
  const element = media(resource);
  if (!element) return;
  let target = resource.entry.sourceTime;
  if (
    !force &&
    pcmEnabled.value &&
    transport.shuttleRate.value === 1 &&
    layers.value.includes(resource)
  ) {
    // Integer frames own cuts/captions; normal picture media follows the same
    // continuous sound position so half-frame rounding cannot cause seek loops.
    const continuous =
      pcmSample.value / 48000 +
      (pcmState.value === "playing" && pcmContext
        ? Math.max(0, pcmContext.currentTime - pcmObservedAt)
        : 0);
    const phase = continuous - (resolved.value?.time ?? 0);
    const source = resolveClipSourceRange(
      resource.entry.clip,
      resource.entry.asset,
    );
    target = Math.max(
      source.sourceIn,
      Math.min(source.sourceOut, target + phase * source.speed),
    );
  }
  const frameRate = resource.entry.asset.frameRate;
  // Without reliable source metadata only explicit operations can resync.
  const tolerance =
    frameRate && Number.isFinite(frameRate) && frameRate > 0
      ? 0.5 / frameRate
      : Infinity;
  if (force || Math.abs(element.currentTime - target) > tolerance) {
    resource.pcmSeekTarget =
      !force &&
      pcmEnabled.value &&
      pcmState.value === "playing" &&
      transport.shuttleRate.value === 1 &&
      layers.value.includes(resource)
        ? target
        : undefined;
    element.currentTime = target;
  }
}
function run(resource: Resource, running: boolean) {
  const element = media(resource);
  if (!element) return;
  running = running && !exhausted(resource.entry);
  element.muted = !running || pictures.get(resource.key) === resource;
  if (running) {
    element.playbackRate =
      (resource.entry.clip.transform?.speed ?? 1) * transport.shuttleRate.value;
    if (!resource.running) {
      resource.running = true;
      const owner = resource.owner;
      const generation = ++resource.playGeneration;
      void element.play?.()?.catch(() => {
        if (
          owner === resourceOwner.value &&
          valid(resource) &&
          resource.running &&
          generation === resource.playGeneration
        ) {
          resource.failed = true;
          transport.pause();
          publishIssue("record.decode-failed", resource.entry);
        }
      });
    }
  } else {
    resource.running = false;
    resource.playGeneration++;
    element.pause();
  }
}
function bindComparisonVideo(resource: Resource, element: unknown) {
  // The wipe can close while its primary picture stays mounted.
  if (element !== resource.comparison) releaseComparison(resource);
  if (!(element instanceof HTMLVideoElement)) return;
  resource.comparison = element;
  syncComparisonVideo(resource);
}
function syncComparisonVideo(resource: Resource) {
  const comparison = resource.comparison;
  if (!comparison) return;
  const source = media(resource);
  if (!source || props.splitWipePercent === undefined || !props.active) {
    comparison.pause();
    return;
  }
  if (
    source.readyState < HTMLMediaElement.HAVE_METADATA ||
    comparison.readyState < HTMLMediaElement.HAVE_METADATA
  )
    return;

  if (Math.abs(source.currentTime - comparison.currentTime) > 0.08) {
    try {
      comparison.currentTime = source.currentTime;
    } catch {
      // The next Record clock update retries after the comparison decoder seeks.
    }
  }
  comparison.playbackRate = source.playbackRate;
  const shouldPlay =
    forward.value &&
    !source.paused &&
    layers.value.includes(resource) &&
    resource.ready &&
    !resource.failed;
  if (!shouldPlay) {
    comparison.pause();
    return;
  }
  if (comparison.paused) void comparison.play().catch(() => {});
}
function exhausted(entry: ResolvedSequenceClip) {
  return (
    entry.sourceTime >=
    resolveClipSourceRange(entry.clip, entry.asset).sourceOut
  );
}
function syncMedia(force = false) {
  for (const resource of pictures.values()) {
    syncPosition(resource, force);
    const active =
      layers.value.includes(resource) &&
      resource.ready &&
      resource.entry.localTime < resource.entry.clip.timelineDuration;
    run(resource, forward.value && active);
    syncComparisonVideo(resource);
  }
  for (const resource of audible.value) {
    const element = media(resource);
    if (!element) continue;
    syncPosition(resource, force);
    const entry = resource.entry;
    const gain =
      (entry.clip.transform?.volume ?? 1) *
      evaluateAudioGain(
        entry.clip.audioAutomation,
        entry.localTime,
        entry.clip.timelineDuration,
      );
    if (!Number.isFinite(gain) || gain < 0) {
      run(resource, false);
      publishIssue("record.invalid-composition", entry);
      continue;
    }
    element.volume = Math.min(1, gain);
    if (gain > 1 && !gainIssues.has(resource.key)) {
      gainIssues.add(resource.key);
      emit("issue", {
        code: "record.audio-gain-unavailable",
        clipId: entry.clip.id,
        assetId: entry.asset.id,
        trackId: entry.trackId,
        requestedGain: gain,
        frame: transport.frame.value,
        ownerKey: ownerKey.value,
      });
    }
    run(resource, forward.value && !resource.failed);
  }
}
function bind(resource: Resource, element: unknown) {
  if (!element || disposed || resource.owner !== resourceOwner.value) return;
  if (resource.element === element) return;
  resource.element = element as Resource["element"];
  syncPosition(resource, true);
  syncMedia();
}
function ready(resource: Resource, event: Event) {
  if (!valid(resource, event)) return;
  // An earlier seek's canplay can arrive during a new corrective seek.
  // Keep the new target so waiting() can check whether it is buffered.
  if (!media(resource)?.seeking) resource.pcmSeekTarget = undefined;
  resource.ready = true;
  resource.failed = false;
  // Native canplay also follows a seek. Do not turn a satisfied seek into
  // another seek/readiness cycle; retain the reliable half-frame tolerance.
  syncPosition(resource, false);
  reconcile();
}
function failed(resource: Resource, event: Event) {
  if (!valid(resource, event)) return;
  resource.pcmSeekTarget = undefined;
  resource.ready = false;
  resource.failed = true;
  if (banks.value[0] === resource) reconcile();
  else if (sounds.get(resource.key) === resource) {
    run(resource, false);
    publishIssue("record.decode-failed", resource.entry);
  }
}
function waiting(resource: Resource, event: Event) {
  if (!valid(resource, event)) return;
  const element = media(resource),
    target = resource.pcmSeekTarget;
  if (
    event.type === "waiting" &&
    target !== undefined &&
    element?.seeking &&
    pcmEnabled.value &&
    pcmState.value === "playing" &&
    transport.shuttleRate.value === 1
  ) {
    // A buffered corrective picture seek must not restart its master PCM clock.
    // Cold/unbuffered media and real stalled/error events retain the hold path.
    for (let i = 0; i < element.buffered.length; i++)
      if (
        element.buffered.start(i) <= target &&
        target < element.buffered.end(i)
      )
        return;
  }
  resource.pcmSeekTarget = undefined;
  resource.ready = false;
  if (banks.value[0] === resource) reconcile();
}
function photoReadiness(
  resource: Resource,
  status: { ready: boolean; failed: boolean },
) {
  if (!valid(resource)) return;
  resource.ready = status.ready;
  resource.failed = status.failed;
  if (banks.value[0] === resource) reconcile();
  else if (status.failed) publishIssue("record.decode-failed", resource.entry);
}
function timeupdate(resource: Resource, event: Event) {
  if (!valid(resource, event)) return;
  // Media never owns sequence time; it may only correct its own source drift.
  syncPosition(resource, false);
}
const pictureResources = computed(() => [
  ...layers.value,
  ...banks.value.filter((resource) => !layers.value.includes(resource)),
]);
// The saved clip index remains the resource identity. FFmpeg composites each
// track chronologically, with original array order breaking equal-start ties.
const compositeOrder = computed(
  () =>
    new Map(
      props.composition.tracks
        .flatMap((track, trackIndex) =>
          track.clips
            .map((clip, clipIndex) => ({ clip, clipIndex }))
            .sort(
              (a, b) =>
                a.clip.timelineStart - b.clip.timelineStart ||
                a.clipIndex - b.clipIndex,
            )
            .map(
              ({ clip, clipIndex }) => `${trackIndex}:${clipIndex}:${clip.id}`,
            ),
        )
        .map((key, index) => [key, index]),
    ),
);
function shown(resource: Resource) {
  return (
    layers.value.includes(resource) &&
    resource.ready &&
    !availability(resource.entry)
  );
}
function bankRole(resource: Resource) {
  const index = banks.value.indexOf(resource);
  return index < 0 ? undefined : index === 0 ? "current" : "next";
}
// The wipe bypasses Film Look only. Both sides use the same source matte.
function chromaFilter(resource: Resource) {
  const { asset, clip, trackIndex, clipIndex } = resource.entry;
  if (asset.mediaType !== "video") return;
  const preview = props.chromaKeyPreview;
  const settings =
    preview?.clipId === clip.id ? preview.chromaKey : clip.chromaKey;
  if (settings)
    return { id: `${chromaFilterId}-${trackIndex}-${clipIndex}`, settings };
}
function geometry(
  resource: Resource,
  bypassLook = props.bypassLook,
  filterSuffix = "",
) {
  const entry = resource.entry;
  const geometry = resolvePreviewClipGeometry(
    entry.visualTransform,
    assetDisplayDimensions(entry.asset) ?? props.settings,
    props.settings,
    props.settings,
  );
  const look = resolveFilmLook(props.composition, entry.clip).look;
  return {
    width: `${(geometry.media.width / props.settings.width) * 100}%`,
    height: `${(geometry.media.height / props.settings.height) * 100}%`,
    transform: `translate(${(geometry.x / geometry.media.width) * 100}%, ${(geometry.y / geometry.media.height) * 100}%) rotate(${geometry.rotation}deg) scale(${geometry.scale})`,
    ...sourceColorStyle(
      resolvePrimaryColor(props.composition, entry.clip).correction,
      look,
      {
        chromaKey: chromaFilter(resource)?.id,
        primary: `${primaryFilterId}${filterSuffix}-${entry.trackIndex}-${entry.clipIndex}`,
        look: `${filterId}${filterSuffix}-${entry.trackIndex}-${entry.clipIndex}`,
      },
      bypassLook,
    ),
  };
}
function resolvedPhotoClip(resource: Resource): Clip {
  const clip = resource.entry.clip;
  return {
    ...clip,
    transform: { ...clip.transform, ...resource.entry.visualTransform },
  };
}
const titles = computed(() => {
  if (!resolved.value) return [];
  return props.composition.tracks.flatMap((track, trackIndex) =>
    track.type !== "titles"
      ? []
      : track.clips.flatMap((clip, clipIndex) => {
          const range = resolveClipFrameRange(clip, timebase.value);
          if (
            resolved.value!.frame < range.startFrame ||
            resolved.value!.frame >= range.endFrame
          )
            return [];
          // Presentation-only normalization makes the existing title evaluator consume
          // Composition-local seconds even when a title has no backing media asset.
          return [
            {
              key: `${trackIndex}:${clipIndex}:${clip.id}`,
              clip: titleClip(clip),
              time: sequenceTimeAt(
                resolved.value!.frame - range.startFrame,
                timebase.value,
              ),
            },
          ];
        }),
  );
});
function titleClip(clip: Clip): Clip {
  return { ...clip, sourceIn: 0, transform: { ...clip.transform, speed: 1 } };
}
function positionCommand(command: () => void) {
  if (disposed) return;
  if (pcmEnabled.value) cancelPcm();
  // A discontinuous position command owns an exact new texture request, even
  // while positive transport intent continues. Retire the sampled request.
  graphicSeekGeneration.value++;
  explicitSeek = true;
  const frame = transport.frame.value;
  try {
    command();
    if (transport.frame.value === frame)
      reconcile(frame, false, true, "command");
  } finally {
    explicitSeek = false;
    if (pcmEnabled.value) {
      pcmSample.value = recordFrameStartSample(
        transport.frame.value,
        timebase.value,
      );
      if (transport.playing.value && transport.shuttleRate.value === 1)
        void startPcm(pcmSample.value);
    }
  }
}
function seek(frame: number) {
  positionCommand(() => transport.seek(frame));
}
function step(direction: -1 | 1, seconds = false) {
  positionCommand(() => transport.step(direction, seconds));
}
function previousEdit() {
  positionCommand(transport.previousEdit);
}
function nextEdit() {
  positionCommand(transport.nextEdit);
}
function split() {
  const entry = resolved.value?.primary;
  if (!disposed && entry)
    emit("split", { clipId: entry.clip.id, sourceTime: entry.sourceTime });
}
function select(resource: Resource) {
  if (valid(resource) && shown(resource))
    emit("selectClip", resource.entry.clip.id);
}
// Set the sampled position before the first resource reconciliation so opening
// the inspector does not fetch a bank of unrelated pictures from frame zero.
watch(
  () => props.previewFrame,
  (frame) => {
    const before = transport.frame.value;
    if (frame !== undefined) transport.seek(frame);
    // Switching modes at the same frame bypasses the frame watcher below.
    if (resolved.value && before === transport.frame.value) reconcile();
  },
  { immediate: true, flush: "sync" },
);
watch(
  resourceOwner,
  () => {
    if (pcmPlayback || pcmPreparation) {
      transport.pause();
      resetPcm();
    }
    clearResources();
    gainIssues.clear();
    reconcile();
  },
  { flush: "sync", immediate: true },
);
watch(
  () => props.sourceStatuses,
  () => reconcile(),
  { flush: "sync", deep: true },
);
watch(
  () => props.clipAnimationPreview,
  () => reconcile(transport.frame.value, false, true),
  { flush: "sync", deep: true },
);
watch(
  () => transport.frame.value,
  (frame) =>
    reconcile(frame, true, explicitSeek, explicitSeek ? "command" : "clock"),
  { flush: "sync" },
);
watch(
  () => props.active,
  () => reconcile(),
  { flush: "sync" },
);
watch(
  [transport.playing, transport.shuttleRate],
  ([playing, rate]) => {
    if (!pcmEnabled.value) return;
    if (!playing || rate !== 1) {
      cancelPcm();
      return;
    }
    void startPcm(pcmSample.value);
  },
  { flush: "sync" },
);
watch(
  pictureHeld,
  (held, previous) => {
    if (
      !pcmEnabled.value ||
      !transport.playing.value ||
      transport.shuttleRate.value !== 1
    )
      return;
    if (held) {
      pcmPlayback?.pause();
      updateHold();
    } else if (previous && !pcmPreparation) void startPcm(pcmSample.value);
  },
  { flush: "sync" },
);
watch(
  [transport.playing, transport.shuttleRate, transport.buffering],
  () => {
    syncMedia();
    emit("playing", transport.playing.value);
  },
  { flush: "sync" },
);
function dispose() {
  if (disposed) return;
  disposed = true;
  resetPcm();
  transport.dispose();
  clearResources();
}
onBeforeUnmount(dispose);
defineExpose({
  ...transport,
  play,
  pause,
  shuttle,
  seek,
  step,
  previousEdit,
  nextEdit,
  captureDecodedFrame,
  split,
  dispose,
});
</script>

<template>
  <div
    class="record-monitor"
    :data-frame="resolved?.frame"
    :data-audio-preview-id="pcmDescriptor?.id"
    :aria-busy="transport.buffering.value"
  >
    <div
      class="record-frame"
      :style="{ aspectRatio: `${settings.width} / ${settings.height}` }"
    >
      <div class="record-canvas">
        <div class="record-media-stack">
          <div
            v-for="resource in pictureResources"
            :key="resource.key"
            class="record-layer"
            :data-record-layer="
              layers.includes(resource) ? resource.entry.clip.id : undefined
            "
            :style="{
              opacity: resource.entry.opacity,
              visibility: shown(resource) ? 'visible' : 'hidden',
              zIndex: compositeOrder.get(id(resource.entry)),
            }"
            @click="select(resource)"
          >
            <ChromaKeyFilter
              v-if="chromaFilter(resource)"
              v-bind="chromaFilter(resource)!"
            />
            <PrimaryColorFilter
              :id="`${primaryFilterId}-${resource.entry.trackIndex}-${resource.entry.clipIndex}`"
              :correction="
                resolvePrimaryColor(composition, resource.entry.clip).correction
              "
            />
            <FilmLookFilter
              :id="`${filterId}-${resource.entry.trackIndex}-${resource.entry.clipIndex}`"
              :look="resolveFilmLook(composition, resource.entry.clip).look"
            />
            <video
              v-if="resource.entry.asset.mediaType !== 'image'"
              :ref="(element) => bind(resource, element)"
              :data-bank="bankRole(resource)"
              :data-clip-id="resource.entry.clip.id"
              crossorigin="anonymous"
              :src="
                availability(resource.entry)
                  ? undefined
                  : sourceUrl(resource.entry.asset.id, resource.key)
              "
              preload="auto"
              muted
              playsinline
              :style="geometry(resource)"
              @canplay="ready(resource, $event)"
              @loadedmetadata="timeupdate(resource, $event)"
              @waiting="waiting(resource, $event)"
              @stalled="waiting(resource, $event)"
              @timeupdate="timeupdate(resource, $event)"
              @error="failed(resource, $event)"
            />
            <template v-else>
              <PhotoPresentationPreview
                :data-bank="bankRole(resource)"
                :data-clip-id="resource.entry.clip.id"
                :clip="resolvedPhotoClip(resource)"
                :assets="assets"
                :frame="settings"
                :viewport="settings"
                transport-target=""
                :composition-id="composition.id"
                :project-id="projectId"
                :revision="revision"
                :source-version="sourceVersion"
                :active="active"
                :primary-color="
                  resolvePrimaryColor(composition, resource.entry.clip)
                    .correction
                "
                :look="
                  bypassLook
                    ? undefined
                    : resolveFilmLook(composition, resource.entry.clip).look
                "
                :external-time="resource.entry.localTime"
                :external-playing="forward"
                @readiness="photoReadiness(resource, $event)"
              />
            </template>
            <NativeTitlePreview
              v-if="
                resource.entry.asset.mediaType !== 'image' &&
                resource.entry.clip.title &&
                layers.includes(resource)
              "
              class="record-title"
              :clip="titleClip(resource.entry.clip)"
              :source-time="resource.entry.localTime"
              :src="
                titlePreviewUrl(
                  composition.id,
                  resource.entry.clip.id,
                  revision,
                  projectId,
                )
              "
            />
          </div>
        </div>
        <div
          v-if="splitWipePercent !== undefined"
          class="record-compare-wipe"
          data-testid="record-compare-wipe"
          :data-split-wipe-position="splitWipePercent"
          :style="{ clipPath: `inset(0 ${100 - splitWipePercent}% 0 0)` }"
          aria-hidden="true"
        >
          <div
            v-for="resource in layers"
            :key="`${resource.key}:split-wipe`"
            class="record-layer"
            :style="{
              opacity: resource.entry.opacity,
              visibility: shown(resource) ? 'visible' : 'hidden',
              zIndex: compositeOrder.get(id(resource.entry)),
            }"
          >
            <PrimaryColorFilter
              :id="`${primaryFilterId}-wipe-${resource.entry.trackIndex}-${resource.entry.clipIndex}`"
              :correction="
                resolvePrimaryColor(composition, resource.entry.clip).correction
              "
            />
            <video
              v-if="resource.entry.asset.mediaType !== 'image'"
              :ref="(element) => bindComparisonVideo(resource, element)"
              crossorigin="anonymous"
              :src="
                availability(resource.entry)
                  ? undefined
                  : sourceUrl(
                      resource.entry.asset.id,
                      `${resource.key}:split-wipe`,
                    )
              "
              preload="auto"
              muted
              playsinline
              :style="geometry(resource, true, '-wipe')"
              @loadedmetadata="syncComparisonVideo(resource)"
              @canplay="syncComparisonVideo(resource)"
            />
            <PhotoPresentationPreview
              v-else
              :clip="resolvedPhotoClip(resource)"
              :assets="assets"
              :frame="settings"
              :viewport="settings"
              transport-target=""
              :composition-id="composition.id"
              :project-id="projectId"
              :revision="revision"
              :source-version="sourceVersion"
              :active="active"
              :primary-color="
                resolvePrimaryColor(composition, resource.entry.clip).correction
              "
              :external-time="resource.entry.localTime"
              :external-playing="forward"
            />
            <NativeTitlePreview
              v-if="
                resource.entry.asset.mediaType !== 'image' &&
                resource.entry.clip.title
              "
              class="record-title"
              :clip="titleClip(resource.entry.clip)"
              :source-time="resource.entry.localTime"
              :src="
                titlePreviewUrl(
                  composition.id,
                  resource.entry.clip.id,
                  revision,
                  projectId,
                )
              "
            />
          </div>
        </div>
        <div
          v-if="splitWipePercent !== undefined"
          class="record-compare-wipe-line"
          :style="{ left: `${splitWipePercent}%` }"
          aria-hidden="true"
        />
        <div
          v-if="splitWipePercent !== undefined"
          class="record-compare-wipe-labels"
          aria-hidden="true"
        >
          <span>{{ t("cutDesk.compare.wipeBypassed") }}</span>
          <span>{{ t("cutDesk.compare.wipeApplied") }}</span>
        </div>
        <NativeTitlePreview
          v-for="title in titles"
          :key="`${resourceOwner}:${title.key}`"
          class="record-title record-standalone-title"
          :clip="title.clip"
          :source-time="title.time"
          :src="
            titlePreviewUrl(composition.id, title.clip.id, revision, projectId)
          "
        />
        <GraphicScenePreview
          v-if="composition.graphicScenes?.length && resolved"
          :key="`${resourceOwner}:${graphicSeekGeneration}`"
          :composition-id="composition.id"
          :project-id="projectId"
          :revision="revision"
          :source-version="sourceVersion"
          :time="resolved.time"
          :frame-rate="timebaseRate(timebase)"
          :duration="composition.duration"
          :active="active"
          :playing="forward"
          :scenes="composition.graphicScenes"
        />
        <NativeCaptionPreview
          v-if="composition.captionTracks?.length"
          :composition="composition"
          :composition-id="composition.id"
          :project-id="projectId"
          :revision="revision"
          :frame="transport.frame.value"
          :frame-rate="timebaseRate(timebase)"
          :caption-track-id="captionTrackId"
          :frame-width="settings.width"
          :frame-height="settings.height"
          :active="active"
        />
        <div
          v-if="
            resolved?.transitionOverlay &&
            resolved.transitionOverlay.opacity > 0
          "
          class="record-dip-overlay"
          :style="{
            backgroundColor: resolved.transitionOverlay.color,
            opacity: resolved.transitionOverlay.opacity,
            zIndex: 9990,
          }"
        />
      </div>
    </div>
    <div
      v-if="pcmEnabled"
      class="record-audio-status"
      :data-record-audio-state="pcmState"
      role="status"
    >
      <span>{{
        t(
          transport.playing.value && transport.shuttleRate.value !== 1
            ? "editor.soundTiming.silentShuttle"
            : pcmDiagnostic,
        )
      }}</span>
      <progress
        v-if="pcmState === 'preparing'"
        :aria-label="t('editor.soundTiming.preparing')"
      />
      <button
        v-if="pcmState === 'preparing' || pcmState === 'buffering'"
        type="button"
        class="editor-button"
        @click="pause"
      >
        {{ t("editor.soundTiming.cancel") }}
      </button>
    </div>
    <audio
      v-for="resource in audible"
      :key="resource.key"
      :ref="(element) => bind(resource, element)"
      :data-clip-id="resource.entry.clip.id"
      crossorigin="anonymous"
      :src="sourceUrl(resource.entry.asset.id, resource.key)"
      preload="auto"
      :muted="!forward || exhausted(resource.entry) || resource.failed"
      @canplay="ready(resource, $event)"
      @timeupdate="timeupdate(resource, $event)"
      @error="failed(resource, $event)"
    />
  </div>
</template>

<style scoped>
.record-frame {
  position: relative;
  overflow: hidden;
  background: #000;
}
.record-canvas {
  position: absolute;
  inset: 0;
  overflow: hidden;
}
.record-media-stack {
  position: absolute;
  inset: 0;
  isolation: isolate;
}
.record-compare-wipe {
  position: absolute;
  z-index: 1;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.record-compare-wipe-line {
  position: absolute;
  z-index: 2;
  inset-block: 0;
  width: 2px;
  background: #fff;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 65%);
  pointer-events: none;
}
.record-compare-wipe-labels {
  position: absolute;
  z-index: 3;
  inset: 0.5rem 0.6rem auto;
  display: flex;
  justify-content: space-between;
  pointer-events: none;
}
.record-compare-wipe-labels span {
  padding: 0.2rem 0.45rem;
  border-radius: 0.25rem;
  color: #fff;
  background: rgb(0 0 0 / 72%);
  font-size: 0.75rem;
}
.record-dip-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.record-layer,
.record-title {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}
.record-layer > video {
  position: absolute;
  left: 50%;
  top: 50%;
  translate: -50% -50%;
  object-fit: contain;
}
.record-title {
  object-fit: contain;
  pointer-events: none;
}
.record-standalone-title {
  z-index: 100000000;
}
.record-canvas :deep(.graphic-preview-root) {
  z-index: 100000001;
}
.record-canvas :deep(.native-caption-layer) {
  z-index: 100000002;
}
</style>
