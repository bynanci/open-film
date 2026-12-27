import { createHash } from "node:crypto";
import {
  copyFile,
  link,
  lstat,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import type { Job, ProxyCacheHealth } from "@openfilm/core";
import { OpenFilmApplication } from "@openfilm/application";
import { hashFile, runProcess, createProxy } from "@openfilm/media";
import { startServer } from "../../apps/server/src/server.js";

const cleanup: Array<() => void | Promise<void>> = [];
// Hold only the worker's final directory cleanup. All file/link/hash/HTTP work
// stays real; this exposes the ready-before-unlink race without timed sleeps.
const cleanupFence = vi.hoisted(() => ({
  path: undefined as string | undefined,
  gate: undefined as Promise<void> | undefined,
  entered: undefined as (() => void) | undefined,
  release: undefined as (() => void) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    rm: async (...args: Parameters<typeof real.rm>) => {
      if (String(args[0]) === cleanupFence.path && cleanupFence.gate) {
        cleanupFence.entered?.();
        await cleanupFence.gate;
      }
      return real.rm(...args);
    },
  };
});
afterEach(async () => {
  cleanupFence.release?.();
  cleanupFence.path = undefined;
  cleanupFence.gate = undefined;
  cleanupFence.entered = undefined;
  cleanupFence.release = undefined;
  for (const action of cleanup.splice(0).reverse()) await action();
});

it("publishes a single-link ready preview before scratch cleanup can change its verified identity", async () => {
  let entered!: () => void;
  const blocked = new Promise<void>((resolve) => {
    entered = resolve;
  });
  cleanupFence.entered = entered;
  cleanupFence.gate = new Promise<void>((resolve) => {
    cleanupFence.release = resolve;
  });
  const f = await fixture({
    proxyGenerator: async (asset, output, signal, options) => {
      cleanupFence.path = dirname(output);
      await createProxy(asset, output, signal, options);
    },
  });
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: f.projectId,
        requestId: "publication-identity",
        assetIds: ["video"],
      })
    ).status,
  ).toBe(202);
  expect(
    (await f.post("/proxy-cache/run", { projectId: f.projectId })).status,
  ).toBe(202);
  await blocked;
  const jobs = (await (await fetch(`${f.base}/jobs`)).json()).jobs as Job[];
  const job = jobs.find((job) => job.type === "proxy")!;
  expect(job.status).toBe("completed");
  const path = join(f.project, job.proxyCache!.output!.uri),
    before = await lstat(path);
  expect(before.nlink).toBe(1);
  cleanupFence.release!();
  await expect
    .poll(async () => (await f.health()).worker?.status)
    .toBe("completed");
  expect((await lstat(path)).ctimeMs).toBe(before.ctimeMs);
  const response = await fetch(`${f.base}/source/video`);
  expect(response.status).toBe(200);
  expect(
    createHash("sha256")
      .update(Buffer.from(await response.arrayBuffer()))
      .digest("hex"),
  ).toBe(job.proxyCache!.output!.hash);
});

async function fixture(
  options: { proxyGenerator?: typeof createProxy; secondSource?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "openfilm-proxy-http-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "source.mp4");
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:r=12",
    "-t",
    "2",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-pix_fmt",
    "yuv420p",
    source,
  ]);
  const sourceHash = await hashFile(source);
  const project = join(root, "film.openfilm");
  const app = await OpenFilmApplication.create(project, "Synthetic proxy HTTP");
  const projectId = app.project.id;
  app.catalog.upsertAsset({
    id: "video",
    name: "合成影片",
    uri: pathToFileURL(source).href,
    mediaType: "video",
    contentHash: sourceHash,
    duration: 2,
    dimensions: { width: 320, height: 180 },
    frameRate: 12,
    codec: "h264",
    tags: [],
    state: {},
    metadata: {},
  });
  if (options.secondSource) {
    const other = join(root, "other.mp4");
    await copyFile(source, other);
    app.catalog.upsertAsset({
      ...app.catalog.getAsset("video")!,
      id: "other",
      name: "Other clip",
      uri: pathToFileURL(other).href,
    });
  }
  app.close();
  const server = await startServer({ port: 0, ...options });
  cleanup.push(() => server.close());
  const base = `http://127.0.0.1:${server.port}/api`;
  const post = (path: string, body: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  expect((await post("/project/open", { path: project })).ok).toBe(true);
  const health = async () => {
    const response = await fetch(`${base}/proxy-cache?projectId=${projectId}`);
    expect(response.ok).toBe(true);
    return (await response.json()) as {
      health: ProxyCacheHealth;
      worker?: { status: string; error?: { code: string } };
    };
  };
  return { root, project, projectId, source, sourceHash, base, post, health };
}

