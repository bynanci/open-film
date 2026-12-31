import {
  observeTimelineThumbnail,
  whenThumbnailNear,
} from "../../apps/desktop/src/thumbnail-viewport";
import * as recordAudioPlayback from "../../apps/desktop/src/recordAudioPlayback";
import { sourceColorStyle } from "../../apps/desktop/src/source-color";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { transformSync } from "esbuild";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as core from "@openfilm/core";
import * as solver from "@openfilm/solver";
import * as analysis from "@openfilm/analysis";
import { formatDuration } from "../../apps/desktop/src/i18n/format";
import * as sourceMarks from "../../apps/desktop/src/sourceMarks";
import * as shortcutProfiles from "../../apps/desktop/src/shortcut-profiles";
import * as localPresets from "../../apps/desktop/src/local-presets";
import * as sequenceWaveformCache from "../../apps/desktop/src/sequenceWaveformCache";
import * as sequenceWaveformPreparation from "../../apps/desktop/src/sequenceWaveformPreparation";
import { waveformPath } from "../../apps/desktop/src/waveform";
import {
  ApiError,
  type EditorState,
  type SourceStatus,
  type IntelligenceState,
} from "../../apps/desktop/src/api";
import { sourcePresentation } from "../../apps/desktop/src/sourcePresentation";
import {
  clipControls,
  shorteningAction,
} from "../../apps/desktop/src/editorPresentation";
import { durationStatus } from "../../apps/desktop/src/duration";
import { createNativeBenchmark } from "../../apps/desktop/src/nativeBenchmark";
import { canCreatePhotoDepth } from "../../apps/desktop/src/photo-depth-controls";
import * as clipTransformInteraction from "../../apps/desktop/src/clipTransformInteraction";
import { sameRateDropFrameChoice } from "../../apps/desktop/src/projectTimebase";
import {
  clampFrameStep,
  formatTimecode,
  frameGuideRect,
  mapFramePixelOffsetToViewport,
  nextStableWorkspaceHeight,
  playbackBoundaryAction,
  releasePreviewPlayer,
  restartTimeAtClipBoundary,
  roundFrameDimensions,
  ownsSourceShortcut,
  nextShuttleTier,
  shouldSeekHover,
} from "../../apps/desktop/src/monitor";

const desktopRequire = createRequire(resolve("apps/desktop/package.json"));
interface HostNode {
  tag: string;
  tagName: string;
  text: string;
  props: Record<string, unknown>;
  onPatch?: (key: string) => void;
  children: HostNode[];
  parent: HostNode | null;
  style: Record<string, unknown>;
  currentTime: number;
  readyState: number;
  seeks?: number[];
  volume?: number;
  playbackRate?: number;
  poster?: string;
  onloadedmetadata?: ((event: { currentTarget: HostNode }) => void) | null;
  paused: boolean;
  clientWidth: number;
  clientHeight: number;
  value: unknown;
  selected: boolean;
  selectedIndex: number;
  options: HostNode[];
  ontimeupdate?: (() => void) | null;
  pause: () => void;
  load: () => void;
  removeAttribute: (name: string) => void;
  addEventListener: () => void;
  removeEventListener: () => void;
  getBoundingClientRect: () => {
    left: number;
    top: number;
    width: number;
    height: number;
  };
  querySelector: () => null;
  getRootNode: () => unknown;
}
interface EditorProxy {
  reload: () => Promise<void>;
  flush: () => Promise<boolean>;
  startMicroPreview: () => Promise<void>;
  seekMicroPreview: (offset: number) => Promise<void>;
  applyMicroPreview: () => Promise<void>;
  cancelMicroPreview: () => void;
  activeMicroPreview: core.SceneMicroPreviewProposal | null;
  hasPending: boolean;
  navigateToTime: (
    time: number,
    clipId?: string,
    revision?: string,
  ) => Promise<boolean>;
  navigateToRecordFrame: (frame: number) => Promise<boolean>;
}
interface HostApp {
  mount: (root: HostNode) => EditorProxy;
  unmount: () => void;
}
const vue = desktopRequire("vue") as Record<string, unknown> & {
  createRenderer: (host: object) => {
    createApp: (component: object, props?: object) => HostApp;
  };
  nextTick: () => Promise<void>;
  ref: <T>(value: T) => { value: T };
  reactive: <T extends object>(value: T) => T;
  h: (component: object | string, props?: object) => object;
};
const compiler = desktopRequire("@vue/compiler-sfc") as {
  parse: (source: string, options: object) => { descriptor: unknown };
  compileScript: (descriptor: unknown, options: object) => { content: string };
};

function node(tag: string, text = ""): HostNode {
  let time = 0;
  return {
    tag,
    tagName: tag.toUpperCase(),
    text,
    props: {},
    children: [],
    parent: null,
    style: {},
    readyState: 0,
    seeks: tag === "video" || tag === "audio" ? [] : undefined,
    get currentTime() {
      return time;
    },
    set currentTime(value: number) {
      this.seeks?.push(value);
      time = value;
    },
    paused: true,
    clientWidth: 800,
    clientHeight: 450,
    value: "",
    selected: false,
    selectedIndex: -1,
    get options() {
      return this.children
        .flatMap(flatten)
        .filter((item) => item.tag === "option");
    },
    pause() {
      this.paused = true;
    },
    load() {
      this.paused = true;
      this.readyState = 0;
      time = 0;
    },
    removeAttribute(name) {
      delete this.props[name];
    },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 450 }),
    querySelector: () => null,
    getRootNode: () => document,
  };
}
function flatten(root: HostNode): HostNode[] {
  return [root, ...root.children.flatMap(flatten)];
}
function text(root: HostNode): string {
  return root.text + root.children.map(text).join("");
}
function precisionPicker(root: HostNode) {
  const picker = flatten(root).find((item) =>
    hasClass(item, "precision-source-picker"),
  )!;
  return flatten(picker).find((item) => item.tag === "select");
}
function replacementPicker(root: HostNode) {
  return flatten(root).find((item) =>
    String(item.props["aria-label"]).includes("editor.clip.replacementLabel"),
  )!;
}
function hasClass(root: HostNode, name: string): boolean {
  return String(root.props.class ?? "")
    .split(/\s+/)
    .includes(name);
}

// Compile both the production TimelineEditor and its real composable. The clip
// leaf, if present, is always compiled too. Only unrelated workspace components
// and browser/network I/O are supplied by the host; clip rendering is not mocked.
const compiled = new Map<string, string>();
function compiledScript(path: string, sfc: boolean) {
  const key = `${sfc}:${path}`;
  const cached = compiled.get(key);
  if (cached !== undefined) return cached;
  const source = readFileSync(path, "utf8");
  const content = sfc
    ? compiler.compileScript(
        compiler.parse(source, { filename: path }).descriptor,
        {
          id: path,
          inlineTemplate: true,
        },
      ).content
    : source;
  // Route lazy panels through the same dependency host as static SFCs.
  const code = transformSync(content, {
    loader: "ts",
    format: "cjs",
    supported: { "dynamic-import": false },
  }).code;
  compiled.set(key, code);
  return code;
}

// Re-evaluate every module with fresh dependencies for each mounted editor.
function script(
  path: string,
  dependencies: Record<string, unknown>,
  sfc = false,
): Record<string, unknown> {
  const code = compiledScript(path, sfc);
  const module = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", code)(
    (name: string): unknown => {
      if (name in dependencies) return dependencies[name];
      if (name.endsWith(".vue"))
        return {
          __esModule: true,
          default: script(resolve(dirname(path), name), dependencies, true)
            .default,
        };
      throw new Error(`Unexpected import: ${name}`);
    },
    module,
    module.exports,
  );
  return module.exports;
}

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop();
  vi.unstubAllGlobals();
});

function fixture(count = 500): EditorState {
  const assets = Array.from({ length: count }, (_, index) => ({
    id: `asset-${index}`,
    uri: `file:///synthetic-${index}.mp4`,
    name: `Memory ${index}`,
    mediaType: "video" as const,
    duration: 60,
    dimensions: { width: 1920, height: 1080 },
    tags: [],
    state: {},
    metadata: {},
  }));
  return {
    revision: "revision-before",
    acknowledgedRevision: "receipt-before",
    canUndo: true,
    canRedo: true,
    assets,
    story: {
      id: "story",
      title: "Our memories",
      targetDuration: count * 4,
      maxDuration: count * 5,
      beats: Array.from({ length: Math.ceil(count / 50) }, (_, index) => ({
        id: `beat-${index}`,
        title: `Beat ${index}`,
        candidateAssetIds: assets
          .slice(index * 50, (index + 1) * 50)
          .map((asset) => asset.id),
      })),
    },
    composition: {
      id: "composition",
      storyId: "story",
      duration: count * 4,
      tracks: [
        {
          id: "track",
          type: "video",
          clips: assets.map((asset, index) => ({
            id: `instance-${index}`,
            assetId: asset.id,
            beatId: `beat-${Math.floor(index / 50)}`,
            sourceIn: 0,
            sourceOut: 4,
            timelineStart: index * 4,
            timelineDuration: 4,
          })),
        },
      ],
    },
  };
}

