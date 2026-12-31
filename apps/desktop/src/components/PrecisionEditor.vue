<script setup lang="ts">
import {
  computed,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import {
  resolveProjectTimebase,
  timebaseKey,
  sequenceFrameAt,
  sequenceTimeAt,
  type Composition,
  type Clip,
  type Job,
  type MediaAsset,
  type SilenceCutCandidate,
  type TimelineMarker,
  type ProjectSettings,
} from "@openfilm/core";
import type { TimelineCommand } from "@openfilm/solver";
import { candidatesFromIntelligence, snapTime } from "@openfilm/analysis";
import {
  api,
  request,
  sourceUrl,
  type IntelligenceState,
  type IntelligenceProviders,
  type AnalysisJobRecoveryState,
  type AnalysisRecoveryInput,
} from "../api";
import { errorDetail, formatNumber, localizeError } from "../i18n";
import { waveformPath } from "../waveform";
import {
  clampFrameStep,
  nextShuttleTier,
  ownsSourceShortcut,
  shouldSeekHover,
} from "../monitor";
import {
  reset,
  stageIn as stageSourceIn,
  stageOut as stageSourceOut,
  markStale,
  reconcileSourceMarks,
  sameSourceOwner,
  validSourceRange,
  type SourceMarkOwner,
} from "../sourceMarks";
import {
  activeShortcutProfile,
  resolveShortcutAction,
} from "../shortcut-profiles";
import type { CommitTransactionResult } from "../composables/useTimelineEditor";
import TimecodeField from "./TimecodeField.vue";
import AnalysisJobActions from "./AnalysisJobActions.vue";
import AnalysisJobProgress from "./AnalysisJobProgress.vue";
import PrecisionHover from "./PrecisionHover.vue";
import PrecisionTranscript from "./PrecisionTranscript.vue";
import SilenceReviewPanel from "./SilenceReviewPanel.vue";

const props = defineProps<{
  projectId: string;
  compositionId: string;
  revision: string;
  settings: ProjectSettings;
  commit: (
    command: TimelineCommand,
    signal?: AbortSignal,
  ) => Promise<CommitTransactionResult>;
  asset?: MediaAsset;
  clip?: Clip;
  active: boolean;
  busy: boolean;
  sourceEditsLocked?: boolean;
  analysisRecovery?: Record<string, AnalysisJobRecoveryState>;
  recoveringAnalysisJobs?: Record<string, boolean>;
  unavailable?: boolean;
  sourceVersion?: number;
  height?: number;
  composition?: Composition;
  assets?: readonly MediaAsset[];
  // The tabbed editor can mount before its native clip picker is needed.
  clips?: { id: string; label: string }[];
  submit: (command: TimelineCommand) => boolean;
}>();
// A selection changes the native value. Render option nodes only when the
// choices themselves change, including labels from a refreshed snapshot.
const ClipChoices = ({ clips }: Pick<typeof props, "clips">) =>
  clips?.map(({ id, label }) => h("option", { key: id, value: id }, label));
const emit = defineEmits<{
  select: [clipId: string];
  applied: [];
  auditionStart: [];
  activity: [];
  recoverAnalysis: [job: Job, input: AnalysisRecoveryInput];
}>();
const { t, te } = useI18n();
const player = ref<HTMLMediaElement | null>(null);
const surface = ref<HTMLElement | null>(null);
const data = shallowRef<IntelligenceState | null>(null);
const providers = shallowRef<IntelligenceProviders | null>(null);
const jobs = ref<Job[]>([]);
const projectActiveJobs = ref<Job[]>([]);
const error = shallowRef<unknown>(null);
const playbackError = ref(false);
const loading = ref(false);
const sourceVerified = ref(false);
const sourceCheckFailed = ref(false);
const discoveringJobs = ref(false);
const pending = ref(false);
// Source changes reset the visible generation, but an outstanding mutation
// must still prevent navigation until its request has actually settled.
const pendingMutations = ref(0);
const hasPending = computed(() => pendingMutations.value > 0);
async function flush() {
  return !hasPending.value;
}
const playing = ref(false);
const playhead = ref(0);
const cursor = ref<{ time: number | undefined }>({ time: undefined });
const hoverPreview = ref(false);
const follow = ref(true);
const snapEnabled = ref(true);
const snapResult = ref<{ time: number; type: string }>();
const zoom = ref(1);
const viewStart = ref(0);
const projectTimebase = computed(() => resolveProjectTimebase(props.settings));
const sourceRateReliable = computed(
  () =>
    Number.isFinite(props.asset?.frameRate) &&
    (props.asset?.frameRate ?? 0) > 0,
);
const sourceTimebase = computed(() =>
  sourceRateReliable.value
    ? resolveProjectTimebase({
        ...props.settings,
        frameRate: props.asset!.frameRate!,
        timebase: undefined,
      })
    : projectTimebase.value,
);
const markOwner = computed<SourceMarkOwner>(() => ({
  projectId: props.projectId,
  compositionId: props.compositionId,
  revision: props.revision,
  clipId: props.clip?.id ?? "",
  assetId: props.asset?.id ?? "",
  timebaseKey: `${timebaseKey(projectTimebase.value)}:${timebaseKey(sourceTimebase.value)}`,
}));
const marks = shallowRef(
  reset(markOwner.value, props.clip?.sourceIn ?? 0, props.clip?.sourceOut ?? 0),
);
const trimIn = computed({
  get: () => marks.value.sourceIn,
  set: (value: number) => {
    marks.value = stageSourceIn(marks.value, Number(value));
  },
});
const trimOut = computed({
  get: () => marks.value.sourceOut,
  set: (value: number) => {
    marks.value = stageSourceOut(marks.value, Number(value));
  },
});
const marksStale = computed(
  () =>
    marks.value.stale ||
    (marks.value.staged && marks.value.owner.revision !== props.revision),
);
const shuttleTier = ref(0);
let reverseTimer: ReturnType<typeof setInterval> | undefined;
let transportGeneration = 0;
const pendingPlayback = new Set<{
  media: HTMLMediaElement;
  generation: number;
}>();
let editController = new AbortController();
const language = ref("auto");
const languageChoices = [
  { value: "auto", label: "precision.languageAuto" },
  { value: "zh", label: "precision.languageZh" },
  { value: "en", label: "precision.languageEn" },
  { value: "ja", label: "precision.languageJa" },
];
const languageOptions = computed(() => {
  if (!providers.value) return [];
  const advertised = providers.value.transcription.capabilities?.languages;
  if (advertised !== undefined && !Array.isArray(advertised)) return [];
  return languageChoices.filter(
    (choice) => advertised === undefined || advertised.includes(choice.value),
  );
});
const transcriptionReady = computed(
  () =>
    !!providers.value?.transcription.available &&
    languageOptions.value.some((choice) => choice.value === language.value),
);
const execution = ref("auto");
const skipGlossaryOnce = ref(false);
const panel = ref<"transcript" | "analysis" | "markers" | "silence">(
  "transcript",
);
const pageOffset = ref(0);
const pageSize = 100;
const markerPage = ref(0);
const markerPageSize = 100;
let generation = 0;
let analysisRead = 0;
let jobRead = 0;
let controller = new AbortController();
let polling: ReturnType<typeof setTimeout> | undefined;
let hoverFrame: number | undefined;
let lastHoverSeek: number | undefined;
let disposed = false;
let drag: {
  side: "in" | "out";
  snapshot: string;
  pointerId: number;
  startX: number;
  started: boolean;
  initialIn: number;
  initialOut: number;
} | null = null;
let dragFrame: number | undefined;
let pendingDragSeek: number | undefined;
const silenceWaveform = shallowRef<{
  assetId: string;
  candidates: (SilenceCutCandidate & { selected: boolean })[];
} | null>(null);
let pendingSilencePreview:
  { assetId: string; start: number; end: number } | undefined;
let silencePreviewEnd: number | undefined;

const supported = computed(
  () =>
    !!props.asset &&
    !!props.clip &&
    (props.asset.mediaType === "video" || props.asset.mediaType === "audio"),
);
const hasSourceDuration = computed(
  () =>
    typeof props.asset?.duration === "number" &&
    Number.isFinite(props.asset.duration) &&
    props.asset.duration > 0,
);
const sourceDuration = computed(() => {
  if (hasSourceDuration.value) return props.asset!.duration!;
  const fallback = props.clip?.sourceOut;
  return typeof fallback === "number" && Number.isFinite(fallback)
    ? Math.max(0, fallback)
    : 0;
});
const playable = computed(
  () => supported.value && !props.unavailable && sourceDuration.value > 0,
);
// Marks are transient review state; locks protect accepted commands, not staging.
const stageable = computed(
  () =>
    props.active &&
    playable.value &&
    hasSourceDuration.value &&
    sourceVerified.value &&
    !hasPending.value &&
    !props.busy,
);
const editable = computed(
  () => stageable.value && !props.clip?.locked && !props.sourceEditsLocked,
);
const canApply = computed(
  () =>
    editable.value &&
    marks.value.staged &&
    !marksStale.value &&
    sameSourceOwner(marks.value.owner, markOwner.value) &&
    validSourceRange(marks.value, sourceDuration.value),
);
const crossfadeBlocksSplit = computed(
  () =>
    !!props.clip?.transition &&
    (playhead.value - (props.clip.sourceIn ?? 0)) /
      (props.clip.transform?.speed ?? 1) <
      props.clip.transition.duration,
);
const canSplit = computed(
  () =>
    editable.value &&
    !marksStale.value &&
    sameSourceOwner(marks.value.owner, markOwner.value) &&
    !props.asset?.state.locked &&
    !crossfadeBlocksSplit.value &&
    playhead.value > trimIn.value &&
    playhead.value < trimOut.value,
);
const sourceKey = computed(
  () =>
    `${props.projectId}:${props.asset?.id}:${props.asset?.uri}:${props.asset?.contentHash}:${props.sourceVersion ?? 0}`,
);
const clipSnapshot = computed(() =>
  JSON.stringify([
    sourceKey.value,
    props.clip?.id,
    props.clip?.sourceIn,
    props.clip?.sourceOut,
    props.clip?.transform?.speed,
    props.clip?.locked,
    props.sourceEditsLocked,
  ]),
);
const frameStep = computed(() => sequenceTimeAt(1, sourceTimebase.value));
// Numeric trims can create valid sub-frame ranges. Keep each handle's bounds
// ordered even when that range is shorter than the usual 10ms separation.
const trimSeparation = computed(() =>
  Math.min(
    frameStep.value,
    0.01,
    Math.max(0, trimOut.value - trimIn.value) / 2,
  ),
);
const viewDuration = computed(() =>
  Math.min(
    sourceDuration.value,
    Math.max(frameStep.value * 4, sourceDuration.value / zoom.value),
  ),
);
const viewEnd = computed(() => viewStart.value + viewDuration.value);
const markers = computed(() => {
  const all = [
    ...(data.value?.markers ?? []),
    ...(data.value?.scenes?.markers ?? []),
  ];
  return [...new Map(all.map((marker) => [marker.id, marker])).values()].sort(
    (a, b) => a.time - b.time,
  );
});
const visibleMarkers = computed(() =>
  markers.value.filter(
    (marker) => marker.time >= viewStart.value && marker.time <= viewEnd.value,
  ),
);
const markerPages = computed(() =>
  Math.max(1, Math.ceil(visibleMarkers.value.length / markerPageSize)),
);
const pageMarkers = computed(() =>
  visibleMarkers.value.slice(
    markerPage.value * markerPageSize,
    (markerPage.value + 1) * markerPageSize,
  ),
);
const candidates = computed(() =>
  candidatesFromIntelligence(
    markers.value,
    data.value?.transcript
      ? {
          ...data.value.transcript,
          segments: data.value.transcript.segments.map((segment) =>
            segment.alignmentState === "text-edited"
              ? { ...segment, words: undefined }
              : segment,
          ),
        }
      : undefined,
    [props.clip?.sourceIn ?? 0, props.clip?.sourceOut ?? sourceDuration.value],
  ),
);
const analysisBusy = computed(
  () =>
    pending.value || discoveringJobs.value || !!projectActiveJobs.value.length,
);
const otherProjectJob = computed(() =>
  projectActiveJobs.value.some((job) => job.assetId !== props.asset?.id),
);
const transcript = computed(() => data.value?.transcript?.segments ?? []);
const clipTime = computed(() => {
  if (
    !props.clip ||
    playhead.value < (props.clip.sourceIn ?? 0) ||
    playhead.value > (props.clip.sourceOut ?? sourceDuration.value)
  )
    return undefined;
  return (
    (playhead.value - (props.clip.sourceIn ?? 0)) /
    (props.clip.transform?.speed ?? 1)
  );
});
const wavePath = computed(() =>
  waveformPath(data.value?.waveform, viewStart.value, viewDuration.value),
);
const visibleSilenceCandidates = computed(() => {
  const overlay = silenceWaveform.value;
  return overlay && overlay.assetId === props.asset?.id
    ? overlay.candidates.filter(
        (candidate) =>
          candidate.sourceInterval.end >= viewStart.value &&
          candidate.sourceInterval.start <= viewEnd.value,
      )
    : [];
});
const silent = computed(
  () =>
    !!data.value?.waveform &&
    data.value.waveform.peaks.every((peak) => peak === 0),
);
function time(value: number) {
  const safe = Math.max(0, Number.isFinite(value) ? value : 0);
  const milliseconds = Math.round(safe * 1000);
  return `${String(Math.floor(milliseconds / 60000)).padStart(2, "0")}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0")}.${String(milliseconds % 1000).padStart(3, "0")}`;
}
function clamp(value: number, minimum = 0, maximum = sourceDuration.value) {
  return Math.min(maximum, Math.max(minimum, value));
}
function x(value: number) {
  return clamp(
    ((value - viewStart.value) / Math.max(viewDuration.value, 0.001)) * 800,
    0,
    800,
  );
}
function percentage(value: number) {
  return `${x(value) / 8}%`;
}
function inView(value: number) {
  return value >= viewStart.value && value <= viewEnd.value;
}
function endpoint(path = "") {
  return `/assets/${encodeURIComponent(props.asset!.id)}${path}`;
}
function current(stamp: number) {
  return (
    !disposed &&
    props.active &&
    stamp === generation &&
    !controller.signal.aborted
  );
}
function haltPolling() {
  if (polling) clearTimeout(polling);
  polling = undefined;
}
function handleError(cause: unknown, readFailed = false) {
  error.value = cause;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? cause.code
      : undefined;
  if (
    code === "source.changed" ||
    code === "media.missing" ||
    (readFailed && !sourceVerified.value)
  ) {
    sourceCheckFailed.value = true;
    analysisRead++;
    loading.value = false;
    sourceVerified.value = false;
    data.value = null;
    pageOffset.value = 0;
    snapResult.value = undefined;
    cancelDrag();
  }
}
async function loadAnalysis(offset = pageOffset.value) {
  if (!props.active || !supported.value) return;
  const stamp = generation;
  const read = ++analysisRead;
  const assetId = props.asset!.id;
  sourceCheckFailed.value = false;
  loading.value = true;
  try {
    const result = await api.intelligence(
      assetId,
      offset,
      pageSize,
      controller.signal,
    );
    if (!current(stamp) || read !== analysisRead) return;
    data.value = result;
    sourceVerified.value = true;
    sourceCheckFailed.value = false;
    error.value = null;
    pageOffset.value = result.transcriptOffset;
  } catch (cause) {
    if (current(stamp) && read === analysisRead) handleError(cause, true);
  } finally {
    if (current(stamp) && read === analysisRead) loading.value = false;
  }
}
async function loadProviders() {
  const stamp = generation;
  try {
    const result = await api.intelligenceProviders(controller.signal);
    if (current(stamp)) providers.value = result;
  } catch (cause) {
    if (current(stamp)) error.value = cause;
  }
}
async function pollJobs(hydrate = false) {
  haltPolling();
  if (!props.active || (!hydrate && !projectActiveJobs.value.length)) return;
  const stamp = generation;
  const read = ++jobRead;
  if (hydrate) discoveringJobs.value = true;
  try {
    const response = await request<{ jobs: Job[] }>("/jobs", {
      signal: controller.signal,
    });
    if (!current(stamp) || read !== jobRead) return;
    projectActiveJobs.value = response.jobs.filter(
      (job) => job.status === "queued" || job.status === "running",
    );
    let finished = false;
    const scoped = response.jobs.filter(
      (job) =>
        job.assetId === props.asset?.id &&
        ["transcribe", "waveform", "scenes"].includes(job.type),
    );
    jobs.value = [
      ...new Map(
        [
          ...jobs.value,
          ...scoped.filter(
            (job) => !jobs.value.some((existing) => existing.id === job.id),
          ),
        ].map((job) => [job.id, job]),
      ).values(),
    ];
    jobs.value = jobs.value.map((previous) => {
      const next =
        response.jobs.find((job) => job.id === previous.id) ?? previous;
      if (previous.status !== next.status) {
        emit("activity");
        if (next.status === "completed") finished = true;
        if (next.status === "failed")
          handleError(next.errors?.[0] ?? { code: "operation.failed" });
      }
      return next;
    });
    // A job may have completed while this source was hidden or before hydration.
    if (
      finished ||
      (hydrate && scoped.some((job) => job.status === "completed"))
    )
      await loadAnalysis(finished ? 0 : pageOffset.value);
  } catch (cause) {
    if (current(stamp) && read === jobRead) handleError(cause);
  } finally {
    if (current(stamp) && read === jobRead) discoveringJobs.value = false;
  }
  if (current(stamp) && read === jobRead && projectActiveJobs.value.length)
    polling = setTimeout(() => void pollJobs(), 1000);
}
async function analyze(operation: "transcribe" | "waveform" | "scenes") {
  if (
    !playable.value ||
    !hasSourceDuration.value ||
    analysisBusy.value ||
    props.busy
  )
    return;
  if (operation === "transcribe" && !transcriptionReady.value) return;
  const stamp = generation;
  pending.value = true;
  pendingMutations.value++;
  error.value = null;
  try {
    const result = await request<{ job: Job }>(endpoint("/intelligence"), {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({
        operation,
        ...(operation === "transcribe"
          ? {
              language: language.value,
              execution: execution.value,
              ...(skipGlossaryOnce.value ? { useGlossary: false } : {}),
            }
          : {}),
      }),
    });
    if (!current(stamp)) return;
    if (operation === "transcribe") skipGlossaryOnce.value = false;
    jobs.value = [
      ...jobs.value.filter(
        (job) => job.status === "queued" || job.status === "running",
      ),
      result.job,
    ];
    if (result.job.status === "queued" || result.job.status === "running")
      projectActiveJobs.value = [...projectActiveJobs.value, result.job];
    emit("activity");
    if (result.job.status === "completed") await loadAnalysis(0);
    else if (result.job.status === "failed")
      handleError(result.job.errors?.[0] ?? { code: "operation.failed" });
    else void pollJobs();
  } catch (cause) {
    if (current(stamp)) handleError(cause);
  } finally {
    pendingMutations.value--;
    if (current(stamp)) pending.value = false;
  }
}
async function cancelJob(job: Job) {
  const stamp = generation;
  try {
    await request(`/jobs/${encodeURIComponent(job.id)}/cancel`, {
      method: "POST",
      signal: controller.signal,
      body: "{}",
    });
    if (current(stamp)) {
      emit("activity");
      void pollJobs();
    }
  } catch (cause) {
    if (current(stamp)) handleError(cause);
  }
}
async function addMarker(at = playhead.value) {
  if (
    !playable.value ||
    !hasSourceDuration.value ||
    !sourceVerified.value ||
    props.busy ||
    pending.value
  )
    return;
  const stamp = generation;
  pending.value = true;
  pendingMutations.value++;
  try {
    await request(endpoint("/markers"), {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({ time: clamp(at) }),
    });
    if (current(stamp)) {
      await loadAnalysis();
      emit("activity");
    }
  } catch (cause) {
    if (current(stamp)) handleError(cause);
  } finally {
    pendingMutations.value--;
    if (current(stamp)) pending.value = false;
  }
}
async function removeMarker(marker: TimelineMarker) {
  if (
    !sourceVerified.value ||
    marker.type !== "manual" ||
    props.busy ||
    pending.value
  )
    return;
  const stamp = generation;
  pending.value = true;
  pendingMutations.value++;
  try {
    await request(endpoint(`/markers/${encodeURIComponent(marker.id)}`), {
      method: "DELETE",
      signal: controller.signal,
    });
    if (current(stamp)) {
      await loadAnalysis();
      emit("activity");
    }
  } catch (cause) {
    if (current(stamp)) handleError(cause);
  } finally {
    pendingMutations.value--;
    if (current(stamp)) pending.value = false;
  }
}
function seek(value: number, pause = true) {
  if (!Number.isFinite(value) || !playable.value) return;
  if (pause) stop();
  const next = clamp(value);
  if (player.value) {
    try {
      player.value.currentTime = next;
    } catch {
      /* Metadata may still be loading. */
    }
  }
  playhead.value = next;
}
function configurePlayback() {
  if (!player.value) return;
  // Precision navigation is in original source time, regardless of timeline speed.
  player.value.playbackRate = shuttleTier.value > 0 ? shuttleTier.value : 1;
  player.value.volume = props.clip?.transform?.volume ?? 1;
}
function loaded() {
  configurePlayback();
  const preview = pendingSilencePreview;
  if (preview && preview.assetId === props.asset?.id) {
    pendingSilencePreview = undefined;
    previewSilenceRange(preview.start, preview.end);
  } else seek(playhead.value);
}
function updatedTime() {
  if (!player.value) return;
  playhead.value = player.value.currentTime;
  if (silencePreviewEnd !== undefined && playhead.value >= silencePreviewEnd) {
    const end = silencePreviewEnd;
    silencePreviewEnd = undefined;
    seek(end);
    return;
  }
  if (
    silencePreviewEnd === undefined &&
    shuttleTier.value > 0 &&
    playhead.value >= sourceRange.value[1]
  ) {
    seek(sourceRange.value[1]);
    return;
  }
  if (
    follow.value &&
    playing.value &&
    (playhead.value < viewStart.value || playhead.value > viewEnd.value)
  )
    viewStart.value = clamp(
      playhead.value - viewDuration.value * 0.5,
      0,
      Math.max(0, sourceDuration.value - viewDuration.value),
    );
}
const sourceRange = computed(() =>
  validSourceRange(marks.value, sourceDuration.value)
    ? ([trimIn.value, trimOut.value] as const)
    : ([
        props.clip?.sourceIn ?? 0,
        props.clip?.sourceOut ?? sourceDuration.value,
      ] as const),
);
function stop() {
  transportGeneration++;
  silencePreviewEnd = undefined;
  if (reverseTimer !== undefined) clearInterval(reverseTimer);
  reverseTimer = undefined;
  shuttleTier.value = 0;
  playing.value = false;
  player.value?.pause();
  if (player.value) player.value.playbackRate = 1;
}
function pause() {
  stop();
}
function startPlayback() {
  const media = player.value;
  if (!media) return;
  const stamp = transportGeneration;
  const request = { media, generation: stamp };
  pendingPlayback.add(request);
  void media
    .play()
    .then(
      () => {
        if (
          disposed ||
          media !== player.value ||
          document.hidden ||
          !props.active ||
          (stamp !== transportGeneration && shuttleTier.value <= 0)
        )
          media.pause();
      },
      (cause: unknown) => {
        if (
          disposed ||
          stamp !== transportGeneration ||
          media !== player.value ||
          (typeof cause === "object" &&
            cause !== null &&
            "name" in cause &&
            cause.name === "AbortError")
        )
          return;
        stop();
        playbackError.value = true;
      },
    )
    .finally(() => pendingPlayback.delete(request));
}
function play() {
  if (
    disposed ||
    !props.active ||
    document.hidden ||
    !player.value ||
    !playable.value
  )
    return;
  stop();
  const [minimum, maximum] = sourceRange.value;
  if (playhead.value < minimum || playhead.value >= maximum) seek(minimum);
  shuttleTier.value = 1;
  configurePlayback();
  startPlayback();
}
function shuttle(direction: -1 | 1) {
  if (disposed || !props.active || document.hidden || !playable.value) return;
  const tier = nextShuttleTier(shuttleTier.value, direction);
  stop();
  if (tier === 0) return;
  const [minimum, maximum] = sourceRange.value;
  seek(clamp(playhead.value, minimum, maximum));
  shuttleTier.value = tier;
  if (tier > 0) {
    if (playhead.value >= maximum) seek(minimum, false);
    configurePlayback();
    startPlayback();
  } else {
    playing.value = true;
    reverseTimer = setInterval(() => {
      const [minimum] = sourceRange.value;
      const first = sequenceFrameAt(Math.max(0, minimum), sourceTimebase.value);
      const frame = Math.max(
        first,
        sequenceFrameAt(playhead.value, sourceTimebase.value) + tier,
      );
      const next = Math.max(
        minimum,
        sequenceTimeAt(frame, sourceTimebase.value),
      );
      seek(next, false);
      if (next <= minimum || frame === first) {
        seek(minimum, false);
        stop();
      }
    }, frameStep.value * 1000);
  }
}
function step(direction: -1 | 1, seconds = false) {
  if (!playable.value) return;
  const [minimum, maximum] = sourceRange.value;
  seek(
    seconds
      ? clamp(playhead.value + direction, minimum, maximum)
      : clampFrameStep(
          playhead.value,
          direction,
          1 / frameStep.value,
          minimum,
          maximum,
        ),
  );
}
function togglePlayback() {
  if (playing.value || (player.value && !player.value.paused)) stop();
  else play();
}
function previewSilenceRange(start: number, end: number) {
  stop();
  seek(start, false);
  silencePreviewEnd = end;
  shuttleTier.value = 1;
  configurePlayback();
  startPlayback();
}
function selectSilenceSource(assetId: string, clipId: string) {
  if (assetId !== props.asset?.id) emit("select", clipId);
}
function previewSilence(assetId: string, start: number, end: number) {
  pendingSilencePreview = { assetId, start, end };
  silencePreviewEnd = undefined;
  if (assetId === props.asset?.id) {
    pendingSilencePreview = undefined;
    previewSilenceRange(start, end);
    return;
  }
  const clipId = props.composition?.tracks
    .filter((track) => track.timing !== "overlay")
    .flatMap((track) => track.clips)
    .find((clip) => clip.assetId === assetId)?.id;
  if (clipId) emit("select", clipId);
  else pendingSilencePreview = undefined;
}
function updateSilenceCandidates(
  assetId: string,
  candidates: (SilenceCutCandidate & { selected: boolean })[],
) {
  silenceWaveform.value = { assetId, candidates };
}
function mediaPlayed() {
  if (!player.value || player.value.paused) return;
  if (
    disposed ||
    !props.active ||
    document.hidden ||
    (pendingPlayback.size > 0 &&
      ![...pendingPlayback].some(
        (request) =>
          request.media === player.value &&
          request.generation === transportGeneration,
      ))
  ) {
    player.value.pause();
    return;
  }
  if (reverseTimer !== undefined) clearInterval(reverseTimer);
  reverseTimer = undefined;
  if (shuttleTier.value <= 0) shuttleTier.value = 1;
  playing.value = true;
  configurePlayback();
}
function mediaPaused() {
  // A queued pause from changing shuttle direction must not stop a new play.
  if (player.value?.paused && shuttleTier.value >= 0) stop();
}
function zoomBy(factor: number, centerTime?: number) {
  const center = centerTime ?? playhead.value;
  const oldZoom = zoom.value;
  const newZoom = clamp(oldZoom * factor, 1, 64);
  if (newZoom === oldZoom) return;
  const oldDuration = viewDuration.value;
  zoom.value = newZoom;
  const newDuration = Math.min(
    sourceDuration.value,
    Math.max(frameStep.value * 4, sourceDuration.value / newZoom),
  );
  if (centerTime !== undefined && oldDuration > 0) {
    const fraction = clamp((centerTime - viewStart.value) / oldDuration, 0, 1);
    viewStart.value = clamp(
      centerTime - fraction * newDuration,
      0,
      Math.max(0, sourceDuration.value - newDuration),
    );
  } else {
    viewStart.value = clamp(
      center - newDuration / 2,
      0,
      Math.max(0, sourceDuration.value - newDuration),
    );
  }
}
function onWheel(event: WheelEvent) {
  if (!surface.value || sourceDuration.value <= 0) return;
  const rect = surface.value.getBoundingClientRect();
  if (rect.width <= 0) return;

  // Horizontal pan: Shift + wheel, or trackpad horizontal deltaX
  if (
    event.shiftKey ||
    (Math.abs(event.deltaX) > Math.abs(event.deltaY) &&
      Math.abs(event.deltaX) > 0)
  ) {
    const delta = event.shiftKey ? event.deltaY : event.deltaX;
    const deltaSeconds = (delta / rect.width) * viewDuration.value;
    viewStart.value = clamp(
      viewStart.value + deltaSeconds,
      0,
      Math.max(0, sourceDuration.value - viewDuration.value),
    );
    return;
  }

  // Pointer-centred zoom
  const cursorFraction = clamp((event.clientX - rect.left) / rect.width, 0, 1);
  const cursorTime = viewStart.value + cursorFraction * viewDuration.value;
  const zoomFactor = event.deltaY < 0 ? 1.25 : 0.8;
  zoomBy(zoomFactor, cursorTime);
}
function pointerTime(event: PointerEvent | MouseEvent) {
  const rect = surface.value!.getBoundingClientRect();
  return clamp(
    viewStart.value +
      ((event.clientX - rect.left) / Math.max(1, rect.width)) *
        viewDuration.value,
  );
}
function snapped(
  value: number,
  minimum = 0,
  maximum = sourceDuration.value,
  bypass = false,
) {
  if (!sourceVerified.value || !snapEnabled.value || bypass) {
    snapResult.value = undefined;
    return clamp(value, minimum, maximum);
  }
  const threshold =
    (viewDuration.value / Math.max(1, surface.value?.clientWidth ?? 800)) * 8;
  const result = snapTime(value, candidates.value, {
    threshold,
    min: minimum,
    max: maximum,
  });
  snapResult.value =
    result.snapped && result.candidate
      ? { time: result.time, type: result.candidate.type }
      : undefined;
  return result.time;
}
function cancelHoverPreview() {
  if (hoverFrame !== undefined) cancelAnimationFrame(hoverFrame);
  hoverFrame = undefined;
  lastHoverSeek = undefined;
}
function takeDragPreview() {
  if (dragFrame !== undefined) cancelAnimationFrame(dragFrame);
  dragFrame = undefined;
  const time = pendingDragSeek;
  pendingDragSeek = undefined;
  return time;
}
function scheduleDragPreview(time: number) {
  pendingDragSeek = time;
  if (dragFrame === undefined) {
    dragFrame = requestAnimationFrame(() => {
      dragFrame = undefined;
      if (pendingDragSeek !== undefined) {
        seek(pendingDragSeek);
        pendingDragSeek = undefined;
      }
    });
  }
}
function startDrag(event: PointerEvent, side: "in" | "out") {
  if (drag || !stageable.value || !surface.value) return;
  cancelHoverPreview();
  event.preventDefault();
  event.stopPropagation();
  stop();
  drag = {
    side,
    snapshot: clipSnapshot.value,
    pointerId: event.pointerId,
    startX: event.clientX,
    started: false,
    initialIn: trimIn.value,
    initialOut: trimOut.value,
  };
  surface.value.setPointerCapture(event.pointerId);
}
function movePointer(event: PointerEvent) {
  if (drag && drag.pointerId !== event.pointerId) return;
  const at = pointerTime(event);
  cursor.value.time = at;
  if (drag) {
    if (!drag.started) {
      if (Math.abs(event.clientX - drag.startX) < 3) return;
      drag.started = true;
    }
    const bypass = event.altKey;
    let targetTime = at;
    if (event.shiftKey) {
      const frameNum = sequenceFrameAt(at, sourceTimebase.value, "nearest");
      targetTime = sequenceTimeAt(frameNum, sourceTimebase.value);
    }
    const epsilon = trimSeparation.value;
    if (drag.side === "in")
      trimIn.value = snapped(targetTime, 0, trimOut.value - epsilon, bypass);
    else
      trimOut.value = snapped(
        targetTime,
        trimIn.value + epsilon,
        sourceDuration.value,
        bypass,
      );
    scheduleDragPreview(drag.side === "in" ? trimIn.value : trimOut.value);
  } else if (hoverPreview.value && !playing.value) {
    if (!shouldSeekHover(lastHoverSeek, at, props.asset?.frameRate ?? 30))
      return;
    cancelHoverPreview();
    lastHoverSeek = at;
    const stamp = generation;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = undefined;
      if (current(stamp) && hoverPreview.value && !playing.value && !drag)
        seek(at);
    });
  }
}
function finishDrag(event: PointerEvent) {
  const captured = drag;
  if (!captured || captured.pointerId !== event.pointerId) return;
  const time = takeDragPreview();
  drag = null;
  if (surface.value?.hasPointerCapture(event.pointerId))
    surface.value.releasePointerCapture(event.pointerId);
  if (captured.snapshot !== clipSnapshot.value)
    marks.value = markStale(marks.value);
  // Pointer-up can precede the queued repaint. Show the final staged mark
  // without submitting the trim or replaying a seek that already ran.
  else if (time !== undefined && props.active && sourceVerified.value)
    seek(time);
}
function clearHover() {
  cursor.value.time = undefined;
  cancelHoverPreview();
}
function cancelDrag() {
  clearHover();
  takeDragPreview();
  if (drag) {
    trimIn.value = drag.initialIn;
    trimOut.value = drag.initialOut;
    seek(drag.side === "in" ? drag.initialIn : drag.initialOut);
    if (surface.value?.hasPointerCapture(drag.pointerId)) {
      try {
        surface.value.releasePointerCapture(drag.pointerId);
      } catch {
        // pointer not captured
      }
    }
    drag = null;
  }
}
function resetRange() {
  cancelDrag();
  marks.value = reset(
    markOwner.value,
    props.clip?.sourceIn ?? 0,
    props.clip?.sourceOut ?? sourceDuration.value,
  );
}
function stageIn() {
  if (stageable.value) trimIn.value = playhead.value;
}
function stageOut() {
  if (stageable.value) trimOut.value = playhead.value;
}
async function applyRange() {
  marks.value = reconcileSourceMarks(
    marks.value,
    markOwner.value,
    props.clip?.sourceIn ?? 0,
    props.clip?.sourceOut ?? sourceDuration.value,
  );
  if (!canApply.value || !props.clip) return;
  const staged = marks.value;
  const stamp = generation;
  pendingMutations.value++;
  stop();
  try {
    const result = await props.commit(
      {
        type: "trim",
        clipId: props.clip.id,
        sourceIn: staged.sourceIn,
        sourceOut: staged.sourceOut,
      },
      editController.signal,
    );
    if (!current(stamp) || !sameSourceOwner(staged.owner, markOwner.value))
      return;
    if (result.status === "accepted")
      marks.value = reset(
        { ...markOwner.value, revision: result.revision },
        staged.sourceIn,
        staged.sourceOut,
      );
    else marks.value = markStale(staged);
  } catch (cause) {
    if (current(stamp)) {
      marks.value = markStale(staged);
      handleError(cause);
    }
  } finally {
    pendingMutations.value--;
  }
}
function moveTrim(event: KeyboardEvent, side: "in" | "out") {
  if (
    !ownsSourceShortcut(event) ||
    !stageable.value ||
    !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
  )
    return;
  event.preventDefault();
  event.stopPropagation();
  const minimum = side === "in" ? 0 : trimIn.value + trimSeparation.value;
  const maximum =
    side === "in" ? trimOut.value - trimSeparation.value : sourceDuration.value;
  const previous = side === "in" ? trimIn.value : trimOut.value;
  // A deliberate one-frame key step must not snap back onto its own edge.
  snapResult.value = undefined;
  const next =
    event.key === "Home"
      ? minimum
      : event.key === "End"
        ? maximum
        : clamp(
            previous +
              (event.key === "ArrowRight" ? 1 : -1) *
                frameStep.value *
                (event.shiftKey ? 10 : 1),
            minimum,
            maximum,
          );
  if (side === "in") trimIn.value = next;
  else trimOut.value = next;
}
async function split() {
  if (!canSplit.value || !props.clip) return;
  pendingMutations.value++;
  stop();
  try {
    await props.commit(
      { type: "clip.split", clipId: props.clip.id, sourceTime: playhead.value },
      editController.signal,
    );
  } finally {
    pendingMutations.value--;
  }
}
const addSourceMarker = addMarker;
function keyboard(event: KeyboardEvent) {
  if (event.key === "Escape" && drag) {
    event.preventDefault();
    cancelDrag();
    return;
  }
  const action = resolveShortcutAction(
    activeShortcutProfile.value,
    "source",
    event,
  );
  const guarded =
    event.altKey && action
      ? ({
          target: event.target,
          isComposing: event.isComposing,
          defaultPrevented: event.defaultPrevented,
          altKey: false,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
        } as KeyboardEvent)
      : event;
  if (
    !props.active ||
    !playable.value ||
    !ownsSourceShortcut(guarded) ||
    props.busy
  )
    return;
  const element = event.target as HTMLElement | null;
  if (action === "source.playPause" && !element?.closest("button")) {
    event.preventDefault();
    togglePlayback();
  }
  if (action === "source.stepBackward" || action === "source.stepForward") {
    event.preventDefault();
    step(action === "source.stepForward" ? 1 : -1, event.shiftKey);
  }
  if (
    action === "source.shuttleReverse" ||
    action === "source.shuttleForward"
  ) {
    event.preventDefault();
    if (!event.repeat) shuttle(action === "source.shuttleReverse" ? -1 : 1);
  }
  if (action === "source.stop") {
    event.preventDefault();
    stop();
  }
  if (action === "source.markIn" || action === "source.markOut") {
    event.preventDefault();
    if (action === "source.markIn") stageIn();
    else stageOut();
  }
  if (action === "source.seekIn" || action === "source.seekOut") {
    event.preventDefault();
    seek(action === "source.seekIn" ? trimIn.value : trimOut.value);
  }
  if (action === "source.split") {
    event.preventDefault();
    split();
  }
  if (action === "source.addMarker") {
    event.preventDefault();
    void addSourceMarker();
  }
}
// Both editors stay mounted, so Story volume changes must update this player
// even when no source range or lock changed and no loadedmetadata event fires.
watch([player, () => props.clip?.transform?.volume], configurePlayback);
watch(
  [() => props.projectId, () => props.compositionId],
  () => {
    pendingSilencePreview = undefined;
    stop();
  },
  { flush: "sync" },
);
watch(languageOptions, (options) => {
  if (
    providers.value &&
    !options.some((choice) => choice.value === language.value)
  )
    language.value = options[0]?.value ?? "";
});
watch([sourceKey, viewStart, viewEnd], () => {
  markerPage.value = 0;
});
watch(markerPages, (pages) => {
  markerPage.value = Math.min(markerPage.value, pages - 1);
});
watch(
  clipSnapshot,
  () => {
    cancelDrag();
    marks.value = reconcileSourceMarks(
      marks.value,
      markOwner.value,
      props.clip?.sourceIn ?? 0,
      props.clip?.sourceOut ?? sourceDuration.value,
    );
    snapResult.value = undefined;
  },
  { immediate: true },
);
watch(
  markOwner,
  (owner, previous) => {
    if (
      !sameSourceOwner(owner, previous) ||
      owner.revision !== previous.revision
    )
      transportGeneration++;
    marks.value = reconcileSourceMarks(
      marks.value,
      owner,
      props.clip?.sourceIn ?? 0,
      props.clip?.sourceOut ?? sourceDuration.value,
    );
    if (!sameSourceOwner(owner, previous)) {
      editController.abort();
      editController = new AbortController();
      stop();
      cancelDrag();
    }
  },
  { flush: "sync" },
);
watch(
  () => props.clip?.id,
  () => {
    playhead.value = props.clip?.sourceIn ?? 0;
    viewStart.value = clamp(
      playhead.value - viewDuration.value / 4,
      0,
      Math.max(0, sourceDuration.value - viewDuration.value),
    );
    void nextTick(loaded);
  },
);
watch(
  [sourceKey, () => props.active],
  ([key, active], previous) => {
    generation++;
    controller.abort();
    controller = new AbortController();
    haltPolling();
    pending.value = false;
    projectActiveJobs.value = [];
    loading.value = false;
    sourceVerified.value = false;
    sourceCheckFailed.value = false;
    data.value = null;
    snapResult.value = undefined;
    cancelDrag();
    discoveringJobs.value = false;
    stop();
    if (!previous || key !== previous[0]) {
      resetRange();
      jobs.value = [];
      providers.value = null;
      skipGlossaryOnce.value = false;
      error.value = null;
      playbackError.value = false;
      pageOffset.value = 0;
      zoom.value = 1;
      viewStart.value = 0;
      playhead.value = props.clip?.sourceIn ?? 0;
    }
    if (active && supported.value) {
      void nextTick(loaded);
      void loadAnalysis();
      void loadProviders();
      void pollJobs(true);
    }
  },
  { immediate: true },
);
function visibilityChanged() {
  if (document.hidden) stop();
}
onMounted(() => {
  window.addEventListener("keydown", keyboard);
  document.addEventListener("visibilitychange", visibilityChanged);
});
onBeforeUnmount(() => {
  disposed = true;
  generation++;
  controller.abort();
  editController.abort();
  haltPolling();
  cancelHoverPreview();
  takeDragPreview();
  window.removeEventListener("keydown", keyboard);
  document.removeEventListener("visibilitychange", visibilityChanged);
  stop();
});
defineExpose({
  flush,
  hasPending,
  play,
  pause,
  stop,
  shuttle,
  step,
  stageIn,
  stageOut,
  applyRange,
  addSourceMarker,
  playhead,
  marksStale,
  snapEnabled,
});
</script>