it("prepares the selected source without draining an earlier queued task or exposing paths", async () => {
  const f = await fixture({ secondSource: true });
  const { projectId } = f;
  const url = `${f.base}/proxy-cache/source?projectId=${projectId}&assetId=video`;
  const state = async () => {
    const response = await fetch(url);
    expect(response.status).toBe(200);
    return (await response.json()).source;
  };
  expect(await state()).toEqual({
    assetId: "video",
    status: "missing",
    verification: "unchecked",
  });
  expect((await fetch(url + "&assetId=other")).status).toBe(400);
  expect((await fetch(url + "&path=ignored")).status).toBe(400);
  expect((await fetch(url.replace(projectId, "foreign"))).status).toBe(409);
  expect((await fetch(url.replace("=video", "=absent"))).status).toBe(404);
  const queue = await f.post("/proxy-cache/queue", {
    projectId,
    requestId: "order",
    assetIds: ["other", "video"],
  });
  expect(queue.status).toBe(202);
  const { jobs } = (await queue.json()) as { jobs: Job[] };
  const first = jobs.find((job) => job.assetId === "other")!;
  const selected = jobs.find((job) => job.assetId === "video")!;
  expect(await state()).toMatchObject({ status: "queued", jobId: selected.id });
  const run = (jobId: string) =>
    f.post("/proxy-cache/run", { projectId, jobIds: [jobId] });
  expect((await run("unknown")).status).toBe(409);
  for (const jobIds of [
    [],
    [selected.id, selected.id],
    [first.id, "unknown"],
    null,
    "all",
  ]) {
    const rejected = await f.post("/proxy-cache/run", { projectId, jobIds });
    expect([400, 409, 422]).toContain(rejected.status);
  }
  expect((await f.health()).health.queued).toBe(2);
  expect((await f.health()).worker).toBeUndefined();
  expect((await run(selected.id)).status).toBe(202);
  await expect
    .poll(async () => (await state()).status, { timeout: 15000 })
    .toBe("ready");
  const ready = await state();
  expect(Object.keys(ready).sort()).toEqual([
    "assetId",
    "bytes",
    "jobId",
    "status",
    "verification",
  ]);
  const full = await f.health();
  expect(
    full.health.entries.find((entry) => entry.assetId === "video"),
  ).toMatchObject(ready);
  expect(
    full.health.entries.find((entry) => entry.assetId === "other"),
  ).toMatchObject({ status: "queued", jobId: first.id });
  expect((await run(selected.id)).status).toBe(409);
  expect(
    (await f.post("/proxy-cache/cancel", { projectId, jobIds: [first.id] }))
      .status,
  ).toBe(200);
  expect((await run(first.id)).status).toBe(409);
  const media = await fetch(`${f.base}/source/video`, {
    headers: { Range: "bytes=0-15" },
  });
  expect(media.status).toBe(206);
  expect(media.headers.get("x-openfilm-preview")).toBe("managed");
  expect((await media.arrayBuffer()).byteLength).toBe(16);
  expect(await hashFile(f.source)).toBe(f.sourceHash);
});

