<script setup lang="ts">
// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.

import {
  type ObjectDirective,
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import {
  initializeLocale,
  supportedLocales,
  uiLocale,
  setUiLocale,
  formatDuration as duration,
  formatNumber,
  formatDate as dateLabel,
  localizeError,
  errorDetail,
} from "./i18n";
import type {
  FilmCreation,
  FilmLocale,
  RecentProject,
  WorkspaceId,
  WorkflowStep,
} from "./appTypes";
import { indexBeatTimeline, durationStatus } from "./duration";
import {
  readScriptAcceptance,
  scriptAcceptanceKey,
} from "./script-review-acceptance";
import { hasGraphicSceneAgentReceipt } from "./graphic-scene-agent-receipt";
import AppLauncher from "./components/AppLauncher.vue";
import type { PresetAcceptance } from "@openfilm/application";
import WorkspaceModeSwitch from "./components/WorkspaceModeSwitch.vue";
import WorkspaceCommands from "./components/WorkspaceCommands.vue";
import WorkflowProgress from "./components/WorkflowProgress.vue";
import WorkspaceLoading from "./components/WorkspaceLoading.vue";
import type { WorkbenchMode } from "./components/PipelineWorkbench.vue";
import type {
  MediaAsset,
  FilmLook,
  ExportProfile,
  OpenFilmProject,
  Story,
  StoryBeat,
  StoryConstraint,
  Event,
  SimilarityGroup,
  Job,
  ProjectTimebaseV1,
} from "@openfilm/core";
import { sameRateDropFrameChoice } from "./projectTimebase";
import { latestActivityJob } from "./activity-jobs";
import { releasePreviewPlayer } from "./monitor";
import {
  api,
  post,
  patch,
  beginThumbnailSession,
  thumbnailUrl,
  previewUrl,
  type EditorState,
  type ScenePlan,
  type MediaStatus,
  type SourceStatus,
  type ExportCompatibilityReport,
  type ImportPreviewOptions,
} from "./api";
import Icon from "./components/Icon.vue";
import GardenStones from "./components/GardenStones.vue";
import AssetCard from "./components/AssetCard.vue";
import LibraryWorkspace from "./components/LibraryWorkspace.vue";
import SourceDetails from "./components/SourceDetails.vue";
import { startGardenLighting } from "./garden-lighting";
import {
  preferences,
  getLastWorkspaceForProject,
  setLastWorkspaceForProject,
} from "./preferences";
import {
  isWorkspaceCommandShortcut,
  type WorkspaceCommand,
  type WorkspaceCommandId,
} from "./workspace-commands";
import type {
  NativeLocalDraft,
  RetainedNativeDraft,
} from "./native-draft-recovery";
import type { AnalysisJobRecoveryState, AnalysisRecoveryInput } from "./api";
import { nativeBenchmark } from "./nativeBenchmark";

const AppSettings = defineAsyncComponent({
  loader: () => import("./components/AppSettings.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
let importPanelModulePromise:
  Promise<typeof import("./components/ImportPanel.vue")> | undefined;
function loadImportPanel() {
  return (importPanelModulePromise ??= import("./components/ImportPanel.vue"));
}
const ImportPanel = defineAsyncComponent({
  loader: loadImportPanel,
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const StorytellingCoverage = defineAsyncComponent({
  loader: () => import("./components/StorytellingCoverage.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const ExportWorkspace = defineAsyncComponent({
  loader: () => import("./components/ExportWorkspace.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const CollectMediaPanel = defineAsyncComponent({
  loader: () => import("./components/CollectMediaPanel.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const ProxyStoragePanel = defineAsyncComponent({
  loader: () => import("./components/ProxyStoragePanel.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const ProjectVersionsPanel = defineAsyncComponent({
  loader: () => import("./components/ProjectVersionsPanel.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const ScenePlanner = defineAsyncComponent({
  loader: () => import("./components/ScenePlanner.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const StoryScriptReview = defineAsyncComponent({
  loader: () => import("./components/StoryScriptReview.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const StoryGraphView = defineAsyncComponent({
  loader: () => import("./components/StoryGraphView.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const StoryboardView = defineAsyncComponent({
  loader: () => import("./components/StoryboardView.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const PipelineWorkbench = defineAsyncComponent({
  loader: () => import("./components/PipelineWorkbench.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const CreativeVariantComparisonModal = defineAsyncComponent({
  loader: () => import("./components/CreativeVariantComparisonModal.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
let timelineEditorModulePromise:
  Promise<typeof import("./components/TimelineEditor.vue")> | undefined;
function loadTimelineEditor() {
  return (timelineEditorModulePromise ??=
    import("./components/TimelineEditor.vue"));
}
// Warm the code only. A first visit still owns the editor, draft and data.
function prepareWorkspace(item: Tab) {
  if (
    item !== "edit" ||
    !activeComposition.value ||
    timelineEditorModulePromise
  )
    return;
  const request = loadTimelineEditor();
  void request.catch(() => {
    if (timelineEditorModulePromise === request)
      timelineEditorModulePromise = undefined;
  });
}
const TimelineEditor = defineAsyncComponent({
  loader: loadTimelineEditor,
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const RelinkMedia = defineAsyncComponent({
  loader: () => import("./components/RelinkMedia.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const AnalysisJobActions = defineAsyncComponent({
  loader: () => import("./components/AnalysisJobActions.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});

const props = defineProps<{
  nativeDrafts?: RetainedNativeDraft[];
  nativeGeneration?: number;
}>();
const emit = defineEmits<{ nativeDraftsRestored: [ids: number[]] }>();

const { t, te } = useI18n();
const interfaceLocales = [
  ...supportedLocales,
  ...(import.meta.env.DEV ? [{ code: "en-XA", label: "Pseudo · en-XA" }] : []),
];
type Tab = WorkspaceId;
type UiMessage = { uiKey: string; params?: Record<string, string | number> };
const message = (
  key: string,
  params?: Record<string, string | number>,
): UiMessage => ({ uiKey: `app.${key}`, params });
function uiMessage(value: unknown) {
  if (value && typeof value === "object" && "uiKey" in value) {
    const entry = value as UiMessage;
    const count = entry.params?.count;
    return typeof count === "number"
      ? t(entry.uiKey, { ...entry.params, count: formatNumber(count) }, count)
      : t(entry.uiKey, entry.params ?? {});
  }
  return localizeError(value);
}
type AssetState = "favorite" | "rejected" | "locked";
const tabs: Tab[] = ["library", "story", "edit", "export", "versions"];
const compactSidebar = ref(false);
const compactSidebarQuery =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(max-width: 1100px)")
    : null;
function syncCompactSidebar() {
  compactSidebar.value = compactSidebarQuery?.matches ?? false;
}
const workspaceIcons: Record<Tab, string> = {
  library: "image",
  story: "layers",
  edit: "film",
  export: "download",
  versions: "copy",
};
const tab = ref<Tab>("library");
const project = ref<OpenFilmProject | null>(null);
const projectPath = ref<string | null>(null);
const projectGeneration = ref(0);
const connected = ref(false);
const loading = ref(true);
const busy = ref("");
const collectBusy = ref(false);
const error = ref<unknown>("");
const errorMessage = computed(() => uiMessage(error.value));
const errorDetails = computed(() => errorDetail(error.value));
const notice = ref<UiMessage | null>(null);
const noticeMessage = computed(() =>
  notice.value ? uiMessage(notice.value) : "",
);
const settingsOpen = ref(false);
const workspaceCommandsOpen = ref(false);
const expertMode = computed(() => preferences.workspaceMode === "expert");
watch([() => project.value?.id, projectGeneration], ([id]) => {
  beginThumbnailSession(id);
  workspaceCommandsOpen.value = false;
});
const workspaceHeader = ref<HTMLElement | null>(null);
const workspaceMain = ref<HTMLElement | null>(null);
const workspaceHeaderHeight = ref(64);
async function focusWorkspaceMain(importReady = false) {
  const projectId = project.value?.id;
  const generation = projectGeneration.value;
  const current = () =>
    project.value?.id === projectId && projectGeneration.value === generation;
  if (importReady) await loadImportPanel();
  if (!current()) return;
  const importPanelMounted = importReady && (await waitForImportPanelMount());
  if (!current()) return;
  await nextTick();
  if (!current()) return;
  const main = workspaceMain.value;
  if (!main) return;
  const importPanel = importPanelMounted
    ? main.querySelector<HTMLElement>('[data-focus-target="import-panel"]')
    : null;
  (importPanel ?? main).focus({ preventScroll: true });
}
let headerObserver: ResizeObserver | undefined;
watch(workspaceHeader, (element) => {
  headerObserver?.disconnect();
  if (!element) return;
  const measure = () => {
    workspaceHeaderHeight.value = element.getBoundingClientRect().height;
  };
  measure();
  if (typeof ResizeObserver !== "undefined") {
    headerObserver = new ResizeObserver(measure);
    headerObserver.observe(element);
  }
});
onUnmounted(() => headerObserver?.disconnect());
const pipelineWorkbenchOpen = ref(true);
const pipelineWorkbenchMode = ref<WorkbenchMode>("bar");
const variantsModalOpen = ref(false);

function handleWorkbenchModeChange(newMode: WorkbenchMode) {
  pipelineWorkbenchMode.value = newMode;
}

async function handleVariantAdopted(payload: {
  project?: OpenFilmProject;
  checkpointVersionId?: string;
  compositionId?: string;
}) {
  try {
    await refreshProject();
    const compId =
      payload?.compositionId ?? payload?.project?.timelines?.[0]?.id;
    if (compId) {
      activeCompositionId.value = compId;
      await setWorkspace("edit");
    }
  } catch (cause) {
    error.value = cause;
  }
}

async function handleNavigateStoryFromPipeline(
  perspective: "outline" | "graph" | "storyboard",
  beatId?: string,
) {
  if (!(await setWorkspace("story"))) return;
  storyPerspective.value = perspective;
  if (beatId && activeStory.value) {
    const idx = activeStory.value.beats.findIndex((b) => b.id === beatId);
    if (idx !== -1) {
      activeBeatIndex.value = idx;
    }
  }
}

async function handleNavigateTimelineFromPipeline(
  clipId?: string,
  time?: number,
) {
  await openTimelineTarget({ clipId, time });
}
const workspaceInfo = ref<Awaited<ReturnType<typeof api.workspace>> | null>(
  null,
);
const recentProjects = ref<RecentProject[]>(readRecentProjects());
const uploading = ref(false);
const uploadProgress = ref<{
  completed: number;
  total: number;
  bytesUploaded: number;
  totalBytes: number;
}>();
let uploadController: AbortController | undefined;
const defaultRoot = computed(
  () => workspaceInfo.value?.defaultProjectRoot ?? "",
);
const importOpen = ref(false);
const importPanelReady = ref(false);
let resolveImportPanelReady: ((mounted: boolean) => void) | undefined;
let importPanelReadyPromise = new Promise<boolean>(
  (resolve) => (resolveImportPanelReady = resolve),
);
function resetImportPanelReady() {
  resolveImportPanelReady?.(false);
  importPanelReady.value = false;
  importPanelReadyPromise = new Promise<boolean>(
    (resolve) => (resolveImportPanelReady = resolve),
  );
}
function markImportPanelReady(owner: string) {
  if (!importOpen.value || project.value?.id !== owner) return;
  importPanelReady.value = true;
  resolveImportPanelReady?.(true);
  resolveImportPanelReady = undefined;
}
watch([importOpen, () => project.value?.id], () => resetImportPanelReady(), {
  flush: "sync",
});
async function waitForImportPanelMount() {
  const owner = project.value?.id;
  if (importPanelReady.value) return true;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const mounted = await Promise.race([
    importPanelReadyPromise,
    new Promise<boolean>((resolve) => {
      timeout = setTimeout(() => resolve(false), 5_000);
    }),
  ]);
  if (timeout) clearTimeout(timeout);
  if (!mounted || !owner || !importOpen.value || project.value?.id !== owner)
    return false;
  await nextTick();
  return !!workspaceMain.value?.querySelector(
    '[data-focus-target="import-panel"]',
  );
}
const assets = ref<MediaAsset[]>([]);
const assetCache = ref<Record<string, MediaAsset>>(Object.create(null));
const cachedAssets = computed(() => Object.values(assetCache.value));
const mediaStatus = shallowRef<MediaStatus | null>(null);
const mediaStatusError = ref<unknown>("");
const checkingMedia = ref(false);
const relinkOpen = ref(false);
const relinkAssetIds = ref<string[] | undefined>();
const relinkLibraryId = ref<string | undefined>();
const relinkPanelBusy = ref(false);
const relinkRefreshing = ref(false);
const relinkBusy = computed(
  () => relinkPanelBusy.value || relinkRefreshing.value || uploading.value,
);
const sourceVersion = ref(0);
let statusGeneration = 0;
let assetsGeneration = 0;
const assetMutations = new Map<string, number>();
// Each media check publishes an immutable snapshot, including library roots.
// An identical set of ordered source rows need not invalidate every card and
// timeline lane. Preserve the order used by the missing-media filter.
const sourceRows = computed<SourceStatus[]>((previous) => {
  const rows = mediaStatus.value?.assets ?? [];
  if (
    previous &&
    previous.length === rows.length &&
    rows.every((row, index) => {
      const prior = previous[index]!;
      return (
        prior.assetId === row.assetId &&
        prior.status === row.status &&
        prior.message === row.message
      );
    })
  )
    return previous;
  return rows;
});
const sourceStatuses = computed<Record<string, SourceStatus>>(() =>
  Object.fromEntries(sourceRows.value.map((item) => [item.assetId, item])),
);
const missingCount = computed(
  () => sourceRows.value.filter((item) => item.status === "missing").length,
);
const inaccessibleCount = computed(
  () =>
    sourceRows.value.filter((item) => item.status === "inaccessible").length,
);
const offlineLibraries = computed(
  () =>
    mediaStatus.value?.libraries.filter(
      (library) => library.status !== "online",
    ) ?? [],
);

const total = ref(0);
const librarySummary = ref({ total: 0, images: 0, videos: 0, audio: 0 });
const offset = ref(0);
const pageSize = 60;
const assetPageCursors = new Map<number, string>();
function resetAssetPagination() {
  offset.value = 0;
  assetPageCursors.clear();
}
const search = ref("");
const stateFilter = ref("");
const mediaFilter = ref("");
const selectedAssetId = ref("");
const selectedAsset = computed(() => assetCache.value[selectedAssetId.value]);
const categoryDraft = ref<string[]>([]);
const categoryDirty = ref(false);
watch(
  selectedAssetId,
  () => {
    categoryDraft.value = [...(selectedAsset.value?.tags ?? [])];
    categoryDirty.value = false;
  },
  { flush: "sync" },
);
const scenePlannerOpen = ref(false);
const scenePlanner = ref<InstanceType<typeof ScenePlanner> | null>(null);
const scenePlannerToggle = ref<HTMLButtonElement | null>(null);
const scenePlannerReady = ref(false);
let resolveScenePlannerReady: ((mounted: boolean) => void) | undefined;
let scenePlannerReadyPromise = new Promise<boolean>(
  (resolve) => (resolveScenePlannerReady = resolve),
);
function resetScenePlannerReady() {
  resolveScenePlannerReady?.(false);
  scenePlannerReady.value = false;
  scenePlannerReadyPromise = new Promise<boolean>(
    (resolve) => (resolveScenePlannerReady = resolve),
  );
}
function markScenePlannerReady() {
  scenePlannerReady.value = true;
  resolveScenePlannerReady?.(true);
  resolveScenePlannerReady = undefined;
  if (tab.value === "story" && typeof document !== "undefined")
    void nextTick(() =>
      document.getElementById("scene-planner")?.focus({ preventScroll: true }),
    );
}
function closeScenePlanner() {
  scenePlannerOpen.value = false;
  if (tab.value === "story")
    void nextTick(() =>
      scenePlannerToggle.value?.focus({ preventScroll: true }),
    );
}
watch(
  scenePlannerOpen,
  (open) => {
    if (!open) resetScenePlannerReady();
  },
  { flush: "sync" },
);
async function waitForScenePlannerMount() {
  if (scenePlannerReady.value && scenePlanner.value) return true;
  const ready = scenePlannerReadyPromise;
  if (!(await ready)) return false;
  await nextTick();
  return !!scenePlanner.value;
}
const scenePlanDraftPresent = ref(false);
let projectMutationVersion = 0;
const libraryView = ref<"all" | "events" | "duplicates">("all");
const libraryFilter = ref<
  "all" | "events" | "duplicates" | "favorite" | "rejected" | "missing"
>("all");
const events = ref<Event[]>([]);
const duplicates = ref<SimilarityGroup[]>([]);
const analyzed = ref(false);
const groupSelection = ref<{
  title: string;
  assetIds: string[];
  kind?: "exact" | "perceptual";
  index?: number;
} | null>(null);
const groupHeading = computed(() =>
  groupSelection.value?.kind
    ? `${t(groupSelection.value.kind === "exact" ? "app.library.exactDuplicates" : "app.library.similarFrames")} · ${formatNumber((groupSelection.value.index ?? 0) + 1)}`
    : (groupSelection.value?.title ?? ""),
);
// The endpoint returns complete JSON snapshots. Do not proxy every historical
// job or invalidate the whole workspace on an unchanged poll.
const jobs = shallowRef<Job[]>([]);
function publishJobs(next: Job[]) {
  const previous = jobs.value;
  if (
    previous.length !== next.length ||
    (next.length && JSON.stringify(previous) !== JSON.stringify(next))
  )
    jobs.value = next;
}
const scriptReviewPanel = ref<InstanceType<typeof StoryScriptReview> | null>(
  null,
);
// An async template ref can point at WorkspaceLoading until the review mounts.
const storyScriptReview = computed(() => {
  const panel = scriptReviewPanel.value;
  return typeof panel?.flush === "function" ? panel : null;
});
const storyReviewBusy = ref(false);
const panelReviewPending = ref(false);
function hasPendingScriptReview() {
  if (storyScriptReview.value) return panelReviewPending.value;
  if (
    tab.value !== "story" ||
    storyPerspective.value !== "outline" ||
    !project.value ||
    !activeStory.value ||
    !activeBeat.value
  )
    return false;
  // A matching receipt blocks the same actions even before the panel has
  // mounted. With no receipt, switching tabs need not wait for the review code.
  return (
    storyReviewBusy.value ||
    panelReviewPending.value ||
    !!readScriptAcceptance({
      projectId: project.value.id,
      storyId: activeStory.value.id,
      beatId: activeBeat.value.id,
    })
  );
}
const storyReviewPending = computed(hasPendingScriptReview);
function flushStoryReview() {
  const review = storyScriptReview.value;
  // Read recovery again at navigation time. A receipt can arrive after the
  // outline renders, before the review code and its flush operation are ready.
  if (review) return review.flush();
  if (hasPendingScriptReview()) return Promise.resolve(false);
  // Preserve synchronous editor persistence when there is no review work.
  return undefined;
}
const storyReviewPendingCount = ref(0);
// Empty poll results carry no recovery evidence; keep their prop identity stable.
// Non-empty maps remain fresh so owner/checkpoint changes are always published.
const EMPTY_ANALYSIS_RECOVERY: Record<string, AnalysisJobRecoveryState> =
  Object.freeze({});
const analysisRecovery = ref<Record<string, AnalysisJobRecoveryState>>(
  EMPTY_ANALYSIS_RECOVERY,
);
const recoveringAnalysisJobs = ref<Record<string, boolean>>({});
const analysisRecoveryPending = computed(() =>
  Object.values(recoveringAnalysisJobs.value).some(Boolean),
);
let analysisRecoveryGeneration = 0;
watch(
  [() => project.value?.id, () => projectPath.value],
  () => {
    analysisRecoveryGeneration++;
    analysisRecovery.value = EMPTY_ANALYSIS_RECOVERY;
    recoveringAnalysisJobs.value = {};
  },
  { flush: "sync" },
);
const activeJobs = computed(() =>
  jobs.value.filter(
    (job) =>
      job.status === "running" ||
      (job.status === "queued" && job.type !== "proxy"),
  ),
);
function jobBlocksProjectSwitch(job: Job, recovery?: AnalysisJobRecoveryState) {
  if (job.type === "proxy" && job.status === "queued") return false;
  if (job.status !== "running" && job.status !== "queued") return false;
  // Only the three owned analysis operations have a runtime controller
  // capability. Missing or mismatched evidence retains the existing barrier.
  return (
    !["transcribe", "waveform", "scenes"].includes(job.type) ||
    recovery?.jobId !== job.id ||
    recovery.canCancel !== false
  );
}
const projectSwitchBlocked = computed(
  () =>
    !!busy.value ||
    collectBusy.value ||
    storyReviewBusy.value ||
    storyReviewPending.value ||
    relinkBusy.value ||
    analysisRecoveryPending.value ||
    jobs.value.some((job) =>
      jobBlocksProjectSwitch(job, analysisRecovery.value[job.id]),
    ),
);
const recentJob = computed(() => latestActivityJob(jobs.value));
type ImportCompletionNotice = {
  projectId: string;
  id: string;
  status: "completed" | "failed" | "cancelled";
  errors: NonNullable<Job["errors"]>;
};
const importCompletion = shallowRef<ImportCompletionNotice | null>(null);
const pendingImportCompletion = shallowRef<ImportCompletionNotice | null>(null);
const recentActivityJob = computed(() => {
  const job = recentJob.value;
  return tab.value === "library" && importCompletion.value?.id === job?.id
    ? null
    : job;
});
const startedImportJobIds = new Set<string>();
function transitionedImportCompletion(
  nextJobs: readonly Job[],
  previousJobs: ReadonlyMap<string, Job>,
  projectId: string,
): ImportCompletionNotice | undefined {
  for (const job of nextJobs) {
    if (
      job.type !== "import" ||
      !["completed", "failed", "cancelled"].includes(job.status)
    )
      continue;
    const previous = previousJobs.get(job.id);
    const startedHere = startedImportJobIds.has(job.id);
    if ((!previous || previous.status === job.status) && !startedHere) continue;
    startedImportJobIds.delete(job.id);
    return {
      projectId,
      id: job.id,
      status: job.status as ImportCompletionNotice["status"],
      errors: job.errors ?? [],
    };
  }
}
const cancellingJobs = ref<Record<string, boolean>>({});
const renderCancellationRequested = ref<string | null>(null);
const storyCreateOpen = ref(false);
const storyCreateForm = ref<HTMLFormElement | null>(null);
const storyCreateButton = ref<HTMLButtonElement | null>(null);
const storyCreateAttempted = ref(false);
let storyCreateOrigin: HTMLElement | null = null;
const storyTitle = ref("");
const storyTemplate = ref("blank");
const storyArc = ref("blank");
const storyCustomOutline = ref("");
const storyScope = ref<"library" | "page">("library");
const targetDuration = ref(120);
const maxDuration = ref(180);
const storyTimingEdited = ref(false);
const customOutline = computed(() =>
  storyCustomOutline.value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean),
);
const storyTitleInvalid = computed(() => !storyTitle.value.trim());
const storyTargetInvalid = computed(
  () => !Number.isFinite(targetDuration.value) || targetDuration.value <= 0,
);
const storyMaximumInvalid = computed(
  () =>
    !Number.isFinite(maxDuration.value) ||
    maxDuration.value <= 0 ||
    maxDuration.value < targetDuration.value,
);
const storyOutlineInvalid = computed(
  () =>
    storyArc.value === "custom-outline" &&
    (!customOutline.value.length ||
      customOutline.value.length > 30 ||
      customOutline.value.some((heading) => [...heading].length > 300)),
);
watch(
  storyArc,
  (arc) => {
    if (storyTimingEdited.value) return;
    const template = arc === "proposal-film" ? arc : "blank";
    const defaults = workspaceInfo.value?.templates.find(
      (item) => item.id === template,
    );
    if (!defaults) return;
    targetDuration.value = defaults.targetDuration;
    maxDuration.value = defaults.maxDuration;
  },
  { flush: "sync" },
);
const activeStoryId = ref("");
const activeStory = computed(
  () =>
    project.value?.stories.find((story) => story.id === activeStoryId.value) ??
    project.value?.stories.at(-1),
);
const activeBeatIndex = ref(0);
const activeBeat = computed(
  () => activeStory.value?.beats[activeBeatIndex.value],
);
const beatDraft = ref<{
  title: string;
  intent: string;
  targetDuration: number;
  selectedAssetIds: string[];
  narration: string;
  visualDirection: string;
  constraints: StoryConstraint[];
}>({
  title: "",
  intent: "",
  targetDuration: 0,
  selectedAssetIds: [],
  narration: "",
  visualDirection: "",
  constraints: [],
});
const beatDirty = ref(false);
let graphBeatSaveTask: Promise<boolean> | undefined;
const candidateOffset = ref(0);
const candidateIds = computed(() => activeBeat.value?.candidateAssetIds ?? []);
const candidateAssets = computed(() =>
  candidateIds.value
    .slice(candidateOffset.value, candidateOffset.value + 24)
    .map((id) => assetCache.value[id])
    .filter((asset): asset is MediaAsset => !!asset),
);
const selectedBeatAssets = computed(() =>
  beatDraft.value.selectedAssetIds
    .map((id) => assetCache.value[id])
    .filter((asset): asset is MediaAsset => !!asset),
);
type StoryPerspective = "outline" | "graph" | "storyboard";
const storyPerspective = ref<StoryPerspective>("outline");
const storyPerspectives: StoryPerspective[] = [
  "outline",
  "graph",
  "storyboard",
];
async function changeStoryPerspective(next: StoryPerspective) {
  if (next === storyPerspective.value) return true;
  if (
    busy.value ||
    relinkBusy.value ||
    storyReviewBusy.value ||
    storyReviewPending.value
  )
    return false;
  if (!(await flushPending())) return false;
  storyPerspective.value = next;
  return true;
}
async function handlePerspectiveKeyboard(event: KeyboardEvent) {
  const target = event.target as HTMLElement;
  if (target.getAttribute("role") !== "tab") return;
  const index = storyPerspectives.indexOf(storyPerspective.value);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? 2
        : event.key === "ArrowRight"
          ? (index + 1) % 3
          : event.key === "ArrowLeft"
            ? (index + 2) % 3
            : -1;
  if (next < 0) return;
  event.preventDefault();
  if (!(await changeStoryPerspective(storyPerspectives[next]!))) return;
  await nextTick();
  document.getElementById(`story-tab-${storyPerspectives[next]}`)?.focus();
}

async function handleSelectBeat(beatId: string) {
  if (!activeStory.value || activeBeat.value?.id === beatId) return;
  const owner = project.value?.id;
  const generation = projectGeneration.value;
  const storyId = activeStory.value.id;
  const current = () =>
    project.value?.id === owner &&
    projectGeneration.value === generation &&
    activeStory.value?.id === storyId;
  if (graphBeatSaveTask && !(await graphBeatSaveTask)) return;
  if (!current()) return;
  if (beatDirty.value && !(await saveBeat())) return;
  if (!current()) return;
  const index = activeStory.value.beats.findIndex((b) => b.id === beatId);
  if (index !== -1 && activeBeatIndex.value !== index) {
    activeBeatIndex.value = index;
    hydrateBeat();
  }
}

async function handleStoryUpdate(updatedStory: Story) {
  if (!project.value) return;
  const index = project.value.stories.findIndex(
    (s) => s.id === updatedStory.id,
  );
  if (index !== -1) {
    // Graph/application actions already return an acknowledged canonical Story.
    // Manual text edits use the same durable beat-save path as Outline below.
    project.value.stories[index] = updatedStory;
    if (!beatDirty.value && activeStory.value?.id === updatedStory.id)
      hydrateBeat();
  }
}
function handleGraphBeatEdit(storyId: string, beat: StoryBeat) {
  if (
    !project.value ||
    activeStory.value?.id !== storyId ||
    activeBeat.value?.id !== beat.id ||
    relinkBusy.value ||
    storyReviewBusy.value ||
    storyReviewPending.value
  )
    return;
  beatDraft.value = {
    ...beatDraft.value,
    title: beat.title,
    intent: beat.intent ?? "",
    targetDuration: beat.targetDuration ?? beatDraft.value.targetDuration,
    narration: beat.script?.narration ?? "",
    visualDirection: beat.script?.visualDirection ?? "",
    constraints: JSON.parse(
      JSON.stringify(beat.constraints ?? []),
    ) as StoryConstraint[],
  };
  beatDirty.value = true;
  if (graphBeatSaveTask) return;
  const owner = project.value.id;
  const generation = projectGeneration.value;
  const current = () =>
    project.value?.id === owner &&
    projectGeneration.value === generation &&
    activeStory.value?.id === storyId &&
    activeBeat.value?.id === beat.id;
  graphBeatSaveTask = (async () => {
    while (current() && beatDirty.value) {
      if (busy.value)
        await new Promise<void>((resolve) => {
          const stop = watch(busy, (value) => {
            if (!value) {
              stop();
              resolve();
            }
          });
        });
      if (!current()) return false;
      if (!(await saveBeat()) && error.value) return false;
    }
    return current() && !beatDirty.value;
  })().finally(() => {
    graphBeatSaveTask = undefined;
  });
}

async function retryGraphBeatSave() {
  const owner = activeBeat.value?.id;
  const generation = projectGeneration.value;
  if (!(await saveBeat())) return;
  await nextTick();
  if (
    activeBeat.value?.id === owner &&
    projectGeneration.value === generation &&
    storyPerspective.value === "graph"
  )
    document
      .querySelector<HTMLInputElement>(".inspector-palette input")
      ?.focus();
}
let timelineNavigation = 0;
async function openTimelineTarget(target: {
  beatId?: string;
  clipId?: string;
  time?: number;
  revision?: string;
}) {
  const serial = ++timelineNavigation;
  const generation = projectGeneration.value;
  const key = editorStorageKey.value;
  const current = () =>
    serial === timelineNavigation &&
    generation === projectGeneration.value &&
    editorStorageKey.value === key &&
    tab.value === "edit" &&
    editorMountRequested.value;
  if (tab.value !== "edit") await changeTab("edit");
  if (
    !key ||
    !current() ||
    (!target.beatId && !target.clipId && target.time === undefined)
  )
    return;
  // A first visit is lazy. Wait for the authoritative load instead of
  // dropping the click or issuing a second editor read.
  const ready = editorReadyPromise;
  if (!editorFlushReady.value) {
    await loadTimelineEditor();
    if (!(await ready)) return;
  }
  await nextTick();
  if (!current() || !editorFlushReady.value) return;
  const composition = activeComposition.value;
  if (!composition) return;
  let clip;
  if (target.beatId || target.clipId) {
    for (const track of composition.tracks) {
      if (
        (track.type !== "video" && track.type !== "overlay") ||
        track.visible === false
      )
        continue;
      clip = track.clips.find((item) =>
        target.clipId
          ? item.id === target.clipId
          : item.beatId === target.beatId,
      );
      if (clip) break;
    }
    if (!clip) {
      if (target.revision)
        error.value = { uiKey: "storytelling.frame.changed" };
      return;
    }
  }
  const time = target.time ?? clip?.timelineStart;
  if (time === undefined) return;
  const located = await timelineEditor.value?.navigateToTime(
    time,
    clip?.id,
    target.revision,
  );
  if (target.revision && !located && current())
    error.value = { uiKey: "storytelling.frame.changed" };
}
async function handleNavigateTimeline(beatId: string) {
  if (activeComposition.value) await openTimelineTarget({ beatId });
}
const activeCompositionId = ref("");
const activeComposition = computed(
  () =>
    project.value?.timelines.find(
      (composition) => composition.id === activeCompositionId.value,
    ) ?? project.value?.timelines.at(-1),
);
const compositionTitle = computed(
  () =>
    project.value?.stories.find(
      (story) => story.id === activeComposition.value?.storyId,
    )?.title ?? t("app.composition.fallbackTitle"),
);
const compositionStory = computed(() =>
  project.value?.stories.find(
    (story) => story.id === activeComposition.value?.storyId,
  ),
);
const beatTimeline = computed(() => indexBeatTimeline(activeComposition.value));
const storyCoverageOpen = ref(false);
watch(
  [
    tab,
    projectGeneration,
    () => activeStory.value?.id,
    () => activeComposition.value?.id,
  ],
  () => {
    storyCoverageOpen.value = false;
  },
);
const narrationInput = ref<HTMLTextAreaElement>();
async function openCoverageBeat(beatId: string, editNarration = false) {
  const story = compositionStory.value;
  if (
    !story ||
    beatDirty.value ||
    busy.value ||
    relinkBusy.value ||
    storyReviewBusy.value ||
    storyReviewPending.value
  )
    return;
  const generation = projectGeneration.value;
  const compositionId = activeComposition.value?.id;
  if (tab.value !== "story") await changeTab("story");
  if (
    tab.value !== "story" ||
    generation !== projectGeneration.value ||
    activeComposition.value?.id !== compositionId ||
    compositionStory.value?.id !== story.id
  )
    return;
  if (
    !compositionStory.value.beats.some((beat) => beat.id === beatId) ||
    !(await changeStoryPerspective("outline"))
  )
    return;
  if (
    generation !== projectGeneration.value ||
    tab.value !== "story" ||
    activeComposition.value?.id !== compositionId ||
    compositionStory.value?.id !== story.id ||
    beatDirty.value
  )
    return;
  const index = compositionStory.value.beats.findIndex(
    (beat) => beat.id === beatId,
  );
  if (index < 0) return;
  activeStoryId.value = story.id;
  activeBeatIndex.value = index;
  await nextTick();
  if (
    activeBeat.value?.id !== beatId ||
    projectGeneration.value !== generation ||
    activeStory.value?.id !== story.id ||
    activeComposition.value?.id !== compositionId ||
    tab.value !== "story"
  )
    return;
  if (editNarration && narrationInput.value) {
    const tools = narrationInput.value.closest("details");
    if (tools) tools.open = true;
    narrationInput.value.focus();
    return;
  }
  document
    .querySelector<HTMLButtonElement>(".beat-list button.active")
    ?.focus();
}
function beatActual(id: string) {
  return beatTimeline.value.get(id)?.duration ?? 0;
}
const clipCount = computed(
  () =>
    activeComposition.value?.tracks.reduce(
      (sum, track) => sum + track.clips.length,
      0,
    ) ?? 0,
);
const lookOverride = ref<FilmLook>();
const outputQuality = ref<"standard" | "high-detail">("standard");
const outputCaptionTrackId = ref<string | null | undefined>(undefined);
const previewVersion = ref(0);
const previewStale = ref(false);
const showRenderedPreview = ref(false);
const renderedPlayer = ref<HTMLVideoElement | null>(null);
const renderedPreviewVisible = computed(
  () =>
    !!previewVersion.value &&
    (tab.value === "export" ||
      (tab.value === "edit" && showRenderedPreview.value)),
);
const projectVersionsPanel = ref<{
  stopPreview: () => Promise<boolean>;
} | null>(null);
const creativeVariantComparisonModal = ref<{
  stopPreview: () => Promise<boolean>;
} | null>(null);
const timelineEditor = ref<InstanceType<typeof TimelineEditor> | null>(null);
const tabNavigation: {
  serial: number;
  refresh?: {
    editor: NonNullable<typeof timelineEditor.value>;
    generation: number;
    read: Promise<void>;
  };
} = { serial: 0 };
const editorMountRequested = ref(false);
const editorFlushReady = ref(false);
let resolveEditorReady: ((mounted: boolean) => void) | undefined;
let editorReadyPromise = new Promise<boolean>(
  (resolve) => (resolveEditorReady = resolve),
);
function resetEditorReady() {
  delete tabNavigation.refresh;
  resolveEditorReady?.(false);
  editorFlushReady.value = false;
  editorReadyPromise = new Promise<boolean>(
    (resolve) => (resolveEditorReady = resolve),
  );
}
function markEditorReady() {
  editorFlushReady.value = true;
  resolveEditorReady?.(true);
  resolveEditorReady = undefined;
}
watch(editorMountRequested, resetEditorReady, { flush: "sync" });
watch(projectGeneration, resetEditorReady, { flush: "sync" });
function pauseRenderedPlayer() {
  renderedPlayer.value?.pause();
}
async function stopComparisonPreviews(): Promise<boolean> {
  if ((await projectVersionsPanel.value?.stopPreview?.()) === false)
    return false;
  return (
    (await creativeVariantComparisonModal.value?.stopPreview?.()) !== false
  );
}
async function setWorkspace(
  workspace: Tab,
  current?: () => boolean,
  onSelected?: () => Promise<void>,
): Promise<boolean> {
  if (workspace !== tab.value && !(await stopComparisonPreviews()))
    return false;
  if (current && !current()) return false;
  if (workspace === "versions") pauseRenderedPlayer();
  tab.value = workspace;
  if (workspace === "edit") editorMountRequested.value = true;
  if (project.value) setLastWorkspaceForProject(project.value.id, workspace);
  if (onSelected) await onSelected();
  return true;
}
function restoreWorkspace(projectId?: string) {
  tab.value = projectId
    ? (getLastWorkspaceForProject(projectId) ?? "library")
    : "library";
  if (tab.value === "versions") pauseRenderedPlayer();
  if (tab.value === "edit") editorMountRequested.value = true;
}
const editorStorageKey = computed(() =>
  project.value && activeComposition.value
    ? `openfilm:editor:${project.value.id}:${activeComposition.value.id}`
    : null,
);
watch(
  editorStorageKey,
  (key) => {
    // An untouched Library does not need the editor's catalog read or hidden
    // clip tree. Local-draft and agent-receipt recovery mount eagerly so the
    // editor flush gate protects pending work before navigation or export.
    // Any stored bytes (even malformed/empty), or an unreadable store, keep the
    // previous eager behavior; only the editor interprets recovery contents.
    resetEditorReady();
    editorMountRequested.value = false;
    lookOverride.value = undefined;
    outputQuality.value = "standard";
    outputCaptionTrackId.value = undefined;
    if (!key) return;
    try {
      editorMountRequested.value =
        localStorage.getItem(key) !== null ||
        (!!project.value &&
          !!activeComposition.value &&
          hasGraphicSceneAgentReceipt(
            project.value.id,
            activeComposition.value.id,
          ));
    } catch {
      editorMountRequested.value = true;
    }
  },
  { immediate: true, flush: "sync" },
);
let editSerial = 0;

function editorChanged(state: EditorState) {
  if (!project.value) return;
  project.value = {
    ...project.value,
    stories: project.value.stories.map((story) =>
      story.id === state.story.id ? state.story : story,
    ),
    timelines: project.value.timelines.map((cut) =>
      cut.id === state.composition.id ? state.composition : cut,
    ),
  };
  cacheAssets(state.assets);
}
function editorEdited() {
  editSerial += 1;
  if (previewVersion.value) previewStale.value = true;
  if (exportPath.value) exportStale.value = true;
}
async function flushEditor() {
  // Empty projects have no composition or TimelineEditor to mount or flush.
  if (!activeComposition.value) return true;
  if (
    !editorFlushReady.value ||
    typeof timelineEditor.value?.flush !== "function"
  ) {
    if (!editorMountRequested.value && !timelineEditor.value) return true;
    if (!editorMountRequested.value) editorMountRequested.value = true;
    const ready = editorReadyPromise;
    await loadTimelineEditor();
    if (!(await ready)) {
      error.value = message("feedback.flushFailed");
      return false;
    }
    await nextTick();
  }
  const editor = timelineEditor.value;
  if (!editor) return !editorMountRequested.value;
  if (!editorFlushReady.value || typeof editor.flush !== "function") {
    error.value = message("feedback.flushFailed");
    return false;
  }
  const saved = await editor.flush();
  if (!saved) error.value = message("feedback.flushFailed");
  return saved;
}
async function changeTab(next: Tab) {
  if (relinkBusy.value || busy.value) return;
  // A second destination (including Edit itself) supersedes a queued departure.
  const request = ++tabNavigation.serial;
  if (next === tab.value) return;
  const refresh = tab.value === "edit" ? tabNavigation.refresh : undefined;
  const current = () =>
    request === tabNavigation.serial &&
    // Another window can leave a receipt while we save a title or stop a
    // preview. During lazy loading, storage changes aren't reactive here.
    !hasPendingScriptReview() &&
    (!refresh ||
      (tab.value === "edit" &&
        editorFlushReady.value &&
        refresh.editor === timelineEditor.value &&
        refresh.generation === projectGeneration.value &&
        !busy.value &&
        !relinkBusy.value &&
        !collectBusy.value));
  if (refresh) {
    await refresh.read;
    // A failed read reports its own error in the editor. Keep the cut open.
    if (!current() || !refresh.editor.saved) return;
  }
  if (graphBeatSaveTask) await graphBeatSaveTask;
  const review = flushStoryReview();
  if (review && !(await review)) return;
  if (categoryDirty.value && !(await saveCategories())) return;
  // A successful Story save and an immediate Edit return both refresh
  // the same retained editor. Keep one authoritative read on activation.
  const beatEditor =
    beatDirty.value && next === "edit" ? timelineEditor.value : null;
  if (beatDirty.value && !(await saveBeat(beatEditor))) return;
  function refreshAfterCancellation() {
    if (
      beatEditor &&
      beatEditor === timelineEditor.value &&
      beatEditor.saved &&
      !beatEditor.hasPending
    )
      return beatEditor.reload();
  }
  if (!current()) return refreshAfterCancellation();
  if (next === "edit") {
    if (
      typeof window !== "undefined" &&
      window.__TAURI_INTERNALS__ &&
      activeComposition.value
    )
      nativeBenchmark.record("edit-enter", { clipCount: clipCount.value });
    // A lazy first mount reads the editor snapshot itself. Capture an already
    // mounted instance before awaiting the workspace transition so we only
    // reload an editor that existed beforehand; otherwise Vue can mount during
    // the await and the follow-up reload duplicates the initial GET.
    const mountedEditor = timelineEditor.value;
    editorMountRequested.value = true;
    async function refreshEditor() {
      if (
        typeof mountedEditor?.reload !== "function" ||
        mountedEditor !== timelineEditor.value ||
        mountedEditor.hasPending
      )
        return;
      // Let Vue settle first mounts, recovery and owner changes as before.
      if (!editorFlushReady.value || !mountedEditor.saved) {
        await nextTick();
        if (mountedEditor === timelineEditor.value && !mountedEditor.hasPending)
          await mountedEditor.reload();
        return;
      }
      // Start a clean return read in the activation update so the first
      // visible status reflects the fresh read already in progress.
      const refresh = {
        editor: mountedEditor,
        generation: projectGeneration.value,
        read: mountedEditor.reload(),
      };
      tabNavigation.refresh = refresh;
      try {
        await refresh.read;
      } finally {
        if (tabNavigation.refresh === refresh) delete tabNavigation.refresh;
      }
    }
    if (!(await setWorkspace(next, current, refreshEditor)))
      return refreshAfterCancellation();
    return;
  }
  if (!(await flushEditor()) || !current()) return;
  if (
    typeof window !== "undefined" &&
    window.__TAURI_INTERNALS__ &&
    tab.value === "edit"
  )
    nativeBenchmark.record("edit-leave", { clipCount: clipCount.value });
  if (next !== "library") importCompletion.value = null;
  if (!(await setWorkspace(next, current))) return;
  if (next === "story" && !beatDirty.value) hydrateBeat();
  if (next === "library") await checkMediaStatus();
}
async function changeComposition(event: globalThis.Event) {
  const select = event.target as HTMLSelectElement;
  const next = select.value;
  select.value = activeComposition.value?.id ?? "";
  if (busy.value || relinkBusy.value) return;
  if (tab.value === "versions" && !(await stopComparisonPreviews())) return;
  if (!(await flushEditor())) return;
  activeCompositionId.value = next;
  if (tab.value === "edit") editorMountRequested.value = true;
  previewVersion.value = 0;
  previewStale.value = false;
  clearExport();
}

async function projectVersionRestored(restored: OpenFilmProject) {
  projectMutationVersion++;
  projectGeneration.value++;
  project.value = restored;
  activeStoryId.value = restored.stories[0]?.id ?? "";
  activeCompositionId.value = restored.timelines[0]?.id ?? "";
  storyTitle.value = restored.title;
  storyTemplate.value = restored.filmSettings?.templateId ?? "blank";
  storyArc.value = storyTemplate.value;
  targetDuration.value = restored.filmSettings?.targetDuration ?? 120;
  maxDuration.value = restored.filmSettings?.maxDuration ?? 180;
  beatDirty.value = false;
  categoryDirty.value = false;
  selectedAssetId.value = "";
  assetCache.value = Object.create(null);
  assets.value = [];
  sourceVersion.value++;
  previewVersion.value = 0;
  previewStale.value = false;
  showRenderedPreview.value = false;
  clearExport();
  for (const composition of restored.timelines) {
    try {
      localStorage.removeItem(
        `openfilm:editor:${restored.id}:${composition.id}`,
      );
    } catch {
      // The restored project is already saved; browser recovery keys are local hints.
    }
  }
  editorMountRequested.value = true;
  await setWorkspace("versions");
  await refreshInitialMedia();
}
function renderedPlaybackFailed(player: HTMLVideoElement) {
  if (renderedPlayer.value === player && renderedPreviewVisible.value)
    error.value = message("feedback.playbackFailed");
}
function toggleRenderedPlayback() {
  const player = renderedPlayer.value;
  if (!player) return;
  if (player.paused && renderedPreviewVisible.value)
    void player.play().catch(() => renderedPlaybackFailed(player));
  else player.pause();
}

// Edit and Export share a live player. When leaving both, keep only the
// controls for this render so returning never starts background playback.
let renderedResume:
  | {
      version: number;
      currentTime: number;
      volume: number;
      muted: boolean;
      playbackRate: number;
    }
  | undefined;
const vRenderedPreview: ObjectDirective<HTMLVideoElement, number> = {
  created(player, { value: version }) {
    player.onplay = () => {
      if (!renderedPreviewVisible.value) player.pause();
    };
    player.onerror = () => renderedPlaybackFailed(player);
    const saved = renderedResume;
    if (saved?.version === version) {
      player.onloadedmetadata = () => {
        player.onloadedmetadata = null;
        player.volume = saved.volume;
        player.muted = saved.muted;
        player.playbackRate = saved.playbackRate;
        player.currentTime = saved.currentTime;
      };
    }
  },
  beforeUnmount(player, { value: version }) {
    player.onloadedmetadata = null;
    player.onplay = null;
    player.onerror = null;
    if (
      version === previewVersion.value &&
      player.readyState >= player.HAVE_METADATA
    ) {
      const { currentTime, volume, muted, playbackRate } = player;
      renderedResume = { version, currentTime, volume, muted, playbackRate };
    }
    releasePreviewPlayer(player);
  },
};
const exportPath = ref("");
const exportFormat = ref("");
const exportFilename = ref("");
const exportReport = ref<ExportCompatibilityReport | undefined>();
const exportStale = ref(false);
function clearExport() {
  exportPath.value = "";
  exportFormat.value = "";
  exportFilename.value = "";
  exportReport.value = undefined;
  exportStale.value = false;
}
const native = !!window.__TAURI_INTERNALS__;
let nativeBootGeneration = 0;
let nativeDisposed = false;
let cancelNativeBootReady: (() => void) | undefined;
let retryNativeBootReady: (() => void) | undefined;
if (native)
  watch(
    [
      tab,
      () => project.value?.id,
      loading,
      busy,
      error,
      mediaStatusError,
      connected,
    ],
    () => {
      cancelNativeBootReady?.();
      cancelNativeBootReady = undefined;
      retryNativeBootReady?.();
    },
    { flush: "sync" },
  );
let poll: ReturnType<typeof setInterval> | undefined;
let stopGardenLighting: (() => void) | undefined;
let polling = false;
let lastJobSignature = "";
let jobsGeneration = 0;
let pendingMediaRefresh:
  { projectId: string; checkStatus: boolean } | undefined;
let mediaRefreshOwner:
  | {
      pending: NonNullable<typeof pendingMediaRefresh>;
      completion: Promise<void>;
    }
  | undefined;

function cacheAssets(incoming: MediaAsset[], mutated = false) {
  // Update only the touched IDs. Vue tracks each consumer by key, and
  // the Storyboard and Relink lists expand only when the cache changes.
  const current = assetCache.value;
  for (const asset of incoming) {
    current[asset.id] = asset;
    if (mutated)
      assetMutations.set(asset.id, (assetMutations.get(asset.id) ?? 0) + 1);
  }
}
function cacheFetchedAssets(
  incoming: MediaAsset[],
  before: ReadonlyMap<string, number>,
): MediaAsset[] {
  const current = assetCache.value;
  // A read started before a selection/rating/relink change must not replace its
  // acknowledged result when that older response arrives later.
  const latest = incoming.map((asset) =>
    current[asset.id] && assetMutations.get(asset.id) !== before.get(asset.id)
      ? current[asset.id]!
      : asset,
  );
  cacheAssets(latest);
  return latest;
}
async function checkMediaStatus(): Promise<boolean> {
  const projectId = project.value?.id;
  if (!projectId) return false;
  const generation = ++statusGeneration;
  const owned = () =>
    project.value?.id === projectId && generation === statusGeneration;
  checkingMedia.value = true;
  mediaStatusError.value = "";
  try {
    const result = await api.mediaStatus();
    if (!owned()) return false;
    mediaStatus.value = result;
    if (libraryFilter.value === "missing" && (await reloadAssets()) !== true)
      return false;
    return owned();
  } catch (cause) {
    if (owned()) mediaStatusError.value = cause;
    return false;
  } finally {
    if (generation === statusGeneration) checkingMedia.value = false;
  }
}

async function openRelink(assetId?: string, libraryId?: string) {
  if (relinkBusy.value || busy.value || activeJobs.value.length) return;
  if (!(await flushEditor())) return;
  relinkAssetIds.value = assetId ? [assetId] : undefined;
  relinkLibraryId.value = libraryId;
  relinkOpen.value = true;
  importOpen.value = false;
  if (!(await setWorkspace("library"))) return;
  await checkMediaStatus();
}
async function beforeRelink() {
  if (busy.value || activeJobs.value.length) {
    error.value = message("feedback.waitJobs");
    return false;
  }
  return flushEditor();
}
async function mediaRelinked(updated: MediaAsset[]) {
  relinkRefreshing.value = true;
  try {
    cacheAssets(updated, true);
    const byId = new Map(updated.map((asset) => [asset.id, asset]));
    assets.value = assets.value.map((asset) => byId.get(asset.id) ?? asset);
    sourceVersion.value += 1;
    if (previewVersion.value) previewStale.value = true;
    if (exportPath.value) exportStale.value = true;
    await timelineEditor.value?.reload();
    await checkMediaStatus();
    notice.value = message("feedback.relinked", { count: updated.length });
  } finally {
    relinkRefreshing.value = false;
  }
}
async function refreshProject(
  owned: () => boolean = () => true,
  expectedProjectId?: string,
): Promise<boolean> {
  const mutationVersion = projectMutationVersion;
  const result = await api.project();
  // A pre-accept polling response must not erase a newly acknowledged plan.
  if (
    mutationVersion !== projectMutationVersion ||
    !owned() ||
    (expectedProjectId !== undefined &&
      result.project?.id !== expectedProjectId)
  )
    return false;
  project.value = result.project;
  projectPath.value = result.path;
  connected.value = true;
  return true;
}
async function presetApplied(result: PresetAcceptance) {
  const projectId = result.receipt.projectId,
    generation = projectGeneration.value;
  const owned = () =>
    project.value?.id === projectId && projectGeneration.value === generation;
  if (!owned()) return;
  projectMutationVersion++;
  try {
    if (!(await refreshProject(owned, projectId)) || !owned()) return;
    activeCompositionId.value = result.result.compositionId;
    await timelineEditor.value?.reload();
    if (owned() && result.receipt.kind === "story") {
      settingsOpen.value = false;
      await setWorkspace("edit");
    }
  } catch (cause) {
    if (owned()) error.value = cause;
  }
}
async function sourceReviewApplied(projectId: string) {
  if (project.value?.id !== projectId) return;
  const generation = projectGeneration.value;
  const owned = () =>
    project.value?.id === projectId && projectGeneration.value === generation;
  projectMutationVersion++;
  try {
    await refreshProject(owned, projectId);
  } catch (cause) {
    if (owned()) error.value = cause;
  }
}
async function reloadAssets(): Promise<boolean> {
  if (!project.value) return false;
  const projectId = project.value.id;
  const generation = ++assetsGeneration;
  const cachedBefore = new Map(assetMutations);
  const params = new URLSearchParams({
    offset: String(offset.value),
    limit: String(pageSize),
  });
  let cursorMode = false;
  if (libraryFilter.value === "missing") {
    const ids = Object.values(sourceStatuses.value)
      .filter((status) => status.status !== "available")
      .map((status) => status.assetId);
    if (!ids.length) {
      assets.value = [];
      total.value = 0;
      resetAssetPagination();
      return true;
    }
    offset.value = Math.min(
      offset.value,
      Math.floor((ids.length - 1) / pageSize) * pageSize,
    );
    params.set(
      "ids",
      ids.slice(offset.value, offset.value + pageSize).join(","),
    );
    params.set("offset", "0");
  } else if (groupSelection.value) {
    params.set(
      "ids",
      groupSelection.value.assetIds
        .slice(offset.value, offset.value + pageSize)
        .join(","),
    );
    params.set("offset", "0");
  } else {
    cursorMode = true;
    params.set("cursorMode", "keyset");
    params.delete("offset");
    if (offset.value > 0) {
      const cursor = assetPageCursors.get(offset.value);
      if (cursor) params.set("cursor", cursor);
      else {
        resetAssetPagination();
        params.set("offset", "0");
      }
    }
    if (search.value) params.set("search", search.value);
    if (stateFilter.value) params.set("state", stateFilter.value);
    if (mediaFilter.value) params.set("mediaType", mediaFilter.value);
  }
  const result = await api.assets(params);
  if (project.value?.id !== projectId || generation !== assetsGeneration)
    return false;
  assets.value = cacheFetchedAssets(result.assets, cachedBefore);
  if (cursorMode) {
    const nextOffset = offset.value + pageSize;
    if (result.nextCursor) assetPageCursors.set(nextOffset, result.nextCursor);
    else assetPageCursors.delete(nextOffset);
  }
  if (result.summary) librarySummary.value = result.summary;
  total.value =
    libraryFilter.value === "missing"
      ? Object.values(sourceStatuses.value).filter(
          (status) => status.status !== "available",
        ).length
      : (groupSelection.value?.assetIds.length ?? result.total);
  return true;
}
async function run(label: string, action: () => Promise<void>) {
  if (busy.value) return false;
  busy.value = label;
  error.value = "";
  notice.value = null;
  try {
    await action();
    return true;
  } catch (cause) {
    error.value = cause;
    return false;
  } finally {
    busy.value = "";
  }
}
async function boot() {
  resetJobView();
  resetAssetPagination();
  assets.value = [];
  total.value = 0;
  librarySummary.value = { total: 0, images: 0, videos: 0, audio: 0 };
  retryNativeBootReady = undefined;
  cancelNativeBootReady?.();
  cancelNativeBootReady = undefined;
  const generation = ++nativeBootGeneration;
  loading.value = true;
  const opened = await run("openingWorkspace", async () => {
    try {
      workspaceInfo.value = await api.workspace();
      await initializeLocale(workspaceInfo.value.systemLocale);
    } catch {
      await initializeLocale();
    }
    await refreshProject();
    restoreWorkspace(project.value?.id);
    if (project.value) {
      storyTitle.value = project.value.title;
      storyTemplate.value = project.value.filmSettings?.templateId ?? "blank";
      storyArc.value = storyTemplate.value;
      targetDuration.value = project.value.filmSettings?.targetDuration ?? 120;
      maxDuration.value = project.value.filmSettings?.maxDuration ?? 180;
      rememberProject();
      await refreshInitialMedia();
      await restoreScriptReviewTarget();
    } else void refreshRecents();
  });
  loading.value = false;
  if (
    !native ||
    !opened ||
    nativeDisposed ||
    generation !== nativeBootGeneration
  )
    return;
  await nextTick();
  if (nativeDisposed || generation !== nativeBootGeneration) return;
  const startupProjectId = project.value?.id;
  const kind = startupProjectId ? "library-ready" : "welcome-ready";
  const originalView = () =>
    !nativeDisposed &&
    generation === nativeBootGeneration &&
    tab.value === "library" &&
    project.value?.id === startupProjectId;
  const eligible = () =>
    connected.value &&
    !error.value &&
    !mediaStatusError.value &&
    !loading.value &&
    !busy.value;
  function retryBootReady() {
    if (retryNativeBootReady !== retryBootReady) return;
    if (!originalView()) {
      retryNativeBootReady = undefined;
      return;
    }
    if (!eligible()) return;
    cancelNativeBootReady = nativeBenchmark.afterFrames(
      kind,
      {},
      () => {
        if (
          retryNativeBootReady !== retryBootReady ||
          !originalView() ||
          !eligible()
        )
          return false;
        const view = document.querySelector(
          startupProjectId ? ".workspace-library" : ".project-launcher",
        );
        return !!view?.getClientRects().length;
      },
      () => {
        if (retryNativeBootReady !== retryBootReady) return;
        retryNativeBootReady = undefined;
        // A transient state may have rearmed while this receipt was pending.
        // The successful receipt completes this boot and cancels that attempt.
        cancelNativeBootReady?.();
        cancelNativeBootReady = undefined;
      },
    );
  }
  retryNativeBootReady = retryBootReady;
  retryBootReady();
}
function readRecentProjects(): RecentProject[] {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem("openfilm.recentProjects.v1") ?? "[]",
    );
    return Array.isArray(value)
      ? value
          .filter(
            (item): item is RecentProject =>
              !!item &&
              typeof item.path === "string" &&
              typeof item.title === "string" &&
              typeof item.openedAt === "string",
          )
          .slice(0, 10)
          .map((item) => ({ ...item, status: "unchecked" }))
      : [];
  } catch {
    return [];
  }
}
let recentCheck: AbortController | undefined;
function cancelRecentCheck() {
  recentCheck?.abort();
  recentCheck = undefined;
}
watch(
  loading,
  (starting) => {
    if (starting) cancelRecentCheck();
  },
  { flush: "sync" },
);
onUnmounted(cancelRecentCheck);
async function refreshRecents() {
  cancelRecentCheck();
  if (nativeDisposed || project.value || !recentProjects.value.length) return;
  // Availability is advisory. Opening a row still performs the normal checks,
  // even if a slow or disconnected volume has not answered yet.
  recentProjects.value = recentProjects.value.map((item) => ({
    ...item,
    status: "unchecked",
  }));
  const controller = new AbortController();
  recentCheck = controller;
  try {
    const result = await api.projectAvailability(
      recentProjects.value.map((item) => item.path),
      controller.signal,
    );
    if (controller.signal.aborted || nativeDisposed || project.value) return;
    recentProjects.value = recentProjects.value.map((item) => ({
      ...item,
      status:
        result.projects.find((entry) => entry.path === item.path)?.status ??
        "unchecked",
    }));
  } catch {
    /* A stored project can still be opened explicitly. */
  } finally {
    if (recentCheck === controller) recentCheck = undefined;
  }
}
function rememberProject() {
  if (!project.value || !projectPath.value) return;
  recentProjects.value = [
    {
      path: projectPath.value,
      title: project.value.title,
      openedAt: new Date().toISOString(),
      status: "available" as const,
    },
    ...recentProjects.value.filter((item) => item.path !== projectPath.value),
  ].slice(0, 10);
  try {
    localStorage.setItem(
      "openfilm.recentProjects.v1",
      JSON.stringify(recentProjects.value),
    );
  } catch {
    /* Opening does not depend on preference storage. */
  }
}
async function resetProjectView() {
  cancelRecentCheck();
  outputQuality.value = "standard";
  statusGeneration += 1;
  resetJobView();
  assets.value = [];
  total.value = 0;
  librarySummary.value = { total: 0, images: 0, videos: 0, audio: 0 };
  resetAssetPagination();
  assetCache.value = Object.create(null);
  mediaStatus.value = null;
  relinkOpen.value = false;
  sourceVersion.value += 1;
  selectedAssetId.value = "";
  categoryDirty.value = false;
  scenePlannerOpen.value = false;
  scenePlanDraftPresent.value = false;
  groupSelection.value = null;
  libraryFilter.value = "all";
  libraryView.value = "all";
  search.value = "";
  stateFilter.value = "";
  mediaFilter.value = "";
  events.value = [];
  duplicates.value = [];
  analyzed.value = false;
  activeStoryId.value = "";
  activeCompositionId.value = "";
  beatDirty.value = false;
  previewVersion.value = 0;
  previewStale.value = false;
  clearExport();
  await refreshProject();
  storyTitle.value = project.value?.title ?? "";
  storyTemplate.value = project.value?.filmSettings?.templateId ?? "blank";
  storyArc.value = storyTemplate.value;
  storyTimingEdited.value = false;
  storyCustomOutline.value = "";
  storyCreateAttempted.value = false;
  targetDuration.value = project.value?.filmSettings?.targetDuration ?? 120;
  maxDuration.value = project.value?.filmSettings?.maxDuration ?? 180;
  await refreshInitialMedia();
  restoreWorkspace(project.value?.id);
  await restoreScriptReviewTarget();
  rememberProject();
  await restoreNativeDrafts();
}
async function createFilm(value: FilmCreation) {
  if (analysisRecoveryPending.value || !(await flushProjectPending())) return;
  const created = await run("creatingProject", async () => {
    await api.createProject(value);
    await resetProjectView();
    importOpen.value = true;
  });
  if (created) await focusWorkspaceMain(true);
}
async function openProject(path: string) {
  if (analysisRecoveryPending.value || !(await flushProjectPending())) return;
  const opened = await run("openingProject", async () => {
    await post("/project/open", { path });
    await resetProjectView();
  });
  if (opened) await focusWorkspaceMain();
}
async function beginImport(folder: string, previews?: ImportPreviewOptions) {
  if (relinkBusy.value || !folder.trim()) return;
  await run("startingImport", async () => {
    const { jobId } = await post<{ jobId: string }>("/import", {
      ...previews,
      folder: folder.trim(),
    });
    await importStarted(jobId);
  });
}
async function importStarted(jobId: string) {
  importCompletion.value = null;
  pendingImportCompletion.value = null;
  startedImportJobIds.add(jobId);
  await refreshJobs();
  importOpen.value = false;
  notice.value = message("feedback.importStarted");
}
async function importFiles(paths: string[], previews?: ImportPreviewOptions) {
  if (relinkBusy.value || !paths.length) return;
  await run("startingImport", async () => {
    const { jobId } = await api.importFiles(paths, previews);
    await importStarted(jobId);
  });
}
async function uploadFiles(files: File[], previews?: ImportPreviewOptions) {
  if (busy.value || relinkBusy.value || !files.length) return;
  uploadController = new AbortController();
  uploading.value = true;
  uploadProgress.value = {
    completed: 0,
    total: files.length,
    bytesUploaded: 0,
    totalBytes: files.reduce((total, file) => total + file.size, 0),
  };
  await run("uploadingFiles", async () => {
    try {
      const { jobId } = await api.uploadFiles(files, {
        ...previews,
        signal: uploadController!.signal,
        onProgress: (progress) => {
          uploadProgress.value = progress;
        },
      });
      await importStarted(jobId);
    } finally {
      uploading.value = false;
      uploadProgress.value = undefined;
      uploadController = undefined;
    }
  });
}
async function flushPending(preparingScriptReview = false) {
  if (graphBeatSaveTask) await graphBeatSaveTask;
  const review = !preparingScriptReview && flushStoryReview();
  if (review && !(await review)) return false;
  if (categoryDirty.value && !(await saveCategories())) return false;
  if (!(await flushEditor())) return false;
  return beatDirty.value ? saveBeat() : true;
}
async function flushProjectPending(preserveVariantPreview = false) {
  pauseRenderedPlayer();
  if (
    !preserveVariantPreview &&
    (projectVersionsPanel.value || creativeVariantComparisonModal.value) &&
    !(await stopComparisonPreviews())
  )
    return false;
  if (scenePlanDraftPresent.value) {
    error.value = { uiKey: "scenePlan.draftPending" };
    return false;
  }
  return flushPending();
}
function flushProjectPendingForVariantPreview() {
  return flushProjectPending(true);
}
async function acceptScenePlan(plan: ScenePlan) {
  const accepted = await api.acceptScenePlan(plan);
  // Creation is acknowledged. Publish it before any fallible follow-up read,
  // preserving other films and the user's project settings.
  projectMutationVersion++;
  if (project.value)
    project.value = {
      ...project.value,
      stories: [
        ...project.value.stories.filter(
          (story) => story.id !== accepted.story.id,
        ),
        accepted.story,
      ],
      timelines: [
        ...project.value.timelines.filter(
          (film) => film.id !== accepted.composition.id,
        ),
        accepted.composition,
      ],
    };
  activeStoryId.value = accepted.story.id;
  activeBeatIndex.value = 0;
  activeCompositionId.value = accepted.composition.id;
  previewVersion.value = 0;
  previewStale.value = false;
  clearExport();
  hydrateBeat();
  // Follow-up failures do not invite another create request.
  try {
    await loadCandidates();
  } catch (cause) {
    error.value = cause;
  }
}
async function handleRoughCutAdopted(compositionId: string) {
  try {
    await refreshProject();
    if (compositionId) {
      activeCompositionId.value = compositionId;
      await setWorkspace("edit");
    }
  } catch (cause) {
    error.value = cause;
  }
}
async function openScenePlanner() {
  if (busy.value || relinkBusy.value || !(await flushPending())) return;
  scenePlannerOpen.value = true;
  storyCreateOpen.value = false;
}
function scenePlannerWorking(working: boolean) {
  busy.value = working ? "planningStory" : "";
}
async function changeFilmLocale(locale: FilmLocale) {
  if (locale === project.value?.projectContentLocale || !(await flushPending()))
    return;
  await run("savingFilmLanguage", async () => {
    await api.updateProject({ projectContentLocale: locale });
    await refreshProject();
    await timelineEditor.value?.reload();
    hydrateBeat();
    notice.value = message("feedback.filmLanguageSaved");
  });
}
const cutDeskTimebaseRequest = ref<{
  projectId: string;
  generation: number;
  epoch: number;
} | null>(null);
const cutDeskTimebaseIssue = ref<{
  projectId: string;
  generation: number;
  cause: unknown;
} | null>(null);
let cutDeskTimebaseEpoch = 0;
const cutDeskTimebasePending = computed(
  () =>
    cutDeskTimebaseRequest.value?.projectId === project.value?.id &&
    cutDeskTimebaseRequest.value?.generation === projectGeneration.value,
);
const cutDeskTimebaseError = computed(() =>
  cutDeskTimebaseIssue.value?.projectId === project.value?.id &&
  cutDeskTimebaseIssue.value?.generation === projectGeneration.value
    ? uiMessage(cutDeskTimebaseIssue.value.cause)
    : "",
);
async function changeCutDeskTimebase(timebase: ProjectTimebaseV1) {
  if (
    !project.value ||
    busy.value ||
    relinkBusy.value ||
    analysisRecoveryPending.value ||
    cutDeskTimebasePending.value
  )
    return;
  const owner = {
    projectId: project.value.id,
    generation: projectGeneration.value,
    epoch: ++cutDeskTimebaseEpoch,
  };
  cutDeskTimebaseRequest.value = owner;
  cutDeskTimebaseIssue.value = null;
  error.value = "";
  try {
    await changeProjectTimebase(timebase);
    if (
      project.value?.id === owner.projectId &&
      projectGeneration.value === owner.generation &&
      error.value
    )
      cutDeskTimebaseIssue.value = { ...owner, cause: error.value };
  } finally {
    if (cutDeskTimebaseRequest.value?.epoch === owner.epoch)
      cutDeskTimebaseRequest.value = null;
  }
}
async function changeProjectTimebase(
  timebase: ProjectTimebaseV1,
): Promise<void> {
  if (
    !project.value ||
    busy.value ||
    relinkBusy.value ||
    analysisRecoveryPending.value
  )
    return;
  const owner = project.value.id;
  const generation = projectGeneration.value;
  const owned = () =>
    project.value?.id === owner && projectGeneration.value === generation;
  const choice = sameRateDropFrameChoice(project.value.settings);
  if (
    !choice ||
    choice.version !== timebase.version ||
    choice.rateNumerator !== timebase.rateNumerator ||
    choice.rateDenominator !== timebase.rateDenominator ||
    choice.dropFrame !== timebase.dropFrame
  )
    return;
  if (!(await flushProjectPending()) || !owned()) return;
  await run("savingProjectTimebase", async () => {
    try {
      const revision = await api.projectVersionRevision();
      if (!owned()) return;
      if (revision.projectId !== owner)
        throw { code: "project.timebaseConflict" };
      await api.updateProjectTimebase({
        projectId: owner,
        baseRevision: revision.revision,
        timebase,
      });
      if (!owned()) return;
      projectMutationVersion++;
      if (!(await refreshProject(owned, owner)) && owned())
        throw { code: "project.timebaseConflict" };
    } catch (cause) {
      if (owned()) throw cause;
    }
  });
}
async function selectLibraryFilter(value: typeof libraryFilter.value) {
  libraryFilter.value = value;
  libraryView.value =
    value === "events" || value === "duplicates" ? value : "all";
  groupSelection.value = null;
  resetAssetPagination();
  stateFilter.value = value === "favorite" || value === "rejected" ? value : "";
  if (value === "events" || value === "duplicates") {
    if (!analyzed.value) await analyze();
  } else
    await run("findingMedia", async () => {
      await reloadAssets();
    });
}
const workflowSteps = computed<WorkflowStep[]>(() => {
  const hasMedia = (mediaStatus.value?.assets.length ?? total.value) > 0;
  const hasStory = !!project.value?.stories.length;
  const hasEdit = !!activeComposition.value?.tracks.some(
    (track) => track.clips.length,
  );
  const complete = {
    media: hasMedia,
    organize: analyzed.value || hasStory,
    story: hasStory,
    edit: hasEdit,
    export: !!exportPath.value && !exportStale.value,
  };
  const current =
    tab.value === "library"
      ? hasMedia && !importOpen.value
        ? "organize"
        : "media"
      : tab.value;
  return (["media", "organize", "story", "edit", "export"] as const).map(
    (id) => ({
      id,
      state:
        id === "media" && (missingCount.value || inaccessibleCount.value)
          ? "attention"
          : id === current
            ? "current"
            : complete[id]
              ? "complete"
              : "not-started",
    }),
  );
});
async function navigateWorkflow(id: WorkflowStep["id"]) {
  if (id === "media" || id === "organize") {
    await changeTab("library");
    if (tab.value !== "library") return;
    if (id === "media") importOpen.value = true;
    else {
      importCompletion.value = null;
      importOpen.value = false;
      await selectLibraryFilter("events");
    }
  } else await changeTab(id);
}
function resetJobView() {
  jobsGeneration += 1;
  jobs.value = [];
  startedImportJobIds.clear();
  importCompletion.value = null;
  pendingImportCompletion.value = null;
  analysisRecovery.value = EMPTY_ANALYSIS_RECOVERY;
  lastJobSignature = "";
  pendingMediaRefresh = undefined;
  mediaRefreshOwner = undefined;
}
function publishImportCompletion(projectId: string) {
  const pending = pendingImportCompletion.value;
  if (
    !pending ||
    pending.projectId !== projectId ||
    project.value?.id !== projectId ||
    pendingMediaRefresh?.projectId === projectId
  )
    return;
  importCompletion.value = pending;
  pendingImportCompletion.value = null;
}
function queueMediaRefresh(projectId: string, checkStatus: boolean) {
  // Object identity is the refresh token. A new import cannot be acknowledged
  // by an older in-flight scan; ordinary jobs polling does not invalidate it.
  pendingMediaRefresh = {
    projectId,
    checkStatus:
      checkStatus ||
      (pendingMediaRefresh?.projectId === projectId &&
        pendingMediaRefresh.checkStatus),
  };
}
async function refreshPendingMedia(includeProject = true) {
  const pending = pendingMediaRefresh;
  if (
    !pending ||
    project.value?.id !== pending.projectId ||
    mediaRefreshOwner?.pending.projectId === pending.projectId
  )
    return;
  const owned = () =>
    pendingMediaRefresh === pending && project.value?.id === pending.projectId;
  // Reserve the owner before any injected I/O can run or throw synchronously.
  const completion = Promise.resolve().then(async () => {
    try {
      if ((await reloadAssets()) !== true) return;
      if (!owned()) return;
      if (includeProject && (await refreshProject(owned)) !== true) return;
      if (!owned()) return;
      if (pending.checkStatus && !(await checkMediaStatus())) return;
      if (owned()) pendingMediaRefresh = undefined;
    } finally {
      if (mediaRefreshOwner?.pending === pending) mediaRefreshOwner = undefined;
    }
  });
  mediaRefreshOwner = { pending, completion };
  await completion;
}
async function refreshInitialJobs() {
  try {
    await refreshJobs(false);
  } catch {
    // Activity is retried by polling; a transient failure must not prevent the
    // initial media reads from replacing another project's Library.
  }
}
async function refreshInitialMedia() {
  const projectId = project.value?.id;
  if (!projectId) return;
  // These are the normal startup reads, not a supplemental scan. Retain their
  // token if even the inline media-status request fails, including with no jobs.
  queueMediaRefresh(projectId, true);
  await refreshInitialJobs();
  const active = mediaRefreshOwner;
  if (active?.pending.projectId === projectId) await active.completion;
  if (project.value?.id === projectId) await refreshPendingMedia(false);
}
async function refreshJobs(refreshImportedMedia = true) {
  const generation = ++jobsGeneration;
  const projectId = project.value?.id;
  const result = await api.jobs();
  if (generation === jobsGeneration && project.value?.id === projectId) {
    const prior = new Map(jobs.value.map((job) => [job.id, job]));
    const completion = projectId
      ? transitionedImportCompletion(result.jobs, prior, projectId)
      : undefined;
    if (completion) pendingImportCompletion.value = completion;
    const newlyImported = result.jobs.some(
      (job) =>
        job.type === "import" &&
        ["completed", "failed", "cancelled"].includes(job.status) &&
        prior.get(job.id)?.status !== job.status,
    );
    if (newlyImported && projectId) queueMediaRefresh(projectId, true);
    // Activity and cancellation evidence are independent of derived reads.
    // Keep failed refreshes pending rather than withholding fresh job status.
    publishJobs(result.jobs);
    analysisRecovery.value =
      result.analysisRecovery && Object.keys(result.analysisRecovery).length
        ? result.analysisRecovery
        : EMPTY_ANALYSIS_RECOVERY;
    // A fast review can finish after the panel's first suggestions read.
    // Once Activity publishes completion, later polls see no transition.
    if (
      result.jobs.some(
        (job) =>
          job.type === "scene-script-review" &&
          job.status === "completed" &&
          prior.get(job.id)?.status !== "completed" &&
          job.storyId === activeStory.value?.id &&
          job.beatId === activeBeat.value?.id,
      )
    )
      void storyScriptReview.value?.refresh?.();
    if (refreshImportedMedia) {
      try {
        await refreshPendingMedia();
      } catch {
        // The valid jobs snapshot still belongs to this request; polling retries
        // its pending media refresh without replacing a render/cancel result.
      }
    }
    if (projectId) publishImportCompletion(projectId);
  }
  return project.value?.id === projectId ? result.jobs : undefined;
}
async function pollJobs() {
  // Closing checks jobs explicitly. The server may already have released
  // the project while the close response is still in transit.
  if (!project.value || polling || busy.value === "closingProject") return;
  const generation = ++jobsGeneration;
  const projectId = project.value.id;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  polling = true;
  try {
    const result = await api.jobs(controller.signal);
    if (generation !== jobsGeneration || project.value?.id !== projectId)
      return;
    const prior = new Map(jobs.value.map((job) => [job.id, job]));
    const changed = (job: Job) => {
      const previous = prior.get(job.id);
      return (
        !previous ||
        previous.status !== job.status ||
        previous.progress !== job.progress
      );
    };
    const importChanged = result.jobs.some(
      (job) => job.type === "import" && changed(job),
    );
    const importCompletionTransition = transitionedImportCompletion(
      result.jobs,
      prior,
      projectId,
    );
    if (importCompletionTransition)
      pendingImportCompletion.value = importCompletionTransition;
    const newlyImported = result.jobs.some(
      (job) =>
        job.type === "import" &&
        ["completed", "failed", "cancelled"].includes(job.status) &&
        prior.get(job.id)?.status !== job.status,
    );
    const renderChanged = result.jobs.some(
      (job) =>
        job.type === "render" &&
        ["completed", "failed", "cancelled"].includes(job.status) &&
        prior.has(job.id) &&
        prior.get(job.id)?.status !== job.status,
    );
    const scriptReviewChanged = result.jobs.some(
      (job) => job.type === "scene-script-review" && changed(job),
    );
    if (importChanged || renderChanged)
      queueMediaRefresh(projectId, newlyImported);
    publishJobs(result.jobs);
    analysisRecovery.value =
      result.analysisRecovery && Object.keys(result.analysisRecovery).length
        ? result.analysisRecovery
        : EMPTY_ANALYSIS_RECOVERY;
    const signature = result.jobs
      .map((job) => `${job.id}:${job.status}:${job.progress}`)
      .join("|");
    if (signature !== lastJobSignature) {
      lastJobSignature = signature;
      if (scriptReviewChanged) await storyScriptReview.value?.refresh();
    }
    // Pending derived reads survive unchanged jobs/signatures and own their
    // project/token separately from publication of newer Activity snapshots.
    await refreshPendingMedia();
    publishImportCompletion(projectId);
  } catch {
    /* A transient disconnect must not replace an in-progress edit. */
  } finally {
    clearTimeout(timeout);
    polling = false;
  }
}

function addCategory() {
  if (busy.value || relinkBusy.value) return;
  categoryDraft.value = [...categoryDraft.value, ""];
  categoryDirty.value = true;
}
function removeCategory(index: number) {
  if (busy.value || relinkBusy.value) return;
  categoryDraft.value = categoryDraft.value.filter(
    (_, position) => position !== index,
  );
  categoryDirty.value = true;
}
async function saveCategories(): Promise<boolean> {
  if (!categoryDirty.value) return true;
  const asset = selectedAsset.value;
  if (!asset || busy.value || relinkBusy.value) return false;
  const draft = [...categoryDraft.value];
  const projectId = project.value?.id;
  if (draft.some((category) => !category.trim())) {
    error.value = { uiKey: "scenePlan.categoryRequired" };
    return false;
  }
  // A category is an opaque user-authored string, not delimiter-separated text.
  // Preserve punctuation, line endings, whitespace, order and duplicates exactly.
  const savedSignature = JSON.stringify(draft);
  const tags = draft;
  const saved = await run("savingSelection", async () => {
    const result = await patch<{ asset: MediaAsset }>(
      `/assets/${encodeURIComponent(asset.id)}`,
      { tags },
    );
    if (project.value?.id !== projectId) return;
    cacheAssets([result.asset], true);
    assets.value = assets.value.map((item) =>
      item.id === asset.id ? result.asset : item,
    );
    if (
      selectedAssetId.value === asset.id &&
      JSON.stringify(categoryDraft.value) === savedSignature
    ) {
      categoryDraft.value = [...result.asset.tags];
      categoryDirty.value = false;
      notice.value = { uiKey: "scenePlan.categoriesSaved" };
    }
  });
  return saved && !categoryDirty.value;
}
async function closeInspector() {
  if (busy.value || (categoryDirty.value && !(await saveCategories()))) return;
  selectedAssetId.value = "";
}
async function toggleAsset(asset: MediaAsset, key: AssetState) {
  await run("savingSelection", async () => {
    const result = await patch<{ asset: MediaAsset }>(
      `/assets/${encodeURIComponent(asset.id)}`,
      { state: { [key]: !(assetCache.value[asset.id] ?? asset).state[key] } },
    );
    cacheAssets([result.asset], true);
    assets.value = assets.value.map((item) =>
      item.id === asset.id ? result.asset : item,
    );
    if (stateFilter.value) await reloadAssets();
  });
}
async function rateAsset(asset: MediaAsset, rating: number) {
  await run("savingRating", async () => {
    const result = await patch<{ asset: MediaAsset }>(
      `/assets/${encodeURIComponent(asset.id)}`,
      { rating },
    );
    cacheAssets([result.asset], true);
    assets.value = assets.value.map((item) =>
      item.id === asset.id ? result.asset : item,
    );
  });
}
async function applyFilters() {
  resetAssetPagination();
  groupSelection.value = null;
  await run("findingMedia", async () => {
    await reloadAssets();
  });
}
async function clearLibraryFilters() {
  if (busy.value || relinkBusy.value) return;
  search.value = "";
  mediaFilter.value = "";
  await selectLibraryFilter("all");
  await nextTick();
  document.getElementById("library-search")?.focus();
}
async function changePage(direction: number) {
  offset.value = Math.max(0, offset.value + direction * pageSize);
  await run("loadingMedia", async () => {
    await reloadAssets();
  });
}
async function analyze() {
  await run("findingMoments", async () => {
    const result = await api.analyze();
    events.value = result.events;
    duplicates.value = result.duplicates;
    analyzed.value = true;
    notice.value = message("feedback.organized");
  });
}
async function openGroup(group: {
  title: string;
  assetIds: string[];
  kind?: "exact" | "perceptual";
  index?: number;
}) {
  groupSelection.value = group;
  resetAssetPagination();
  await run("openingMoment", async () => {
    await reloadAssets();
  });
}
async function createStory() {
  if (busy.value || relinkBusy.value) return;
  storyCreateAttempted.value = true;
  const invalidField = storyTitleInvalid.value
    ? "story-title"
    : storyTargetInvalid.value
      ? "target-duration"
      : storyMaximumInvalid.value
        ? "max-duration"
        : storyOutlineInvalid.value
          ? "story-custom-outline"
          : null;
  if (invalidField) {
    await nextTick();
    storyCreateForm.value
      ?.querySelector<HTMLElement>(`[name="${invalidField}"]`)
      ?.focus();
    return;
  }
  if (!(await flushPending())) return;
  await run("planningStory", async () => {
    const { story } = await api.createStory({
      title: storyTitle.value.trim(),
      template: storyArc.value,
      targetDuration: Number(targetDuration.value),
      maxDuration: Number(maxDuration.value),
      ...(storyArc.value === "custom-outline"
        ? { customOutline: [...customOutline.value] }
        : {}),
      ...(storyScope.value === "page"
        ? { assetIds: assets.value.map((asset) => asset.id) }
        : {}),
    });
    await refreshProject();
    activeStoryId.value = story.id;
    activeBeatIndex.value = 0;
    storyPerspective.value = "graph";
    storyCreateOpen.value = false;
    storyCreateAttempted.value = false;
    await setWorkspace("story");
    await nextTick();
    document.getElementById("story-tab-graph")?.focus();
  });
}
async function openStoryCreate() {
  if (busy.value || relinkBusy.value || !(await flushPending())) return;
  storyCreateOrigin =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  storyCreateOpen.value = true;
  await nextTick();
  storyCreateForm.value
    ?.querySelector<HTMLInputElement>('[name="story-title"]')
    ?.focus();
}
async function closeStoryCreate() {
  if (busy.value) return;
  storyCreateOpen.value = false;
  await nextTick();
  (storyCreateOrigin?.isConnected
    ? storyCreateOrigin
    : storyCreateButton.value
  )?.focus();
}
function toggleStoryCreate() {
  if (storyCreateOpen.value) void closeStoryCreate();
  else void openStoryCreate();
}
// Outline, Storyboard and composition hydration can request the same IDs
// concurrently. Share only unfinished reads within the current project.
const storyAssetReads = new Map<string, Promise<void>>();
let storyAssetController = new AbortController();
function resetStoryAssetReads() {
  storyAssetController.abort();
  storyAssetController = new AbortController();
  storyAssetReads.clear();
}
watch(
  [
    () => project.value?.id,
    projectPath,
    projectGeneration,
    sourceVersion,
    assetCache,
  ],
  resetStoryAssetReads,
  { flush: "sync" },
);
onUnmounted(resetStoryAssetReads);

const candidatePage = computed(() => {
  if (
    !project.value ||
    tab.value !== "story" ||
    storyPerspective.value !== "outline" ||
    !activeBeat.value
  )
    return;
  return {
    generation: projectGeneration.value,
    source: sourceVersion.value,
    ids: [
      ...candidateIds.value.slice(
        candidateOffset.value,
        candidateOffset.value + 24,
      ),
      ...beatDraft.value.selectedAssetIds,
    ],
  };
});
async function loadCandidates() {
  const page = candidatePage.value;
  if (page) await loadAssetIds(page.ids, () => page === candidatePage.value);
}
async function loadAssetIds(
  requested: string[],
  relevant: () => boolean = () => true,
) {
  if (!project.value) return;
  const { signal } = storyAssetController;
  const ids = [...new Set(requested)].filter((id) => !assetCache.value[id]);
  for (let index = 0; index < ids.length; index += 200) {
    if (signal.aborted || !relevant()) return;
    const batch = ids.slice(index, index + 200);
    const reads = new Map<Promise<void>, string[]>();
    const missing = new Set<string>();
    for (const id of batch) {
      if (assetCache.value[id]) continue;
      const read = storyAssetReads.get(id);
      if (!read) missing.add(id);
      else {
        const shared = reads.get(read);
        if (shared) shared.push(id);
        else reads.set(read, [id]);
      }
    }
    if (missing.size) {
      const read = Promise.resolve()
        .then(async () => {
          if (signal.aborted) return;
          const result = await api.assets(
            new URLSearchParams({
              ids: [...missing].join(","),
              limit: String(missing.size),
            }),
            signal,
          );
          if (!signal.aborted) {
            // A rating, relink or other response published since the request wins.
            cacheAssets(
              result.assets.filter(
                (asset) => missing.has(asset.id) && !assetCache.value[asset.id],
              ),
            );
          }
        })
        .finally(() => {
          if (!signal.aborted)
            for (const id of missing) storyAssetReads.delete(id);
        });
      for (const id of missing) storyAssetReads.set(id, read);
      reads.set(read, [...missing]);
    }
    // A failed shared read matters only for the IDs this caller still needs.
    // A newer mutation can satisfy them while another batch is pending.
    await Promise.all(
      [...reads].map(([read, needed]) =>
        read.catch((cause) => {
          if (
            !signal.aborted &&
            relevant() &&
            needed.some((id) => !assetCache.value[id])
          )
            throw cause;
        }),
      ),
    );
  }
}
function hydrateBeat() {
  storyReviewPendingCount.value = 0;
  const beat = activeBeat.value;
  beatDraft.value = {
    title: beat?.title ?? "",
    intent: beat?.intent ?? "",
    targetDuration: beat?.targetDuration ?? 0,
    selectedAssetIds: [...(beat?.selectedAssetIds ?? [])],
    narration: beat?.script?.narration ?? "",
    visualDirection: beat?.script?.visualDirection ?? "",
    constraints: JSON.parse(
      JSON.stringify(beat?.constraints ?? []),
    ) as StoryConstraint[],
  };
  beatDirty.value = false;
  candidateOffset.value = 0;
}
async function restoreScriptReviewTarget() {
  if (!project.value) return;
  try {
    const raw = localStorage.getItem(scriptAcceptanceKey(project.value.id));
    if (!raw) return;
    const value = JSON.parse(raw) as { storyId?: string; beatId?: string };
    const story = project.value.stories.find(
      (item) => item.id === value.storyId,
    );
    const beatIndex =
      story?.beats.findIndex((beat) => beat.id === value.beatId) ?? -1;
    if (!story || beatIndex < 0) return;
    activeStoryId.value = story.id;
    activeBeatIndex.value = beatIndex;
    await setWorkspace("story");
  } catch {
    /* Invalid browser recovery data never changes saved Story text. */
  }
}
function scriptReviewAccepted(story: Story) {
  if (!project.value?.stories.some((item) => item.id === story.id)) return;
  projectMutationVersion++;
  project.value = {
    ...project.value,
    stories: project.value.stories.map((item) =>
      item.id === story.id ? story : item,
    ),
  };
  if (activeStory.value?.id === story.id && !beatDirty.value) hydrateBeat();
}
watch(
  [
    () => project.value?.id,
    () => activeStory.value?.id,
    () => activeBeat.value?.id,
  ],
  () => hydrateBeat(),
);
watch(candidatePage, async (page) => {
  try {
    await loadCandidates();
  } catch (cause) {
    if (page === candidatePage.value) error.value = cause;
  }
});
watch(
  () =>
    tab.value === "story" &&
    storyPerspective.value === "storyboard" &&
    activeStory.value
      ? {
          generation: projectGeneration.value,
          source: sourceVersion.value,
          ids: activeStory.value.beats.flatMap(
            (beat) => beat.selectedAssetIds ?? [],
          ),
        }
      : undefined,
  async (page, _, onCleanup) => {
    if (!page) return;
    let current = true;
    onCleanup(() => {
      current = false;
    });
    try {
      await loadAssetIds(page.ids, () => current);
    } catch (cause) {
      if (current) error.value = cause;
    }
  },
);
function chooseCandidate(asset: MediaAsset) {
  if (
    busy.value ||
    relinkBusy.value ||
    storyReviewBusy.value ||
    storyReviewPending.value
  )
    return;
  if (asset.state.rejected) {
    error.value = message("feedback.restoreFirst");
    return;
  }
  const selected = beatDraft.value.selectedAssetIds;
  beatDraft.value.selectedAssetIds = selected.includes(asset.id)
    ? selected.filter((id) => id !== asset.id)
    : [...selected, asset.id];
  beatDirty.value = true;
}
async function changeStory(event: globalThis.Event) {
  const select = event.target as HTMLSelectElement;
  const next = select.value;
  select.value = activeStory.value?.id ?? "";
  if (busy.value || relinkBusy.value || !(await flushPending())) return;
  activeStoryId.value = next;
  activeBeatIndex.value = 0;
}
async function refreshSuggestions() {
  const storyId = activeStory.value?.id;
  const beatId = activeBeat.value?.id;
  if (!storyId || !beatId || !(await flushPending())) return;
  await run("refreshingSuggestions", async () => {
    await api.refreshSuggestions(storyId, beatId);
    await refreshProject();
    hydrateBeat();
    await loadCandidates();
    await timelineEditor.value?.reload();
    notice.value = message("feedback.suggestionsRefreshed");
  });
}
async function saveBeat(
  refreshOnEntry: typeof timelineEditor.value = null,
): Promise<boolean> {
  if (!(await flushEditor())) return false;
  const story = activeStory.value;
  const beat = activeBeat.value;
  if (!story || !beat) return true;
  const draft = {
    ...beatDraft.value,
    selectedAssetIds: [...beatDraft.value.selectedAssetIds],
  };
  const savedSignature = JSON.stringify(draft);
  if (!draft.title.trim() || !(draft.targetDuration > 0)) {
    error.value = message("feedback.beatInvalid");
    return false;
  }
  const saved = await run("savingBeat", async () => {
    const updated: StoryBeat = {
      ...beat,
      title: draft.title.trim(),
      intent: draft.intent.trim(),
      targetDuration: Number(draft.targetDuration),
      selectedAssetIds: draft.selectedAssetIds,
      constraints: JSON.parse(
        JSON.stringify(draft.constraints),
      ) as StoryConstraint[],
      ...(beat.script || draft.narration || draft.visualDirection
        ? {
            script: {
              narration: draft.narration,
              visualDirection: draft.visualDirection,
            },
          }
        : {}),
    };
    const beats = story.beats.map((item) =>
      item.id === beat.id ? updated : item,
    );
    await patch<{ story: Story }>(`/stories/${encodeURIComponent(story.id)}`, {
      beats,
    });
    await refreshProject();
    const unchanged = () =>
      activeStory.value?.id === story.id &&
      activeBeat.value?.id === beat.id &&
      JSON.stringify(beatDraft.value) === savedSignature;
    const editor = timelineEditor.value;
    // Keep the normal hidden refresh when typing continued during the save,
    // or if recovery, a replaced editor or another action owns this read.
    if (
      editor &&
      (editor !== refreshOnEntry ||
        !editor.saved ||
        editor.hasPending ||
        !unchanged())
    )
      await editor.reload();
    if (unchanged()) {
      beatDirty.value = false;
      notice.value = message("feedback.beatSaved");
    }
  });
  return saved && !beatDirty.value;
}
async function compose() {
  const review = flushStoryReview();
  if (review && !(await review)) return;
  if (!(await flushEditor())) return;
  const story = activeStory.value;
  if (!story) return;
  if (beatDirty.value) {
    error.value = message("feedback.saveBeat");
    return;
  }
  const composed = await run("composingFilm", async () => {
    const { composition } = await api.compose(story.id);
    // Creation is committed. Keep its acknowledged film available even if
    // subsequent project/cache reads fail; retrying those must not create it again.
    if (project.value)
      project.value = {
        ...project.value,
        timelines: [
          ...project.value.timelines.filter(
            (film) => film.id !== composition.id,
          ),
          composition,
        ],
      };
    activeCompositionId.value = composition.id;
    clearExport();
    try {
      await refreshProject();
    } catch (cause) {
      error.value = cause;
    }
    previewVersion.value = 0;
    const ids = [
      ...new Set(
        composition.tracks.flatMap((track) =>
          track.clips.map((clip) => clip.assetId),
        ),
      ),
    ];
    try {
      await loadAssetIds(ids);
    } catch (cause) {
      error.value = cause;
    }
  });
  if (composed) {
    if (tab.value === "edit") editorMountRequested.value = true;
    else await changeTab("edit");
  }
}
function changeOutputLook(look: FilmLook | undefined) {
  if (busy.value) return;
  lookOverride.value = look ? { ...look } : undefined;
  editorEdited();
}
function changeOutputQuality(quality: "standard" | "high-detail") {
  if (busy.value || !["standard", "high-detail"].includes(quality)) return;
  if (outputQuality.value === quality) return;
  outputQuality.value = quality;
  editorEdited();
}
function changeOutputCaptionTrack(captionTrackId: string | null | undefined) {
  if (busy.value) return;
  outputCaptionTrackId.value = captionTrackId;
  editorEdited();
}
async function renderPreview() {
  if (!(await flushPending())) return;
  const renderingLook = lookOverride.value
    ? { ...lookOverride.value }
    : undefined;
  const renderingEdit = editSerial;
  const renderingQuality = outputQuality.value;
  const renderingProject = project.value?.id;
  const composition = activeComposition.value;
  if (!composition) return;
  await run("renderingPreview", async () => {
    renderCancellationRequested.value = null;
    try {
      await post<{ path: string }>("/render", {
        compositionId: composition.id,
        ...(renderingLook ? { lookOverride: renderingLook } : {}),
        quality: renderingQuality,
        ...(outputCaptionTrackId.value !== undefined
          ? { captionTrackId: outputCaptionTrackId.value }
          : {}),
      });
    } catch (cause) {
      let renderJobs: Job[] | undefined;
      try {
        renderJobs = await refreshJobs();
      } catch {
        /* Preserve the render failure. */
      }
      if (
        renderCancellationRequested.value &&
        project.value?.id === renderingProject &&
        renderJobs?.some(
          (job) =>
            job.id === renderCancellationRequested.value &&
            job.type === "render" &&
            job.status === "cancelled",
        )
      ) {
        notice.value = message("feedback.renderCancelled");
        return;
      }
      throw cause;
    } finally {
      try {
        await refreshJobs();
      } catch {
        /* Polling will retry without replacing the render result. */
      }
    }
    if (
      project.value?.id !== renderingProject ||
      activeComposition.value?.id !== composition.id
    )
      return;
    previewVersion.value = Date.now();
    previewStale.value = renderingEdit !== editSerial;
    showRenderedPreview.value = true;
    notice.value = message("feedback.previewReady");
  });
}
async function exportFilm(
  format: string,
  exportProfile?: ExportProfile,
  confirmCrop = false,
  cropPreviewToken?: string,
) {
  if (!(await flushPending())) return;
  const exportingLook =
    format === "mp4" && lookOverride.value
      ? { ...lookOverride.value }
      : undefined;
  const exportingEdit = editSerial;
  const exportingQuality = outputQuality.value;
  const exportingProject = project.value?.id;
  const composition = activeComposition.value;
  if (!composition) return;
  await run("exportingTimeline", async () => {
    renderCancellationRequested.value = null;
    let result: {
      path: string;
      filename?: string;
      report?: ExportCompatibilityReport;
    };
    try {
      result = await post("/export", {
        format,
        compositionId: composition.id,
        ...(exportingLook ? { lookOverride: exportingLook } : {}),
        ...(format === "mp4" ? { quality: exportingQuality } : {}),
        ...(format === "mp4" && exportProfile ? { exportProfile } : {}),
        ...(format === "mp4" && confirmCrop ? { confirmCrop: true } : {}),
        ...(format === "mp4" && cropPreviewToken ? { cropPreviewToken } : {}),
        ...(format === "mp4" && outputCaptionTrackId.value !== undefined
          ? { captionTrackId: outputCaptionTrackId.value }
          : {}),
      });
    } catch (cause) {
      let renderJobs: Job[] | undefined;
      try {
        renderJobs = await refreshJobs();
      } catch {
        /* Preserve the export result. */
      }
      if (
        renderCancellationRequested.value &&
        project.value?.id === exportingProject &&
        renderJobs?.some(
          (job) =>
            job.id === renderCancellationRequested.value &&
            job.type === "render" &&
            job.status === "cancelled",
        )
      ) {
        notice.value = message("feedback.renderCancelled");
        return;
      }
      throw cause;
    } finally {
      try {
        await refreshJobs();
      } catch {
        /* Polling retries. */
      }
    }
    if (
      project.value?.id !== exportingProject ||
      activeComposition.value?.id !== composition.id
    )
      return;
    exportPath.value = result.path;
    exportFilename.value = result.filename ?? "";
    exportFormat.value = format;
    exportReport.value = result.report;
    exportStale.value = exportingEdit !== editSerial;
    notice.value = message("feedback.exported");
  });
}
function exportProfileBusy(active: boolean) {
  if (active && !busy.value) busy.value = "exportingTimeline";
  else if (!active && busy.value === "exportingTimeline") busy.value = "";
}
async function proxyStorageChanged(projectId: string) {
  if (project.value?.id !== projectId) return;
  sourceVersion.value++;
  try {
    await refreshJobs(false);
  } catch (cause) {
    if (project.value?.id === projectId) error.value = cause;
  }
}
function jobTitle(job: Job): string {
  if (job.type === "proxy") {
    const status =
      job.status === "completed"
        ? "ready"
        : job.status !== "running"
          ? job.status
          : job.proxyCache?.cancelRequestedAt
            ? "cancelling"
            : job.stage === "encoding" || job.stage === "checking"
              ? job.stage
              : "running";
    return `${t("proxyStorage.jobTitle")} · ${t(`proxyStorage.status.${status}`)}`;
  }
  if (job.type === "analysis-run")
    return t(`app.import.analysis.status.${job.status}`);
  if (job.type === "scene-script-review")
    return `${t("scriptReview.jobTitle")} · ${t(`precision.jobStatuses.${job.status}`)}`;
  if (["glossary-review", "language-review"].includes(job.type)) {
    const kind =
      job.type === "glossary-review" ? "glossaryReview" : "languageReview";
    return `${t(`transcript.jobTypes.${kind}`)} · ${t(`precision.jobStatuses.${job.status}`)}`;
  }
  if (job.type === "silence-analysis")
    return `${t("precision.jobTypes.silenceAnalysis")} · ${t(`precision.jobStatuses.${job.status}`)}`;
  if (
    job.type === "transcribe" &&
    job.status === "running" &&
    job.stage &&
    te(`precision.jobStage.${job.stage}`)
  ) {
    const stage = t(`precision.jobStage.${job.stage}`);
    return job.stage === "transcribing"
      ? stage
      : `${t("precision.jobTypes.transcribe")} · ${stage}`;
  }
  if (["transcribe", "waveform", "scenes"].includes(job.type))
    return `${t(`precision.jobTypes.${job.type}`)} · ${t(`precision.jobStatuses.${job.status}`)}`;
  const kind = job.type === "render" ? "render" : "import";
  const status =
    job.status === "completed"
      ? "complete"
      : job.status === "queued" && kind === "import"
        ? "running"
        : job.status;
  return t(`app.activity.${kind}.${status}`);
}
async function cancelJob(job: Job) {
  if (cancellingJobs.value[job.id]) return;
  const cancellingProject = project.value?.id;
  cancellingJobs.value = { ...cancellingJobs.value, [job.id]: true };
  if (job.type === "render") renderCancellationRequested.value = job.id;
  try {
    await post(`/jobs/${encodeURIComponent(job.id)}/cancel`);
    if (project.value?.id !== cancellingProject) return;
    try {
      await refreshJobs();
    } catch {
      /* The cancel was acknowledged; polling will refresh its status. */
    }
  } catch (cause) {
    if (
      project.value?.id === cancellingProject &&
      (job.type !== "render" || renderCancellationRequested.value === job.id)
    ) {
      if (job.type === "render") renderCancellationRequested.value = null;
      error.value = cause;
    }
  } finally {
    cancellingJobs.value = { ...cancellingJobs.value, [job.id]: false };
  }
}
async function recoverAnalysis(job: Job, input: AnalysisRecoveryInput) {
  const projectId = project.value?.id;
  const generation = analysisRecoveryGeneration;
  const current = () =>
    project.value?.id === projectId &&
    analysisRecoveryGeneration === generation;
  const inspected = analysisRecovery.value[job.id];
  if (
    !projectId ||
    busy.value ||
    analysisRecoveryPending.value ||
    input.confirmStopped !== true ||
    !inspected?.manualRecoveryAllowed ||
    inspected.jobId !== job.id ||
    inspected.ownerState === "alive" ||
    inspected.canCancel ||
    inspected.checkpoint !== input.checkpoint ||
    inspected.ownerToken !== input.ownerToken
  )
    return;
  recoveringAnalysisJobs.value = {
    ...recoveringAnalysisJobs.value,
    [job.id]: true,
  };
  try {
    await api.recoverAnalysis(job.id, input);
    if (!current()) return;
    // Recovery changes job ownership only. A manual transcript draft remains
    // in its existing queue; explicit re-transcription still flushes it first.
    await refreshJobs();
    if (current()) notice.value = { uiKey: "precision.recovery.recovered" };
  } catch (cause) {
    if (current()) error.value = cause;
  } finally {
    if (current())
      recoveringAnalysisJobs.value = {
        ...recoveringAnalysisJobs.value,
        [job.id]: false,
      };
  }
}
function progress(job: Job) {
  return Math.round(Math.max(0, Math.min(1, job.progress ?? 0)) * 100);
}
async function changeWorkspace() {
  if (projectSwitchBlocked.value) return;
  const closingProject = project.value?.id;
  const closingGeneration = analysisRecoveryGeneration;
  const current = () =>
    project.value?.id === closingProject &&
    analysisRecoveryGeneration === closingGeneration;
  if (
    !(await flushProjectPending()) ||
    !current() ||
    projectSwitchBlocked.value
  )
    return;
  await run("closingProject", async () => {
    // A transcription submission can finish while its draft is being flushed,
    // before Activity polling publishes the new local job. Check this response
    // itself; a concurrent poll may have superseded its UI publication.
    const latest = await api.jobs();
    if (
      !current() ||
      relinkBusy.value ||
      collectBusy.value ||
      analysisRecoveryPending.value ||
      latest.jobs.some((job) =>
        jobBlocksProjectSwitch(job, latest.analysisRecovery?.[job.id]),
      )
    )
      return;
    await post("/project/close");
    statusGeneration += 1;
    resetJobView();
    assets.value = [];
    total.value = 0;
    librarySummary.value = { total: 0, images: 0, videos: 0, audio: 0 };
    assetCache.value = Object.create(null);
    selectedAssetId.value = "";
    mediaStatus.value = null;
    checkingMedia.value = false;
    relinkOpen.value = false;
    clearExport();
    project.value = null;
    projectPath.value = null;
    importOpen.value = false;
    void refreshRecents();
  });
}
function lastSourceFolder(uri: string): string {
  try {
    const path = decodeURIComponent(uri).replace(/^file:\/\//, "");
    return path.split(/[\\/]/).slice(-2, -1)[0] ?? path;
  } catch {
    return uri;
  }
}
async function inspectAsset(asset: MediaAsset) {
  if (
    (busy.value && !["savingSelection", "savingRating"].includes(busy.value)) ||
    (categoryDirty.value && !(await saveCategories()))
  )
    return;
  selectedAssetId.value = asset.id;
}
const workspaceCommands = computed<WorkspaceCommand[]>(() => {
  const blocked =
    !!busy.value ||
    relinkBusy.value ||
    collectBusy.value ||
    !!timelineEditor.value?.loading;
  const storyBlocked =
    blocked || storyReviewBusy.value || storyReviewPending.value;
  const unavailable = t("app.workspaceMode.busy");
  return [
    ...tabs.map((item) => ({
      id: `workspace:${item}` as const,
      label: t(`app.navigation.${item}`),
      icon: workspaceIcons[item],
      description: blocked ? unavailable : t("app.workspaceMode.workspace"),
      disabled: blocked,
      keywords: [item],
    })),
    ...storyPerspectives.map((view) => ({
      id: `story:${view}` as const,
      label: t(`app.storyGraph.perspectives.${view}`),
      icon: view === "graph" ? "layers" : "grid",
      description: storyBlocked
        ? unavailable
        : (activeStory.value?.title ?? t("app.workspaceMode.noStory")),
      disabled: storyBlocked || !activeStory.value,
      keywords: ["story", view],
    })),
    {
      id: "import-media",
      label: t("app.library.add"),
      icon: "plus",
      description: blocked ? unavailable : t("app.import.title"),
      disabled: blocked,
      keywords: ["add import media photos videos folder"],
    },
    {
      id: "fit-duration",
      label: t("editor.fit.title"),
      icon: "film",
      description: blocked
        ? unavailable
        : !activeComposition.value
          ? t("app.workspaceMode.noComposition")
          : t("app.workspaceMode.fitHint"),
      disabled: blocked || !activeComposition.value,
      keywords: ["fit duration shorten length time"],
    },
    {
      id: "render-preview",
      label: t("app.composition.render"),
      icon: "play",
      description: blocked
        ? unavailable
        : !activeComposition.value
          ? t("app.workspaceMode.noComposition")
          : t("app.composition.previewHint"),
      disabled: blocked || !activeComposition.value,
      keywords: ["render preview watch"],
    },
    {
      id: "find-missing-media",
      label: t("app.library.relink"),
      icon: "refresh",
      description: blocked ? unavailable : t("app.library.offlineHint"),
      disabled: blocked || !librarySummary.value.total,
      keywords: ["find missing offline relink reconnect media"],
    },
    {
      id: "new-story",
      label: t("app.story.new"),
      icon: "plus",
      disabled: storyBlocked,
      description: storyBlocked ? unavailable : undefined,
      keywords: ["new story"],
    },
    {
      id: "pipeline",
      label: t("app.pipeline.title"),
      icon: "layers",
      keywords: ["pipeline", "workflow"],
    },
    {
      id: "settings",
      label: t("app.settings.title"),
      icon: "grid",
      keywords: ["preferences", "settings"],
    },
  ];
});
async function runWorkspaceCommand(id: WorkspaceCommandId) {
  const command = workspaceCommands.value.find((item) => item.id === id);
  if (!command || command.disabled || !project.value) return;
  const owner = project.value.id;
  const generation = projectGeneration.value;
  const current = () =>
    project.value?.id === owner && projectGeneration.value === generation;
  workspaceCommandsOpen.value = false;
  await nextTick();
  if (!current()) return;
  if (id === "settings") {
    settingsOpen.value = true;
    return;
  }
  if (id === "pipeline") {
    pipelineWorkbenchOpen.value = true;
    pipelineWorkbenchMode.value = "drawer";
    return;
  }
  if (id === "import-media" || id === "find-missing-media") {
    await changeTab("library");
    if (!current() || tab.value !== "library") return;
    if (id === "import-media") {
      importOpen.value = true;
      await focusWorkspaceMain(true);
    } else await openRelink();
    return;
  }
  if (id === "fit-duration" || id === "render-preview") {
    await changeTab("edit");
    if (!current() || tab.value !== "edit") return;
    if (id === "render-preview") await renderPreview();
    else {
      // Edit may lazily mount TimelineEditor on a project's first visit.
      // Wait for its existing readiness/flush gate before calling its API.
      if (!(await flushEditor())) return;
      if (!current() || tab.value !== "edit") return;
      await nextTick();
      await timelineEditor.value?.openFitReview();
    }
    return;
  }
  const destination = id.startsWith("workspace:")
    ? (id.slice("workspace:".length) as Tab)
    : "story";
  await changeTab(destination);
  if (!current() || tab.value !== destination) return;
  if (id === "new-story") {
    await openStoryCreate();
    return;
  }
  if (id.startsWith("story:")) {
    const perspective = id.slice("story:".length) as StoryPerspective;
    if (!(await changeStoryPerspective(perspective)) || !current()) return;
    await nextTick();
    if (current()) document.getElementById(`story-tab-${perspective}`)?.focus();
    return;
  }
  await nextTick();
  if (current()) document.getElementById("workspace-main")?.focus();
}
function handleKeyboard(event: KeyboardEvent) {
  if (event.defaultPrevented || settingsOpen.value) return;
  if ((event.target as HTMLElement)?.closest?.('[role="dialog"], dialog'))
    return;
  if (
    project.value &&
    isWorkspaceCommandShortcut(event) &&
    !(event.target as HTMLElement)?.closest?.(
      "input, textarea, select, [contenteditable]:not([contenteditable='false'])",
    )
  ) {
    event.preventDefault();
    workspaceCommandsOpen.value = true;
    return;
  }
  if (event.key === "Escape") {
    if (storyCreateOpen.value) {
      event.preventDefault();
      void closeStoryCreate();
      return;
    }
    void closeInspector();
    importOpen.value = false;
  }
}
/** Native close reuses the same durable editor/project gates as workspace navigation. */
async function prepareNativeClose() {
  if (projectSwitchBlocked.value) return false;
  const projectId = project.value?.id;
  const generation = analysisRecoveryGeneration;
  if (
    !(await flushProjectPending()) ||
    project.value?.id !== projectId ||
    analysisRecoveryGeneration !== generation ||
    projectSwitchBlocked.value
  )
    return false;
  if (!projectId) return true;
  const latest = await api.jobs();
  return (
    project.value?.id === projectId &&
    analysisRecoveryGeneration === generation &&
    !projectSwitchBlocked.value &&
    !latest.jobs.some((job) =>
      jobBlocksProjectSwitch(job, latest.analysisRecovery?.[job.id]),
    )
  );
}
function categoryBaseline(asset: MediaAsset): string {
  return JSON.stringify({
    uri: asset.uri,
    contentHash: asset.contentHash ?? null,
    mediaType: asset.mediaType,
    tags: asset.tags,
  });
}
function beatBaseline(beat: StoryBeat): string {
  return JSON.stringify({
    title: beat.title,
    intent: beat.intent ?? "",
    targetDuration: beat.targetDuration ?? 0,
    selectedAssetIds: beat.selectedAssetIds ?? [],
    candidateAssetIds: beat.candidateAssetIds ?? [],
    narration: beat.script?.narration ?? "",
    visualDirection: beat.script?.visualDirection ?? "",
  });
}
function plannerBaseline(): string {
  return JSON.stringify({
    title: project.value?.title,
    templateId: project.value?.filmSettings?.templateId,
    targetDuration: project.value?.filmSettings?.targetDuration,
    maxDuration: project.value?.filmSettings?.maxDuration,
  });
}
function captureNativeDrafts(): NativeLocalDraft[] {
  const current = project.value;
  const path = projectPath.value;
  if (!current || !path) return [];
  const owner = {
    projectId: current.id,
    projectPath: path,
    projectTitle: current.title,
  };
  const drafts: NativeLocalDraft[] = [];
  if (beatDirty.value && activeStory.value && activeBeat.value)
    drafts.push({
      ...owner,
      kind: "beat",
      entityId: activeBeat.value.id,
      storyId: activeStory.value.id,
      label: activeBeat.value.title,
      baseline: beatBaseline(activeBeat.value),
      value: JSON.parse(JSON.stringify(beatDraft.value)),
    });
  if (categoryDirty.value && selectedAsset.value)
    drafts.push({
      ...owner,
      kind: "category",
      entityId: selectedAsset.value.id,
      label: selectedAsset.value.name,
      baseline: categoryBaseline(selectedAsset.value),
      value: [...categoryDraft.value],
    });
  const planner = scenePlanner.value?.captureNativeDraft();
  if (planner) {
    drafts.push({
      ...owner,
      kind: "planner",
      entityId: "planner",
      label: current.title,
      baseline: plannerBaseline(),
      value: planner.inputs,
    });
    if (planner.text.length)
      drafts.push({
        ...owner,
        kind: "planner-text",
        entityId: "planner-text",
        label: current.title,
        baseline: plannerBaseline(),
        value: planner.text,
      });
  }
  return drafts;
}
let nativeRecoveryAttempt = 0;
async function restoreNativeDrafts() {
  const attempt = ++nativeRecoveryAttempt;
  const current = project.value;
  const path = projectPath.value;
  const generation = props.nativeGeneration ?? 0;
  if (!current || !path) return;
  const owned = () =>
    !nativeDisposed &&
    attempt === nativeRecoveryAttempt &&
    project.value === current &&
    projectPath.value === path &&
    props.nativeGeneration === generation;
  const retained = (entry: RetainedNativeDraft) =>
    props.nativeDrafts?.some((item) => item.id === entry.id) === true;
  const entries = [...(props.nativeDrafts ?? [])].sort(
    (left, right) => right.generation - left.generation || right.id - left.id,
  );
  for (const entry of entries) {
    if (!owned()) break;
    if (
      !retained(entry) ||
      entry.generation >= generation ||
      entry.projectId !== current.id ||
      entry.projectPath !== path
    )
      continue;
    if (entry.kind === "beat") {
      const story = current.stories.find((item) => item.id === entry.storyId);
      const index =
        story?.beats.findIndex((beat) => beat.id === entry.entityId) ?? -1;
      if (
        !story ||
        index < 0 ||
        beatDirty.value ||
        beatBaseline(story.beats[index]!) !== entry.baseline
      )
        continue;
      activeStoryId.value = story.id;
      activeBeatIndex.value = index;
      await nextTick();
      if (
        !owned() ||
        !retained(entry) ||
        beatDirty.value ||
        activeStory.value?.id !== story.id ||
        activeBeat.value?.id !== entry.entityId ||
        beatBaseline(activeBeat.value) !== entry.baseline
      )
        continue;
      beatDraft.value = JSON.parse(JSON.stringify(entry.value));
      beatDirty.value = true;
      await setWorkspace("story");
      // Consume in the same turn as applying, before another entry can await.
      emit("nativeDraftsRestored", [entry.id]);
    } else if (entry.kind === "category" && !categoryDirty.value) {
      const selectedBefore = selectedAssetId.value;
      try {
        const result = await api.assets(
          new URLSearchParams({ ids: entry.entityId, limit: "1" }),
        );
        const asset = result.assets.find((item) => item.id === entry.entityId);
        if (
          !owned() ||
          !retained(entry) ||
          categoryDirty.value ||
          selectedAssetId.value !== selectedBefore ||
          !asset ||
          categoryBaseline(asset) !== entry.baseline
        )
          continue;
        cacheAssets([asset]);
        selectedAssetId.value = asset.id;
        categoryDraft.value = [...entry.value];
        categoryDirty.value = true;
        emit("nativeDraftsRestored", [entry.id]);
      } catch {
        /* Keep the only recovery copy until a fresh read can validate it. */
      }
    } else if (
      entry.kind === "planner" &&
      !scenePlanDraftPresent.value &&
      plannerBaseline() === entry.baseline
    ) {
      scenePlannerOpen.value = true;
      await setWorkspace("story");
      if (!(await waitForScenePlannerMount())) continue;
      const planner = scenePlanner.value;
      if (
        !owned() ||
        !retained(entry) ||
        scenePlanDraftPresent.value ||
        !planner ||
        plannerBaseline() !== entry.baseline
      )
        continue;
      planner.restoreNativeDraft(entry.value);
      emit("nativeDraftsRestored", [entry.id]);
    }
    // Manually edited proposal text stays exportable. Old proposals/acceptance IDs never replay.
  }
}
defineExpose({
  changeProjectTimebase,
  prepareNativeClose,
  captureNativeDrafts,
  openNativeDraftProject: openProject,
});
function protectDrafts(event: BeforeUnloadEvent) {
  if (
    categoryDirty.value ||
    scenePlanDraftPresent.value ||
    beatDirty.value ||
    storyReviewBusy.value ||
    storyReviewPending.value
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
}
onMounted(async () => {
  syncCompactSidebar();
  compactSidebarQuery?.addEventListener("change", syncCompactSidebar);
  stopGardenLighting = startGardenLighting();
  window.addEventListener("beforeunload", protectDrafts);
  await boot();
  await restoreNativeDrafts();
  if (nativeDisposed) return;
  poll = setInterval(() => {
    void pollJobs();
  }, 1000);
  window.addEventListener("keydown", handleKeyboard);
});
onUnmounted(() => {
  compactSidebarQuery?.removeEventListener("change", syncCompactSidebar);
  stopGardenLighting?.();
  stopGardenLighting = undefined;
  nativeDisposed = true;
  nativeBootGeneration++;
  retryNativeBootReady = undefined;
  cancelNativeBootReady?.();
  cancelNativeBootReady = undefined;
  if (poll) clearInterval(poll);
  window.removeEventListener("keydown", handleKeyboard);
  window.removeEventListener("beforeunload", protectDrafts);
});
</script>

<template>
  <div
    class="film-workspace"
    :data-workspace-mode="preferences.workspaceMode"
    :style="{ '--workspace-header-height': `${workspaceHeaderHeight}px` }"
    :class="{
      'editing-room': tab === 'edit' || tab === 'export',
      'workspace-layout': !!project,
    }"
  >
    <a
      v-if="project"
      class="skip-workspace"
      href="#workspace-main"
      @click.prevent="($refs.workspaceMain as HTMLElement)?.focus()"
      >{{ t("app.navigation.skip") }}</a
    >
    <header
      ref="workspaceHeader"
      class="app-header"
      :class="{ 'workspace-topbar': !!project }"
    >
      <div class="workspace-identity">
        <a
          class="wordmark"
          href="#"
          :aria-label="t('app.navigation.home', { brand: 'OpenFilm' })"
          @click.prevent="changeTab('library')"
          ><svg
            class="wordmark-logo"
            width="28"
            height="28"
            viewBox="0 0 28 28"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            aria-hidden="true"
          >
            <rect
              x="3"
              y="10"
              width="22"
              height="15"
              rx="3.5"
              fill="#22262c"
              stroke="#353b45"
              stroke-width="1.2"
            />
            <polygon points="12,14.2 12,20.8 17.5,17.5" fill="#f4f2ee" />
            <g transform="rotate(-10 4 9)">
              <rect
                x="3"
                y="4.5"
                width="22"
                height="5.5"
                rx="2"
                fill="#ecac7c"
              />
              <path
                d="M8 4.5L6 10M14 4.5L12 10M20 4.5L18 10"
                stroke="#23180f"
                stroke-width="2"
                stroke-linecap="round"
              />
            </g></svg
          ><span class="wordmark-text">OpenFilm</span></a
        >
        <div v-if="project" class="workspace-context">
          <strong :title="project.title">{{ project.title }}</strong>
          <span>{{ t(`app.navigation.${tab}`) }}</span>
        </div>
        <button
          v-if="project"
          class="text-button project-switch"
          :aria-label="t('app.navigation.switchProject')"
          :title="t('app.navigation.switchProject')"
          :disabled="projectSwitchBlocked"
          @click="changeWorkspace"
        >
          <Icon name="folder" :size="18" />
        </button>
      </div>
      <div class="workspace-preferences">
        <label class="ui-language"
          ><span class="sr-only">{{ t("app.settings.language") }}</span
          ><select
            :value="uiLocale"
            @change="setUiLocale(($event.target as HTMLSelectElement).value)"
          >
            <option
              v-for="item in interfaceLocales"
              :key="item.code"
              :value="item.code"
            >
              {{ item.label }}
            </option>
          </select></label
        >
        <WorkspaceModeSwitch compact />
      </div>
      <div class="workspace-topbar-actions">
        <button
          v-if="project"
          class="text-button workspace-command-trigger"
          :aria-label="t('app.workspaceMode.commands')"
          :title="t('app.workspaceMode.commands')"
          aria-keyshortcuts="Meta+K Control+K"
          @keydown.space.stop
          @keydown.enter.stop
          @click="workspaceCommandsOpen = true"
        >
          <Icon name="search" :size="16" /><span>{{
            t("app.workspaceMode.commands")
          }}</span
          ><kbd v-if="expertMode">⌘ / Ctrl K</kbd>
        </button>
        <button
          v-if="project"
          class="text-button pipeline-toggle"
          :aria-label="t('app.pipeline.title')"
          @click="
            pipelineWorkbenchOpen = true;
            pipelineWorkbenchMode = 'drawer';
          "
        >
          <Icon name="layers" :size="16" />
          {{ t("app.pipeline.title") }}
        </button>
        <button
          class="text-button settings-toggle"
          @click="settingsOpen = true"
        >
          <Icon name="settings" :size="17" /><span>{{
            t("app.settings.title")
          }}</span>
        </button>
        <span
          class="local-label"
          :title="
            connected
              ? t('app.navigation.local')
              : t('app.navigation.workspace')
          "
          ><span
            class="status-dot"
            :class="{ disconnected: !connected }"
          /><span class="local-label-copy">{{
            connected
              ? t("app.navigation.local")
              : t("app.navigation.workspace")
          }}</span></span
        >
      </div>
    </header>

    <div v-if="error" class="feedback error" role="alert">
      <Icon name="reject" /><span
        >{{ errorMessage }}
        <details v-if="errorDetails" class="error-details">
          <summary>{{ t("app.actions.details") }}</summary>
          <pre>{{ errorDetails }}</pre>
        </details></span
      ><button :aria-label="t('app.actions.dismissError')" @click="error = ''">
        <Icon name="reject" :size="16" />
      </button>
    </div>
    <div v-if="notice" class="feedback success" role="status">
      <Icon name="check" /><span>{{ noticeMessage }}</span
      ><button
        :aria-label="t('app.actions.dismissMessage')"
        @click="notice = null"
      >
        <Icon name="reject" :size="16" />
      </button>
    </div>

    <AppLauncher
      v-if="!project"
      :busy="!!busy || loading"
      :recent="recentProjects"
      :default-root="defaultRoot"
      :templates="workspaceInfo?.templates ?? []"
      :native="native"
      :connected="connected"
      @create="createFilm"
      @open="openProject"
      @retry="boot"
    />

    <div
      v-if="project"
      class="workspace-sidebar"
      data-testid="workspace-sidebar"
    >
      <nav :aria-label="t('app.navigation.label')" class="main-nav">
        <div v-for="item in tabs" :key="item" class="workspace-nav-item">
          <button
            type="button"
            :class="{ current: tab === item }"
            :aria-label="t(`app.navigation.${item}`)"
            :aria-describedby="
              item === 'library' && missingCount + inaccessibleCount > 0
                ? 'library-nav-attention'
                : undefined
            "
            :aria-current="tab === item ? 'page' : undefined"
            :title="compactSidebar ? t(`app.navigation.${item}`) : undefined"
            :disabled="!!busy || relinkBusy || collectBusy"
            @pointerenter="prepareWorkspace(item)"
            @focus="prepareWorkspace(item)"
            @click="changeTab(item)"
          >
            <Icon :name="workspaceIcons[item]" :size="18" />
            <span class="nav-label">{{ t(`app.navigation.${item}`) }}</span>
          </button>
          <span
            v-if="item === 'library' && missingCount + inaccessibleCount > 0"
            class="nav-attention-count"
            aria-hidden="true"
            >{{ formatNumber(missingCount + inaccessibleCount) }}</span
          >
          <span
            v-if="item === 'library' && missingCount + inaccessibleCount > 0"
            id="library-nav-attention"
            class="sr-only"
            >{{
              t(
                "app.library.offlineCount",
                { count: formatNumber(missingCount + inaccessibleCount) },
                missingCount + inaccessibleCount,
              )
            }}</span
          >
        </div>
      </nav>
      <section v-show="!expertMode" class="workspace-sidebar-progress">
        <h2 class="sidebar-section-title">{{ t("app.workflow.label") }}</h2>
        <WorkflowProgress
          :steps="workflowSteps"
          :disabled="!!busy || relinkBusy"
          @navigate="navigateWorkflow"
        />
      </section>
    </div>
    <main
      v-if="project"
      id="workspace-main"
      ref="workspaceMain"
      tabindex="-1"
      class="workspace-content"
      :class="`workspace-${tab}`"
    >
      <div v-if="tab !== 'edit'" class="project-heading">
        <div>
          <span class="eyebrow">{{ t(`app.navigation.${tab}`) }}</span>
          <h1>
            {{
              tab === "library"
                ? project.title
                : tab === "story"
                  ? t("app.story.heading")
                  : tab === "export"
                    ? t("app.export.heading")
                    : t("app.versions.title")
            }}
          </h1>
          <p v-if="tab === 'library'" v-show="!expertMode">
            {{ t("app.library.description") }}
          </p>
          <p v-if="tab === 'story'" v-show="!expertMode">
            {{ t("app.story.description") }}
          </p>
          <p v-if="tab === 'export'" v-show="!expertMode">
            {{ t("app.export.headingDescription") }}
          </p>
          <p v-if="tab === 'versions'" v-show="!expertMode">
            {{ t("app.versions.description") }}
          </p>
        </div>
        <div class="project-heading-actions">
          <button
            v-if="tab === 'library'"
            class="primary"
            :disabled="!!busy || relinkBusy"
            @click="importOpen = !importOpen"
          >
            <Icon name="plus" />{{ t("app.library.add") }}</button
          ><button
            v-if="
              tab === 'library' &&
              (total > 0 || (mediaStatus?.assets.length ?? 0) > 0)
            "
            class="secondary"
            :disabled="!!busy || activeJobs.length > 0 || relinkBusy"
            @click="openRelink()"
          >
            <Icon name="refresh" :size="16" />{{
              t("app.library.relink")
            }}</button
          ><button
            v-if="tab === 'story'"
            ref="scenePlannerToggle"
            class="secondary"
            data-testid="scene-planner-toggle"
            :aria-expanded="scenePlannerOpen"
            aria-controls="scene-planner"
            :disabled="!!busy || relinkBusy"
            @click="openScenePlanner"
          >
            {{ t("scenePlan.heading") }}</button
          ><button
            v-if="tab === 'story'"
            ref="storyCreateButton"
            class="primary"
            :aria-expanded="storyCreateOpen"
            aria-controls="story-create"
            :disabled="!!busy || storyReviewBusy || storyReviewPending"
            @click="toggleStoryCreate"
          >
            <Icon name="plus" />{{ t("app.story.new") }}
          </button>
        </div>
      </div>

      <ProjectVersionsPanel
        v-if="tab === 'versions'"
        :key="`${project.id}:${projectGeneration}`"
        ref="projectVersionsPanel"
        :project-id="project.id"
        :disabled="!!busy || relinkBusy || activeJobs.length > 0"
        @restored="projectVersionRestored"
        @activity="refreshJobs(false)"
        @playback-start="pauseRenderedPlayer"
      />

      <ScenePlanner
        v-if="scenePlannerOpen"
        v-show="tab === 'story'"
        :key="project.id"
        ref="scenePlanner"
        :title="project.title"
        :target-duration="
          project.filmSettings?.targetDuration ?? targetDuration
        "
        :max-duration="project.filmSettings?.maxDuration ?? maxDuration"
        :visible-asset-ids="assets.map((asset) => asset.id)"
        :disabled="!!busy || relinkBusy"
        :prepare="flushPending"
        :accept-plan="acceptScenePlan"
        @close="closeScenePlanner"
        @working="scenePlannerWorking"
        @draft="scenePlanDraftPresent = $event"
        @ready="markScenePlannerReady"
      />

      <RelinkMedia
        v-if="relinkOpen && tab === 'library'"
        :key="`${project.id}:${relinkAssetIds?.join(',') ?? relinkLibraryId ?? 'all'}`"
        :assets="cachedAssets"
        :asset-ids="relinkAssetIds"
        :library-id="relinkLibraryId"
        :libraries="mediaStatus?.libraries"
        :blocked="!!busy || activeJobs.length > 0"
        :before-action="beforeRelink"
        @close="relinkOpen = false"
        @applied="mediaRelinked"
        @working="relinkPanelBusy = $event"
      />

      <ImportPanel
        v-if="importOpen"
        :key="project.id"
        :project-id="project.id"
        :native="native"
        :busy="!!busy || activeJobs.length > 0"
        :expert="expertMode"
        :progress="uploadProgress"
        @folder="beginImport"
        @files="importFiles"
        @upload="uploadFiles"
        @cancel="uploadController?.abort()"
        @reviewed="sourceReviewApplied"
        @ready="markImportPanelReady"
        @error="error = $event"
        @close="importOpen = false"
      />

      <section
        v-if="
          activeJobs.length ||
          (recentActivityJob &&
            (tab === 'library' || recentActivityJob.status !== 'completed'))
        "
        class="jobs activity-strip"
        :aria-label="t('app.activity.label')"
      >
        <div
          v-for="job in activeJobs.length
            ? activeJobs
            : recentActivityJob
              ? [recentActivityJob]
              : []"
          :key="job.id"
          class="job-row"
        >
          <div class="job-summary">
            <Icon
              :name="
                job.type === 'render'
                  ? 'film'
                  : [
                        'glossary-review',
                        'language-review',
                        'scene-script-review',
                        'analysis-run',
                        'silence-analysis',
                      ].includes(job.type)
                    ? 'search'
                    : 'folder'
              "
              :size="17"
            />
            <strong>{{ jobTitle(job) }}</strong>
            <span
              v-if="
                !(
                  job.status === 'completed' &&
                  ['import', 'render'].includes(job.type)
                )
              "
              class="job-status"
              >{{
                job.status === "running" || job.status === "queued"
                  ? (job.progress ?? 0) > 0
                    ? `${progress(job)}%`
                    : t("app.activity.inProgress")
                  : t(`app.activity.status.${job.status}`)
              }}</span
            >
          </div>
          <progress
            v-if="job.status === 'running' || job.status === 'queued'"
            :value="(job.progress ?? 0) > 0 ? progress(job) : undefined"
            max="100"
            :aria-label="
              job.type === 'proxy'
                ? t('proxyStorage.jobTitle')
                : job.type === 'render'
                  ? t('app.activity.previewProgress')
                  : job.type === 'analysis-run'
                    ? t('app.import.analysis.progress')
                    : ['transcribe', 'waveform', 'scenes'].includes(job.type)
                      ? t('precision.analysis')
                      : [
                            'glossary-review',
                            'language-review',
                            'scene-script-review',
                          ].includes(job.type)
                        ? job.type === 'scene-script-review'
                          ? t('scriptReview.running')
                          : t('transcript.jobStages.reviewing')
                        : t('app.activity.importProgress')
            "
          />
          <AnalysisJobActions
            v-if="['transcribe', 'waveform', 'scenes'].includes(job.type)"
            show-elapsed
            :project-id="project.id"
            :job="job"
            :recovery="analysisRecovery[job.id]"
            :pending="cancellingJobs[job.id] || recoveringAnalysisJobs[job.id]"
            :disabled="!!busy"
            :cancel-label="t('precision.cancel')"
            @cancel="cancelJob(job)"
            @recover="recoverAnalysis(job, $event)"
          />
          <button
            v-else-if="job.status === 'running' || job.status === 'queued'"
            class="text-button"
            :disabled="cancellingJobs[job.id]"
            @click="cancelJob(job)"
          >
            {{
              cancellingJobs[job.id]
                ? t("app.activity.cancelling")
                : job.type === "analysis-run"
                  ? t("app.import.analysis.cancel")
                  : [
                        "transcribe",
                        "waveform",
                        "scenes",
                        "glossary-review",
                        "language-review",
                        "scene-script-review",
                      ].includes(job.type)
                    ? t("precision.cancel")
                    : job.type === "render"
                      ? t("app.activity.cancelRender")
                      : t("app.activity.cancelImport")
            }}
          </button>
          <details
            v-if="
              job.errors?.length &&
              !(tab === 'library' && importCompletion?.id === job.id)
            "
            class="job-errors"
          >
            <summary>
              {{
                t(
                  "app.activity.attention",
                  { count: formatNumber(job.errors.length) },
                  job.errors.length,
                )
              }}
            </summary>
            <ul>
              <li v-for="(problem, index) in job.errors" :key="index">
                <strong :title="problem.uri">{{
                  problem.uri.split(/[\\/]/).at(-1)
                }}</strong>
                ·
                {{ localizeError(problem) }}
                <details v-if="errorDetail(problem)">
                  <summary>{{ t("app.actions.details") }}</summary>
                  <pre>{{ errorDetail(problem) }}</pre>
                </details>
              </li>
            </ul>
          </details>
        </div>
      </section>

      <section
        v-if="tab === 'library' && importCompletion"
        class="import-completion-summary"
        :class="importCompletion.status === 'completed' ? 'success' : 'warning'"
        role="status"
        aria-live="polite"
      >
        <div class="import-completion-copy">
          <h2>
            {{
              t(
                importCompletion.status === "completed"
                  ? "app.activity.import.complete"
                  : `app.import.completion.${importCompletion.status}`,
              )
            }}
          </h2>
          <p>
            {{
              t("app.import.completion.libraryCounts", {
                total: formatNumber(librarySummary.total),
                photos: formatNumber(librarySummary.images),
                videos: formatNumber(librarySummary.videos),
                audio: formatNumber(librarySummary.audio),
              })
            }}
          </p>
          <details v-if="importCompletion.errors.length">
            <summary>
              {{
                t(
                  "app.import.completion.attention",
                  { count: formatNumber(importCompletion.errors.length) },
                  importCompletion.errors.length,
                )
              }}
            </summary>
            <ul>
              <li
                v-for="(problem, index) in importCompletion.errors"
                :key="`${importCompletion.id}:${index}`"
              >
                <strong :title="problem.uri">{{
                  problem.uri.split(/[\\/]/).at(-1)
                }}</strong>
                · {{ localizeError(problem) }}
                <details v-if="errorDetail(problem)">
                  <summary>{{ t("app.actions.details") }}</summary>
                  <pre>{{ errorDetail(problem) }}</pre>
                </details>
              </li>
            </ul>
          </details>
        </div>
        <div class="import-completion-actions">
          <button
            v-if="librarySummary.total"
            class="primary"
            @click="navigateWorkflow('organize')"
          >
            {{ t("app.import.completion.organize") }}<Icon name="arrow" />
          </button>
          <button v-else class="primary" @click="importOpen = true">
            {{ t("app.import.completion.addMore") }}<Icon name="arrow" />
          </button>
          <button class="text-button" @click="importCompletion = null">
            {{ t("app.import.completion.dismiss") }}
          </button>
        </div>
      </section>

      <!-- Keep a single page of Library cards off-DOM. A project switch or
           version restore discards the entire previous page. -->
      <KeepAlive :key="`${project.id}:${projectGeneration}`">
        <LibraryWorkspace v-if="tab === 'library'">
          <nav class="library-sidebar" :aria-label="t('app.library.view')">
            <button
              v-for="filter in [
                'all',
                'events',
                'duplicates',
                'favorite',
                'rejected',
                'missing',
              ] as const"
              :key="filter"
              :class="{ active: libraryFilter === filter }"
              :aria-current="libraryFilter === filter ? 'page' : undefined"
              :disabled="!!busy"
              @click="selectLibraryFilter(filter)"
            >
              {{ t(`app.library.${filter}`)
              }}<span v-if="filter === 'missing'">{{
                formatNumber(missingCount + inaccessibleCount)
              }}</span>
            </button>
          </nav>
          <div class="library-main">
            <section
              v-if="
                total > 0 ||
                (mediaStatus?.assets.length ?? 0) > 0 ||
                offlineLibraries.length > 0 ||
                mediaStatusError
              "
              class="media-availability"
              :class="{
                unavailable:
                  missingCount || inaccessibleCount || offlineLibraries.length,
                healthy:
                  mediaStatus &&
                  !missingCount &&
                  !inaccessibleCount &&
                  !offlineLibraries.length,
              }"
              :aria-label="t('app.library.availability')"
            >
              <div class="media-availability-summary">
                <div>
                  <strong v-if="missingCount || inaccessibleCount">{{
                    t(
                      "app.library.offlineCount",
                      {
                        count: formatNumber(missingCount + inaccessibleCount),
                      },
                      missingCount + inaccessibleCount,
                    )
                  }}</strong><strong v-else-if="offlineLibraries.length">{{
                    t("app.library.offline")
                  }}</strong
                  ><strong v-else>{{
                    checkingMedia
                      ? t("app.library.checking")
                      : mediaStatus
                        ? t("app.library.available")
                        : t("app.library.notChecked")
                  }}</strong>
                  <p
                    v-if="
                      missingCount ||
                      inaccessibleCount ||
                      offlineLibraries.length
                    "
                  >
                    {{ t("app.library.offlineHint") }}
                  </p>
                  <p v-else-if="mediaStatus">
                    {{
                      t(
                        "app.library.checked",
                        { count: formatNumber(mediaStatus.assets.length) },
                        mediaStatus.assets.length,
                      )
                    }}
                  </p>
                  <p v-if="mediaStatusError" role="alert">
                    {{ uiMessage(mediaStatusError) }}
                  </p>
                </div>
                <div class="media-availability-actions">
                  <button
                    v-if="
                      missingCount ||
                      inaccessibleCount ||
                      offlineLibraries.length
                    "
                    class="primary"
                    :disabled="!!busy || activeJobs.length > 0 || relinkBusy"
                    @click="openRelink()"
                  >
                    {{ t("app.library.findMissing") }}<Icon name="arrow" />
                  </button>
                  <button
                    class="text-button"
                    :disabled="checkingMedia || relinkBusy"
                    @click="checkMediaStatus"
                  >
                    <Icon name="refresh" :size="14" />{{
                      checkingMedia
                        ? t("app.library.checkingShort")
                        : t("app.library.checkAgain")
                    }}
                  </button>
                </div>
              </div>
              <div
                v-for="library in offlineLibraries"
                :key="library.id"
                class="library-availability"
              >
                <span
                  ><strong>{{
                    library.status === "offline"
                      ? t("app.library.offline")
                      : t("app.library.partial")
                  }}</strong>
                  · {{ library.name
                  }}<small>{{ library.roots.join(" · ") }}</small></span
                ><button
                  class="text-button"
                  :aria-label="`${t('app.library.locate')} · ${library.name}`"
                  :title="
                    t('app.library.relinkLibrary', { name: library.name })
                  "
                  :disabled="!!busy || activeJobs.length > 0 || relinkBusy"
                  @click="openRelink(undefined, library.id)"
                >
                  {{ t("app.library.locate") }}<Icon name="arrow" :size="14" />
                </button>
              </div>
            </section>
            <ProxyStoragePanel
              v-if="tab === 'library'"
              :key="project.id"
              :project-id="project.id"
              :dependency-version="`${total}:${jobs
                .filter((job) => ['proxy', 'import'].includes(job.type))
                .map((job) => `${job.id}:${job.status}`)
                .join(',')}`"
              :disabled="!!busy || relinkBusy"
              @changed="proxyStorageChanged"
            />
            <div class="library-toolbar">
              <p class="library-summary">
                {{
                  t("app.library.summary", {
                    photos: t(
                      "app.library.photoCount",
                      { count: formatNumber(librarySummary.images) },
                      librarySummary.images,
                    ),
                    videos: t(
                      "app.library.videoCount",
                      { count: formatNumber(librarySummary.videos) },
                      librarySummary.videos,
                    ),
                    audio: t(
                      "app.library.audioCount",
                      { count: formatNumber(librarySummary.audio) },
                      librarySummary.audio,
                    ),
                  })
                }}
              </p>
              <button class="text-button" :disabled="!!busy" @click="analyze">
                <Icon name="grid" :size="15" />{{
                  t(
                    busy === "findingMoments"
                      ? "app.activity.tasks.findingMoments"
                      : "app.library.findMoments",
                  )
                }}
              </button>
            </div>
            <template v-if="libraryView === 'all' || groupSelection">
              <div v-if="groupSelection" class="group-heading">
                <button class="text-button" @click="groupSelection = null">
                  <Icon name="chevron" class="reverse" :size="15" />{{
                    t("app.library.backGroups")
                  }}
                </button>
                <h2>{{ groupHeading }}</h2>
              </div>
              <form
                v-else-if="libraryFilter !== 'missing'"
                class="filter-bar"
                @submit.prevent="applyFilters"
              >
                <label class="search-field"
                  ><Icon name="search" :size="16" /><input
                    id="library-search"
                    v-model="search"
                    :aria-label="t('app.library.search')"
                    :placeholder="t('app.library.searchPlaceholder')"
                  /><button type="submit" class="text-button">
                    {{ t("app.actions.search") }}
                  </button></label
                ><select
                  v-model="mediaFilter"
                  :aria-label="t('app.library.mediaType')"
                  @change="applyFilters"
                >
                  <option value="">{{ t("app.library.allTypes") }}</option>
                  <option value="image">{{ t("app.library.photos") }}</option>
                  <option value="video">{{ t("app.library.videos") }}</option>
                  <option value="audio">{{ t("app.library.audio") }}</option>
                  <option value="360-video">
                    {{ t("app.library.video360") }}
                  </option></select
                ><select
                  v-model="stateFilter"
                  :aria-label="t('app.library.selections')"
                  @change="applyFilters"
                >
                  <option value="">
                    {{ t("app.library.allSelections") }}
                  </option>
                  <option value="favorite">
                    {{ t("app.library.favorite") }}
                  </option>
                  <option value="locked">
                    {{ t("app.library.locked") }}
                  </option>
                  <option value="rejected">
                    {{ t("app.library.rejected") }}
                  </option>
                </select>
                <button
                  v-if="search || stateFilter || mediaFilter"
                  type="button"
                  class="text-button library-filter-reset"
                  :disabled="!!busy || relinkBusy"
                  @click="clearLibraryFilters"
                >
                  <Icon name="refresh" :size="14" />{{
                    t("app.library.clearFilters")
                  }}
                </button>
              </form>
              <div
                class="library-layout"
                :class="{ inspecting: selectedAsset }"
              >
                <section
                  v-if="assets.length"
                  class="contact-sheet"
                  :aria-label="t('app.library.collection')"
                >
                  <AssetCard
                    v-for="asset in assets"
                    :key="asset.id"
                    :asset="asset"
                    :source-status="sourceStatuses[asset.id]"
                    :selected="selectedAssetId === asset.id"
                    :mutation-disabled="!!busy"
                    @select="inspectAsset"
                    @toggle="toggleAsset"
                  />
                </section>
                <div v-else class="empty-state library-empty">
                  <GardenStones class="empty-state-garden" />
                  <h2>
                    {{
                      libraryFilter === "missing"
                        ? t("app.library.available")
                        : search || stateFilter || mediaFilter
                          ? t("app.library.noMatch")
                          : t("app.library.emptyTitle")
                    }}
                  </h2>
                  <p>
                    {{
                      libraryFilter === "missing"
                        ? t(
                            "app.library.checked",
                            {
                              count: formatNumber(
                                mediaStatus?.assets.length ?? 0,
                              ),
                            },
                            mediaStatus?.assets.length ?? 0,
                          )
                        : search || stateFilter || mediaFilter
                          ? t("app.library.noMatchHint")
                          : t("app.library.emptyHint")
                    }}
                  </p>
                  <button
                    v-if="search || stateFilter || mediaFilter"
                    type="button"
                    class="secondary"
                    :disabled="!!busy || relinkBusy"
                    @click="clearLibraryFilters"
                  >
                    <Icon name="refresh" :size="16" />{{
                      t("app.library.clearFilters")
                    }}
                  </button>
                  <button
                    v-if="
                      libraryFilter === 'all' &&
                      librarySummary.total === 0 &&
                      !search &&
                      !stateFilter &&
                      !mediaFilter
                    "
                    class="primary"
                    @click="importOpen = true"
                  >
                    <Icon name="plus" />{{ t("app.library.addFirst") }}
                  </button>
                </div>
                <aside
                  v-if="tab === 'library' && selectedAsset"
                  class="asset-inspector"
                  data-stone="anchor"
                  :aria-label="t('app.inspector.label')"
                >
                  <div class="inspector-title">
                    <span>{{ t("app.inspector.label") }}</span><button
                      class="icon-button"
                      :aria-label="t('app.inspector.close')"
                      @click="closeInspector"
                    >
                      <Icon name="reject" :size="16" />
                    </button>
                  </div>
                  <img
                    v-if="selectedAsset.thumbnailUri"
                    crossorigin="anonymous"
                    :src="thumbnailUrl(selectedAsset.id)"
                    :alt="selectedAsset.name"
                  />
                  <h2>{{ selectedAsset.name }}</h2>
                  <p class="muted">
                    {{ dateLabel(selectedAsset.capturedAt) }}
                  </p>
                  <details class="inspector-technical">
                    <summary>{{ t("app.actions.details") }}</summary>
                    <dl>
                      <div>
                        <dt>{{ t("app.inspector.type") }}</dt>
                        <dd>
                          {{
                            t(
                              `app.library.${selectedAsset.mediaType === "image" ? "photos" : selectedAsset.mediaType === "audio" ? "audio" : selectedAsset.mediaType === "360-video" ? "video360" : "videos"}`,
                            )
                          }}
                        </dd>
                      </div>
                      <div v-if="selectedAsset.dimensions">
                        <dt>{{ t("app.inspector.size") }}</dt>
                        <dd>
                          {{ selectedAsset.dimensions.width }} ×
                          {{ selectedAsset.dimensions.height }}
                        </dd>
                      </div>
                      <div v-if="selectedAsset.duration !== undefined">
                        <dt>{{ t("app.inspector.duration") }}</dt>
                        <dd>{{ duration(selectedAsset.duration) }}</dd>
                      </div>
                      <div>
                        <dt>{{ t("app.inspector.dateSource") }}</dt>
                        <dd>
                          {{
                            selectedAsset.capturedAtSource ||
                            t("app.inspector.unknown")
                          }}
                        </dd>
                      </div>
                      <div
                        v-if="selectedAsset.capturedAtConfidence !== undefined"
                      >
                        <dt>{{ t("app.inspector.dateConfidence") }}</dt>
                        <dd>
                          {{
                            formatNumber(selectedAsset.capturedAtConfidence, {
                              style: "percent",
                            })
                          }}
                        </dd>
                      </div>
                    </dl>
                  </details>
                  <form
                    class="category-editor"
                    :aria-label="t('scenePlan.categories')"
                    @submit.prevent="saveCategories"
                  >
                    <h3>{{ t("scenePlan.categories") }}</h3>
                    <small id="category-help">{{
                      t("scenePlan.categoriesHint")
                    }}</small>
                    <div
                      v-for="(_, index) in categoryDraft"
                      :key="index"
                      class="category-row"
                    >
                      <label class="field">
                        {{
                          t("scenePlan.categoryLabel", {
                            number: formatNumber(index + 1),
                          })
                        }}
                        <textarea
                          v-model="categoryDraft[index]"
                          data-testid="category-tag"
                          rows="2"
                          :disabled="!!busy || relinkBusy"
                          aria-describedby="category-help"
                          required
                          @input="categoryDirty = true"
                        />
                      </label>
                      <button
                        type="button"
                        class="icon-button"
                        data-testid="remove-category"
                        :disabled="!!busy || relinkBusy"
                        :aria-label="
                          t('scenePlan.removeCategory', {
                            number: formatNumber(index + 1),
                          })
                        "
                        @click="removeCategory(index)"
                      >
                        <Icon name="reject" :size="16" />
                      </button>
                    </div>
                    <button
                      type="button"
                      class="secondary"
                      data-testid="add-category"
                      :disabled="!!busy || relinkBusy"
                      @click="addCategory"
                    >
                      <Icon name="plus" :size="16" />{{
                        t("scenePlan.addCategory")
                      }}
                    </button>
                    <button
                      class="secondary"
                      data-testid="save-category-tags"
                      :disabled="!categoryDirty || !!busy || relinkBusy"
                    >
                      {{ t("scenePlan.saveCategories") }}
                    </button>
                  </form>
                  <SourceDetails :asset="selectedAsset" />
                  <div class="rating-control">
                    <span>{{ t("app.inspector.rating") }}</span>
                    <div>
                      <button
                        v-for="rating in 5"
                        :key="rating"
                        :class="{
                          active: (selectedAsset.rating ?? 0) >= rating,
                        }"
                        :aria-label="
                          t('app.inspector.rate', { count: rating }, rating)
                        "
                        :aria-pressed="selectedAsset.rating === rating"
                        :disabled="!!busy"
                        @click="rateAsset(selectedAsset, rating)"
                      >
                        <Icon name="star" :size="20" /></button
                      ><button
                        v-if="selectedAsset.rating"
                        class="text-button clear-rating"
                        :disabled="!!busy"
                        @click="rateAsset(selectedAsset, 0)"
                      >
                        {{ t("app.inspector.clearRating") }}
                      </button>
                    </div>
                  </div>
                  <div class="inspector-controls">
                    <button
                      :aria-pressed="!!selectedAsset.state.favorite"
                      :class="{ active: selectedAsset.state.favorite }"
                      :disabled="!!busy"
                      @click="toggleAsset(selectedAsset, 'favorite')"
                    >
                      <Icon name="heart" :size="16" />{{
                        t("app.inspector.favorite")
                      }}</button
                    ><button
                      :aria-pressed="!!selectedAsset.state.locked"
                      :class="{ active: selectedAsset.state.locked }"
                      :disabled="!!busy"
                      @click="toggleAsset(selectedAsset, 'locked')"
                    >
                      <Icon name="lock" :size="16" />{{
                        t("app.inspector.alwaysInclude")
                      }}</button
                    ><button
                      :aria-pressed="!!selectedAsset.state.rejected"
                      :class="{ active: selectedAsset.state.rejected }"
                      :disabled="!!busy"
                      @click="toggleAsset(selectedAsset, 'rejected')"
                    >
                      <Icon name="reject" :size="16" />
                      {{
                        selectedAsset.state.rejected
                          ? t("app.inspector.restore")
                          : t("app.inspector.leaveOut")
                      }}
                    </button>
                  </div>
                  <div
                    class="selected-source-status"
                    :class="{
                      unavailable:
                        sourceStatuses[selectedAsset.id]?.status !==
                          'available' && sourceStatuses[selectedAsset.id],
                    }"
                  >
                    <strong v-if="sourceStatuses[selectedAsset.id]">{{
                      sourceStatuses[selectedAsset.id]?.status === "missing"
                        ? t("app.inspector.missing")
                        : sourceStatuses[selectedAsset.id]?.status ===
                            "inaccessible"
                          ? t("app.inspector.inaccessible")
                          : t("app.inspector.available")
                    }}</strong>
                    <p v-if="sourceStatuses[selectedAsset.id]?.message">
                      {{ t("app.library.offlineHint") }}
                    </p>
                    <button
                      class="secondary"
                      :disabled="!!busy || activeJobs.length > 0 || relinkBusy"
                      @click="openRelink(selectedAsset.id)"
                    >
                      {{ t("app.inspector.relink") }}
                    </button>
                  </div>
                  <p class="source-path" :title="selectedAsset.uri">
                    {{ lastSourceFolder(selectedAsset.uri) }}
                  </p>
                </aside>
              </div>
              <div v-if="total > pageSize" class="pagination">
                <span>{{
                  t("app.library.page", {
                    from: formatNumber(offset + 1),
                    to: formatNumber(Math.min(offset + pageSize, total)),
                    count: formatNumber(total),
                  })
                }}</span>
                <div>
                  <button
                    class="secondary"
                    :disabled="offset === 0 || !!busy"
                    @click="changePage(-1)"
                  >
                    {{ t("app.actions.previous") }}</button><button
                    class="secondary"
                    :disabled="offset + pageSize >= total || !!busy"
                    @click="changePage(1)"
                  >
                    {{ t("app.actions.next")
                    }}<Icon name="chevron" :size="14" />
                  </button>
                </div>
              </div>
            </template>
            <template v-else-if="tab === 'library'">
              <div v-if="!analyzed" class="empty-state">
                <GardenStones class="empty-state-garden" />
                <h2>
                  {{
                    libraryView === "events"
                      ? t("app.library.organizeTitle")
                      : t("app.library.duplicates")
                  }}
                </h2>
                <p>{{ t("app.library.organizeHint") }}</p>
                <button class="primary" :disabled="!!busy" @click="analyze">
                  {{ t("app.library.organize") }}<Icon name="arrow" />
                </button>
              </div>
              <div
                v-else-if="libraryView === 'events' && events.length"
                class="moment-list"
              >
                <button
                  v-for="(event, index) in events"
                  :key="event.id"
                  class="moment-row"
                  @click="
                    openGroup({
                      title:
                        event.labels.join(' · ') ||
                        t('app.library.moment', { number: index + 1 }),
                      assetIds: event.assetIds,
                    })
                  "
                >
                  <span class="moment-number">{{
                    String(index + 1).padStart(2, "0")
                  }}</span>
                  <div class="moment-copy">
                    <h2>
                      {{
                        event.labels.join(" · ") ||
                        t("app.library.moment", { number: index + 1 })
                      }}
                    </h2>
                    <p>
                      {{ dateLabel(event.startAt)
                      }}<span
                        v-if="
                          event.endAt &&
                          dateLabel(event.endAt) !== dateLabel(event.startAt)
                        "
                      >
                        — {{ dateLabel(event.endAt) }}</span
                      >
                    </p>
                  </div>
                  <span class="moment-count">{{
                    t(
                      "app.library.memoriesCount",
                      { count: formatNumber(event.assetIds.length) },
                      event.assetIds.length,
                    )
                  }}</span><Icon name="arrow" />
                </button>
              </div>
              <div
                v-else-if="libraryView === 'duplicates' && duplicates.length"
                class="moment-list"
              >
                <button
                  v-for="(group, index) in duplicates"
                  :key="group.id"
                  class="moment-row"
                  @click="
                    openGroup({
                      title: `${group.kind === 'exact' ? t('app.library.exactDuplicates') : t('app.library.similarFrames')} · ${index + 1}`,
                      assetIds: group.assetIds,
                      kind: group.kind,
                      index,
                    })
                  "
                >
                  <span class="moment-number">{{
                    String(index + 1).padStart(2, "0")
                  }}</span>
                  <div class="moment-copy">
                    <h2>
                      {{
                        group.kind === "exact"
                          ? t("app.library.duplicateTitle")
                          : t("app.library.similarTitle")
                      }}
                    </h2>
                    <p>
                      {{
                        group.kind === "exact"
                          ? t("app.library.exactDuplicates")
                          : t("app.library.similarFrames")
                      }}
                      ·
                      {{
                        t("app.library.confidence", {
                          count: formatNumber(
                            Math.round(group.confidence * 100),
                          ),
                        })
                      }}
                    </p>
                  </div>
                  <span class="moment-count">{{
                    t(
                      "app.library.filesCount",
                      { count: formatNumber(group.assetIds.length) },
                      group.assetIds.length,
                    )
                  }}</span><Icon name="arrow" />
                </button>
              </div>
              <div v-else class="empty-state">
                <h2>
                  {{
                    libraryView === "events"
                      ? t("app.library.noMoments")
                      : t("app.library.noSimilar")
                  }}
                </h2>
                <p>
                  {{
                    libraryView === "events"
                      ? t("app.library.noMomentsHint")
                      : t("app.library.noSimilarHint")
                  }}
                </p>
              </div>
            </template>
            <div v-if="librarySummary.total > 0" class="workspace-next">
              <button
                class="secondary"
                :disabled="!!busy"
                @click="
                  analyzed ? changeTab('story') : navigateWorkflow('organize')
                "
              >
                {{
                  t(
                    analyzed
                      ? "app.story.continue"
                      : "app.library.continueOrganize",
                  )
                }}<Icon name="arrow" />
              </button>
            </div>
          </div>
        </LibraryWorkspace>
      </KeepAlive>

      <template v-if="tab === 'story'">
        <section
          v-if="storyCreateOpen"
          id="story-create"
          class="inline-form story-create"
          :aria-label="t('app.story.createLabel')"
        >
          <div class="story-create-header">
            <div>
              <h2>{{ t("app.story.createHeading") }}</h2>
              <p>{{ t("app.story.createHint") }}</p>
            </div>
            <button
              type="button"
              class="icon-button"
              :aria-label="t('app.story.closeSetup')"
              :disabled="!!busy"
              @click="closeStoryCreate"
            >
              <Icon name="close" :size="18" />
            </button>
          </div>
          <form
            ref="storyCreateForm"
            novalidate
            class="story-create-layout"
            :class="{ 'has-outline-preview': storyArc === 'custom-outline' }"
            :aria-busy="busy === 'planningStory'"
            @submit.prevent="createStory"
          >
            <fieldset
              class="story-create-fields"
              :disabled="!!busy || relinkBusy"
            >
              <legend class="sr-only">{{ t("app.story.createLabel") }}</legend>
              <label class="field"
                >{{ t("app.story.title")
                }}<input
                  v-model="storyTitle"
                  name="story-title"
                  :placeholder="t('app.story.titlePlaceholder')"
                  :aria-invalid="storyCreateAttempted && storyTitleInvalid"
                  :aria-describedby="
                    storyCreateAttempted && storyTitleInvalid
                      ? 'story-title-error'
                      : undefined
                  "
                  required
                /><small
                  v-if="storyCreateAttempted && storyTitleInvalid"
                  id="story-title-error"
                  class="field-error"
                  role="alert"
                  >{{ t("app.feedback.storyName") }}</small
                ></label
              ><label class="field"
                >{{ t("app.story.structure")
                }}<select v-model="storyArc" name="story-template">
                  <option value="blank">{{ t("app.create.openStory") }}</option>
                  <option value="proposal-film">
                    {{ t("app.create.proposal") }}
                  </option>
                  <option value="journey">
                    {{ t("app.story.arcs.journey") }}
                  </option>
                  <option value="event-recap">
                    {{ t("app.story.arcs.eventRecap") }}
                  </option>
                  <option value="then-now">
                    {{ t("app.story.arcs.thenNow") }}
                  </option>
                  <option value="portrait">
                    {{ t("app.story.arcs.portrait") }}
                  </option>
                  <option value="day-in-life">
                    {{ t("app.story.arcs.dayInLife") }}
                  </option>
                  <option value="letters">
                    {{ t("app.story.arcs.letters") }}
                  </option>
                  <option value="collection">
                    {{ t("app.story.arcs.collection") }}
                  </option>
                  <option value="custom-outline">
                    {{ t("app.story.arcs.custom") }}
                  </option>
                </select></label
              ><label
                v-if="storyArc === 'custom-outline'"
                class="field story-outline-field"
                >{{ t("app.story.customOutline")
                }}<textarea
                  v-model="storyCustomOutline"
                  name="story-custom-outline"
                  data-testid="story-custom-outline"
                  rows="5"
                  required
                  :aria-invalid="storyCreateAttempted && storyOutlineInvalid"
                  :aria-describedby="
                    storyCreateAttempted && storyOutlineInvalid
                      ? 'story-outline-help story-outline-error'
                      : 'story-outline-help'
                  "
                  :placeholder="t('app.story.customOutlinePlaceholder')"
                /><small id="story-outline-help">{{
                  t("app.story.customOutlineHint")
                }}</small
                ><small
                  v-if="storyCreateAttempted && storyOutlineInvalid"
                  id="story-outline-error"
                  class="field-error"
                  role="alert"
                  >{{ t("app.feedback.storyOutlineInvalid") }}</small
                ></label
              ><label class="field story-scope-field"
                >{{ t("app.story.scope")
                }}<select v-model="storyScope" name="story-scope">
                  <option value="library">{{ t("app.story.scopeAll") }}</option>
                  <option value="page">
                    {{ t("app.story.scopePage", { count: assets.length }) }}
                  </option></select
                ><small>{{ t("app.story.scopeHint") }}</small></label
              ><label class="field compact-field"
                >{{ t("app.create.target")
                }}<input
                  v-model.number="targetDuration"
                  name="target-duration"
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  :aria-invalid="storyCreateAttempted && storyTargetInvalid"
                  :aria-describedby="
                    storyCreateAttempted && storyTargetInvalid
                      ? 'story-target-error'
                      : undefined
                  "
                  @input="storyTimingEdited = true"
                /><small
                  v-if="storyCreateAttempted && storyTargetInvalid"
                  id="story-target-error"
                  class="field-error"
                  role="alert"
                  >{{ t("app.feedback.durationInvalid") }}</small
                ></label
              ><label class="field compact-field"
                >{{ t("app.create.maximum")
                }}<input
                  v-model.number="maxDuration"
                  name="max-duration"
                  type="number"
                  min="0.01"
                  step="any"
                  required
                  :aria-invalid="storyCreateAttempted && storyMaximumInvalid"
                  :aria-describedby="
                    storyCreateAttempted && storyMaximumInvalid
                      ? 'story-maximum-error'
                      : undefined
                  "
                  @input="storyTimingEdited = true"
                /><small
                  v-if="storyCreateAttempted && storyMaximumInvalid"
                  id="story-maximum-error"
                  class="field-error"
                  role="alert"
                  >{{ t("app.feedback.durationInvalid") }}</small
                ></label
              >
              <div class="story-create-actions">
                <button class="primary" :disabled="!!busy">
                  {{
                    busy === "planningStory"
                      ? t("app.activity.tasks.planningStory")
                      : t("app.story.plan")
                  }}<Icon name="arrow" />
                </button>
                <p>{{ t("app.story.setupNext") }}</p>
              </div>
            </fieldset>
            <aside
              v-if="storyArc === 'custom-outline'"
              class="story-outline-preview"
              :aria-label="t('app.story.outlinePreview')"
              data-testid="story-outline-preview"
            >
              <h3>{{ t("app.story.outlinePreview") }}</h3>
              <p class="outline-count" aria-live="polite">
                {{
                  t("app.story.outlineCount", {
                    count: formatNumber(customOutline.length),
                  })
                }}
              </p>
              <ol v-if="customOutline.length">
                <li
                  v-for="(heading, index) in customOutline.slice(0, 30)"
                  :key="index"
                >
                  {{ heading }}
                </li>
              </ol>
              <p v-else class="outline-placeholder">
                {{ t("app.story.outlinePreviewEmpty") }}
              </p>
              <small>{{ t("app.story.outlinePreviewHint") }}</small>
            </aside>
          </form>
        </section>
        <div
          v-if="!project.stories.length && !storyCreateOpen"
          class="empty-state story-empty"
        >
          <GardenStones class="empty-state-garden" />
          <h2>{{ t("app.story.emptyTitle") }}</h2>
          <p>{{ t("app.story.emptyHint") }}</p>
          <button class="primary" @click="openStoryCreate">
            {{ t("app.story.createFirst") }}<Icon name="arrow" />
          </button>
        </div>
        <template v-else-if="activeStory && !storyCreateOpen">
          <div class="story-selection">
            <label
              >{{ t("app.story.workingOn")
              }}<select
                :value="activeStory.id"
                :aria-label="t('app.story.active')"
                :disabled="
                  !!busy || relinkBusy || storyReviewBusy || storyReviewPending
                "
                @change="changeStory"
              >
                <option
                  v-for="story in project.stories"
                  :key="story.id"
                  :value="story.id"
                >
                  {{ story.title }}
                </option>
              </select></label
            >
            <div
              v-if="expertMode"
              class="story-workflow"
              data-testid="story-workflow"
              role="group"
              :aria-label="t('app.story.workflow.label')"
            >
              <button
                type="button"
                class="story-workflow-step"
                :class="{ active: storyPerspective === 'graph' }"
                @click="changeStoryPerspective('graph')"
              >
                <span class="story-workflow-index">01</span>
                <span>{{ t("app.story.workflow.mindMap") }}</span>
              </button>
              <span class="story-workflow-connector" aria-hidden="true" />
              <button
                type="button"
                class="story-workflow-step"
                @click="
                  pipelineWorkbenchOpen = true;
                  pipelineWorkbenchMode = 'drawer';
                "
              >
                <span class="story-workflow-index">02</span>
                <span>{{ t("app.story.workflow.pipeline") }}</span>
              </button>
              <span class="story-workflow-connector" aria-hidden="true" />
              <button
                type="button"
                class="story-workflow-step"
                :disabled="
                  !!busy || beatDirty || storyReviewBusy || storyReviewPending
                "
                @click="compose"
              >
                <span class="story-workflow-index">03</span>
                <span>{{ t("app.story.workflow.composeEdit") }}</span>
              </button>
            </div>
            <div
              class="perspective-nav"
              role="tablist"
              :aria-label="t('app.storyGraph.perspectives.label')"
              @keydown="handlePerspectiveKeyboard"
            >
              <button
                id="story-tab-outline"
                type="button"
                role="tab"
                :tabindex="storyPerspective === 'outline' ? 0 : -1"
                aria-controls="story-perspective-panel"
                class="perspective-tab-btn"
                :class="{ active: storyPerspective === 'outline' }"
                :aria-selected="storyPerspective === 'outline'"
                data-testid="perspective-tab-outline"
                @click="changeStoryPerspective('outline')"
              >
                <Icon name="layers" :size="14" />
                {{ t("app.storyGraph.perspectives.outline") }}
              </button>
              <button
                id="story-tab-graph"
                type="button"
                role="tab"
                :tabindex="storyPerspective === 'graph' ? 0 : -1"
                aria-controls="story-perspective-panel"
                class="perspective-tab-btn"
                :class="{ active: storyPerspective === 'graph' }"
                :aria-selected="storyPerspective === 'graph'"
                data-testid="perspective-tab-graph"
                @click="changeStoryPerspective('graph')"
              >
                <Icon name="film" :size="14" />
                {{ t("app.storyGraph.perspectives.graph") }}
              </button>
              <button
                id="story-tab-storyboard"
                type="button"
                role="tab"
                :tabindex="storyPerspective === 'storyboard' ? 0 : -1"
                aria-controls="story-perspective-panel"
                class="perspective-tab-btn"
                :class="{ active: storyPerspective === 'storyboard' }"
                :aria-selected="storyPerspective === 'storyboard'"
                data-testid="perspective-tab-storyboard"
                @click="changeStoryPerspective('storyboard')"
              >
                <Icon name="grid" :size="14" />
                {{ t("app.storyGraph.perspectives.storyboard") }}
              </button>
            </div>
            <span>{{
              t("app.story.timing", {
                target: duration(activeStory.targetDuration),
                maximum: duration(activeStory.maxDuration),
              })
            }}</span><button
              v-if="expertMode"
              class="secondary pipeline-action"
              :disabled="
                !!busy || beatDirty || storyReviewBusy || storyReviewPending
              "
              @click="
                pipelineWorkbenchOpen = true;
                pipelineWorkbenchMode = 'drawer';
              "
            >
              <Icon name="layers" :size="14" />
              {{ t("app.pipeline.title") }}</button
            ><button
              class="secondary variants-action"
              :disabled="
                !!busy || beatDirty || storyReviewBusy || storyReviewPending
              "
              data-testid="creative-variants-btn"
              @click="variantsModalOpen = true"
            >
              <Icon name="copy" :size="14" />
              {{ t("app.variants.modalTitle") }}</button
            ><button
              class="primary"
              :disabled="
                !!busy || beatDirty || storyReviewBusy || storyReviewPending
              "
              @click="compose"
            >
              {{ t("app.story.compose") }}<Icon name="arrow" />
            </button>
          </div>

          <section
            id="story-perspective-panel"
            class="story-perspective-panel"
            role="tabpanel"
            :aria-labelledby="`story-tab-${storyPerspective}`"
            tabindex="0"
          >
            <details
              v-if="
                activeComposition?.storyId === activeStory.id &&
                storyPerspective === 'outline'
              "
              class="storytelling-disclosure"
              data-testid="storytelling-disclosure"
              :open="storyCoverageOpen"
              @toggle="
                storyCoverageOpen = ($event.target as HTMLDetailsElement).open
              "
            >
              <summary>{{ t("storytelling.title") }}</summary>
              <StorytellingCoverage
                v-if="storyCoverageOpen"
                :project-id="project.id"
                :story="activeStory"
                :composition="activeComposition"
                :busy="
                  !!busy ||
                  beatDirty ||
                  relinkBusy ||
                  storyReviewBusy ||
                  storyReviewPending
                "
                auto-review
                @open-beat="openCoverageBeat"
                @open-shot="openTimelineTarget"
                @edit-narration="openCoverageBeat($event, true)"
              />
            </details>
            <!-- Story Graph Perspective -->
            <div
              v-if="storyPerspective === 'graph' && beatDirty && !busy"
              class="graph-save-recovery"
              role="status"
            >
              <span>{{ t("app.story.dirty") }}</span>
              <button
                type="button"
                class="secondary"
                @click="retryGraphBeatSave"
              >
                {{ t("app.story.saveBeat") }}
              </button>
            </div>
            <StoryGraphView
              v-if="storyPerspective === 'graph'"
              :key="`graph-${activeStory.id}`"
              :story="activeStory"
              :composition="activeComposition"
              :assets="assets"
              :media-statuses="sourceStatuses"
              :active-beat-id="activeBeat?.id"
              :mutation-disabled="
                !!busy || relinkBusy || storyReviewBusy || storyReviewPending
              "
              :editing-disabled="
                (!!busy && busy !== 'savingBeat') ||
                relinkBusy ||
                storyReviewBusy ||
                storyReviewPending
              "
              @select-beat="handleSelectBeat"
              @update-story="handleStoryUpdate"
              @edit-beat="handleGraphBeatEdit"
              @navigate-timeline="handleNavigateTimeline"
              @compose="compose"
            />

            <!-- Storyboard Perspective -->
            <StoryboardView
              v-else-if="storyPerspective === 'storyboard'"
              :key="`storyboard-${activeStory.id}`"
              :project-id="project.id"
              :source-version="sourceVersion"
              :story="activeStory"
              :composition="activeComposition"
              :assets="cachedAssets"
              :media-statuses="sourceStatuses"
              :active-beat-id="activeBeat?.id"
              :disabled="
                !!busy ||
                relinkBusy ||
                beatDirty ||
                storyReviewBusy ||
                storyReviewPending
              "
              @select-beat="handleSelectBeat"
              @navigate-timeline="handleNavigateTimeline"
              @compose="compose"
            />

            <!-- Outline Perspective (Preexisting Workflow) -->
            <div v-else class="story-room story-board">
              <aside class="beat-list" :aria-label="t('app.story.beats')">
                <button
                  v-for="(beat, index) in activeStory.beats"
                  :key="beat.id"
                  :class="{ active: activeBeatIndex === index }"
                  :aria-current="activeBeatIndex === index ? 'step' : undefined"
                  :disabled="
                    !!busy ||
                    relinkBusy ||
                    storyReviewBusy ||
                    storyReviewPending ||
                    (beatDirty && activeBeatIndex !== index)
                  "
                  @click="activeBeatIndex = index"
                >
                  <span class="beat-number">{{
                    String(index + 1).padStart(2, "0")
                  }}</span><span
                    ><strong>{{ beat.title }}</strong
                    ><span v-if="beat.intent" class="beat-intent-summary">{{
                      beat.intent
                    }}</span>
                    <small class="beat-timing"
                      ><span class="beat-target">{{
                        t("app.composition.target", {
                          duration: duration(beat.targetDuration),
                        })
                      }}</span>
                      ·
                      {{
                        t("app.story.selected", {
                          count: beat.selectedAssetIds?.length ?? 0,
                        })
                      }}<span
                        v-if="activeComposition?.storyId === activeStory.id"
                      >
                        ·
                        {{
                          t("app.story.actual", {
                            duration: duration(beatActual(beat.id)),
                          })
                        }}</span
                      ><span
                        v-if="activeComposition?.storyId === activeStory.id"
                        class="beat-duration-status"
                        :class="
                          durationStatus(
                            beatActual(beat.id),
                            beat.targetDuration,
                            beat.maxDuration,
                          )
                        "
                      >
                        ·
                        {{
                          t(
                            `app.composition.status.${durationStatus(beatActual(beat.id), beat.targetDuration, beat.maxDuration)}`,
                          )
                        }}</span
                      ></small
                    ></span
                  ><Icon name="chevron" :size="14" />
                </button>
              </aside>
              <section
                v-if="activeBeat"
                class="beat-editor"
                data-stone="anchor"
                :aria-label="t('app.story.editBeat')"
              >
                <div class="beat-editor-heading">
                  <div>
                    <h2>{{ activeBeat.title }}</h2>
                  </div>
                  <button
                    class="secondary"
                    :disabled="
                      !beatDirty ||
                      !!busy ||
                      storyReviewBusy ||
                      storyReviewPending
                    "
                    @click="saveBeat()"
                  >
                    {{ t("app.story.saveBeat")
                    }}<Icon name="check" :size="15" />
                  </button>
                </div>
                <div class="beat-editor-workspace">
                  <div class="beat-editor-tools">
                    <div class="beat-fields">
                      <label class="field"
                        >{{ t("app.story.beatTitle")
                        }}<input
                          v-model="beatDraft.title"
                          :disabled="
                            (!!busy && busy !== 'savingBeat') ||
                            relinkBusy ||
                            ((storyReviewBusy || storyReviewPending) &&
                              busy !== 'savingBeat')
                          "
                          :aria-label="t('app.story.beatTitle')"
                          @input="beatDirty = true" /></label
                      ><label class="field compact-field"
                        >{{ t("app.story.beatDurationLabel")
                        }}<input
                          v-model.number="beatDraft.targetDuration"
                          :disabled="
                            (!!busy && busy !== 'savingBeat') ||
                            relinkBusy ||
                            ((storyReviewBusy || storyReviewPending) &&
                              busy !== 'savingBeat')
                          "
                          :aria-label="t('app.story.beatDuration')"
                          type="number"
                          min="0.01"
                          step="any"
                          @input="beatDirty = true" /></label
                      ><label class="field intent-field"
                        >{{ t("app.story.intent")
                        }}<textarea
                          v-model="beatDraft.intent"
                          :disabled="
                            (!!busy && busy !== 'savingBeat') ||
                            relinkBusy ||
                            ((storyReviewBusy || storyReviewPending) &&
                              busy !== 'savingBeat')
                          "
                          :aria-label="t('app.story.beatIntent')"
                          rows="2"
                          @input="beatDirty = true"
                        />
                      </label>
                    </div>
                    <details
                      class="story-writing-tools"
                      :open="
                        expertMode ||
                        !!beatDraft.narration ||
                        !!beatDraft.visualDirection ||
                        storyReviewPending ||
                        storyReviewBusy
                      "
                    >
                      <summary>
                        <span>{{ t("app.workspaceMode.scriptTools") }}</span>
                        <span
                          v-if="
                            beatDraft.narration.trim() ||
                            beatDraft.visualDirection.trim()
                          "
                          class="story-writing-script-state"
                        >
                          {{ t("scriptReview.hasNotes") }}
                        </span>
                        <span
                          v-if="storyReviewPendingCount"
                          class="story-writing-review-count"
                          role="status"
                        >
                          {{
                            t(
                              "scriptReview.pendingCount",
                              { count: formatNumber(storyReviewPendingCount) },
                              storyReviewPendingCount,
                            )
                          }}
                        </span>
                      </summary>
                      <div class="beat-script-fields">
                        <label class="field"
                          >{{ t("scenePlan.narration")
                          }}<textarea
                            ref="narrationInput"
                            v-model="beatDraft.narration"
                            :disabled="
                              (!!busy && busy !== 'savingBeat') ||
                              relinkBusy ||
                              ((storyReviewBusy || storyReviewPending) &&
                                busy !== 'savingBeat')
                            "
                            data-testid="beat-script-narration"
                            rows="3"
                            maxlength="8000"
                            @input="beatDirty = true"
                          />
                        </label>
                        <label class="field"
                          >{{ t("scenePlan.visualDirection")
                          }}<textarea
                            v-model="beatDraft.visualDirection"
                            :disabled="
                              (!!busy && busy !== 'savingBeat') ||
                              relinkBusy ||
                              ((storyReviewBusy || storyReviewPending) &&
                                busy !== 'savingBeat')
                            "
                            data-testid="beat-script-visual-direction"
                            rows="3"
                            maxlength="8000"
                            @input="beatDirty = true"
                          />
                        </label>
                      </div>
                      <StoryScriptReview
                        :key="
                          JSON.stringify([
                            project.id,
                            activeStory.id,
                            activeBeat.id,
                          ])
                        "
                        ref="scriptReviewPanel"
                        :project-id="project.id"
                        :story-id="activeStory.id"
                        :beat-id="activeBeat.id"
                        :jobs="jobs"
                        :disabled="!!busy || relinkBusy"
                        :prepare="() => flushPending(true)"
                        @accepted="scriptReviewAccepted"
                        @activity="refreshJobs"
                        @busy="storyReviewBusy = $event"
                        @pending="panelReviewPending = $event"
                        @pending-count="storyReviewPendingCount = $event"
                      />
                    </details>
                  </div>
                  <div class="beat-editor-memories">
                    <div class="candidate-heading">
                      <h3>{{ t("app.story.choose") }}</h3>
                      <span>{{
                        t("app.story.candidates", {
                          selected: beatDraft.selectedAssetIds.length,
                          count: candidateIds.length,
                        })
                      }}</span>
                    </div>
                    <div class="story-suggestion-actions">
                      <button
                        class="secondary"
                        :disabled="!!busy"
                        @click="refreshSuggestions"
                      >
                        <Icon name="refresh" :size="15" />{{
                          t("app.story.refreshSuggestions")
                        }}</button
                      ><small>{{ t("app.story.refreshHint") }}</small>
                    </div>
                    <p class="candidate-guidance">
                      {{ t("app.story.mustIncludeHint") }}
                    </p>
                    <p v-if="beatDirty" class="edit-note" role="status">
                      {{ t("app.story.dirty") }}
                    </p>
                    <section
                      v-if="selectedBeatAssets.length"
                      class="selected-memories"
                      :aria-label="t('app.story.mustInclude')"
                    >
                      <h3>{{ t("app.story.mustInclude") }}</h3>
                      <div class="candidate-sheet">
                        <AssetCard
                          v-for="asset in selectedBeatAssets"
                          :key="asset.id"
                          :asset="asset"
                          :source-status="sourceStatuses[asset.id]"
                          choice
                          :mutation-disabled="!!busy || relinkBusy"
                          chosen
                          @select="chooseCandidate"
                        />
                      </div>
                    </section>
                    <h3 v-if="candidateAssets.length">
                      {{ t("app.story.suggestions") }}
                    </h3>
                    <div v-if="candidateAssets.length" class="candidate-sheet">
                      <AssetCard
                        v-for="asset in candidateAssets.filter(
                          (item) =>
                            !beatDraft.selectedAssetIds.includes(item.id),
                        )"
                        :key="asset.id"
                        :asset="asset"
                        :source-status="sourceStatuses[asset.id]"
                        choice
                        :mutation-disabled="!!busy || relinkBusy"
                        :chosen="beatDraft.selectedAssetIds.includes(asset.id)"
                        @select="chooseCandidate"
                      />
                    </div>
                    <div v-else class="small-empty">
                      {{ t("app.story.noCandidates") }}
                    </div>
                    <div v-if="candidateIds.length > 24" class="pagination">
                      <span>{{
                        t("app.story.candidatePage", {
                          from: formatNumber(candidateOffset + 1),
                          to: formatNumber(
                            Math.min(candidateOffset + 24, candidateIds.length),
                          ),
                          count: formatNumber(candidateIds.length),
                        })
                      }}</span>
                      <div>
                        <button
                          class="secondary"
                          :disabled="candidateOffset === 0"
                          @click="
                            candidateOffset -= 24;
                            run('loadingCandidates', loadCandidates);
                          "
                        >
                          {{ t("app.actions.previous") }}</button><button
                          class="secondary"
                          :disabled="
                            candidateOffset + 24 >= candidateIds.length
                          "
                          @click="
                            candidateOffset += 24;
                            run('loadingCandidates', loadCandidates);
                          "
                        >
                          {{ t("app.actions.next") }}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>
          </section>
        </template>
      </template>

      <section
        v-show="tab === 'edit' || tab === 'export'"
        class="editing-workflow"
      >
        <div v-if="!activeComposition" class="empty-state">
          <GardenStones class="empty-state-garden" />
          <h2>{{ t("app.composition.emptyTitle") }}</h2>
          <p>{{ t("app.composition.emptyHint") }}</p>
          <button class="primary" @click="changeTab('story')">
            {{ t("app.composition.goStory") }}<Icon name="arrow" />
          </button>
        </div>
        <template v-else>
          <div class="composition-heading">
            <div>
              <h2>{{ compositionTitle }}</h2>
              <p v-if="tab === 'export'">
                <strong>{{ duration(activeComposition.duration) }}</strong><span
                  >{{
                    t(
                      "app.composition.clips",
                      { count: formatNumber(clipCount) },
                      clipCount,
                    )
                  }}<span class="composition-duration-status">
                    ·
                    {{
                      t(
                        `app.composition.status.${durationStatus(activeComposition.duration, compositionStory?.targetDuration, compositionStory?.maxDuration)}`,
                      )
                    }}</span
                  ></span
                >
              </p>
              <p
                v-if="compositionStory && tab === 'export'"
                class="composition-target"
              >
                {{
                  t("app.composition.target", {
                    duration: duration(compositionStory.targetDuration),
                  })
                }}
                ·
                {{
                  t("app.composition.maximum", {
                    duration: duration(compositionStory.maxDuration),
                  })
                }}
              </p>
            </div>
            <label v-if="project.timelines.length > 1" class="cut-select"
              >{{ t("app.composition.cut")
              }}<select
                :value="activeComposition.id"
                :aria-label="t('app.composition.active')"
                :disabled="!!busy || relinkBusy"
                @change="changeComposition"
              >
                <option
                  v-for="(composition, index) in project.timelines"
                  :key="composition.id"
                  :value="composition.id"
                >
                  {{ t("app.composition.cutNumber", { number: index + 1 }) }}
                  ·
                  {{ duration(composition.duration) }}
                </option>
              </select></label
            ><button class="primary" :disabled="!!busy" @click="renderPreview">
              <Icon name="play" :size="16" />{{
                busy === "renderingPreview"
                  ? t("app.composition.rendering")
                  : previewVersion
                    ? t("app.composition.renderAgain")
                    : t("app.composition.render")
              }}
            </button>
          </div>
          <p v-if="lookOverride" class="preview-stale" role="status">
            {{
              t("looks.previewOverride", {
                preset: t(`looks.presets.${lookOverride.preset}`),
              })
            }}
          </p>
          <p
            v-if="previewVersion && previewStale"
            class="preview-stale"
            role="status"
          >
            {{ t("app.composition.stale") }}
          </p>
          <button
            v-if="previewVersion && tab === 'edit'"
            class="secondary preview-toggle"
            :aria-expanded="showRenderedPreview"
            @click="showRenderedPreview = !showRenderedPreview"
          >
            {{
              showRenderedPreview
                ? t("app.composition.hidePreview")
                : t("app.composition.showPreview")
            }}
          </button>
          <div
            class="output-workspace"
            :class="{ 'output-workspace-export': tab === 'export' }"
          >
            <div
              v-show="tab === 'export' || renderedPreviewVisible"
              class="output-preview"
            >
              <div v-if="renderedPreviewVisible" class="preview-screen">
                <video
                  ref="renderedPlayer"
                  :key="previewVersion"
                  v-rendered-preview="previewVersion"
                  crossorigin="anonymous"
                  :src="previewUrl(previewVersion)"
                  controls
                  preload="metadata"
                  :aria-label="t('app.composition.preview')"
                /><span class="preview-caption"
                  >{{ t("app.composition.yourFilm") }} ·
                  {{ duration(activeComposition.duration) }}</span
                >
              </div>
              <div
                v-else-if="tab === 'export' && !previewVersion"
                class="preview-placeholder"
              >
                <Icon name="play" :size="36" /><span>{{
                  busy === "renderingPreview"
                    ? t("app.composition.renderHint")
                    : t("app.composition.previewHint")
                }}</span>
              </div>
            </div>
            <ExportWorkspace
              v-if="tab === 'export'"
              :story="compositionStory"
              :offline-media="
                assets.some(
                  (asset) =>
                    (
                      asset.metadata['openfilm.collectDelivery'] as
                        { quality?: unknown } | undefined
                    )?.quality === 'offline-only',
                )
              "
              :project-id="project.id"
              :composition="activeComposition"
              :busy="!!busy"
              :expert-mode="expertMode"
              :path="exportPath"
              :filename="exportFilename"
              :format="exportFormat"
              :stale="exportStale"
              :report="exportReport"
              :look-override="lookOverride"
              :project-settings="project.settings"
              :project-content-locale="project.projectContentLocale ?? 'en-US'"
              :quality="outputQuality"
              :caption-track-id="outputCaptionTrackId"
              @open-beat="openCoverageBeat"
              @open-shot="openTimelineTarget"
              @edit-narration="openCoverageBeat($event, true)"
              @look="changeOutputLook"
              @quality="changeOutputQuality"
              @caption-track="changeOutputCaptionTrack"
              @export="exportFilm"
              @profile-busy="exportProfileBusy"
            />
          </div>
          <CollectMediaPanel
            v-if="tab === 'export'"
            :key="`${project.id}:${projectGeneration}`"
            :project="project"
            :composition="activeComposition"
            :disabled="!!busy || relinkBusy || activeJobs.length > 0"
            @busy="collectBusy = $event"
          />
          <TimelineEditor
            v-if="editorMountRequested"
            v-show="tab === 'edit'"
            :key="`${project.id}:${activeComposition.id}:${projectGeneration}`"
            ref="timelineEditor"
            :project-id="project.id"
            :composition-id="activeComposition.id"
            :caption-track-id="outputCaptionTrackId"
            :project-settings="project.settings"
            :active="tab === 'edit'"
            :expert-mode="expertMode"
            :shortcuts-blocked="
              !!busy ||
              (pipelineWorkbenchOpen && pipelineWorkbenchMode !== 'bar')
            "
            :timebase-pending="cutDeskTimebasePending"
            :timebase-error="cutDeskTimebaseError"
            :preview-visible="showRenderedPreview"
            :source-statuses="sourceStatuses"
            :source-version="sourceVersion"
            :jobs="jobs"
            :analysis-recovery="analysisRecovery"
            :recovering-analysis-jobs="recoveringAnalysisJobs"
            @ready="markEditorReady"
            @relink="openRelink($event)"
            @change="editorChanged"
            @edited="editorEdited"
            @playback="toggleRenderedPlayback"
            @import-assets="importOpen = true"
            @activity="refreshJobs"
            @preview-reload="proxyStorageChanged"
            @recover-analysis="recoverAnalysis"
            @caption-track="changeOutputCaptionTrack"
            @timebase-change="changeCutDeskTimebase"
          />
        </template>
      </section>
      <footer class="workspace-footer">
        <span
          >{{ project.title }} <span class="footer-dot">·</span>
          <span :title="projectPath ?? ''">{{
            projectPath?.split(/[\\/]/).at(-1)
          }}</span></span
        ><span>{{ t("app.export.footer") }}</span>
      </footer>
    </main>
    <WorkspaceCommands
      v-if="project && workspaceCommandsOpen"
      :commands="workspaceCommands"
      @close="workspaceCommandsOpen = false"
      @execute="runWorkspaceCommand"
    />
    <AppSettings
      v-if="settingsOpen"
      :content-locale="
        project ? (project.projectContentLocale ?? 'en-US') : undefined
      "
      :busy="!!busy || relinkBusy"
      :native="native"
      :default-root="defaultRoot"
      :project="project ?? undefined"
      :active-composition-id="activeCompositionId"
      @preset-applied="presetApplied"
      @close="settingsOpen = false"
      @content-locale="changeFilmLocale"
    />
    <PipelineWorkbench
      v-if="project && pipelineWorkbenchOpen"
      :open="pipelineWorkbenchOpen"
      :initial-mode="pipelineWorkbenchMode"
      :story-id="activeStory?.id"
      :active-story="activeStory"
      :assets="assets"
      :project="project"
      :active-composition-id="activeCompositionId"
      @close="pipelineWorkbenchMode = 'bar'"
      @mode-change="handleWorkbenchModeChange"
      @rough-cut-adopted="handleRoughCutAdopted"
      @navigate-story="handleNavigateStoryFromPipeline"
      @navigate-timeline="handleNavigateTimelineFromPipeline"
    />
    <CreativeVariantComparisonModal
      v-if="project && variantsModalOpen"
      ref="creativeVariantComparisonModal"
      :open="variantsModalOpen"
      :project="project"
      :active-story="activeStory"
      :active-composition-id="activeCompositionId"
      :disabled="!!busy || relinkBusy || activeJobs.length > 0"
      :flush-project-pending="flushProjectPendingForVariantPreview"
      @close="variantsModalOpen = false"
      @adopted="handleVariantAdopted"
      @playback-start="pauseRenderedPlayer"
    />
    <div v-if="busy" class="busy-indicator" role="status">
      <span class="spinner" />{{ t(`app.activity.tasks.${busy}`) }}…
    </div>
  </div>
</template>
