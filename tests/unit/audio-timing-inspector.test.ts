import { existsSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
import type { AudioHandleFacts } from "@openfilm/application";
import * as core from "@openfilm/core";
import { ApiError } from "../../apps/desktop/src/api";
import {
  flatten,
  loadComponent,
  mountComponent,
  vue,
  type HostNode,
} from "./helpers/vue-sfc-host";
const clean: (() => void)[] = [];
function unmountAll() {
  for (const f of clean.splice(0)) f();
}
afterEach(() => {
  unmountAll();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function settle() {
  for (let i = 0; i < 8; i++) await vue.nextTick();
}
const field = (root: HostNode, name: string) =>
  flatten(root).find((n) => n.props["data-testid"] === name)!;
const text = (root: HostNode, name: string) =>
  flatten(field(root, name))
    .map((n) => n.text)
    .join("");
async function mount(
  independent = false,
  audioHandles?: (
    compositionId: string,
    clipId: string,
    revision: string,
    signal: AbortSignal,
  ) => Promise<AudioHandleFacts>,
) {
  const path = "apps/desktop/src/components/AudioTimingInspector.vue";
  expect(existsSync(path)).toBe(true);
  let respond!: (value: boolean) => void;
  const commands: unknown[] = [],
    facts: AudioHandleFacts = {
      version: 1,
      clipId: "c",
      assetId: "a",
      revision: "r1",
      sourceHash: "a".repeat(64),
      sampleRate: 48000,
      lengthSamples: 960000,
    };
  const props = vue.reactive({
    projectId: "p",
    compositionId: "cut",
    revision: "r1",
    compositionDuration: 12,
    sourceVersion: 0,
    clip: {
      id: "c",
      assetId: "a",
      timelineStart: 6,
      timelineDuration: 6,
      sourceIn: 2,
      sourceOut: 8,
      ...(independent
        ? {
            audioTiming: {
              version: 1,
              sampleRate: 48000,
              timelineStartSample: 252001,
              sourceInSample: 60001,
              sourceOutSample: 384000,
            },
          }
        : {}),
    } as core.Clip,
    asset: {
      id: "a",
      name: "Audio",
      uri: "file:///a.mp4",
      mediaType: "video",
      duration: 20,
      contentHash: "a".repeat(64),
      tags: [],
      state: {},
      metadata: { "openfilm.ffprobe": { streams: [{ codec_type: "audio" }] } },
    } as core.MediaAsset,
    busy: false,
    active: true,
    commit: async (command: unknown) => {
      commands.push(command);
      return new Promise<boolean>((resolve) => {
        respond = resolve;
      });
    },
  });
  const mounted = mountComponent(
    loadComponent(path, {
      "@openfilm/core": core,
      "vue-i18n": { useI18n: () => ({ t: (key: string) => key }) },
      "../api": {
        ApiError,
        api: { audioHandles: audioHandles ?? (async () => facts) },
      },
      "../i18n": { formatNumber: String },
    }),
    props,
  );
  clean.push(mounted.unmount);
  await settle();
  return {
    ...mounted,
    props,
    commands,
    facts,
    respond: (value: boolean) => respond(value),
  };
}
async function mountObserved() {
  let visible!: (shown: boolean) => void;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        visible = (isIntersecting) =>
          callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const requests: {
    clipId: string;
    revision: string;
    signal: AbortSignal;
    resolve: (facts: AudioHandleFacts) => void;
    reject: (error: Error) => void;
  }[] = [];
  const mounted = await mount(
    false,
    (_id, clipId, revision, signal) =>
      new Promise((resolve, reject) => {
        requests.push({ clipId, revision, signal, resolve, reject });
      }),
  );
  return { ...mounted, visible, disconnect, requests };
}

function focusSection(root: HostNode) {
  const section = flatten(root).find((node) => node.tag === "section")!;
  // A plain object in the test renderer becomes reactive in the template ref.
  const document = { activeElement: vue.reactive(section) as HostNode | null };
  vi.stubGlobal("document", document);
  (section.props.onFocus as () => void)();
  return document;
}

it.each(["pending", "complete"])(
  "checks a changed source while the offscreen section keeps focus after a %s read",
  async (phase) => {
    const { visible, root, requests, props, facts, commands } =
      await mountObserved();
    visible(false);
    const controls = flatten(root).find((node) => node.tag === "fieldset")!;
    const document = focusSection(root);
    expect(requests).toHaveLength(1);
    if (phase === "complete") {
      requests[0]!.resolve(facts);
      await settle();
      expect(controls.props.disabled).toBe(false);
    }

    props.sourceVersion++;
    props.clip = { ...props.clip, id: "next", assetId: "b" };
    props.asset = { ...props.asset, id: "b", uri: "file:///b.mp4" };
    props.revision = "r2";
    await settle();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ clipId: "next", revision: "r2" });
    if (phase === "pending") {
      expect(requests[0]!.signal.aborted).toBe(true);
      requests[0]!.resolve(facts);
      await settle();
    }
    expect(controls.props.disabled).toBe(true);
    expect(text(root, "sound-hint")).toContain("checking");
    requests[1]!.resolve({
      ...facts,
      clipId: "next",
      assetId: "b",
      revision: "r2",
    });
    await settle();
    expect(controls.props.disabled).toBe(false);
    expect(commands).toEqual([]);

    props.asset.state.locked = true;
    await settle();
    expect(requests).toHaveLength(2);
    expect(controls.props.disabled).toBe(true);
    props.asset.state.locked = false;
    await settle();
    expect(requests).toHaveLength(3);
    props.sourceVersion++;
    document.activeElement = null;
    await settle();
    expect(requests[2]!.signal.aborted).toBe(true);
    expect(requests).toHaveLength(3);
    visible(true);
    expect(requests).toHaveLength(4);
  },
);

it("invalidates the same clip on a source refresh and skips its busy retry after blur", async () => {
  vi.useFakeTimers();
  const { visible, root, requests, props, facts } = await mountObserved();
  visible(false);
  const document = focusSection(root);
  props.sourceVersion++;
  await settle();
  expect(requests).toHaveLength(2);
  expect(requests[0]!.signal.aborted).toBe(true);
  requests[0]!.resolve(facts);
  await settle();
  expect(text(root, "sound-hint")).toContain("checking");
  requests[1]!.reject(new ApiError("Busy", 409, { code: "jobs.busy" }));
  await settle();
  expect(vi.getTimerCount()).toBe(1);
  document.activeElement = null;
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(2);
  expect(field(root, "sound-apply").props.disabled).toBe(true);
});

it("reads one visible sound source per selection and rejects late or mismatched facts", async () => {
  const { visible, requests, root, props, facts, commands } =
    await mountObserved();
  visible(false);
  props.sourceVersion++;
  await settle();
  expect(requests).toHaveLength(0);
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(field(root, "sound-hint")).toBeUndefined();

  visible(true);
  visible(true);
  await settle();
  expect(requests).toHaveLength(1);
  expect(text(root, "sound-hint")).toContain("checking");
  props.clip = { ...props.clip, id: "other", assetId: "b" };
  props.asset = { ...props.asset, id: "b", uri: "file:///b.mp4" };
  props.revision = "r2";
  await settle();
  expect(requests).toHaveLength(2);
  expect(requests[0]!.signal.aborted).toBe(true);
  expect(requests[1]).toMatchObject({ clipId: "other", revision: "r2" });
  const next = { ...facts, clipId: "other", assetId: "b", revision: "r2" };
  props.sourceVersion++;
  await settle();
  expect(requests).toHaveLength(3);
  expect(requests[1]!.signal.aborted).toBe(true);
  requests[0]!.resolve(facts);
  requests[1]!.resolve(next);
  await settle();
  expect(text(root, "sound-hint")).toContain("checking");
  (field(root, "sound-apply").props.onClick as () => void)();
  expect(commands).toEqual([]);
  requests[2]!.resolve({ ...next, sourceHash: "b".repeat(64) });
  await settle();
  expect(text(root, "sound-hint")).toContain("sourceUnavailable");
  expect(field(root, "sound-apply").props.disabled).toBe(true);
});

it("retries the latest busy check once after rapid selection, then requires manual retry", async () => {
  vi.useFakeTimers();
  const { visible, requests, root, props, facts } = await mountObserved();
  visible(true);
  for (const id of ["b", "c"]) {
    props.clip = { ...props.clip, id: `clip-${id}`, assetId: id };
    props.asset = { ...props.asset, id, uri: `file:///${id}.mp4` };
    await settle();
  }
  expect(requests.map((r) => r.clipId)).toEqual(["c", "clip-b", "clip-c"]);
  expect(requests.map((r) => r.signal.aborted)).toEqual([true, true, false]);
  requests[2]!.reject(new ApiError("Busy", 409, { code: "jobs.busy" }));
  requests[0]!.resolve(facts);
  requests[1]!.reject(new Error("Cancelled"));
  await settle();
  expect(text(root, "sound-hint")).toContain("checking");
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(requests).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(4);
  expect(requests[3]!.clipId).toBe("clip-c");
  expect(requests[3]!.signal).toBe(requests[2]!.signal);
  requests[3]!.reject(new ApiError("Busy", 409, { code: "jobs.busy" }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(text(root, "sound-hint")).toContain("sourceBusy");
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  visible(false);
  visible(true);
  expect(requests).toHaveLength(4);
  (field(root, "sound-retry-check").props.onClick as () => void)();
  expect(requests).toHaveLength(5);
  expect(requests[4]!.clipId).toBe("clip-c");
  requests[4]!.resolve({ ...facts, clipId: "clip-c", assetId: "c" });
  await settle();
  expect(field(root, "sound-apply").props.disabled).toBe(false);
  props.sourceVersion++;
  await settle();
  requests[5]!.reject(
    new ApiError("Stale", 409, { code: "timeline.conflict" }),
  );
  await vi.advanceTimersByTimeAsync(1000);
  expect(text(root, "sound-hint")).toContain("sourceUnavailable");
  expect(field(root, "sound-retry-check")).toBeUndefined();
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(requests).toHaveLength(6);
});

it("does not retry a hidden, replaced, inactive or unmounted source", async () => {
  vi.useFakeTimers();
  const { visible, requests, props } = await mountObserved();
  const busy = async () => {
    requests.at(-1)!.reject(new ApiError("Busy", 409, { code: "jobs.busy" }));
    await settle();
    expect(vi.getTimerCount()).toBe(1);
  };
  visible(true);
  await busy();
  visible(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(1);
  props.sourceVersion++;
  await settle();
  visible(true);
  await busy();
  props.sourceVersion++;
  await settle();
  expect(vi.getTimerCount()).toBe(0);
  expect(requests[1]!.signal.aborted).toBe(true);
  await busy();
  props.active = false;
  await settle();
  expect(vi.getTimerCount()).toBe(0);
  props.active = true;
  await settle();
  await busy();
  unmountAll();
  expect(vi.getTimerCount()).toBe(0);
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(4);
});

it("discards a late success after stream loss and never retries missing media", async () => {
  vi.useFakeTimers();
  const { visible, requests, root, props, facts } = await mountObserved();
  const metadata = props.asset.metadata;
  visible(true);
  props.asset.metadata = {};
  await settle();
  expect(requests[0]!.signal.aborted).toBe(true);
  requests[0]!.resolve(facts);
  await settle();
  expect(text(root, "sound-hint")).toContain("missingStream");
  expect(field(root, "sound-apply").props.disabled).toBe(true);

  props.asset.metadata = metadata;
  await settle();
  expect(requests).toHaveLength(2);
  requests[1]!.reject(new ApiError("Missing", 404, { code: "media.missing" }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(requests).toHaveLength(2);
  expect(text(root, "sound-hint")).toContain("sourceUnavailable");
  expect(field(root, "sound-retry-check")).toBeUndefined();
  expect(field(root, "sound-apply").props.disabled).toBe(true);
});

it("preserves a verified draft across scrolling and cancels reads on leave and unmount", async () => {
  const { visible, disconnect, requests, root, props, facts } =
    await mountObserved();
  visible(true);
  requests[0]!.resolve(facts);
  await settle();
  (field(root, "sound-start-ms").props.onInput as (event: unknown) => void)({
    target: { value: "-750" },
  });
  visible(false);
  visible(true);
  await settle();
  expect(requests).toHaveLength(1);
  expect(field(root, "sound-start-ms").props.value).toBe(-750);
  expect(field(root, "sound-apply").props.disabled).toBe(false);
  props.sourceVersion++;
  await settle();
  expect(field(root, "sound-start-ms").props.value).toBe(0);
  props.asset.state.locked = true;
  expect(requests[1]!.signal.aborted).toBe(true);
  props.asset.state.locked = false;
  await settle();
  expect(requests).toHaveLength(3);
  props.active = false;
  await settle();
  expect(requests[2]!.signal.aborted).toBe(true);
  visible(true);
  expect(requests).toHaveLength(3);
  props.active = true;
  await settle();
  expect(requests).toHaveLength(4);
  unmountAll();
  expect(requests[3]!.signal.aborted).toBe(true);
  expect(disconnect).toHaveBeenCalledOnce();
  visible(true);
  requests[3]!.resolve(facts);
  await settle();
  expect(requests).toHaveLength(4);
});

it("ignores a late save when a retimed clip is reverified and still requires an audio stream", async () => {
  const { visible, requests, root, props, facts, respond } =
    await mountObserved();
  visible(true);
  requests[0]!.resolve(facts);
  await settle();
  (field(root, "sound-apply").props.onClick as () => void)();
  await settle();
  expect(field(root, "sound-apply").props.disabled).toBe(true);

  props.clip.audioTiming = {
    version: 1,
    sampleRate: 48000,
    timelineStartSample: 252001,
    sourceInSample: 60001,
    sourceOutSample: 384000,
  };
  props.revision = "r2";
  await settle();
  expect(requests).toHaveLength(2);
  requests[1]!.resolve({ ...facts, revision: "r2" });
  await settle();
  (field(root, "sound-start-ms").props.onInput as (event: unknown) => void)({
    target: { value: "-1" },
  });
  respond(false);
  await settle();
  expect(field(root, "sound-error")).toBeUndefined();
  expect(field(root, "sound-start-ms").props.value).toBe(-1);
  expect(field(root, "sound-apply").props.disabled).toBe(false);

  props.asset.metadata = {};
  await settle();
  expect(text(root, "sound-hint")).toContain("missingStream");
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(requests).toHaveLength(2);
});

it("blocks mapped independent timing and waits for explicit envelope reset acknowledgement", async () => {
  const { root, props, commands, respond } = await mount();
  props.clip.audioAutomation = { version: 1, role: "dialogue", fadeOut: 2 };
  props.clip.audioAutomation = core.mapAudioAutomationForClipWindow(
    props.clip,
    0,
    6,
  );
  await settle();
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(text(root, "sound-hint")).toContain("mappedAutomation");
  (field(root, "sound-reset-automation").props.onClick as () => void)();
  await settle();
  expect(commands).toEqual([
    {
      type: "audio.configure",
      clipId: "c",
      automation: { version: 1, role: "dialogue" },
    },
  ]);
  expect(field(root, "sound-reset-automation").props.disabled).toBe(true);
  respond(false);
  await settle();
  expect(text(root, "sound-error")).toContain("saveFailed");
  expect(props.clip.audioAutomation?.version).toBe(2);
});

it("shows linked sound, validates verified handles, and waits for durable Apply/Reset acknowledgement", async () => {
  const { root, props, commands, respond } = await mount();
  expect(text(root, "sound-state")).toContain("linked");
  (field(root, "sound-start-ms").props.onInput as (event: unknown) => void)({
    target: { value: "-750" },
  });
  (field(root, "sound-end-ms").props.onInput as (event: unknown) => void)({
    target: { value: "0" },
  });
  await settle();
  (field(root, "sound-apply").props.onClick as () => void)();
  await settle();
  expect(commands).toEqual([
    {
      type: "audio.timing",
      clipId: "c",
      timing: {
        version: 1,
        sampleRate: 48000,
        timelineStartSample: 252000,
        sourceInSample: 60000,
        sourceOutSample: 384000,
      },
    },
  ]);
  expect(text(root, "sound-state")).toContain("linked");
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  respond(false);
  await settle();
  expect(text(root, "sound-error")).toContain("saveFailed");
  expect(props.clip.audioTiming).toBeUndefined();
});
it("keeps sample remainders when editing an independent range and disables locked or exhausted changes", async () => {
  const { root, props, commands, respond } = await mount(true);
  expect(text(root, "sound-state")).toContain("independent");
  expect(text(root, "sound-sample-remainder")).toContain("1");
  (field(root, "sound-start-ms").props.onInput as (event: unknown) => void)({
    target: { value: "-1" },
  });
  await settle();
  (field(root, "sound-apply").props.onClick as () => void)();
  await settle();
  expect(commands[0]).toMatchObject({
    timing: {
      timelineStartSample: 251953,
      sourceInSample: 59953,
      sourceOutSample: 384000,
    },
  });
  respond(true);
  await settle();
  props.asset.state.locked = true;
  await settle();
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(text(root, "sound-hint")).toContain("locked");
  props.asset.state.locked = false;
  await settle();
  (field(root, "sound-start-ms").props.onInput as (event: unknown) => void)({
    target: { value: "-60001" },
  });
  await settle();
  expect(field(root, "sound-apply").props.disabled).toBe(true);
  expect(text(root, "sound-hint")).toContain("invalidRange");
  expect(text(root, "sound-split-hint")).toContain("split");
});

it("reuses role/fade/duck controls for embedded independent sound and delegates audition to Record", async () => {
  const clip: core.Clip = {
      id: "v",
      assetId: "a",
      timelineStart: 0,
      timelineDuration: 2,
      sourceIn: 0,
      sourceOut: 2,
      audioTiming: {
        version: 1,
        sampleRate: 48000,
        timelineStartSample: 0,
        sourceInSample: 0,
        sourceOutSample: 192000,
      },
    },
    asset: core.MediaAsset = {
      id: "a",
      name: "Video",
      uri: "file:///a.mp4",
      mediaType: "video",
      duration: 10,
      tags: [],
      state: {},
      metadata: { "openfilm.ffprobe": { streams: [{ codec_type: "audio" }] } },
    },
    commands: unknown[] = [];
  const mounted = mountComponent(
    loadComponent("apps/desktop/src/components/SoundtrackPanel.vue", {
      "@openfilm/core": core,
      "vue-i18n": { useI18n: () => ({ t: String }) },
      "../api": { sourceUrl: String },
      "../i18n": { formatDuration: String },
    }),
    {
      composition: {
        id: "c",
        storyId: "s",
        duration: 5,
        tracks: [{ id: "v", type: "video", clips: [clip] }],
      },
      assets: [asset],
      selectedClip: clip,
      busy: false,
      active: true,
      onCommand: (command: unknown) => commands.push(command),
    },
  );
  clean.push(mounted.unmount);
  await settle();
  const nodes = flatten(mounted.root);
  expect(nodes.filter((n) => n.tag === "audio")).toHaveLength(0);
  const role = nodes.find(
    (n) => n.props["data-testid"] === "selected-audio-role",
  );
  expect(role).toBeDefined();
  expect(nodes.some((n) => n.tag === "input" && n.props.max === 4)).toBe(true);
  (role!.props.onChange as (event: unknown) => void)({
    target: { value: "ambience" },
  });
  expect(commands).toEqual([
    expect.objectContaining({
      type: "audio.configure",
      clipId: "v",
      automation: expect.objectContaining({ role: "ambience" }),
    }),
  ]);
});