<template>
  <section
    class="precision-editor"
    :style="{ '--precision-height': `${Math.max(416, height ?? 480)}px` }"
    :aria-label="t('precision.title')"
  >
    <div class="precision-source-picker">
      <label v-if="clips" class="editor-field">
        {{ t("precision.selectedClip") }}
        <select
          :value="clip?.id ?? ''"
          @change="emit('select', ($event.target as HTMLSelectElement).value)"
        >
          <ClipChoices :clips="clips" />
        </select>
      </label>
      <TimecodeField
        v-if="playable"
        :frame="sequenceFrameAt(playhead, sourceTimebase)"
        :timebase="sourceTimebase"
        :label="
          t(
            sourceRateReliable
              ? 'precision.sourceElapsed'
              : 'precision.projectRateElapsed',
          )
        "
        :min-frame="0"
        :max-frame="sequenceFrameAt(sourceDuration, sourceTimebase)"
        @seek="seek(sequenceTimeAt($event, sourceTimebase))"
      />
    </div>
    <div v-if="!supported || !playable" class="editor-empty">
      <h3>{{ t("precision.emptyTitle") }}</h3>
      <p>
        {{
          t(
            unavailable
              ? "precision.sourceUnavailable"
              : "precision.emptyDescription",
          )
        }}
      </p>
    </div>
    <template v-else>
      <div
        v-if="error || playbackError"
        class="editor-message error"
        role="alert"
      >
        <span>{{
          error ? localizeError(error) : t("precision.playbackError")
        }}</span>
        <details v-if="error">
          <summary>{{ t("precision.details") }}</summary>
          <pre>{{ errorDetail(error) }}</pre>
        </details>
      </div>
      <div class="precision-grid">
        <div class="precision-player-region">
          <video
            v-if="active && asset!.mediaType === 'video'"
            ref="player"
            :key="sourceKey"
            crossorigin="anonymous"
            :src="sourceUrl(asset!.id, sourceKey)"
            controls
            preload="metadata"
            :aria-label="t('precision.sourcePreview')"
            @loadedmetadata="loaded"
            @timeupdate="updatedTime"
            @play="mediaPlayed"
            @pause="mediaPaused"
            @ended="stop"
            @error="playbackError = true"
          />
          <audio
            v-else-if="active && asset!.mediaType === 'audio'"
            ref="player"
            :key="sourceKey"
            crossorigin="anonymous"
            :src="sourceUrl(asset!.id, sourceKey)"
            controls
            preload="metadata"
            :aria-label="t('precision.sourcePreview')"
            @loadedmetadata="loaded"
            @timeupdate="updatedTime"
            @play="mediaPlayed"
            @pause="mediaPaused"
            @ended="stop"
            @error="playbackError = true"
          />
          <div class="precision-transport">
            <button
              class="editor-button"
              :aria-label="t('precision.frameBack')"
              @click="step(-1)"
            >
              −1</button
            ><button class="editor-button" @click="togglePlayback">
              {{ t(playing ? "precision.pause" : "precision.play") }}</button
            ><button
              class="editor-button"
              :aria-label="t('precision.frameForward')"
              @click="step(1)"
            >
              +1</button
            ><button
              class="editor-button"
              :aria-label="t('precision.shuttleBack')"
              @click="shuttle(-1)"
            >
              J
            </button>
            <button
              class="editor-button"
              :aria-label="t('precision.stop')"
              @click="stop"
            >
              K
            </button>
            <button
              class="editor-button"
              :aria-label="t('precision.shuttleForward')"
              @click="shuttle(1)"
            >
              L
            </button>
            <span role="status">{{
              t("precision.shuttleSpeed", { speed: shuttleTier })
            }}</span>
            <span class="precision-time"
              >{{ t("precision.sourceTime", { time: time(playhead) })
              }}<small>{{
                clipTime === undefined
                  ? t("precision.outsideClip")
                  : t("precision.clipTime", { time: time(clipTime) })
              }}</small></span
            >
          </div>
        </div>
        <aside class="precision-panel">
          <div class="precision-panel-tabs">
            <button
              v-for="tab in [
                'transcript',
                'analysis',
                'markers',
                'silence',
              ] as const"
              :key="tab"
              :aria-pressed="panel === tab"
              :class="{ selected: panel === tab }"
              @click="panel = tab"
            >
              {{
                t(
                  tab === "silence"
                    ? "precision.silence.title"
                    : `precision.${tab}`,
                )
              }}
            </button>
          </div>
          <section
            v-if="panel === 'transcript'"
            class="precision-transcript"
            :aria-label="t('precision.transcript')"
          >
            <p class="editor-note">{{ t("precision.transcriptHint") }}</p>
            <p v-if="loading" role="status">{{ t("precision.loading") }}</p>
            <template v-if="data?.transcript"
              ><p class="editor-note">
                {{
                  t(
                    "precision.transcriptCount",
                    { count: formatNumber(data.transcriptTotal) },
                    data.transcriptTotal,
                  )
                }}
              </p>
              <PrecisionTranscript
                :segments="transcript"
                :playhead="playhead"
                :format-time="time"
                @seek="seek"
              />
              <p v-if="!transcript.length" class="editor-note">
                {{ t("precision.transcriptEmpty") }}
              </p>
              <div class="editor-actions">
                <button
                  class="editor-button"
                  :disabled="loading || pageOffset === 0"
                  @click="loadAnalysis(Math.max(0, pageOffset - pageSize))"
                >
                  {{ t("precision.previousPage") }}</button><button
                  class="editor-button"
                  :disabled="
                    loading || pageOffset + pageSize >= data.transcriptTotal
                  "
                  @click="loadAnalysis(pageOffset + pageSize)"
                >
                  {{ t("precision.nextPage") }}
                </button>
              </div></template
            ><template v-else
              ><p class="editor-note">{{ t("precision.transcriptMissing") }}</p>
              <button class="editor-button" @click="panel = 'analysis'">
                {{ t("precision.analysis") }}
              </button></template
            >
          </section>
          <section
            v-else-if="panel === 'analysis'"
            class="precision-analysis"
            :aria-label="t('precision.analysis')"
          >
            <p role="status">
              {{
                t(
                  providers === null
                    ? "precision.loading"
                    : providers.transcription.available
                      ? "precision.modelReady"
                      : providers.transcription.execution === "remote"
                        ? "precision.remoteUnavailable"
                        : "precision.modelMissing",
                )
              }}
            </p>
            <p
              v-if="
                providers &&
                !providers.transcription.available &&
                providers.transcription.execution !== 'remote'
              "
              class="editor-note"
            >
              {{ t("precision.modelSetup") }}
            </p>
            <p
              v-if="providers && !languageOptions.length"
              class="editor-note"
              role="status"
            >
              {{ t("precision.languagesUnavailable") }}
            </p>
            <p v-if="otherProjectJob" class="editor-note" role="status">
              {{ t("precision.projectJobBusy") }}
            </p>
            <label class="editor-field"
              >{{ t("precision.language")
              }}<select
                v-model="language"
                :aria-label="t('precision.language')"
                :disabled="!languageOptions.length"
              >
                <option
                  v-for="choice in languageOptions"
                  :key="choice.value"
                  :value="choice.value"
                >
                  {{ t(choice.label) }}
                </option>
              </select></label
            ><label class="editor-field"
              >{{ t("precision.execution")
              }}<select v-model="execution">
                <option value="auto">{{ t("precision.executionAuto") }}</option>
                <option value="cpu">{{ t("precision.executionCpu") }}</option>
                <option value="gpu">{{ t("precision.executionGpu") }}</option>
              </select></label
            ><label
              v-if="providers?.transcription.capabilities?.supportsPromptHints"
              class="editor-presentation-check"
              :title="t('precision.skipGlossaryHelp')"
              ><input
                v-model="skipGlossaryOnce"
                type="checkbox"
                :disabled="analysisBusy || busy"
              />
              <span>{{ t("precision.skipGlossaryOnce") }}</span></label
            ><button
              class="editor-button primary"
              :disabled="
                !transcriptionReady ||
                !hasSourceDuration ||
                analysisBusy ||
                busy
              "
              @click="analyze('transcribe')"
            >
              {{ t("precision.transcribe") }}
            </button>
            <div class="editor-actions">
              <button
                class="editor-button"
                :disabled="!hasSourceDuration || analysisBusy || busy"
                @click="analyze('waveform')"
              >
                {{ t("precision.analyzeWaveform") }}</button><button
                v-if="asset!.mediaType === 'video'"
                class="editor-button"
                :disabled="!hasSourceDuration || analysisBusy || busy"
                @click="analyze('scenes')"
              >
                {{ t("precision.detectScenes") }}
              </button>
            </div>
            <button
              class="editor-button"
              :disabled="loading"
              @click="loadAnalysis()"
            >
              {{ t("precision.refresh") }}
            </button>
            <details class="editor-technical-details">
              <summary>{{ t("precision.details") }}</summary>
              <dl>
                <dt>{{ t("precision.provider") }}</dt>
                <dd>{{ providers?.transcription.providerId }}</dd>
                <dt>{{ t("precision.model") }}</dt>
                <dd>{{ providers?.transcription.model ?? "—" }}</dd>
              </dl>
              <p>{{ providers?.transcription.detail }}</p>
              <button class="editor-button" @click="loadProviders">
                {{ t("precision.refreshProvider") }}
              </button>
            </details>
          </section>
          <section v-else-if="panel === 'silence'" class="precision-silence">
            <SilenceReviewPanel
              v-if="composition && assets"
              :project-id="projectId"
              :composition-id="compositionId"
              :revision="revision"
              :composition="composition"
              :assets="assets"
              :source-asset-id="asset?.id"
              :source-playing="playing"
              :active="active"
              :busy="analysisBusy || busy"
              :waveform-ready="!!data?.waveform"
              @select-source="selectSilenceSource"
              @preview="previewSilence"
              @audition-start="
                stop();
                emit('auditionStart');
              "
              @waveform-candidates="updateSilenceCandidates"
              @applied="emit('applied')"
              @activity="emit('activity')"
            />
            <p v-else class="editor-note" role="status">
              {{ t("precision.silence.compositionUnavailable") }}
            </p>
          </section>
          <section
            v-else
            class="precision-markers"
            :aria-label="t('precision.markers')"
          >
            <p class="editor-note">
              {{
                t(
                  "precision.markersInView",
                  { count: formatNumber(visibleMarkers.length) },
                  visibleMarkers.length,
                )
              }}
            </p>
            <p v-if="!markers.length" class="editor-note">
              {{ t("precision.noMarkers") }}
            </p>
            <div
              v-for="marker in pageMarkers"
              :key="marker.id"
              class="precision-marker"
            >
              <button class="editor-button" @click="seek(marker.time)">
                {{
                  marker.label ||
                  t("precision.markerAt", { time: time(marker.time) })
                }}</button><button
                v-if="marker.type === 'manual'"
                class="editor-button danger"
                :aria-label="
                  t('precision.removeMarker', { time: time(marker.time) })
                "
                :disabled="!sourceVerified || pending || busy"
                @click="removeMarker(marker)"
              >
                ×
              </button>
            </div>
            <div
              v-if="visibleMarkers.length > markerPageSize"
              class="editor-actions"
            >
              <button
                class="editor-button"
                :disabled="markerPage === 0"
                @click="markerPage = 0"
              >
                {{ t("precision.firstMarkersPage") }}
              </button>
              <button
                class="editor-button"
                :disabled="markerPage === 0"
                @click="markerPage--"
              >
                {{ t("precision.previousMarkersPage") }}
              </button>
              <span role="status">{{
                t("precision.markersPage", {
                  page: formatNumber(markerPage + 1),
                  pages: formatNumber(markerPages),
                })
              }}</span>
              <button
                class="editor-button"
                :disabled="markerPage + 1 >= markerPages"
                @click="markerPage++"
              >
                {{ t("precision.nextMarkersPage") }}
              </button>
              <button
                class="editor-button"
                :disabled="markerPage + 1 >= markerPages"
                @click="markerPage = markerPages - 1"
              >
                {{ t("precision.lastMarkersPage") }}
              </button>
            </div>
          </section>
          <div
            v-for="job in jobs"
            :key="job.id"
            class="precision-job"
            :data-job-id="job.id"
          >
            <AnalysisJobProgress :job="job" />
            <AnalysisJobActions
              :project-id="projectId"
              :job="job"
              :recovery="analysisRecovery?.[job.id]"
              :pending="recoveringAnalysisJobs?.[job.id]"
              @cancel="cancelJob(job)"
              @recover="emit('recoverAnalysis', job, $event)"
            />
            <details
              v-if="job.execution || job.model || job.fallbackReason"
              class="editor-technical-details"
            >
              <summary>{{ t("precision.details") }}</summary>
              <dl>
                <template v-if="job.execution">
                  <dt>{{ t("precision.execution") }}</dt>
                  <dd>
                    {{
                      t(
                        job.execution === "gpu"
                          ? "precision.executionGpu"
                          : "precision.executionCpu",
                      )
                    }}
                  </dd>
                </template>
                <template v-if="job.model">
                  <dt>{{ t("precision.model") }}</dt>
                  <dd>{{ job.model }}</dd>
                </template>
              </dl>
              <p v-if="job.fallbackReason">{{ job.fallbackReason }}</p>
            </details>
          </div>
        </aside>
        <div class="precision-source-timeline">
          <div class="precision-wave-toolbar">
            <div class="editor-actions">
              <button
                class="editor-button"
                :disabled="zoom <= 1"
                @click="zoomBy(0.5)"
              >
                {{ t("precision.zoomOut") }}</button><button
                class="editor-button"
                :disabled="zoom >= 64"
                @click="zoomBy(2)"
              >
                {{ t("precision.zoomIn") }}</button
              ><button
                class="editor-button"
                @click="
                  zoom = 1;
                  viewStart = 0;
                "
              >
                {{ t("precision.wholeSource") }}
              </button>
            </div>
            <label
              ><input
                v-model="snapEnabled"
                type="checkbox"
                :disabled="!sourceVerified"
                :aria-describedby="
                  !sourceVerified ? 'precision-snap-guidance' : undefined
                "
              />{{ t("precision.snap") }}</label
            ><label
              ><input v-model="follow" type="checkbox" />{{
                t("precision.follow")
              }}</label
            ><label
              ><input v-model="hoverPreview" type="checkbox" />{{
                t("precision.hoverPreview")
              }}</label
            >
          </div>
          <p
            v-if="!sourceVerified"
            id="precision-snap-guidance"
            class="precision-snap-guidance"
            role="status"
          >
            {{
              t(
                loading
                  ? "precision.snapChecking"
                  : sourceCheckFailed
                    ? "precision.snapCheckFailed"
                    : "precision.snapUnavailable",
              )
            }}
          </p>
          <div
            ref="surface"
            class="precision-waveform"
            role="group"
            tabindex="0"
            :aria-label="t('precision.waveform')"
            @pointerdown="
              seek(
                snapped(pointerTime($event), 0, sourceDuration, $event.altKey),
              )
            "
            @pointermove="movePointer"
            @pointerleave="clearHover"
            @pointerup="finishDrag"
            @pointercancel="cancelDrag"
            @wheel.prevent="onWheel"
            @dblclick="addMarker(pointerTime($event))"
          >
            <svg
              viewBox="0 0 800 100"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <rect
                :x="x(trimIn)"
                y="0"
                :width="Math.max(0, x(trimOut) - x(trimIn))"
                height="100"
                class="precision-selected-range"
              />
              <g v-memo="[visibleSilenceCandidates, viewStart, viewDuration]">
                <rect
                  v-for="candidate in visibleSilenceCandidates"
                  :key="candidate.id"
                  :x="x(candidate.sourceInterval.start)"
                  y="7"
                  :width="
                    Math.max(
                      2,
                      x(candidate.sourceInterval.end) -
                        x(candidate.sourceInterval.start),
                    )
                  "
                  height="86"
                  :class="
                    candidate.selected
                      ? 'precision-silence-candidate selected'
                      : 'precision-silence-candidate excluded'
                  "
                />
              </g>
              <path :d="wavePath" class="precision-wave-path" />
              <line
                v-for="marker in visibleMarkers.slice(0, 200)"
                :key="marker.id"
                :x1="x(marker.time)"
                :x2="x(marker.time)"
                y1="4"
                y2="96"
                class="precision-marker-line"
              />
              <line
                v-if="inView(playhead)"
                :x1="x(playhead)"
                :x2="x(playhead)"
                y1="0"
                y2="100"
                class="precision-playhead"
              />
              <PrecisionHover v-slot="{ at }" :cursor="cursor">
                <line
                  :x1="x(at)"
                  :x2="x(at)"
                  y1="0"
                  y2="100"
                  class="precision-hover"
                />
              </PrecisionHover>
              <g
                v-if="snapResult && inView(snapResult.time)"
                class="precision-snap-indicator"
              >
                <line
                  :x1="x(snapResult.time)"
                  :x2="x(snapResult.time)"
                  y1="0"
                  y2="100"
                  class="precision-snap-line"
                />
                <polygon
                  :points="`${x(snapResult.time)},4 ${x(snapResult.time) - 4},12 ${x(snapResult.time) + 4},12`"
                  class="precision-snap-marker top"
                />
                <polygon
                  :points="`${x(snapResult.time)},96 ${x(snapResult.time) - 4},88 ${x(snapResult.time) + 4},88`"
                  class="precision-snap-marker bottom"
                />
              </g>
            </svg>
            <p v-if="!data?.waveform" class="precision-wave-empty">
              {{ t("precision.waveformMissing") }}
            </p>
            <p v-else-if="silent" class="precision-wave-empty">
              {{ t("precision.audioSilent") }}
            </p>
            <button
              v-if="inView(trimIn)"
              class="precision-trim-handle in"
              role="slider"
              :style="{ left: percentage(trimIn) }"
              :aria-label="t('precision.trimIn')"
              :aria-valuenow="trimIn"
              :aria-valuemin="0"
              :aria-valuemax="trimOut"
              :aria-valuetext="time(trimIn)"
              :disabled="!stageable"
              @pointerdown="startDrag($event, 'in')"
              @keydown="moveTrim($event, 'in')"
            />
            <button
              v-if="inView(trimOut)"
              class="precision-trim-handle out"
              role="slider"
              :style="{ left: percentage(trimOut) }"
              :aria-label="t('precision.trimOut')"
              :aria-valuenow="trimOut"
              :aria-valuemin="trimIn"
              :aria-valuemax="sourceDuration"
              :aria-valuetext="time(trimOut)"
              :disabled="!stageable"
              @pointerdown="startDrag($event, 'out')"
              @keydown="moveTrim($event, 'out')"
            />
            <PrecisionHover v-slot="{ at }" :cursor="cursor">
              <span class="precision-hover-time">{{ time(at) }}</span>
            </PrecisionHover>
          </div>
          <div class="precision-ruler">
            <span>{{ time(viewStart) }}</span><span>{{ time(viewEnd) }}</span>
          </div>
          <label v-if="zoom > 1" class="precision-view-start"
            ><span>{{ t("precision.viewStart") }}</span
            ><input
              v-model.number="viewStart"
              type="range"
              min="0"
              :max="Math.max(0, sourceDuration - viewDuration)"
              :step="frameStep"
          /></label>
          <div class="precision-trim-controls">
            <label class="editor-field"
              >{{ t("precision.trimIn")
              }}<input
                v-model.number="trimIn"
                type="number"
                min="0"
                :max="trimOut"
                step="0.001"
                :disabled="!stageable" /></label
            ><label class="editor-field"
              >{{ t("precision.trimOut")
              }}<input
                v-model.number="trimOut"
                type="number"
                :min="trimIn"
                :max="sourceDuration"
                step="0.001"
                :disabled="!stageable" /></label
            ><button
              class="editor-button"
              :disabled="!stageable"
              @click="stageIn"
            >
              {{ t("precision.setIn") }}</button
            ><button
              class="editor-button"
              :disabled="!stageable"
              @click="stageOut"
            >
              {{ t("precision.setOut") }}</button
            ><button
              class="editor-button"
              :disabled="!canApply"
              @click="applyRange"
            >
              {{ t("precision.applyRange") }}</button
            ><button
              class="editor-button"
              :disabled="hasPending || !marks.staged"
              @click="resetRange"
            >
              {{ t("precision.resetRange") }}</button
            ><button class="editor-button" :disabled="!canSplit" @click="split">
              {{ t("precision.split") }}</button
            ><button
              class="editor-button"
              :disabled="
                !hasSourceDuration || !sourceVerified || pending || busy
              "
              @click="addMarker()"
            >
              {{ t("precision.addMarker") }}
            </button>
          </div>
          <p v-if="marksStale" class="editor-note" role="status">
            {{ t("precision.marksStale") }}
          </p>
          <p
            v-else-if="marks.staged && !validSourceRange(marks, sourceDuration)"
            class="editor-note"
            role="status"
          >
            {{ t("precision.rangeInvalid") }}
          </p>
          <p v-else-if="marks.staged" class="editor-note" role="status">
            {{ t("precision.rangeStaged") }}
          </p>
          <p v-if="!hasSourceDuration" class="editor-note">
            {{ t("precision.durationUnavailable") }}
          </p>
          <p v-if="clip?.locked" class="editor-note">
            {{ t("precision.locked") }}
          </p>
          <p v-else-if="sourceEditsLocked" class="editor-note">
            {{ t("editor.clip.sourceProtected") }}
          </p>
          <p
            v-else-if="hasSourceDuration && asset?.state.locked"
            class="editor-note"
          >
            {{ t("precision.assetLocked") }}
          </p>
          <p
            v-if="editable && !asset?.state.locked && crossfadeBlocksSplit"
            class="editor-note"
          >
            {{ t("precision.splitCrossfade") }}
          </p>
          <p v-if="snapResult" class="precision-snap-result" role="status">
            {{
              t("precision.snapResult", {
                type: te(`precision.snapTypes.${snapResult.type}`)
                  ? t(`precision.snapTypes.${snapResult.type}`)
                  : t("precision.snap"),
                time: time(snapResult.time),
              })
            }}
          </p>
          <p class="editor-note">{{ t("precision.snapScope") }}</p>
        </div>
      </div>
      <p class="precision-shortcuts">{{ t("precision.shortcuts") }}</p>
    </template>
  </section>
</template>

<style scoped>
.precision-source-picker {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--of-space-2) var(--of-space-4);
}
</style>