async function settle() {
  await vue.nextTick();
  await vue.nextTick();
  await vue.nextTick();
}
async function mountTimeline(
  initial = fixture(),
  statuses: Record<string, SourceStatus> = {},
  expertMode = false,
  realSource = false,
  projectId = "project",
) {
  const storage = new Map<string, string>();
  const local = {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    removeItem: vi.fn((key: string) => storage.delete(key)),
  };
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    matchMedia: () => ({ matches: false }),
    innerHeight: 900,
  });
  vi.stubGlobal(
    "document",
    Object.assign(new EventTarget(), {
      activeElement: null,
      hidden: false,
      querySelector: () => null,
      getElementById: () => null,
    }),
  );
  vi.stubGlobal(
    "HTMLVideoElement",
    class {
      static [Symbol.hasInstance](node: HostNode | null) {
        return node?.tagName === "VIDEO";
      }
    },
  );
  vi.stubGlobal("Document", class {});
  vi.stubGlobal("HTMLImageElement", class {});
  vi.stubGlobal("ShadowRoot", class {});
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    }),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  let saved = initial;
  let releaseSource!: (value: unknown) => void;
  const sourceResponse = new Promise<unknown>((resolve) => {
    releaseSource = resolve;
  });
  const sourceData: IntelligenceState = {
    sourceHash: "verified-source-hash",
    transcriptTotal: 0,
    transcriptOffset: 0,
    markers: [
      {
        id: "manual-marker",
        assetId: "asset-0",
        time: 1,
        type: "manual",
        label: "Verified source marker",
      },
    ],
  };
  const api = {
    previewMicroPreview: vi.fn(
      async (_id: string, input: solver.BuildMicroPreviewOptions) =>
        solver.buildMicroPreviewProposal(saved, input),
    ),
    seekMicroPreview: vi.fn(
      async (_id: string, input: { offsetSeconds: number }) => ({
        frame: Math.round((2 + input.offsetSeconds) * 30),
        time: 2 + input.offsetSeconds,
        visual: [],
        audible: [],
      }),
    ),
    applyMicroPreview: vi.fn(async () => ({ ok: true, state: saved })),
    cancelMicroPreview: vi.fn(async () => ({ ok: true })),
    editor: vi.fn(async () => saved),
    edit: vi.fn(async () => saved),
    history: vi.fn(async () => saved),
    intelligence: vi.fn(async () => sourceData),
    audioHandles: vi.fn().mockRejectedValue(new Error("No sound handles")),
    sourceWaveforms: vi.fn(async (projectId: string, assetIds: string[]) => ({
      projectId,
      entries: assetIds.map((assetId) => ({
        assetId,
        status: "not-cached" as const,
        sourceHash:
          saved.assets.find((asset) => asset.id === assetId)?.contentHash ??
          "0".repeat(64),
      })),
    })),
    intelligenceProviders: vi.fn(async () => ({
      transcription: { available: true, providerId: "offline-fixture" },
    })),
  };
  const sourceRequest = vi.fn((path: string, options?: RequestInit) =>
    path === "/jobs" && !options?.method
      ? Promise.resolve({ jobs: [] })
      : sourceResponse,
  );
  const clipLabels = vi.fn();
  const laneLabels = vi.fn();
  const locale = vue.ref("en-US");
  const useI18n = () => ({
    t: (key: string, values?: Record<string, unknown>) => {
      if (key === "editor.beats.clipsLabel") laneLabels(values?.title);
      if (key === "editor.clip.select" || key === "editor.clip.selectLocked")
        clipLabels(key, values);
      return `${locale.value}:${key}:${JSON.stringify(values ?? {})}`;
    },
    te: () => true,
  });
  const formatNumber = (value: number, options?: Intl.NumberFormatOptions) =>
    new Intl.NumberFormat(
      locale.value === "en-XA" ? "en-US" : locale.value,
      options,
    ).format(value);
  const io = {
    api,
    request: sourceRequest,
    ApiError,
    sourceUrl: (id: string) => `source:${id}`,
    titlePreviewUrl: (compositionId: string, clipId: string) =>
      `title:${compositionId}:${clipId}`,
    thumbnailUrl: vi.fn((id: string) => `thumbnail:${id}`),
  };
  const i18n = {
    formatNumber,
    formatDuration,
    formatDate: String,
    errorDetail: String,
    localizeError: String,
  };
  const monitorLayout = vue.ref("tabbed");
  const benchmarkInvoke = vi.fn();
  const benchmarkFrame = vi.fn();
  const photoSeek = vi.fn();
  const dependencies: Record<string, unknown> = {
    vue,
    "../thumbnail-viewport": { observeTimelineThumbnail, whenThumbnailNear },
    "vue-i18n": { useI18n },
    "@openfilm/core": core,
    "../source-color": { sourceColorStyle },
    "../frame-scopes": {
      FRAME_SCOPE_MAX_DIMENSION: 512,
      FRAME_SCOPE_COLUMNS: 128,
      FRAME_SCOPE_LEVELS: 256,
      FRAME_SCOPE_VECTOR_SIZE: 128,
      analyzeDecodedFrame: () => undefined,
    },
    "@openfilm/story": {},
    "@openfilm/solver": solver,
    "@openfilm/analysis": analysis,
    "../sourceMarks": sourceMarks,
    "../shortcut-profiles": shortcutProfiles,
    "../recordAudioPlayback": recordAudioPlayback,
    "../local-presets": localPresets,
    "../sequenceWaveformCache": sequenceWaveformCache,
    "../sequenceWaveformPreparation": sequenceWaveformPreparation,
    "../waveform": { waveformPath },
    "../api": io,
    "../photo-depth-controls": { canCreatePhotoDepth },
    "../clipTransformInteraction": clipTransformInteraction,
    "../i18n": i18n,
    "../i18n/format": { formatDuration },
    "../duration": { durationStatus },
    "../preferences": {
      preferences: vue.reactive({
        theme: "system",
        workspaceMode: "expert",
        defaultFilmLocale: "en-US",
        cutDeskMonitorLayout: monitorLayout,
        cutDeskSplitRatio: 0.5,
      }),
      setCutDeskSplitRatio: vi.fn(),
      setCutDeskMonitorLayout: vi.fn((layout: string) => {
        monitorLayout.value = layout;
      }),
      setEditorInspectorOpen: vi.fn(),
    },
    "../nativeBenchmark": {
      nativeBenchmark: createNativeBenchmark({
        isNative: () => false,
        invoke: benchmarkInvoke,
        requestFrame: benchmarkFrame,
        cancelFrame: () => {},
        isVisible: () => true,
        onVisibilityChange: () => () => {},
      }),
    },
    "../graphic-scene-agent-receipt": {
      hasGraphicSceneAgentReceipt: () => false,
    },
    "../monitor": {
      clampFrameStep,
      formatTimecode,
      frameGuideRect,
      mapFramePixelOffsetToViewport,
      nextStableWorkspaceHeight,
      playbackBoundaryAction,
      releasePreviewPlayer,
      restartTimeAtClipBoundary,
      roundFrameDimensions,
      ownsSourceShortcut,
      nextShuttleTier,
      shouldSeekHover,
    },
    "../projectTimebase": { sameRateDropFrameChoice },
    "../editorPresentation": { clipControls, shorteningAction },
    "../sourcePresentation": { sourcePresentation },
    "./Icon.vue": {
      __esModule: true,
      default: {
        props: ["name", "size"],
        render(this: { name: string }) {
          return vue.h("span", { "data-icon": this.name });
        },
      },
    },
    "./SourceDetails.vue": {
      __esModule: true,
      default: { render: () => null },
    },
    "./ShortcutSheet.vue": {
      __esModule: true,
      default: { render: () => null },
    },
    "./PrecisionEditor.vue": {
      __esModule: true,
      default: {
        setup(_props: unknown, context: { expose: (value: object) => void }) {
          context.expose({ hasPending: false, flush: async () => true });
          return () => null;
        },
      },
    },
    "./TranscriptEditor.vue": {
      __esModule: true,
      default: {
        setup(_props: unknown, context: { expose: (value: object) => void }) {
          context.expose({ hasPending: false, flush: async () => true });
          return () => null;
        },
      },
    },
    "./PhotoPresentationPreview.vue": {
      __esModule: true,
      default: {
        setup(_props: unknown, context: { expose: (value: object) => void }) {
          context.expose({ seekTo: photoSeek, pause: vi.fn() });
          return () => null;
        },
      },
    },
    "./NativeCaptionPreview.vue": {
      __esModule: true,
      default: { render: () => vue.h("native-caption") },
    },
    "./PhotoPresentationInspector.vue": {
      __esModule: true,
      default: { render: () => null },
    },
    "./SoundtrackPanel.vue": {
      __esModule: true,
      default: { render: () => null },
    },
  };
  const sourceInstances: Array<{
    props: { active: boolean; busy: boolean };
    exposed: { hasPending: { value: boolean } };
  }> = [];
  if (realSource) {
    const source = script(
      resolve("apps/desktop/src/components/PrecisionEditor.vue"),
      dependencies,
      true,
    ).default as { setup: (props: object, context: object) => unknown };
    dependencies["./PrecisionEditor.vue"] = {
      __esModule: true,
      default: {
        ...source,
        setup(props: object, context: object) {
          sourceInstances.push(
            (
              vue.getCurrentInstance as () => (typeof sourceInstances)[number]
            )(),
          );
          return source.setup(props, context);
        },
      },
    };
  }
  dependencies["../composables/useTimelineEditor"] = script(
    resolve("apps/desktop/src/composables/useTimelineEditor.ts"),
    dependencies,
  );
  dependencies["../composables/useRecordTransport"] = script(
    resolve("apps/desktop/src/composables/useRecordTransport.ts"),
    dependencies,
  );
  const monitor = script(
    resolve("apps/desktop/src/components/RecordMonitor.vue"),
    dependencies,
    true,
  ).default as {
    setup: (props: object, context: object) => unknown;
  };
  const monitorInstances: Array<{
    vnode: { props: Record<string, unknown> };
    exposed: { frame: { value: number }; playing: { value: boolean } };
  }> = [];
  dependencies["./RecordMonitor.vue"] = {
    __esModule: true,
    default: {
      ...monitor,
      setup(props: object, context: object) {
        monitorInstances.push(
          (vue.getCurrentInstance as () => (typeof monitorInstances)[number])(),
        );
        return monitor.setup(props, context);
      },
    },
  };
  const parent = script(
    resolve("apps/desktop/src/components/TimelineEditor.vue"),
    dependencies,
    true,
  ).default as object;
  const renderer = vue.createRenderer({
    createElement: (tag: string) => node(tag),
    createText: (value: string) => node("text", value),
    createComment: (value: string) => node("comment", value),
    setText: (element: HostNode, value: string) => {
      element.text = value;
    },
    setElementText: (element: HostNode, value: string) => {
      element.text = value;
      element.children = [];
    },
    patchProp: (
      element: HostNode,
      key: string,
      _old: unknown,
      value: unknown,
    ) => {
      element.onPatch?.(key);
      element.props[key] = value;
      if (key === "value") element.value = value;
    },
    insert: (element: HostNode, parent: HostNode, anchor?: HostNode) => {
      if (element.parent) {
        const at = element.parent.children.indexOf(element);
        if (at >= 0) element.parent.children.splice(at, 1);
      }
      element.parent = parent;
      const at = anchor ? parent.children.indexOf(anchor) : -1;
      if (at >= 0) parent.children.splice(at, 0, element);
      else parent.children.push(element);
    },
    remove: (element: HostNode) => {
      const parent = element.parent;
      if (!parent) return;
      const at = parent.children.indexOf(element);
      if (at >= 0) parent.children.splice(at, 1);
      element.parent = null;
    },
    parentNode: (element: HostNode) => element.parent,
    nextSibling: (element: HostNode) =>
      element.parent?.children[element.parent.children.indexOf(element) + 1] ??
      null,
  });
  const props = vue.reactive({
    projectId,
    compositionId: "composition",
    active: true,
    expertMode,
    shortcutsBlocked: false,
    timebasePending: false,
    timebaseError: "",
    sourceVersion: 7,
    projectSettings: {
      width: 1920,
      height: 1080,
      frameRate: 30,
    } as core.ProjectSettings,
    sourceStatuses: statuses,
    jobs: [] as core.Job[],
    analysisRecovery: {},
  });
  let editor!: EditorProxy;
  const timebaseChange = vi.fn();
  const changed = vi.fn();
  const edited = vi.fn();
  const wrapper = {
    setup: () => () =>
      vue.h(parent, {
        ...props,
        onChange: changed,
        onEdited: edited,
        onTimebaseChange: timebaseChange,
        ref: (instance: EditorProxy | null) => {
          if (instance) editor = instance;
        },
      }),
  };
  const root = node("root");
  const app = renderer.createApp(wrapper);
  app.mount(root);
  cleanup.push(() => app.unmount());
  await settle();
  const buttons = () =>
    flatten(root).filter(
      (item) => item.tag === "button" && hasClass(item, "editor-clip"),
    );
  const button = (index: number) =>
    buttons().find((item) => item.props.id === `clip-instance-${index}`)!;
  const click = async (index: number) => {
    (button(index).props.onClick as () => void)();
    await settle();
  };
  const reload = async (next: EditorState) => {
    saved = next;
    await editor.reload();
    await settle();
  };
  const assertReadOnly = () => {
    expect(benchmarkInvoke).not.toHaveBeenCalled();
    expect(benchmarkFrame).not.toHaveBeenCalled();
    expect(api.edit).not.toHaveBeenCalled();
    expect(api.history).not.toHaveBeenCalled();
    expect(local.setItem).not.toHaveBeenCalled();
    expect(local.removeItem).not.toHaveBeenCalled();
    expect(storage.size).toBe(0);
    expect(editor.hasPending).toBe(false);
  };
  return {
    root,
    editor,
    changed,
    edited,
    api,
    clipLabels,
    laneLabels,
    thumbnailUrl: io.thumbnailUrl,
    props,
    locale,
    timebaseChange,
    button,
    buttons,
    click,
    reload,
    monitorInstances,
    photoSeek,
    sourceInstances,
    sourceRequest,
    sourceData,
    releaseSource,
    sourceVerified: () =>
      flatten(root)
        .find(
          (item) =>
            item.tag === "label" && text(item).includes("precision.snap"),
        )
        ?.children.find((item) => item.tag === "input")?.props.disabled ===
      false,
    clickControl: async (key: string) => {
      const control = flatten(root).find(
        (item) =>
          item.tag === "button" &&
          (text(item).includes(key) ||
            String(item.props["aria-label"]).includes(key)),
      );
      expect(control, key).toBeDefined();
      const result = (control!.props.onClick as () => unknown)();
      await settle();
      return { result };
    },
    mode: async (name: string) => {
      const button = flatten(root).find(
        (item) => item.tag === "button" && text(item).includes(name),
      );
      expect(button).toBeDefined();
      await (button!.props.onClick as () => Promise<void>)();
      await settle();
    },
    key: async (key: string, extra: object = {}) => {
      await settle();
      const event = {
        key,
        code: key === " " ? "Space" : key,
        target: { closest: () => null },
        preventDefault: vi.fn(),
        ...extra,
      };
      const listeners = (
        window.addEventListener as ReturnType<typeof vi.fn>
      ).mock.calls.filter(([name]) => name === "keydown");
      for (const [, listener] of listeners) listener(event);
      await settle();
      return event;
    },
    navigateToRecordFrame: (frame: number) =>
      editor.navigateToRecordFrame?.(frame),
    navigateToTime: (time: number, clipId?: string, revision?: string) =>
      editor.navigateToTime(time, clipId, revision),
    assertReadOnly,
  };
}