it.each(["direct", "normalized-alias", "symlink-alias", "hardlink-alias"])(
  "shares queued preparation and safely rejects same-size corruption through %s paths",
  async (mode) => {
    const f = await fixture();
    const queued = await f.post("/proxy-cache/queue", {
      projectId: f.projectId,
      requestId: "http-prepare",
      assetIds: ["video"],
    });
    expect(queued.status).toBe(202);
    expect(
      (await f.post("/proxy-cache/run", { projectId: f.projectId })).status,
    ).toBe(202);
    await expect
      .poll(async () => (await f.health()).health.entries[0]?.status, {
        timeout: 15_000,
      })
      .toBe("ready");
    const jobs = (await (await fetch(`${f.base}/jobs`)).json()).jobs as Job[];
    const job = jobs.find((job) => job.type === "proxy")!;
    const media = await fetch(`${f.base}/source/video`);
    expect(media.status).toBe(200);
    expect(media.headers.get("x-openfilm-preview")).toBe("managed");
    expect(
      createHash("sha256")
        .update(Buffer.from(await media.arrayBuffer()))
        .digest("hex"),
    ).toBe(job.proxyCache!.output!.hash);
    const path = join(f.project, job.proxyCache!.output!.uri);
    const original = await readFile(path);
    await writeFile(path, Buffer.alloc(original.length));
    if (mode !== "direct") {
      const aliasUri =
        mode === "normalized-alias"
          ? job.proxyCache!.output!.uri.replace(
              "cache/proxies/managed/",
              "cache/proxies/../proxies/managed/",
            )
          : "cache/proxies/legacy-alias.mp4";
      if (mode === "symlink-alias")
        await symlink(path, join(f.project, aliasUri));
      if (mode === "hardlink-alias")
        await link(path, join(f.project, aliasUri));
      const writer = await OpenFilmApplication.openForExport(f.project);
      try {
        writer.catalog.upsertAsset({
          ...writer.catalog.getAsset("video")!,
          proxyUri: aliasUri,
        });
      } finally {
        writer.close();
      }
    }
    const fallback = await fetch(`${f.base}/source/video`);
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("x-openfilm-preview")).toBe("original");
    expect(
      createHash("sha256")
        .update(Buffer.from(await fallback.arrayBuffer()))
        .digest("hex"),
    ).toBe(f.sourceHash);
    expect((await f.health()).health.entries[0]?.status).toBe("stale");
    expect(await hashFile(f.source)).toBe(f.sourceHash);
  },
);

it("shows live, monotone encoding progress without recording a completed proxy early", async () => {
  let report: ((value: number) => void) | undefined;
  let started!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    release = resolve;
  });
  const observed: number[] = [];
  const f = await fixture({
    proxyGenerator: async (asset, output, signal, options) => {
      report = options?.onProgress;
      started();
      await resume;
      await createProxy(asset, output, signal, {
        ...options,
        onProgress: (value) => {
          observed.push(value);
          report?.(value);
        },
      });
    },
  });
  const active = async () => {
    const jobs = (await (await fetch(`${f.base}/jobs`)).json()).jobs as Job[];
    return jobs.find((job) => job.type === "proxy")!;
  };
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: f.projectId,
        requestId: "encode-progress",
        assetIds: ["video"],
      })
    ).status,
  ).toBe(202);
  expect(
    (await f.post("/proxy-cache/run", { projectId: f.projectId })).status,
  ).toBe(202);
  try {
    await ready;
    expect(report).toBeTypeOf("function");
    for (const value of [0.412, 0.409, NaN, -1, Infinity]) report?.(value);
    const encoding = await active();
    expect(encoding).toMatchObject({
      status: "running",
      stage: "encoding",
      progress: 0.41,
    });
    expect(encoding.proxyCache?.output).toBeUndefined();
    const peer = await OpenFilmApplication.openForExport(f.project);
    try {
      expect(peer.catalog.getJob(encoding.id)).toMatchObject({
        progress: 0,
        stage: "verifying",
      });
    } finally {
      peer.close();
    }
    report?.(1);
    expect(await active()).toMatchObject({ status: "running", progress: 0.98 });
  } finally {
    release();
  }
  await expect
    .poll(async () => (await active()).status, { timeout: 15_000 })
    .toBe("completed");
  expect(observed.length).toBeGreaterThan(0);
  expect(
    observed.every(
      (value) => Number.isFinite(value) && value > 0 && value <= 1,
    ),
  ).toBe(true);
  report?.(0.9);
  expect(await active()).toMatchObject({
    status: "completed",
    stage: "ready",
    progress: 1,
  });
  expect((await active()).proxyCache?.output?.hash).toMatch(/^[a-f0-9]{64}$/u);
});

