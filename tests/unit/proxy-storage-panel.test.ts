import { afterEach, expect, it, vi } from "vitest";
import type { ProxyCacheHealth, ProxyCleanupPreview } from "@openfilm/core";
import {
  flatten,
  loadComponent,
  mountComponent,
  vue,
  type HostNode,
} from "./helpers/vue-sfc-host.js";
const stops: Array<() => void> = [];
afterEach(() => {
  stops
    .splice(0)
    .reverse()
    .forEach((stop) => stop());
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const health = (projectId = "one"): ProxyCacheHealth => ({
  version: 1,
  projectId,
  policy: { version: 1, revision: 0, quotaBytes: 5 * 1024 ** 3 },
  managedBytes: 1024,
  unmanagedBytes: 0,
  temporaryBytes: 0,
  inventoryComplete: true,
  running: false,
  queued: 0,
  entries: [
    {
      assetId: "clip",
      name: "合成影片",
      status: "missing",
      protected: false,
      verification: "unchecked",
    },
  ],
  total: 1,
  offset: 0,
  hasNext: false,
});
const text = (node: HostNode) =>
  flatten(node)
    .map((child) => child.text)
    .join(" ")
    .trim();
async function fixture(overrides: Record<string, unknown> = {}) {
  const read = vi.fn(async (projectId: string) => ({
    health: health(projectId),
  }));
  const write = vi.fn(async () => ({}));
  const api = {
    proxyCache: read,
    proxyQueue: write,
    proxyRun: write,
    proxyCancel: write,
    proxyResume: write,
    proxyVerify: write,
    proxyPolicy: write,
    proxyCleanupPreview: write,
    proxyCleanupAccept: write,
    proxyRecover: write,
    ...overrides,
  };
  const component = loadComponent(
    "apps/desktop/src/components/ProxyStoragePanel.vue",
    {
      "vue-i18n": {
        useI18n: () => ({ t: (key: string) => key, locale: vue.ref("zh-TW") }),
      },
      "../api": { api },
      "../i18n": { localizeError: (error: unknown) => String(error) },
    },
  );
  const changed = vi.fn();
  const props = vue.shallowReactive({
    projectId: "one",
    dependencyVersion: "first",
    disabled: false,
    onChanged: changed,
  });
  const mounted = mountComponent(component, props);
  stops.push(mounted.unmount);
  await vue.nextTick();
  await Promise.resolve();
  await vue.nextTick();
  const click = async (key: string) => {
    const button = flatten(mounted.root).find(
      (node) => node.tag === "button" && text(node) === key,
    );
    expect(button, key).toBeDefined();
    expect(button!.props.disabled).not.toBe(true);
    await (button!.props.onClick as () => Promise<void>)();
    await vue.nextTick();
  };
  return { ...mounted, props, api, changed, click };
}
it("discards an older project's health response and aborts it on switch", async () => {
  let finish!: (value: { health: ProxyCacheHealth }) => void;
  let oldSignal: AbortSignal | undefined;
  const read = vi.fn((id: string, _offset: number, signal: AbortSignal) => {
    if (id === "one") {
      oldSignal = signal;
      return new Promise<{ health: ProxyCacheHealth }>((resolve) => {
        finish = resolve;
      });
    }
    return Promise.resolve({ health: health("two") });
  });
  const f = await fixture({ proxyCache: read });
  f.props.projectId = "two";
  await vue.nextTick();
  await Promise.resolve();
  await vue.nextTick();
  expect(oldSignal?.aborted).toBe(true);
  finish({
    health: {
      ...health(),
      entries: [{ ...health().entries[0]!, name: "OLD PROJECT" }],
    },
  });
  await Promise.resolve();
  await vue.nextTick();
  expect(text(f.root)).not.toContain("OLD PROJECT");
  expect(f.changed).not.toHaveBeenCalled();
});
it("requires a native checkbox before accepting the exact cleanup preview", async () => {
  const preview: ProxyCleanupPreview = {
    version: 1,
    projectId: "one",
    previewId: "review",
    fingerprint: "a".repeat(64),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    entries: [
      {
        artifactId: "b".repeat(64),
        assetId: "clip",
        name: "合成影片",
        byteLength: 1024,
      },
    ],
    bytes: 1024,
    hasMore: false,
    protectedCount: 0,
  };
  const accept = vi.fn(async () => ({
    result: {
      removedBytes: 1024,
      removedArtifactIds: ["b".repeat(64)],
      failedArtifactIds: [],
    },
  }));
  const f = await fixture({
    proxyCleanupPreview: async () => ({ result: preview }),
    proxyCleanupAccept: accept,
  });
  await f.click("proxyStorage.previewCleanup");
  const button = flatten(f.root).find(
    (node) =>
      node.tag === "button" && text(node) === "proxyStorage.acceptCleanup",
  );
  expect(button!.props.disabled).toBe(true);
  expect(accept).not.toHaveBeenCalled();
  const check = flatten(f.root).find(
    (node) => node.tag === "input" && node.props.type === "checkbox",
  )!;
  (check.props["onUpdate:modelValue"] as (value: boolean) => void)(true);
  await vue.nextTick();
  await f.click("proxyStorage.acceptCleanup");
  expect(accept).toHaveBeenCalledWith(
    {
      projectId: "one",
      previewId: "review",
      fingerprint: preview.fingerprint,
      confirmed: true,
    },
    expect.any(AbortSignal),
  );
  expect(f.changed).toHaveBeenCalledWith("one");
});
it("keeps cancellation usable while a verification request is pending", async () => {
  let finish!: (value: unknown) => void;
  const verify = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const cancel = vi.fn(async () => ({ jobs: [] }));
  const f = await fixture({ proxyVerify: verify, proxyCancel: cancel });
  const pending = f.click("proxyStorage.verify");
  await vue.nextTick();
  await f.click("proxyStorage.cancel");
  expect(cancel).toHaveBeenCalled();
  finish({ result: { results: [] } });
  await pending;
});

it("runs only the jobs just queued for the visible page, preserving older work", async () => {
  const page = health();
  page.queued = 7;
  page.hasNext = true;
  page.total = 101;
  const queue = vi.fn(async () => ({ jobs: [{ id: "fresh" }] }));
  const batch = vi.fn(async () => ({}));
  const selected = vi.fn(async () => ({}));
  const f = await fixture({
    proxyCache: async () => ({ health: page }),
    proxyQueue: queue,
    proxyRun: batch,
    proxyRunSelected: selected,
  });
  await f.click("proxyStorage.prepare");
  expect(queue).toHaveBeenCalledWith(
    { projectId: "one", assetIds: ["clip"], requestId: expect.any(String) },
    expect.any(AbortSignal),
  );
  expect(selected).toHaveBeenCalledWith(
    "one",
    ["fresh"],
    expect.any(AbortSignal),
  );
  expect(batch).not.toHaveBeenCalled();
  await f.click("proxyStorage.runQueued");
  expect(batch).toHaveBeenCalledWith("one", expect.any(AbortSignal));
});
it("starts the new retry job instead of the stopped task or the full queue", async () => {
  const page = health();
  Object.assign(page.entries[0]!, { status: "cancelled", jobId: "old" });
  const resume = vi.fn(async () => ({ jobs: [{ id: "retry" }] }));
  const selected = vi.fn(async () => ({}));
  const f = await fixture({
    proxyCache: async () => ({ health: page }),
    proxyResume: resume,
    proxyRunSelected: selected,
  });
  await f.click("proxyStorage.resume");
  expect(resume).toHaveBeenCalledWith(
    { projectId: "one", jobIds: ["old"], requestId: expect.any(String) },
    expect.any(AbortSignal),
  );
  expect(selected).toHaveBeenCalledWith(
    "one",
    ["retry"],
    expect.any(AbortSignal),
  );
  expect(f.api.proxyRun).not.toHaveBeenCalled();
});

function clipInspector(overrides: Record<string, unknown> = {}) {
  vi.useFakeTimers();
  const api = {
    proxySource: vi.fn(async () => ({
      source: { assetId: "clip", status: "missing" },
    })),
    proxyQueue: vi.fn(async () => ({
      jobs: [{ id: "fresh", assetId: "clip", type: "proxy" }],
    })),
    proxyRunSelected: vi.fn(),
    proxyCancelOne: vi.fn(),
    ...overrides,
  };
  const component = loadComponent(
    "apps/desktop/src/components/ClipPreviewControl.vue",
    {
      "vue-i18n": { useI18n: () => ({ t: (key: string) => key }) },
      "../api": { api },
      "../i18n": { localizeError: String },
    },
  );
  const props = vue.shallowReactive({
    projectId: "one",
    assetId: "clip",
    blocked: false,
    sourceVersion: 1,
    jobs: [] as Record<string, unknown>[],
    onActivity: vi.fn(),
    onReload: vi.fn(),
  });
  const mounted = mountComponent(component, props);
  let live = true;
  const leave = () => {
    if (live) mounted.unmount();
    live = false;
  };
  stops.push(leave);
  const find = (name: string) => {
    const button = flatten(mounted.root).find(
      (node) => node.tag === "button" && text(node) === name,
    );
    expect(button, name).toBeDefined();
    return button!;
  };
  return { api, props, leave, find, root: mounted.root };
}

it("displays the matching encoder clock without turning progress into new cache reads", async () => {
  const source = vi.fn(async () => ({
    source: { assetId: "clip", jobId: "selected", status: "running" },
  }));
  const f = clipInspector({ proxySource: source });
  const item = {
    id: "selected",
    type: "proxy",
    status: "running",
    assetId: "clip",
    stage: "encoding",
    progress: 0.42,
    proxyCache: { projectId: "one" },
  };
  const meter = () =>
    flatten(f.root).find((n) => n.tag === "progress")!.props.value;
  f.props.jobs = [item];
  await vi.advanceTimersByTimeAsync(300);
  expect(meter()).toBe(0.42);
  expect(text(f.root)).toContain("42%");
  expect(text(f.root)).toContain("proxyStorage.status.encoding");
  f.props.jobs = [{ ...item, progress: 0.99, stage: "checking" }];
  await vi.advanceTimersByTimeAsync(250);
  expect(meter()).toBe(0.99);
  expect(text(f.root)).toContain("proxyStorage.status.checking");
  expect(source).toHaveBeenCalledTimes(1);
  for (const change of [
    { progress: 0 },
    { id: "old" },
    { assetId: "other" },
    { status: "completed", progress: 1 },
    { proxyCache: { projectId: "two" } },
    { proxyCache: { projectId: "one", cancelRequestedAt: "pending" } },
  ]) {
    f.props.jobs = [{ ...item, ...change }];
    await vue.nextTick();
    expect(meter()).toBeUndefined();
    expect(text(f.root)).not.toContain("42%");
  }
});

it("skips reads on rapid selection and aborts an outstanding lookup on departure", async () => {
  const rapid = clipInspector();
  await vi.advanceTimersByTimeAsync(299);
  rapid.leave();
  await vi.advanceTimersByTimeAsync(20);
  expect(rapid.api.proxySource).not.toHaveBeenCalled();
  let signal: AbortSignal | undefined;
  let finish!: (value: unknown) => void;
  const f = clipInspector({
    proxySource: (_project: string, _id: string, owner: AbortSignal) => {
      signal = owner;
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
  });
  await vi.advanceTimersByTimeAsync(300);
  expect(signal?.aborted).toBe(false);
  f.leave();
  expect(signal?.aborted).toBe(true);
  finish({ source: { assetId: "clip", status: "ready" } });
  await vi.runAllTimersAsync();
  expect(f.props.onReload).not.toHaveBeenCalled();
});

it("starts only the selected queued job, then allows cancellation even while edits are blocked", async () => {
  let status = "queued";
  const f = clipInspector({
    proxySource: async () => ({
      source: { assetId: "clip", status, jobId: "chosen" },
    }),
  });
  await vi.advanceTimersByTimeAsync(300);
  status = "running";
  await (
    f.find("proxyStorage.prepareClip").props.onClick as () => Promise<void>
  )();
  expect(f.api.proxyQueue).not.toHaveBeenCalled();
  expect(f.api.proxyRunSelected).toHaveBeenCalledWith(
    "one",
    ["chosen"],
    expect.any(AbortSignal),
  );
  f.props.blocked = true;
  await vue.nextTick();
  const cancel = f.find("proxyStorage.cancel");
  expect(cancel.props.disabled).not.toBe(true);
  status = "cancelled";
  await (cancel.props.onClick as () => Promise<void>)();
  expect(f.api.proxyCancelOne).toHaveBeenCalledWith(
    "one",
    "chosen",
    expect.any(AbortSignal),
  );
  expect(f.props.onReload).not.toHaveBeenCalled();
  expect(f.find("proxyStorage.prepareClip").props.disabled).toBe(true);
});

it("never runs a late queue response after navigating away", async () => {
  let finish!: (value: unknown) => void;
  const f = clipInspector({
    proxyQueue: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  await vi.advanceTimersByTimeAsync(300);
  const pending = (
    f.find("proxyStorage.prepareClip").props.onClick as () => Promise<void>
  )();
  f.leave();
  finish({ jobs: [{ id: "late", assetId: "clip", type: "proxy" }] });
  await pending;
  expect(f.api.proxyRunSelected).not.toHaveBeenCalled();
  expect(f.props.onActivity).not.toHaveBeenCalled();
});