describe("Transition preview slider", () => {
  async function setup() {
    const state = fixture(2);
    state.composition.tracks[0]!.clips[1]!.transition = {
      type: "crossfade",
      duration: 1,
    };
    const view = await mountTimeline(state);
    await view.click(1);
    const pauseSeek = () => {
      let resume!: () => void;
      let reject!: (error: Error) => void;
      const paused = new Promise<void>((resolve, fail) => {
        resume = resolve;
        reject = fail;
      });
      const seek = view.api.seekMicroPreview.getMockImplementation()!;
      view.api.seekMicroPreview.mockImplementationOnce(async (...args) => {
        await paused;
        return seek(...args);
      });
      return { resume, reject };
    };
    const offsets = () =>
      view.api.seekMicroPreview.mock.calls.map(
        ([, body]) => body.offsetSeconds,
      );
    return { ...view, pauseSeek, offsets };
  }

  async function beginApply() {
    const view = await setup();
    await view.editor.startMicroPreview();
    const proposalId = view.editor.activeMicroPreview!.id;
    const saved = { ...fixture(2), revision: "after-apply" };
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    view.api.applyMicroPreview.mockImplementationOnce(async () => {
      await barrier;
      return { ok: true, state: saved };
    });
    view.changed.mockClear();
    view.edited.mockClear();
    const pending = view.editor.applyMicroPreview();
    await settle();
    return { ...view, proposalId, pending, release, saved };
  }

  it.each(["clip", "collapse", "inactive"])(
    "publishes the acknowledged apply exactly once after %s hides the preview",
    async (reason) => {
      const view = await beginApply();
      if (reason === "clip") await view.click(0);
      if (reason === "collapse")
        await view.clickControl("editor.hideInspector");
      if (reason === "inactive") view.props.active = false;
      await settle();
      expect(view.editor.activeMicroPreview).toBeNull();
      expect.soft(view.editor.hasPending).toBe(true);
      expect.soft(await view.editor.flush()).toBe(false);
      if (reason === "clip") await view.click(1);
      await view.editor.startMicroPreview();
      await view.editor.applyMicroPreview();
      view.release();
      await view.pending;
      expect(view.api.applyMicroPreview).toHaveBeenCalledOnce();
      expect(view.api.previewMicroPreview).toHaveBeenCalledOnce();
      expect(view.api.applyMicroPreview).toHaveBeenCalledWith(view.proposalId, {
        projectId: "project",
        compositionId: "composition",
      });
      expect(view.changed).toHaveBeenCalledExactlyOnceWith(view.saved);
      expect(view.edited).toHaveBeenCalledOnce();
      expect(view.editor.hasPending).toBe(false);
      expect(await view.editor.flush()).toBe(true);
    },
  );

  it.each(["projectId", "compositionId", "revision"] as const)(
    "does not publish a stale apply after a %s change",
    async (reason) => {
      const view = await beginApply();
      if (reason === "revision") {
        await view.reload({ ...fixture(2), revision: "newer" });
        view.changed.mockClear();
      } else {
        const previous = view.props[reason];
        view.props[reason] = "other";
        await settle();
        view.props[reason] = previous;
        await settle();
        await view.editor.startMicroPreview();
      }
      view.release();
      await view.pending;
      expect(view.edited).not.toHaveBeenCalled();
      expect(view.changed).not.toHaveBeenCalled();
      expect(view.editor.hasPending).toBe(false);
      if (reason !== "revision")
        expect(view.editor.activeMicroPreview?.id).toBe(view.proposalId);
    },
  );

  it("keeps just the final drag position during the first seek and blocks apply until settled", async () => {
    const view = await setup();
    const first = view.pauseSeek();
    const start = view.editor.startMicroPreview();
    await settle();
    const slider = flatten(view.root).find(
      (node) =>
        node.tag === "input" &&
        node.props.type === "range" &&
        node.props.max === 5,
    )!;
    const drag = (value: number) =>
      (slider.props.onInput as (event: object) => void)({ target: { value } });
    drag(0.75);
    drag(2.2);
    drag(4.1);
    await settle();
    expect(view.offsets()).toEqual([0]);
    expect.soft(slider.value).toBe(4.1);
    const last = view.pauseSeek();
    first.resume();
    await settle();
    await settle();
    expect.soft(view.offsets()).toEqual([0, 4.1]);
    await view.editor.applyMicroPreview();
    expect.soft(view.api.applyMicroPreview).not.toHaveBeenCalled();
    last.resume();
    await start;
    await settle();
    expect(view.offsets()).toEqual([0, 4.1]);
    expect(view.monitorInstances.at(-1)?.exposed.frame.value).toBe(183);
    expect(view.api.seekMicroPreview).toHaveBeenLastCalledWith(
      view.editor.activeMicroPreview!.id,
      {
        projectId: "project",
        compositionId: "composition",
        offsetSeconds: 4.1,
      },
    );
    view.assertReadOnly();
    await view.editor.applyMicroPreview();
    expect(view.api.applyMicroPreview).toHaveBeenCalledOnce();
    expect(view.editor.activeMicroPreview).toBeNull();
  });

  it("shows the sampled picture in a paused monitor and releases it on cancel", async () => {
    const view = await setup();
    const pictures = () =>
      flatten(view.root).filter((node) => hasClass(node, "record-monitor"));
    expect(pictures()).toHaveLength(0);
    await view.editor.startMicroPreview();
    await settle();
    expect(pictures()).toHaveLength(1);
    const monitor = view.monitorInstances.at(-1)!;
    expect(monitor.exposed.frame.value).toBe(60);
    expect(monitor.exposed.playing.value).toBe(false);
    expect(monitor.vnode.props.composition).toEqual(
      view.editor.activeMicroPreview!.ephemeralComposition,
    );
    await view.editor.seekMicroPreview(2.5);
    await settle();
    expect(view.monitorInstances.at(-1)).toBe(monitor);
    expect(monitor.exposed.frame.value).toBe(135);
    expect(flatten(view.root).some((node) => node.tag === "audio")).toBe(false);
    view.editor.cancelMicroPreview();
    await settle();
    expect(pictures()).toHaveLength(0);
    view.assertReadOnly();
  });

  it("isolates a reopened proposal from the previous seek even when the IDs match", async () => {
    const view = await setup();
    await view.editor.startMicroPreview();
    const previousId = view.editor.activeMicroPreview!.id;
    const previous = view.pauseSeek();
    const oldSeek = view.editor.seekMicroPreview(1);
    void view.editor.seekMicroPreview(2);
    await settle();
    const cancel = flatten(view.root).find(
      (node) =>
        node.tag === "button" &&
        node.props.onClick === view.editor.cancelMicroPreview,
    )!;
    expect(cancel.props.disabled).toBe(false);
    view.editor.cancelMicroPreview();
    expect(view.api.cancelMicroPreview).toHaveBeenCalledWith(
      previousId,
      "project",
    );
    const current = view.pauseSeek();
    const start = view.editor.startMicroPreview();
    await settle();
    expect(view.editor.activeMicroPreview!.id).toBe(previousId);
    void view.editor.seekMicroPreview(3);
    previous.resume();
    await oldSeek;
    expect(view.offsets()).toEqual([0, 1, 0]);
    await view.editor.applyMicroPreview();
    expect(view.api.applyMicroPreview).not.toHaveBeenCalled();
    current.resume();
    await start;
    expect(view.offsets()).toEqual([0, 1, 0, 3]);
    view.assertReadOnly();
  });

  it.each([
    "cancel",
    "inactive",
    "project",
    "composition",
    "clip",
    "revision",
    "error",
  ])("drops queued seeks and ignores late frames after %s", async (reason) => {
    const view = await setup();
    await view.editor.startMicroPreview();
    const pending = view.pauseSeek();
    const seek = view.editor.seekMicroPreview(1);
    void view.editor.seekMicroPreview(2);
    if (reason === "cancel") view.editor.cancelMicroPreview();
    if (reason === "inactive") view.props.active = false;
    if (reason === "project") view.props.projectId = "other";
    if (reason === "composition") view.props.compositionId = "other";
    if (reason === "clip") await view.click(0);
    if (reason === "revision")
      await view.reload({ ...fixture(2), revision: "changed" });
    await settle();
    if (reason === "error") pending.reject(new Error("stale preview"));
    else pending.resume();
    await seek;
    expect(view.offsets()).toEqual([0, 1]);
    expect(view.editor.activeMicroPreview).toBeNull();
    await view.editor.applyMicroPreview();
    expect(view.api.applyMicroPreview).not.toHaveBeenCalled();
    view.assertReadOnly();
  });
});