it("keeps cancellation outside the mutation queue and waits for owned work to settle", async () => {
  let started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const f = await fixture({
    proxyGenerator: async (_asset, _output, signal) => {
      started();
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  });
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: f.projectId,
        requestId: "cancel-http",
        assetIds: ["video"],
      })
    ).status,
  ).toBe(202);
  expect(
    (await f.post("/proxy-cache/run", { projectId: f.projectId })).status,
  ).toBe(202);
  await ready;
  expect((await f.post("/project/close", {})).status).toBe(409);
  const cancel = f.post("/proxy-cache/cancel", { projectId: f.projectId });
  expect(
    await Promise.race([
      cancel.then((response) => response.ok),
      delay(1000).then(() => false),
    ]),
  ).toBe(true);
  await expect
    .poll(async () => (await f.health()).health.entries[0]?.status, {
      timeout: 10_000,
    })
    .toBe("cancelled");
  await expect.poll(async () => (await f.health()).health.running).toBe(false);
  expect(await hashFile(f.source)).toBe(f.sourceHash);
});

it("rejects foreign scope and arbitrary paths without changing the queue", async () => {
  const f = await fixture();
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: "foreign",
        requestId: "foreign",
        assetIds: ["video"],
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: f.projectId,
        requestId: "unsafe",
        assetIds: ["video"],
        outputPath: f.source,
      })
    ).status,
  ).toBe(400);
  expect((await f.health()).health.queued).toBe(0);
  expect(await hashFile(f.source)).toBe(f.sourceHash);
});

it("handles continuous health queries during proxy rebuild and concurrent temp file cleanup", async () => {
  const f = await fixture();
  expect(
    (
      await f.post("/proxy-cache/queue", {
        projectId: f.projectId,
        requestId: "concurrent-cleanup-health",
        assetIds: ["video"],
      })
    ).status,
  ).toBe(202);
  expect(
    (await f.post("/proxy-cache/run", { projectId: f.projectId })).status,
  ).toBe(202);

  const workDir = join(f.project, "cache/proxy-manager/work");
  let active = true;

  const churn = (async () => {
    let index = 0;
    while (active) {
      const sub = join(workDir, `churn-${index++}-`);
      try {
        const tempPath = await mkdtemp(sub);
        await writeFile(join(tempPath, "scratch.dat"), Buffer.alloc(1024));
        await delay(5);
        await rm(tempPath, { recursive: true, force: true });
      } catch {
        // churn simulation ignore
      }
      await delay(2);
    }
  })();

  let queryCount = 0;
  try {
    for (let i = 0; i < 25; i++) {
      const h = await f.health();
      expect(h.health).toBeDefined();
      expect(Array.isArray(h.health.entries)).toBe(true);
      expect(h.health.entries.length).toBeGreaterThan(0);
      queryCount++;
      await delay(10);
    }
  } finally {
    active = false;
    await churn;
  }

  expect(queryCount).toBe(25);
  await expect
    .poll(async () => (await f.health()).health.entries[0]?.status, {
      timeout: 15_000,
    })
    .toBe("ready");
});