describe("Timeline clip render boundary", () => {
  it.each(
    [false, true].flatMap((expert) =>
      ["add", "remove", "analyze"].map((operation) => ({ expert, operation })),
    ),
  )(
    "keeps the real Source active, verified and unaborted during $operation in Expert=$expert",
    async ({ expert, operation }) => {
      const view = await mountTimeline(fixture(2), {}, expert, true);
      await view.mode(expert ? "cutDesk.source" : "precision.precisionMode");
      await vi.waitFor(() => expect(view.sourceVerified()).toBe(true));
      await view.clickControl(
        operation === "analyze" ? "precision.analysis" : "precision.markers",
      );
      expect(
        flatten(view.root).filter((item) =>
          hasClass(item, "precision-marker-line"),
        ),
      ).toHaveLength(1);
      const sourceVideo = () =>
        flatten(view.root)
          .find((item) => hasClass(item, "precision-editor"))!
          .children.flatMap(flatten)
          .find((item) => item.tag === "video");
      const playhead = sourceVideo()!;
      expect(playhead).toBeDefined();
      const action = await view.clickControl(
        operation === "add"
          ? "precision.addMarker"
          : operation === "remove"
            ? "precision.removeMarker"
            : "precision.analyzeWaveform",
      );
      const sent = view.sourceRequest.mock.calls.find(
        ([, options]) =>
          options?.method === (operation === "remove" ? "DELETE" : "POST"),
      );
      expect(sent).toBeDefined();
      const signal = sent![1]!.signal!;
      expect.soft(view.sourceInstances.at(-1)!.props.active).toBe(true);
      expect.soft(signal.aborted).toBe(false);
      expect.soft(view.sourceVerified()).toBe(true);
      expect
        .soft(
          flatten(view.root).filter((item) =>
            hasClass(item, "precision-marker-line"),
          ),
        )
        .toHaveLength(1);
      expect.soft(sourceVideo() === playhead).toBe(true);
      expect(view.api.intelligence).toHaveBeenCalledOnce();
      expect(view.sourceInstances.at(-1)!.exposed.hasPending.value).toBe(true);
      const undo = flatten(view.root).find(
        (item) =>
          item.tag === "button" &&
          String(item.props["aria-label"]).includes("editor.undoLabel"),
      )!;
      expect(undo.props.disabled).toBe(true);
      await (undo.props.onClick as () => Promise<boolean>)();
      await view.key("z", { ctrlKey: true });
      expect(view.api.history).not.toHaveBeenCalled();
      await view.mode(expert ? "cutDesk.record" : "precision.storyMode");
      await view.click(1);
      expect(view.button(0).props["aria-pressed"]).toBe(true);
      const time = playhead.currentTime;
      expect(
        (await view.key("ArrowRight")).preventDefault,
      ).not.toHaveBeenCalled();
      expect(playhead.currentTime).toBe(time);
      view.props.expertMode = false;
      await settle();
      expect.soft(view.sourceInstances.at(-1)!.props.active).toBe(true);
      expect.soft(signal.aborted).toBe(false);
      view.releaseSource({
        job: {
          id: "completed-analysis",
          assetId: "asset-0",
          type: "waveform",
          status: "completed",
        },
      });
      await action.result;
      await settle();
      expect(view.sourceInstances.at(-1)!.exposed.hasPending.value).toBe(false);
      expect(view.sourceVerified()).toBe(true);
      await view.mode("precision.storyMode");
      expect(view.sourceInstances.at(-1)!.props.active).toBe(false);
      expect(signal.aborted).toBe(true);
    },
  );

  it("aborts real Source work only when the editor becomes inactive and fences its late result", async () => {
    const view = await mountTimeline(fixture(2), {}, true, true);
    await view.mode("cutDesk.source");
    await vi.waitFor(() => expect(view.sourceVerified()).toBe(true));
    const action = await view.clickControl("precision.addMarker");
    const sent = view.sourceRequest.mock.calls.find(
      ([, options]) => options?.method === "POST",
    )!;
    expect.soft(sent[1]!.signal!.aborted).toBe(false);
    view.props.active = false;
    await settle();
    expect(view.sourceInstances.at(-1)!.props.active).toBe(false);
    expect(sent[1]!.signal!.aborted).toBe(true);
    expect(view.sourceVerified()).toBe(false);
    const reads = view.api.intelligence.mock.calls.length;
    view.releaseSource({});
    await action.result;
    await settle();
    expect(view.api.intelligence).toHaveBeenCalledTimes(reads);
    expect(view.sourceVerified()).toBe(false);
  });

  it.each(["shortcutsBlocked", "timebasePending"] as const)(
    "blocks Source transport for %s without tearing down verified media",
    async (flag) => {
      const view = await mountTimeline(fixture(2), {}, true, true);
      await view.mode("cutDesk.source");
      await vi.waitFor(() => expect(view.sourceVerified()).toBe(true));
      const player = flatten(view.root)
        .find((item) => hasClass(item, "precision-editor"))!
        .children.flatMap(flatten)
        .find((item) => item.tag === "video")!;
      view.props[flag] = true;
      await settle();
      expect(view.sourceInstances.at(-1)!.props.active).toBe(true);
      expect(view.sourceInstances.at(-1)!.props.busy).toBe(true);
      expect(view.sourceVerified()).toBe(true);
      expect(
        (await view.key("ArrowRight")).preventDefault,
      ).not.toHaveBeenCalled();
      expect(player.currentTime).toBe(0);
      expect(view.api.intelligence).toHaveBeenCalledOnce();
      view.props[flag] = false;
      await settle();
      expect(
        (await view.key("ArrowRight")).preventDefault,
      ).toHaveBeenCalledOnce();
      expect(player.currentTime).toBeGreaterThan(0);
    },
  );

  it.each(["transcript", "general", "inactive", "revision", "project"])(
    "retires Source timebase controls across %s and accepts the current Expert Source control",
    async (change) => {
      const view = await mountTimeline(fixture(2), {}, true);
      view.props.projectSettings = {
        width: 1920,
        height: 1080,
        frameRate: 30000 / 1001,
      };
      await view.mode("cutDesk.source");
      const selector = () =>
        flatten(view.root).find(
          (item) =>
            item.tag === "select" &&
            String(item.props["aria-label"]).includes("cutDesk.timebase"),
        )!;
      const old = selector().props.onChange as (event: object) => void;
      const chooseDf = { target: { value: "df" } };
      old(chooseDf);
      expect(view.timebaseChange).toHaveBeenCalledOnce();
      view.timebaseChange.mockClear();
      if (change === "transcript") await view.mode("transcript.mode");
      else if (change === "general") view.props.expertMode = false;
      else if (change === "inactive") view.props.active = false;
      else if (change === "project")
        view.props.projectId = "replacement-project";
      else
        await view.reload({ ...fixture(2), revision: "replacement-revision" });
      await settle();
      old(chooseDf);
      expect.soft(view.timebaseChange).not.toHaveBeenCalled();
      if (change === "transcript") await view.mode("cutDesk.source");
      if (change === "general") view.props.expertMode = true;
      if (change === "inactive") view.props.active = true;
      await settle();
      view.timebaseChange.mockClear();
      old(chooseDf);
      expect.soft(view.timebaseChange).not.toHaveBeenCalled();
      view.timebaseChange.mockClear();
      (selector().props.onChange as (event: object) => void)(chooseDf);
      expect(view.timebaseChange).toHaveBeenCalledOnce();
    },
  );

  it("preserves General clip navigation and Undo while ordinary autosave is pending", async () => {
    const view = await mountTimeline(fixture(3));
    await view.key("Delete");
    expect(view.button(0)).toBeUndefined();
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    expect(view.api.edit).not.toHaveBeenCalled();
    await view.key("ArrowRight");
    expect(view.button(2).props["aria-pressed"]).toBe(true);
    await view.key("z", { ctrlKey: true });
    await vi.waitFor(() => expect(view.api.history).toHaveBeenCalledOnce());
    expect(view.api.edit).toHaveBeenCalledOnce();
  });
  it("offers only the same-rate DF/NDF alternative and exposes update pending/errors", async () => {
    const view = await mountTimeline(fixture(2), {}, true);
    view.props.projectSettings = {
      width: 1920,
      height: 1080,
      frameRate: 30000 / 1001,
      timebase: {
        version: 1,
        rateNumerator: 30000,
        rateDenominator: 1001,
        dropFrame: false,
      },
    };
    await settle();
    const select = () =>
      flatten(view.root).find(
        (item) =>
          item.tag === "select" &&
          String(item.props["aria-label"]).includes("cutDesk.timebase"),
      )!;
    expect(select()).toBeDefined();
    expect(select().options).toHaveLength(2);
    (select().props.onChange as (event: object) => void)({
      target: { value: "df" },
    });
    expect(view.timebaseChange).toHaveBeenCalledWith({
      version: 1,
      rateNumerator: 30000,
      rateDenominator: 1001,
      dropFrame: true,
    });
    view.props.timebasePending = true;
    view.props.timebaseError = "Original timebase rejection";
    await settle();
    expect(select().props.disabled).toBe(true);
    expect(text(view.root)).toContain("cutDesk.timebaseSaving");
    expect(text(view.root)).toContain("Original timebase rejection");
    view.props.timebasePending = false;
    view.props.projectSettings = { width: 1920, height: 1080, frameRate: 24 };
    await settle();
    expect(select().options).toHaveLength(1);
    expect(select().props.disabled).toBe(true);
  });

  it.each(["timebase", "transport"])(
    "rejects retained %s button callbacks after an owner switch",
    async (control) => {
      const view = await mountTimeline(fixture(2), {}, true);
      view.props.projectSettings = {
        width: 1920,
        height: 1080,
        frameRate: 30000 / 1001,
      };
      await settle();
      const oldTimebase = flatten(view.root).find(
        (item) =>
          item.tag === "select" &&
          String(item.props["aria-label"]).includes("cutDesk.timebase"),
      )!.props.onChange as (event: object) => void;
      const oldNext = flatten(view.root).find(
        (item) =>
          item.tag === "button" &&
          String(item.props["aria-label"]).includes("editor.monitor.nextFrame"),
      )!.props.onClick as () => void;
      await view.reload({ ...fixture(2), revision: "replacement-revision" });
      if (control === "timebase") oldTimebase({ target: { value: "df" } });
      else oldNext();
      await settle();
      expect(view.timebaseChange).not.toHaveBeenCalled();
      expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(0);
    },
  );
  it("mounts the real Record only for active Expert Story and keeps General's player", async () => {
    const view = await mountTimeline(fixture(2));
    const records = () =>
      flatten(view.root).filter((item) => hasClass(item, "record-monitor"));
    expect(records()).toHaveLength(0);
    expect(
      flatten(view.root).some((item) => hasClass(item, "editor-source-screen")),
    ).toBe(true);
    view.props.expertMode = true;
    await settle();
    expect(records()).toHaveLength(1);
    expect(
      flatten(view.root).some((item) => hasClass(item, "editor-source-screen")),
    ).toBe(false);
    const bindings = view.monitorInstances.at(-1)!.vnode.props;
    expect(bindings).toMatchObject({
      "project-id": "project",
      revision: "revision-before",
      active: true,
      "source-version": 7,
    });
    expect(bindings.composition).toEqual(fixture(2).composition);
    expect(bindings.assets).toEqual(fixture(2).assets);
    expect(bindings.settings).toBe(view.props.projectSettings);
    expect(bindings["source-statuses"]).toBe(view.props.sourceStatuses);
    await view.mode("cutDesk.source");
    expect(records()).toHaveLength(0);
    await view.mode("cutDesk.record");
    expect(records()).toHaveLength(1);
    view.props.active = false;
    await settle();
    expect(records()).toHaveLength(0);
  });

  it("keeps key adjustments on Record and discards drafts when their context changes", async () => {
    const saved = fixture(2);
    const original = structuredClone(saved);
    const view = await mountTimeline(saved, {}, true);
    const control = (name: string) =>
      flatten(view.root).find(
        (item) => item.props["data-testid"] === `chroma-key-${name}`,
      )!;
    const preview = () =>
      view.monitorInstances.at(-1)!.vnode.props["chroma-key-preview"];
    const input = async (field: string, value: string) => {
      (control(field).props.onInput as (event: object) => void)({
        target: { value },
      });
      await settle();
    };
    expect(preview()).toBeNull();
    expect(control("show")).toBeUndefined();
    await input("color", "#12ab34");
    await input("similarity", "0.01");
    await input("blend", "0");
    expect(preview()).toEqual({
      clipId: "instance-0",
      chromaKey: { version: 1, color: "#12ab34", similarity: 0.01, blend: 0 },
    });
    for (const value of ["", "-0.01", "1.01"]) {
      await input("blend", value);
      expect(control("invalid")).toBeDefined();
      expect(control("apply").props.disabled).toBe(true);
      expect(preview()).toBeNull();
    }
    await input("blend", "1");
    expect(preview()).toMatchObject({ chromaKey: { blend: 1 } });
    await view.click(1);
    expect(preview()).toBeNull();
    expect(control("color").value).toBe("#00ff00");
    expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(0);
    await view.clickControl("editor.chromaKey.showClip");
    await vi.waitFor(() =>
      expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(120),
    );
    expect(control("show")).toBeUndefined();
    await view.clickControl("editor.chromaKey.blue");
    expect(preview()).toMatchObject({
      clipId: "instance-1",
      chromaKey: { color: "#0000ff" },
    });
    await view.mode("cutDesk.source");
    await view.mode("cutDesk.record");
    expect(preview()).toBeNull();
    expect(control("cancel").props.disabled).toBe(true);
    await view.clickControl("editor.chromaKey.blue");
    await view.reload({ ...saved, revision: "new-revision" });
    expect(preview()).toBeNull();
    expect(control("color").value).toBe("#00ff00");
    expect(saved).toEqual(original);
    view.assertReadOnly();
  });

  it("prevents a background edit from discarding a key draft outside Record", async () => {
    const saved = fixture(1);
    saved.composition.tracks[0]!.clips[0]!.chromaKey = {
      version: 1,
      color: "#00FF00",
      similarity: 0.32,
      blend: 0.12,
    };
    const view = await mountTimeline(saved);
    const control = (name: string) =>
      flatten(view.root).find(
        (item) => item.props["data-testid"] === `chroma-key-${name}`,
      )!;
    const background = () =>
      flatten(view.root).find((item) => hasClass(item, "key-background"))!;
    expect(control("apply").props.disabled).toBe(true);
    expect(background().props.disabled).toBe(false);
    await view.clickControl("editor.chromaKey.blue");
    expect(background().props.disabled).toBe(true);
    (control("similarity").props.onInput as (event: object) => void)({
      target: { value: "" },
    });
    await settle();
    expect(control("invalid")).toBeDefined();
    expect(background().props.disabled).toBe(true);
    await view.clickControl("editor.chromaKey.cancel");
    expect(control("color").value).toBe("#00ff00");
    expect(control("similarity").value).toBe("0.32");
    expect(background().props.disabled).toBe(false);
    view.assertReadOnly();
  });

  it("offers key controls only on video layers and respects track and source protection", async () => {
    const saved = fixture(1);
    const view = await mountTimeline(saved);
    const panel = () =>
      flatten(view.root).find(
        (item) => item.props["data-testid"] === "chroma-key-inspector",
      );
    expect(panel()?.props.disabled).toBe(false);
    const protectedTrack = structuredClone(saved);
    protectedTrack.composition.tracks[0]!.locked = true;
    await view.reload(protectedTrack);
    expect(panel()?.props.disabled).toBe(true);
    const protectedAsset = structuredClone(saved);
    protectedAsset.assets[0]!.state.locked = true;
    await view.reload(protectedAsset);
    expect(panel()?.props.disabled).toBe(true);
    const audio = structuredClone(saved);
    audio.composition.tracks[0]!.type = "audio";
    await view.reload(audio);
    expect(panel()).toBeUndefined();
    const photo = structuredClone(saved);
    photo.assets[0]!.mediaType = "image";
    await view.reload(photo);
    expect(panel()).toBeUndefined();
    view.assertReadOnly();
  });

  it("derives the Ribbon and look comparison from the active Record owner without saving", async () => {
    const saved = fixture(2);
    saved.composition.defaultLook = {
      version: 1,
      preset: "retro",
      strength: 0.8,
    };
    saved.composition.tracks[0]!.clips[0]!.locked = true;
    saved.assets[0]!.state.locked = true;
    const before = JSON.stringify(saved.composition);
    const view = await mountTimeline(saved, {}, true);
    const nodes = () => flatten(view.root);
    const ribbon = () =>
      nodes().find(
        (item) => item.props["data-testid"] === "edit-decision-ribbon",
      )!;
    const control = (label: string) =>
      nodes().find(
        (item) =>
          item.tag === "button" &&
          String(item.props["aria-label"]).includes(label),
      )!;

    expect(text(ribbon())).toContain("Our memories");
    expect(text(ribbon())).toContain("Beat 0");
    expect(text(ribbon())).toContain("Memory 0");
    expect(text(ribbon())).toContain("00:00:00:00");
    expect(text(ribbon())).toContain("cutDesk.ribbon.clipAndSourceLocked");
    expect(text(ribbon())).toContain("cutDesk.ribbon.snapUnavailable");
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );

    const hold = control("cutDesk.compare.hold");
    for (const blocked of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { isComposing: true },
      { defaultPrevented: true },
    ]) {
      const ignoredKey = {
        key: " ",
        code: "Space",
        repeat: false,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...blocked,
      };
      (hold.props.onKeydown as (event: object) => void)(ignoredKey);
      await settle();
      expect(ignoredKey.preventDefault).not.toHaveBeenCalled();
      expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
        false,
      );
    }
    const modal = vi
      .spyOn(document, "querySelector")
      .mockReturnValue({} as Element);
    const modalKey = {
      key: "Enter",
      code: "Enter",
      repeat: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    (hold.props.onKeydown as (event: object) => void)(modalKey);
    await settle();
    expect(modalKey.preventDefault).not.toHaveBeenCalled();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );
    modal.mockRestore();
    const holdKey = {
      key: " ",
      code: "Space",
      repeat: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    (hold.props.onKeydown as (event: object) => void)(holdKey);
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);
    (hold.props.onKeyup as (event: object) => void)({
      ...holdKey,
      ctrlKey: true,
    });
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );

    const latch = control("cutDesk.compare.latch");
    (latch.props.onClick as () => void)();
    await settle();
    expect(latch.props["aria-pressed"]).toBe(true);
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);
    await view.key("Escape");
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );
    expect(JSON.stringify(saved.composition)).toBe(before);
    view.assertReadOnly();
  });

  it("clears momentary comparison on pointer loss and fences latched comparison across Record contexts", async () => {
    const saved = fixture(2);
    saved.composition.defaultLook = {
      version: 1,
      preset: "soft-film",
      strength: 1,
    };
    const before = JSON.stringify(saved.composition);
    const view = await mountTimeline(saved, {}, true);
    const control = (label: string) =>
      flatten(view.root).find(
        (item) =>
          item.tag === "button" &&
          String(item.props["aria-label"]).includes(label),
      )!;
    const hold = control("cutDesk.compare.hold");
    let captured = -1;
    Object.assign(hold, {
      setPointerCapture: (id: number) => {
        captured = id;
      },
      hasPointerCapture: (id: number) => captured === id,
      releasePointerCapture: () => {
        captured = -1;
      },
    });
    const pointer = {
      pointerId: 9,
      button: 0,
      isPrimary: true,
      currentTarget: hold,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    };
    (hold.props.onPointerdown as (event: object) => void)(pointer);
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);
    const blur = (
      window.addEventListener as ReturnType<typeof vi.fn>
    ).mock.calls.find(([name]) => name === "blur")![1] as () => void;
    blur();
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );
    (hold.props.onPointerdown as (event: object) => void)(pointer);
    await settle();
    (hold.props.onLostpointercapture as (event: object) => void)(pointer);
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );

    const latch = control("cutDesk.compare.latch");
    const oldLatch = latch.props.onClick as () => void;
    oldLatch();
    await settle();
    blur();
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);

    expect(await view.navigateToRecordFrame(120)).toBe(true);
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );
    expect(
      text(
        flatten(view.root).find(
          (item) => item.props["data-testid"] === "edit-decision-ribbon",
        )!,
      ),
    ).toContain("Memory 1");
    oldLatch();
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );

    const currentLatch = control("cutDesk.compare.latch");
    (currentLatch.props.onClick as () => void)();
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);
    view.props.projectSettings = {
      width: 1920,
      height: 1080,
      frameRate: 30000 / 1001,
      timebase: {
        version: 1,
        rateNumerator: 30000,
        rateDenominator: 1001,
        dropFrame: false,
      },
    };
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );

    (control("cutDesk.compare.latch").props.onClick as () => void)();
    await settle();
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(true);
    await view.reload({ ...saved, revision: "replacement-revision" });
    expect(view.monitorInstances.at(-1)!.vnode.props["bypass-look"]).toBe(
      false,
    );
    expect(JSON.stringify(saved.composition)).toBe(before);
    view.assertReadOnly();
  });

  it("routes Record frame/edit/bounds commands and makes M a handled no-op", async () => {
    const view = await mountTimeline(fixture(2), {}, true);
    expect(await view.navigateToRecordFrame(30)).toBe(true);
    const frame = () =>
      flatten(view.root).find((item) => hasClass(item, "record-monitor"))
        ?.props["data-frame"];
    await view.key("ArrowRight");
    expect(frame()).toBe(31);
    await view.key("ArrowRight", { shiftKey: true });
    expect(frame()).toBe(61);
    await view.key("ArrowDown");
    expect(frame()).toBe(120);
    await view.key("ArrowUp");
    expect(frame()).toBe(0);
    await view.key("End");
    expect(frame()).toBe(239);
    await view.key("Home");
    expect(frame()).toBe(0);
    expect((await view.key("m")).preventDefault).toHaveBeenCalledOnce();
    expect(view.api.edit).not.toHaveBeenCalled();
  });

  it.each([
    { isComposing: true },
    { defaultPrevented: true },
    { ctrlKey: true },
    { metaKey: true },
    { altKey: true },
    { target: { closest: () => ({}) } },
  ])("isolates Record commands before routing: %j", async (extra) => {
    const view = await mountTimeline(fixture(2), {}, true);
    expect(await view.navigateToRecordFrame(30)).toBe(true);
    const event = await view.key("ArrowRight", extra);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(30);
    view.props.shortcutsBlocked = true;
    expect(
      (await view.key("ArrowRight")).preventDefault,
    ).not.toHaveBeenCalled();
    expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(30);
  });

  it("submits a single atomic split from the current Record frame rather than the event's clip/time", async () => {
    const view = await mountTimeline(fixture(2), {}, true);
    expect(await view.navigateToRecordFrame(150)).toBe(true);
    const callback = view.monitorInstances.at(-1)!.vnode.props.onSplit as (
      value: object,
    ) => Promise<void>;
    const pending = callback({ clipId: "instance-0", sourceTime: 3 });
    await callback({ clipId: "instance-0", sourceTime: 3 });
    await pending;
    expect(view.api.edit).toHaveBeenCalledOnce();
    expect(view.api.edit.mock.calls[0]).toEqual([
      "composition",
      expect.objectContaining({
        baseRevision: "revision-before",
        commands: [{ type: "clip.split", clipId: "instance-1", sourceTime: 1 }],
      }),
      undefined,
    ]);
  });

  it.each([
    ["clip lock", "locked"],
    ["source lock", "locked"],
    ["crossfade", "crossfade"],
    ["bounds", "Split source time"],
  ])(
    "preserves the solver's %s rejection without writing or retargeting",
    async (kind, detail) => {
      const saved = fixture(2);
      const clip = saved.composition.tracks[0]!.clips[0]!;
      if (kind === "clip lock") clip.locked = true;
      if (kind === "source lock") saved.assets[0]!.state.locked = true;
      if (kind === "crossfade")
        clip.transition = { type: "crossfade", duration: 2 };
      const before = JSON.stringify(saved);
      const view = await mountTimeline(saved, {}, true);
      expect(await view.navigateToRecordFrame(kind === "bounds" ? 0 : 30)).toBe(
        true,
      );
      await (
        view.monitorInstances.at(-1)!.vnode.props.onSplit as () => Promise<void>
      )();
      await settle();
      expect(view.api.edit).not.toHaveBeenCalled();
      expect(JSON.stringify(saved)).toBe(before);
      expect(text(view.root)).toContain(detail);
    },
  );

  it("does not split a gap or a revision superseded while flushing", async () => {
    const saved = fixture(2);
    saved.composition.duration = 10;
    saved.composition.tracks[0]!.clips[1]!.timelineStart = 6;
    const view = await mountTimeline(saved, {}, true);
    expect(await view.navigateToRecordFrame(150)).toBe(true);
    await (
      view.monitorInstances.at(-1)!.vnode.props.onSplit as () => Promise<void>
    )();
    expect(view.api.edit).not.toHaveBeenCalled();
    expect(await view.navigateToRecordFrame(30)).toBe(true);
    const pending = (
      view.monitorInstances.at(-1)!.vnode.props.onSplit as () => Promise<void>
    )();
    await view.reload({ ...saved, revision: "superseded-revision" });
    await pending;
    expect(view.api.edit).not.toHaveBeenCalled();
  });

  it("isolates modal and retained conflict state before Record routing", async () => {
    const view = await mountTimeline(fixture(2), {}, true);
    expect(await view.navigateToRecordFrame(30)).toBe(true);
    const modal = vi
      .spyOn(document, "querySelector")
      .mockReturnValue({} as Element);
    expect(
      (await view.key("ArrowRight")).preventDefault,
    ).not.toHaveBeenCalled();
    expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(30);
    modal.mockRestore();
    view.api.edit.mockRejectedValueOnce(new ApiError("Revision conflict", 409));
    await (
      view.monitorInstances.at(-1)!.vnode.props.onSplit as () => Promise<void>
    )();
    const frame = view.monitorInstances.at(-1)!.exposed.frame.value;
    expect(
      (await view.key("ArrowRight")).preventDefault,
    ).not.toHaveBeenCalled();
    expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(frame);
    expect(
      (await view.key("z", { ctrlKey: true })).preventDefault,
    ).toHaveBeenCalledOnce();
    expect(view.api.history).not.toHaveBeenCalled();
    expect(view.api.edit).toHaveBeenCalledOnce();
  });

  it.each(["projectId", "compositionId", "revision", "inactive", "target"])(
    "fences prior Record callbacks and pending navigation after %s changes",
    async (change) => {
      const view = await mountTimeline(fixture(2), {}, true);
      expect(await view.navigateToRecordFrame(30)).toBe(true);
      const bindings = { ...view.monitorInstances.at(-1)!.vnode.props };
      (bindings.onIssue as (issue: object) => void)({
        code: "record.decode-failed",
        frame: 30,
      });
      await settle();
      expect(text(view.root)).toContain("cutDesk.issues.decode-failed");
      const navigation =
        change === "target" ? undefined : view.navigateToRecordFrame(150);
      if (change === "revision")
        await view.reload({ ...fixture(2), revision: "revision-new" });
      else if (change === "inactive") view.props.active = false;
      else if (change === "target") await view.mode("cutDesk.source");
      else view.props[change as "projectId" | "compositionId"] = "replacement";
      await settle();
      if (navigation) expect(await navigation).toBe(false);
      (bindings.onSelectClip as (id: string) => void)("instance-1");
      (bindings.onIssue as (issue: object) => void)({
        code: "record.decode-failed",
        ownerKey: "old",
        frame: 30,
      });
      await (bindings.onSplit as (value: object) => Promise<void>)({
        clipId: "instance-1",
        sourceTime: 1,
      });
      await settle();
      expect(view.button(1).props["aria-pressed"]).toBe(false);
      expect(text(view.root)).not.toContain("cutDesk.issues.decode-failed");
      expect(view.api.edit).not.toHaveBeenCalled();
    },
  );

  function sourceVideo(root: HostNode) {
    return flatten(root).find((item) => item.tag === "video")!;
  }
  async function loadMetadata(player: HostNode) {
    player.readyState = 3;
    player.onloadedmetadata!({ currentTarget: player });
    await settle();
  }

  it("defers source positioning until metadata and keeps a nonzero jump across media replacement", async () => {
    const state = fixture(2);
    const clip = state.composition.tracks[0]!.clips[1]!;
    clip.sourceIn = 3;
    clip.sourceOut = 11;
    clip.transform = { speed: 2, volume: 0.8 };
    clip.audioAutomation = { version: 1, role: "dialogue", fadeIn: 2 };
    const view = await mountTimeline(state);
    const first = sourceVideo(view.root);
    await loadMetadata(first);
    expect(await view.navigateToTime(5.5)).toBe(true);
    await settle();
    const second = sourceVideo(view.root);
    expect(second).not.toBe(first);
    expect(first.onloadedmetadata).toBeNull();
    expect(second.seeks).toEqual([]);
    await loadMetadata(second);
    expect(second.seeks).toEqual([6]);
    expect(second.currentTime).toBe(6);
    expect(second.playbackRate).toBe(2);
    expect(second.volume).toBeCloseTo(0.6);
    view.assertReadOnly();
  });

  it("does not seek again when a decoded video already shows the requested frame", async () => {
    const view = await mountTimeline(fixture(1));
    const player = sourceVideo(view.root);
    await loadMetadata(player);
    expect(player.seeks).toEqual([]);
    await view.navigateToTime(1);
    await view.navigateToTime(1);
    expect(player.seeks).toEqual([1]);
    view.assertReadOnly();
  });

  it("replaces the poster once and ignores a retired metadata callback", async () => {
    const view = await mountTimeline(fixture(2));
    const first = sourceVideo(view.root);
    const stale = first.onloadedmetadata!;
    await view.click(1);
    const next = sourceVideo(view.root);
    next.poster = "thumbnail";
    await loadMetadata(next);
    expect(next.seeks).toEqual([0]);
    await view.navigateToTime(5);
    stale({ currentTarget: first });
    await settle();
    expect(next.seeks).toEqual([0, 1]);
    view.assertReadOnly();
  });

  it("coalesces a scrub and frame steps before the metadata event is delivered", async () => {
    const state = fixture(1);
    state.composition.tracks[0]!.clips[0]!.look = {
      version: 1,
      preset: "soft-film",
      strength: 1,
    };
    const view = await mountTimeline(state);
    const player = sourceVideo(view.root);
    await view.navigateToTime(1.25);
    player.readyState = 1;
    const controls = flatten(view.root);
    const seek = controls.find((item) => hasClass(item, "editor-source-seek"))!;
    const step = controls.find((item) =>
      String(item.props["aria-label"]).includes("editor.monitor.nextFrame"),
    )!;
    (seek.props.onInput as (event: object) => void)({ target: { value: "2" } });
    (step.props.onClick as () => void)();
    (step.props.onClick as () => void)();
    await settle();
    expect(player.seeks).toEqual([]);
    await loadMetadata(player);
    expect(player.seeks).toEqual([62 / 30]);
    view.assertReadOnly();
  });

  it("uses the latest jump on shared media and forgets it when the source is replaced", async () => {
    const state = fixture(2);
    state.composition.tracks[0]!.clips[1]!.assetId = "asset-0";
    const view = await mountTimeline(state);
    const first = sourceVideo(view.root);
    await view.navigateToTime(5.5);
    await view.navigateToTime(6);
    await settle();
    expect(sourceVideo(view.root)).toBe(first);
    await loadMetadata(first);
    expect(first.seeks).toEqual([2]);
    await view.navigateToTime(1.25);
    await settle();
    expect(first.seeks).toEqual([2, 1.25]);
    view.props.sourceVersion++;
    await settle();
    const second = sourceVideo(view.root);
    await view.navigateToTime(2.5);
    view.props.sourceVersion++;
    await settle();
    const third = sourceVideo(view.root);
    expect(third).not.toBe(second);
    await loadMetadata(third);
    expect(third.currentTime).toBe(0);
    view.assertReadOnly();
  });

  function captionFixture() {
    const state = fixture(2);
    state.composition.captionTracks = [
      {
        version: 1,
        id: "captions",
        name: "Captions",
        style: { version: 1, role: "subtitle" },
        cues: [
          {
            version: 1,
            id: "cue",
            startMs: 5500,
            endMs: 6000,
            text: "Our second clip",
            source: { kind: "manual" },
            manualRevision: 0,
          },
        ],
      },
    ];
    return state;
  }

  it.each([false, true])(
    "locates a caption on a plain still image (already selected %s)",
    async (alreadySelected) => {
      const state = captionFixture();
      state.assets[1]!.mediaType = "image";
      const view = await mountTimeline(state);
      if (alreadySelected) await view.click(1);
      const cue = flatten(view.root).find(
        (item) => item.props["data-testid"] === "caption-cue",
      )!;
      (cue.props.onDblclick as () => void)();
      await settle();
      expect(view.button(1).props["aria-pressed"]).toBe(true);
      expect(
        flatten(view.root).find((item) => item.tag === "native-caption")?.props
          .frame,
      ).toBe(165);
      view.assertReadOnly();
    },
  );

  it("positions the photo presentation when locating its caption or navigating to a shot", async () => {
    const state = captionFixture();
    state.assets[1]!.mediaType = "image";
    state.composition.tracks[0]!.clips[1]!.layout = {
      version: 1,
      preset: "contain",
    };
    const view = await mountTimeline(state);
    const cue = flatten(view.root).find(
      (item) => item.props["data-testid"] === "caption-cue",
    )!;
    (cue.props.onDblclick as () => void)();
    await settle();
    expect(view.photoSeek.mock.calls).toEqual([[1.5]]);
    expect(await view.navigateToTime(6.5)).toBe(true);
    expect(view.photoSeek.mock.calls).toEqual([[1.5], [2.5]]);
    view.assertReadOnly();
  });

  it("locates a caption on the new source without seeking the outgoing one", async () => {
    const view = await mountTimeline(captionFixture());
    const first = sourceVideo(view.root);
    await loadMetadata(first);
    const before = [...first.seeks!];
    const cue = flatten(view.root).find(
      (item) => item.props["data-testid"] === "caption-cue",
    )!;
    (cue.props.onDblclick as () => void)();
    expect(first.seeks).toEqual(before);
    await settle();
    const second = sourceVideo(view.root);
    expect(second).not.toBe(first);
    await loadMetadata(second);
    expect(second.seeks).toEqual([1.5]);
    view.assertReadOnly();
  });

  it("locates the reviewed occurrence on Record, clamping the end to its last frame", async () => {
    const state = fixture(3);
    state.composition.tracks[0]!.clips[1]!.assetId = "asset-0";
    const view = await mountTimeline(state, {}, true);
    const monitor = view.monitorInstances.at(-1)!;
    expect(await view.navigateToTime(5.5, "instance-1", state.revision)).toBe(
      true,
    );
    expect(monitor.exposed.frame.value).toBe(165);
    expect(await view.navigateToTime(7.999, "instance-1", state.revision)).toBe(
      true,
    );
    expect(monitor.exposed.frame.value).toBe(239);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    view.assertReadOnly();
  });

  it.each([false, true])(
    "rejects a stale shot review without changing selection (expert %s)",
    async (expert) => {
      const view = await mountTimeline(fixture(2), {}, expert);
      expect(await view.navigateToTime(5, "instance-1", "older-cut")).toBe(
        false,
      );
      expect(await view.navigateToTime(5, "missing", "revision-before")).toBe(
        false,
      );
      await settle();
      expect(view.button(0).props["aria-pressed"]).toBe(true);
      if (expert)
        expect(view.monitorInstances.at(-1)!.exposed.frame.value).toBe(0);
      else expect(sourceVideo(view.root).seeks).toEqual([]);
      view.assertReadOnly();
    },
  );

  it("keeps nearest-clip navigation for a visual gap without graphics", async () => {
    const state = fixture(2);
    state.composition.duration = 10;
    state.composition.tracks[0]!.clips[1]!.timelineStart = 6;
    const view = await mountTimeline(state);
    expect(await view.navigateToTime(5.5)).toBe(true);
    await settle();
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    expect(view.button(0).props["aria-pressed"]).toBe(false);
    view.assertReadOnly();
  });

  it.each(["projectId", "compositionId"] as const)(
    "rejects navigation from before a %s switch while flushing",
    async (ownerKey) => {
      const view = await mountTimeline(fixture(2));
      const navigation = view.navigateToTime(5);
      view.props[ownerKey] = "another-owner";
      expect(await navigation).toBe(false);
      await settle();
      expect(view.button(0).props["aria-pressed"]).toBe(true);
      expect(view.button(1).props["aria-pressed"]).toBe(false);
      view.assertReadOnly();
    },
  );

  it("previews native text fade against the Fit candidate without changing the selected saved clip", async () => {
    const state = fixture(1);
    state.story.targetDuration = 2;
    const clip = state.composition.tracks[0]!.clips[0]!;
    clip.title = "Our first journey";
    clip.titleStyle = { version: 1, role: "subtitle", fadeOut: 1 };
    const before = JSON.stringify(state);
    const suggestion = solver
      .prepareShorteningPlan(state, state.assets, 2)
      .suggestions.find((item) =>
        item.commands.some((command) => command.type === "trim"),
      )!;
    expect(suggestion).toBeDefined();
    expect(suggestion.afterDuration).toBe(2);
    const view = await mountTimeline(state);
    const overlay = () =>
      flatten(view.root).find((item) =>
        hasClass(item, "editor-title-overlay"),
      )!;
    const opacity = () =>
      (overlay().props.style as { opacity: number }).opacity;
    const seek = async () => {
      const player = flatten(view.root).find((item) => item.tag === "video")!;
      player.currentTime = 1.5;
      expect(player.ontimeupdate).toBeTypeOf("function");
      player.ontimeupdate!();
      await settle();
    };
    await seek();
    expect(opacity()).toBe(1);
    const fit = flatten(view.root).find(
      (item) =>
        item.tag === "button" && text(item).includes("editor.fit.title"),
    )!;
    (fit.props.onClick as () => void)();
    await settle();
    const preview = flatten(view.root).find(
      (item) =>
        item.tag === "button" &&
        String(item.props["aria-label"]).includes("editor.fit.previewLabel") &&
        String(item.props["aria-label"]).includes(state.assets[0]!.name),
    )!;
    expect(preview).toBeDefined();
    (preview.props.onClick as () => void)();
    await settle();
    expect(overlay().props.src).toMatch(
      /^title:composition:instance-0\?previewRequest=[^&]+-\d+$/,
    );
    expect(
      text(
        flatten(view.root).find((item) =>
          hasClass(item, "editor-fit-preview"),
        )!,
      ),
    ).toContain('"after":"00:02"');
    expect(
      text(
        flatten(view.root).find((item) =>
          hasClass(item, "editor-fit-preview"),
        )!,
      ),
    ).toContain("editor.fit.clipComparison");
    await seek();
    expect(
      flatten(view.root).some((item) => hasClass(item, "editor-fit-preview")),
    ).toBe(true);
    expect(opacity()).toBe(0.5);
    expect(clip.timelineDuration).toBe(4);
    expect(clip.sourceOut).toBe(4);
    expect(JSON.stringify(state)).toBe(before);
    view.assertReadOnly();
  });

  it("disconnects the old source while the editor history stays mounted", async () => {
    const view = await mountTimeline(fixture(1));
    const player = () =>
      flatten(view.root).find((item) => item.tag === "video");
    const previous = player()!;
    expect(previous.ontimeupdate).toBeTypeOf("function");
    expect(previous.props.src).toBeTruthy();
    previous.currentTime = 1;
    previous.paused = false;
    view.props.active = false;
    await settle();
    expect(previous.ontimeupdate).toBeNull();
    expect(previous.paused).toBe(true);
    expect(previous.currentTime).toBe(0);
    expect(previous.props).not.toHaveProperty("src");
    view.props.active = true;
    await settle();
    expect(player()).not.toBe(previous);
    expect(player()?.ontimeupdate).toBeTypeOf("function");
    view.assertReadOnly();
  });

  it("preserves a one-frame-pixel transform in fractional monitor coordinates", async () => {
    const state = fixture(2);
    state.composition.tracks[0]!.clips[0]!.transform = { x: 1 };
    const view = await mountTimeline(state);
    const player = flatten(view.root).find((item) => item.tag === "video");
    expect(player?.props.style).toMatchObject({
      transform: expect.stringMatching(
        /translate3d\(0\.4166666666666667px, 0px, 0\)/,
      ),
    });
  });

  it("routes direct clip-picture keyboard movement through one atomic transaction", async () => {
    const view = await mountTimeline(fixture(2));
    await view.clickControl("editor.picture.toggle");
    const group = flatten(view.root).find(
      (item) =>
        item.props.role === "group" &&
        String(item.props["aria-label"]).includes("editor.picture.group"),
    );
    const move = flatten(view.root).find(
      (item) =>
        item.tag === "button" &&
        String(item.props["aria-label"]).includes("editor.picture.move"),
    );

    expect(group).toBeDefined();
    expect(move?.props["aria-disabled"]).toBe(false);
    (move!.props.onKeydown as (event: KeyboardEvent) => void)({
      key: "ArrowRight",
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: true,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    await settle();

    expect(view.api.edit).toHaveBeenCalledOnce();
    expect((view.api.edit.mock.calls as unknown[][])[0]![1]).toMatchObject({
      baseRevision: "revision-before",
      commands: [
        {
          type: "transform",
          clipId: "instance-0",
          x: 10,
          y: 0,
          scale: 1,
          rotation: 0,
        },
      ],
    });
  });

  it("keeps direct picture manipulation out of locked and Expert Record states", async () => {
    const locked = fixture(2);
    locked.composition.tracks[0]!.clips[0]!.locked = true;
    const general = await mountTimeline(locked);
    const toggle = flatten(general.root).find(
      (item) =>
        item.tag === "button" && text(item).includes("editor.picture.toggle"),
    );
    expect(toggle?.props.disabled).toBe(true);

    const expert = await mountTimeline(fixture(2), {}, true);
    expect(
      flatten(expert.root).some(
        (item) =>
          item.tag === "button" && text(item).includes("editor.picture.toggle"),
      ),
    ).toBe(false);

    const presentation = fixture(2);
    presentation.assets[0]!.mediaType = "image";
    presentation.assets[0]!.uri = "file:///synthetic-0.png";
    presentation.composition.tracks[0]!.clips[0]!.layout = {
      version: 1,
      preset: "contain",
    };
    const presented = await mountTimeline(presentation);
    const presentationToggle = flatten(presented.root).find(
      (item) =>
        item.tag === "button" && text(item).includes("editor.picture.toggle"),
    );
    expect(presentationToggle?.props.disabled).toBe(true);
    expect(presentationToggle?.props.title).toContain(
      "editor.picture.presentationHint",
    );
  });

  it("records actual clip body work and keeps selection read-only", async () => {
    const state = fixture();
    const before = JSON.stringify(state);
    const view = await mountTimeline(state);
    expect(view.buttons()).toHaveLength(500);
    // The real async load and initial selection can each render the parent.
    // Initial work is measured separately from the incremental selection budget.
    expect(view.clipLabels.mock.calls.length).toBeGreaterThanOrEqual(500);
    const identities = view.buttons();
    view.clipLabels.mockClear();
    await view.click(1);
    expect(view.button(0).props["aria-pressed"]).toBe(false);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    expect(
      view.buttons().filter((item) => item.props["aria-pressed"]),
    ).toHaveLength(1);
    expect(view.buttons()).toEqual(identities);
    expect(view.clipLabels.mock.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(state)).toBe(before);
    expect(view.api.editor).toHaveBeenCalledTimes(1);
    view.assertReadOnly();
  });

  it("builds the tabbed Precision picker on first use and keeps it current across Story selections", async () => {
    const view = await mountTimeline(fixture(), {}, false, true);
    expect(precisionPicker(view.root)).toBeUndefined();
    await view.click(499);
    expect(precisionPicker(view.root)).toBeUndefined();
    await view.mode("precision.precisionMode");
    const mounted = precisionPicker(view.root)!;
    expect(mounted.options).toHaveLength(500);
    expect(mounted.value).toBe("instance-499");
    const option = mounted.options[17]!;
    expect(text(option)).toContain("Memory 17");
    // Keyed options can keep their identity while still being patched on every selection.
    const optionPatch = vi.fn();
    for (const choice of mounted.options) choice.onPatch = optionPatch;
    await view.mode("precision.storyMode");
    await view.click(17);
    expect(precisionPicker(view.root)).toBe(mounted);
    expect(mounted.options[17]).toBe(option);
    await view.mode("precision.precisionMode");
    expect(mounted.value).toBe("instance-17");
    expect(mounted.options[17]).toBe(option);
    expect(optionPatch).not.toHaveBeenCalled();
    await view.mode("precision.storyMode");
    const updated = fixture(18);
    updated.revision = "renamed";
    updated.assets[17]!.name = "Renamed clip";
    updated.composition.tracks[0]!.clips.reverse();
    await view.reload(updated);
    await view.mode("precision.precisionMode");
    expect(mounted.value).toBe("instance-17");
    expect(mounted.options).toHaveLength(18);
    expect(mounted.options[0]!.value).toBe("instance-17");
    expect(text(mounted.options[0]!)).toContain("Renamed clip");
    view.assertReadOnly();
  });

  it("keeps every visible Source choice while the dual desk targets Record", async () => {
    const view = await mountTimeline(fixture(3), {}, true, true);
    await view.click(2);
    await view.clickControl("cutDesk.layout.dual");
    const pane = flatten(view.root).find((item) =>
      hasClass(item, "cut-desk-source-pane"),
    )!;
    expect(precisionPicker(view.root)).toBeUndefined();
    const source = precisionPicker(pane)!;
    expect(source.options).toHaveLength(3);
    expect(source.value).toBe("instance-2");
    await view.click(1);
    expect(source.options).toHaveLength(3);
    expect(source.value).toBe("instance-1");
    view.assertReadOnly();
  });

  it("keeps the 2,000-asset replacement list out of repeated clip selection", async () => {
    const state = fixture();
    state.assets = fixture(2000).assets;
    const view = await mountTimeline(state);
    const picker = replacementPicker(view.root);
    for (const i of [1, 50, 499, 0]) {
      await view.click(i);
      expect(picker.options.length).toBe(1);
      expect(picker.options[0]!.value).toBe("");
    }
    view.assertReadOnly();
  });

  it.each(["onPointerdown", "onFocus", "onKeydown"])(
    "offers current replacement choices on %s and clears them on clip changes",
    async (action) => {
      const state = fixture(2);
      state.assets = fixture(120).assets;
      state.assets[2]!.state.rejected = true;
      state.assets[3]!.mediaType = "audio";
      const view = await mountTimeline(state);
      const picker = replacementPicker(view.root);
      (picker.props[action] as () => void)();
      await settle();
      const options = () => picker.options.map((option) => option.value);
      expect(options()).toContain("asset-119");
      expect(options()).toContain("asset-1");
      for (const id of ["asset-0", "asset-2", "asset-3"])
        expect(options()).not.toContain(id);
      (picker.props["onUpdate:modelValue"] as (id: string) => void)(
        "asset-119",
      );
      await settle();
      expect(options()[picker.selectedIndex]).toBe("asset-119");
      await view.click(1);
      expect(options()).toEqual([""]);
      (picker.props[action] as () => void)();
      await settle();
      expect(options()).toContain("asset-0");
      expect(options()).not.toContain("asset-1");
      expect(picker.selectedIndex).toBe(0);
      view.assertReadOnly();
    },
  );

  it("keeps small projects eager and resets a pending choice on project change", async () => {
    const state = fixture(4);
    state.assets[0]!.mediaType = "audio";
    state.assets[3]!.mediaType = "audio";
    const view = await mountTimeline(state);
    const picker = replacementPicker(view.root);
    expect(picker.options.map((option) => option.value)).toEqual([
      "",
      "asset-3",
    ]);
    (picker.props["onUpdate:modelValue"] as (id: string) => void)("asset-3");
    await settle();
    expect(picker.selectedIndex).toBe(1);
    view.props.projectId = "different-project";
    await settle();
    expect(replacementPicker(view.root).selectedIndex).toBe(0);
    view.assertReadOnly();
  });

  it("prepares only the old and new thumbnails across two 50-clip lanes", async () => {
    const state = fixture(100);
    for (const asset of state.assets)
      asset.thumbnailUri = `file:///${asset.id}.jpg`;
    const view = await mountTimeline(state);
    view.thumbnailUrl.mockClear();
    await view.click(50);
    // The monitor also reads the new thumbnail for its poster.
    expect(view.thumbnailUrl).toHaveBeenCalledTimes(3);
    expect(view.thumbnailUrl).toHaveBeenCalledWith("asset-0");
    expect(view.thumbnailUrl).toHaveBeenCalledWith("asset-50");
    view.assertReadOnly();
  });

  it("updates only affected beat lanes on selection and keeps the selected clip independent of the beat inspector", async () => {
    const view = await mountTimeline();
    const lanes = () =>
      new Set(view.laneLabels.mock.calls.map(([title]) => title));
    expect(lanes().size).toBe(10);
    view.laneLabels.mockClear();
    await view.click(1);
    expect(lanes()).toEqual(new Set(["Beat 0"]));
    view.laneLabels.mockClear();
    await view.click(50);
    expect(lanes()).toEqual(new Set(["Beat 0", "Beat 1"]));
    expect(view.button(50).props["aria-pressed"]).toBe(true);
    const headings = flatten(view.root).filter((item) =>
      hasClass(item, "editor-beat-action"),
    );
    (headings[3]!.props.onClick as () => void)();
    await settle();
    expect(
      hasClass(
        flatten(view.root).filter((item) => hasClass(item, "editor-beat"))[3]!,
        "selected",
      ),
    ).toBe(true);
    expect(view.button(50).props["aria-pressed"]).toBe(true);
    view.laneLabels.mockClear();
    view.props.jobs = [];
    await settle();
    expect(view.laneLabels).not.toHaveBeenCalled();
    view.assertReadOnly();
  });

  it("keeps unassigned clips selectable in their own lane", async () => {
    const state = fixture(4);
    const clips = state.composition.tracks[0]!.clips;
    delete clips[1]!.beatId;
    clips[2]!.beatId = "no-longer-in-story";
    const view = await mountTimeline(state);
    for (const i of [1, 2, 3]) {
      await view.click(i);
      expect(
        view.buttons().filter((item) => item.props["aria-pressed"]),
      ).toEqual([view.button(i)]);
    }
    view.assertReadOnly();
  });

  it("only reevaluates the previous and next clip bodies on selection", async () => {
    const view = await mountTimeline();
    const identities = view.buttons();
    view.clipLabels.mockClear();
    await view.click(1);
    expect(view.button(0).props["aria-pressed"]).toBe(false);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    expect(
      view.buttons().every((item, index) => item === identities[index]),
    ).toBe(true);
    expect(view.clipLabels).toHaveBeenCalledTimes(2);
    view.clipLabels.mockClear();
    await view.click(1);
    expect(view.clipLabels).not.toHaveBeenCalled();
    expect(view.api.editor).toHaveBeenCalledTimes(1);
    view.assertReadOnly();
  });

  it("does not reevaluate clip bodies when clicking the already selected clip", async () => {
    const view = await mountTimeline();
    const selected = view.button(0);
    view.clipLabels.mockClear();
    await view.click(0);
    expect(view.button(0)).toBe(selected);
    expect(selected.props["aria-pressed"]).toBe(true);
    expect(view.clipLabels).not.toHaveBeenCalled();
    expect(view.api.editor).toHaveBeenCalledTimes(1);
    view.assertReadOnly();
  });

  it("does not reevaluate clip bodies for unchanged job and recovery display data", async () => {
    const view = await mountTimeline();
    const identities = view.buttons();
    view.clipLabels.mockClear();
    view.props.jobs = [];
    view.props.analysisRecovery = {};
    await settle();
    expect(
      view.buttons().every((item, index) => item === identities[index]),
    ).toBe(true);
    expect(view.clipLabels.mock.calls.length).toBe(0);
    expect(view.api.editor).toHaveBeenCalledTimes(1);
    view.assertReadOnly();
  });

  it("refreshes a revisited cut without rendering its unchanged clips or resetting selection", async () => {
    const saved = fixture(4);
    const view = await mountTimeline(saved);
    await view.click(2);
    const selected = view.button(2);
    view.clipLabels.mockClear();
    view.changed.mockClear();
    view.props.active = false;
    await settle();
    view.props.active = true;
    const next = structuredClone(saved);
    next.canUndo = false;
    next.acknowledgedRevision = "latest-receipt";
    next.story.title = "New title";
    next.assets[2]!.metadata = { author: "New author" };
    await view.reload(next);
    expect(view.api.editor).toHaveBeenCalledTimes(2);
    expect(view.clipLabels).not.toHaveBeenCalled();
    expect(view.changed).toHaveBeenCalledExactlyOnceWith(next);
    const published = view.changed.mock.calls[0]![0] as EditorState;
    expect(published.assets).toBe(next.assets);
    expect(published.composition.tracks[0]!.clips[2]).toBe(
      saved.composition.tracks[0]!.clips[2],
    );
    expect(view.button(2)).toBe(selected);
    expect(selected.props["aria-pressed"]).toBe(true);
    await view.click(1);
    expect(view.clipLabels).toHaveBeenCalledTimes(2);
    expect(selected.props["aria-pressed"]).toBe(false);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    view.assertReadOnly();
  });

  it("refreshes changed previews and asset labels even with the same revision", async () => {
    const saved = fixture(4);
    saved.composition.tracks[0]!.clips[1]!.transition = {
      type: "crossfade",
      duration: 0.5,
    };
    const view = await mountTimeline(saved);
    await view.click(1);
    await view.editor.startMicroPreview();
    expect(view.editor.activeMicroPreview?.transition.duration).toBe(0.5);
    view.clipLabels.mockClear();
    const next = structuredClone(saved);
    next.composition.tracks[0]!.clips[1]!.transition!.duration = 1;
    next.assets[3]!.name = "Relinked";
    next.canRedo = false;
    await view.reload(next);
    expect(view.clipLabels).toHaveBeenCalledTimes(2);
    expect(view.editor.activeMicroPreview).toBeNull();
    expect(text(view.button(3))).toContain("Relinked");
    expect(view.changed).toHaveBeenLastCalledWith(next);
    expect(saved.composition.tracks[0]!.clips[1]!.transition!.duration).toBe(
      0.5,
    );
    await view.editor.startMicroPreview();
    expect(view.editor.activeMicroPreview?.transition.duration).toBe(1);
    view.assertReadOnly();
  });

  it("keeps equal clip identities local to each project and rejects displaced clips", async () => {
    const original = fixture(2);
    const first = await mountTimeline(original);
    const other = structuredClone(original);
    const second = await mountTimeline(
      other,
      {},
      false,
      false,
      "other-project",
    );
    await first.reload(structuredClone(original));
    await second.reload(structuredClone(other));
    const publishedClip = (view: typeof first) =>
      (view.changed.mock.calls.at(-1)![0] as EditorState).composition.tracks[0]!
        .clips[0]!;
    expect(publishedClip(first)).toBe(original.composition.tracks[0]!.clips[0]);
    expect(publishedClip(second)).toBe(other.composition.tracks[0]!.clips[0]);
    expect(publishedClip(second)).not.toBe(publishedClip(first));
    const moved = structuredClone(other);
    moved.composition.tracks[0]!.clips.reverse();
    await second.reload(moved);
    expect(publishedClip(second)).toBe(moved.composition.tracks[0]!.clips[0]);
    expect(second.button(0).props["aria-pressed"]).toBe(true);
    first.assertReadOnly();
    second.assertReadOnly();
  });

  it("distinguishes clip instances that share an asset and selects locked offline clips", async () => {
    const state = fixture(3);
    const clips = state.composition.tracks[0]!.clips;
    clips[1] = { ...clips[1]!, assetId: clips[0]!.assetId, locked: true };
    const view = await mountTimeline(state, {
      "asset-0": { assetId: "asset-0", status: "missing" },
      "asset-2": { assetId: "asset-2", status: "inaccessible" },
    });
    expect(view.button(0).props.id).not.toBe(view.button(1).props.id);
    expect(view.button(1).props.draggable).toBe(false);
    expect(view.button(1).props["aria-label"]).toContain(
      "editor.clip.selectLocked",
    );
    expect(text(view.button(1))).toContain("editor.clip.locked");
    expect(text(view.button(0))).toContain("editor.source.missingShort");
    expect(text(view.button(2))).toContain("editor.source.inaccessibleShort");
    await view.click(1);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    expect(view.button(0).props["aria-pressed"]).toBe(false);
    await view.click(2);
    expect(view.button(2).props["aria-pressed"]).toBe(true);
    view.assertReadOnly();
  });

  it("updates locale, source status, repaired thumbnails and names without writing a command", async () => {
    const state = fixture(3);
    const view = await mountTimeline(state, {
      "asset-1": { assetId: "asset-1", status: "missing" },
    });
    const identities = view.buttons();
    for (const locale of ["zh-TW", "ja-JP", "en-XA"]) {
      view.locale.value = locale;
      await settle();
      expect(view.button(1).props["aria-label"]).toContain(
        `${locale}:editor.clip.select`,
      );
      expect(text(view.button(1))).toContain(
        `${locale}:editor.source.missingShort`,
      );
    }
    view.props.sourceStatuses = {
      "asset-1": { assetId: "asset-1", status: "inaccessible" },
    };
    await settle();
    expect(text(view.button(1))).toContain("editor.source.inaccessibleShort");
    expect(text(view.button(1))).not.toContain("editor.source.missingShort");
    view.props.sourceStatuses = {};
    await settle();
    expect(
      flatten(view.button(1)).some((item) =>
        hasClass(item, "editor-clip-source-status"),
      ),
    ).toBe(false);
    await view.reload({
      ...state,
      assets: state.assets.map((asset, index) =>
        index === 1
          ? {
              ...asset,
              name: "修復した思い出 # &",
              thumbnailUri: "file:///repaired.jpg",
            }
          : asset,
      ),
    });
    expect(view.button(1).props["aria-label"]).toContain("修復した思い出 # &");
    expect(text(view.button(1))).toContain("修復した思い出 # &");
    const image = flatten(view.button(1)).find((item) => item.tag === "img")!;
    expect(image.props).toMatchObject({
      src: "thumbnail:asset-1",
      alt: "",
      loading: "lazy",
      draggable: "false",
    });
    expect(
      view.buttons().every((item, index) => item === identities[index]),
    ).toBe(true);
    view.assertReadOnly();
  });

  it("refreshes duration, speed, crossfade, lock and replaced Undo/Redo snapshots", async () => {
    const state = fixture(3);
    const view = await mountTimeline(state);
    const originalButton = view.button(1);
    const snapshot = (
      duration: number,
      locked: boolean,
      transformed: boolean,
    ): EditorState => ({
      ...state,
      revision: `snapshot-${duration}`,
      composition: {
        ...state.composition,
        tracks: state.composition.tracks.map((track) => ({
          ...track,
          clips: track.clips.map((clip, index) =>
            index === 1
              ? {
                  ...clip,
                  timelineDuration: duration,
                  locked,
                  transform: transformed ? { speed: 1.5 } : undefined,
                  transition: transformed
                    ? { type: "crossfade", duration: 0.3 }
                    : undefined,
                }
              : clip,
          ),
        })),
      },
    });
    await view.click(1);
    await view.reload(snapshot(8, true, true));
    expect(view.button(1)).toBe(originalButton);
    expect(view.button(1).props.style).toMatchObject({ width: "192px" });
    expect(text(view.button(1))).toContain("00:08");
    expect(text(view.button(1))).toContain("1.5×");
    expect(text(view.button(1))).toContain("editor.clip.fade");
    expect(hasClass(view.button(1), "locked")).toBe(true);
    expect(view.button(1).props.draggable).toBe(false);
    expect(view.button(1).props["aria-pressed"]).toBe(true);
    // The real composable reloads successive immutable acknowledged snapshots,
    // as Undo/Redo do. Presentation must not retain an earlier clip reference.
    await view.reload(snapshot(2, false, false));
    expect(view.button(1).props.style).toMatchObject({ width: "120px" });
    expect(text(view.button(1))).toContain("00:02");
    expect(text(view.button(1))).not.toContain("1.5×");
    expect(text(view.button(1))).not.toContain("editor.clip.fade");
    expect(hasClass(view.button(1), "locked")).toBe(false);
    expect(view.button(1).props.draggable).toBe(true);
    await view.reload(snapshot(20, true, true));
    expect(view.button(1).props.style).toMatchObject({ width: "240px" });
    expect(text(view.button(1))).toContain("00:20");
    expect(view.button(1).props["aria-label"]).toContain(
      "editor.clip.selectLocked",
    );
    expect(view.button(1)).toBe(originalButton);
    view.assertReadOnly();
  });

  it("refreshes audio fallback and user clip title when an asset disappears", async () => {
    const state = fixture(3);
    state.assets[1] = { ...state.assets[1]!, mediaType: "audio" };
    state.composition.tracks[0]!.clips[1]!.title = "User-authored title";
    const view = await mountTimeline(state);
    expect(
      flatten(view.button(1)).some(
        (item) => item.props["data-icon"] === "volume",
      ),
    ).toBe(true);
    await view.reload({
      ...state,
      assets: state.assets.filter((asset) => asset.id !== "asset-1"),
    });
    expect(view.button(1).props["aria-label"]).toContain("User-authored title");
    expect(text(view.button(1))).toContain("User-authored title");
    expect(
      flatten(view.button(1)).some(
        (item) => item.props["data-icon"] === "film",
      ),
    ).toBe(true);
    view.assertReadOnly();
  });
});
