/** Local native runtime measurement. It never certifies workstation QA. */
import { spawn, type ChildProcess } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, createReadStream, openSync } from "node:fs";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  sampleProcessMemory,
  type ProcessMemorySnapshot,
} from "./process-memory";
import {
  copyNativeBenchmarkProject,
  validateNativeBenchmarkFixture,
} from "./validate-fixture";
import {
  mergeMemorySnapshots,
  parseNativeEvents,
  summarizeNativeEvents,
  type NativeEvent,
} from "./record";
import { observeOwnedServiceControl } from "./service-control";
import { observeBenchmarkOutput } from "./output-control";
import { replaceBenchmarkManifest } from "./atomic-manifest";

export interface BenchmarkConfig {
  candidateSha: string;
  label: string;
  environmentKind: "workstation" | "cloud-smoke";
  executable: string;
  arguments?: string[];
  serverScript: string;
  nodeExecutable?: string;
  project?: string;
  fixtureManifest: string;
  outputDirectory: string;
  durationSeconds: number;
  intervalSeconds: number;
  startupTimeoutSeconds: number;
  cacheCondition: string;
  webviewVersion: string;
  gpu?: string;
  display: { width: number; height: number; scale: number };
}
export function validateBenchmarkConfig(value: unknown): BenchmarkConfig {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Benchmark config must be an object");
  const data = value as Record<string, unknown>;
  const allowed = [
    "candidateSha",
    "label",
    "environmentKind",
    "executable",
    "arguments",
    "serverScript",
    "nodeExecutable",
    "project",
    "fixtureManifest",
    "outputDirectory",
    "durationSeconds",
    "intervalSeconds",
    "startupTimeoutSeconds",
    "cacheCondition",
    "webviewVersion",
    "gpu",
    "display",
  ];
  for (const key of Object.keys(data))
    if (!allowed.includes(key))
      throw new Error(`Unknown benchmark setting: ${key}`);
  if (
    typeof data.candidateSha !== "string" ||
    !/^[a-f0-9]{40}$/iu.test(data.candidateSha)
  )
    throw new Error("candidateSha must be a full 40-character SHA");
  if (!["workstation", "cloud-smoke"].includes(String(data.environmentKind)))
    throw new Error(
      "environmentKind must explicitly identify workstation or cloud-smoke",
    );
  for (const key of [
    "label",
    "executable",
    "serverScript",
    "fixtureManifest",
    "outputDirectory",
    "cacheCondition",
    "webviewVersion",
  ])
    if (typeof data[key] !== "string" || !String(data[key]).trim())
      throw new Error(`${key} must be nonblank`);
  for (const key of ["nodeExecutable", "project", "gpu"])
    if (
      data[key] !== undefined &&
      (typeof data[key] !== "string" || !String(data[key]).trim())
    )
      throw new Error(`${key} must be nonblank`);
  if (
    data.arguments !== undefined &&
    (!Array.isArray(data.arguments) ||
      data.arguments.some(
        (arg) => typeof arg !== "string" || arg.includes("\0"),
      ))
  )
    throw new Error("arguments must be an array of strings without NUL");
  for (const key of [
    "durationSeconds",
    "intervalSeconds",
    "startupTimeoutSeconds",
  ])
    if (
      typeof data[key] !== "number" ||
      !Number.isFinite(data[key]) ||
      Number(data[key]) <= 0
    )
      throw new Error(`${key} must be a positive finite number`);
  if (
    Number(data.durationSeconds) > 86400 ||
    Number(data.intervalSeconds) < 0.1 ||
    Number(data.intervalSeconds) > Number(data.durationSeconds) ||
    Number(data.startupTimeoutSeconds) > 3600
  )
    throw new Error(
      "duration/interval/startup timeout exceed measurement bounds",
    );
  const display = data.display as Record<string, unknown> | undefined;
  if (
    !display ||
    Object.keys(display).some(
      (key) => !["width", "height", "scale"].includes(key),
    ) ||
    ["width", "height", "scale"].some(
      (key) =>
        typeof display[key] !== "number" ||
        !Number.isFinite(display[key]) ||
        Number(display[key]) <= 0,
    )
  )
    throw new Error("display must record positive width, height and scale");
  return data as unknown as BenchmarkConfig;
}
const hashFile = async (path: string) => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
};
async function projectFileHashes(directory?: string) {
  if (!directory) return undefined;
  const files: Record<string, string> = {};
  for (const name of [
    "project.json",
    "database.sqlite",
    "database.sqlite-wal",
  ]) {
    try {
      files[name] = await hashFile(join(directory, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return files;
}
async function regularFile(path: string) {
  if (!isAbsolute(path) || !(await stat(path)).isFile())
    throw new Error(`Expected an absolute file path: ${path}`);
}
async function freeServicePort() {
  const probe = createServer();
  await new Promise<void>((done, reject) => {
    probe.once("error", () =>
      reject(
        new Error(
          "Port 4310 is occupied. Close other OpenFilm services before measurement.",
        ),
      ),
    );
    probe.listen(4310, "127.0.0.1", done);
  });
  await new Promise<void>((done, reject) =>
    probe.close((error) => (error ? reject(error) : done())),
  );
}
async function startOwnedService(
  config: BenchmarkConfig,
  directory: string,
  stopped: () => boolean,
  publishOwner: (
    service: ChildProcess,
    control: ReturnType<typeof observeOwnedServiceControl>,
  ) => Promise<void>,
) {
  const log = openSync(join(directory, "service.log"), "wx");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OPENFILM_PORT: "4310",
    OPENFILM_BENCHMARK_SERVICE_CONTROL: "1",
  };
  if (config.project) env.OPENFILM_PROJECT = config.project;
  else delete env.OPENFILM_PROJECT;
  const service = spawn(
    config.nodeExecutable ?? process.execPath,
    [config.serverScript],
    {
      env,
      stdio: ["ignore", log, log, "ipc"],
      windowsHide: true,
      detached: true,
    },
  );
  const control = observeOwnedServiceControl(service);
  closeSync(log);
  let ready = false;
  let failure: Error | undefined;
  service.once("error", (error) => {
    failure = error;
  });
  service.once("exit", () => {
    failure = new Error("Owned local service exited");
  });
  const start = performance.now();
  // The caller owns this child before any await and handles all cleanup via IPC.
  await publishOwner(service, control);
  while (!ready || !control.runtime) {
    if (stopped())
      throw new Error("Service startup interrupted before native launch");
    if (failure) throw failure;
    for (const line of (await readFile(join(directory, "service.log"), "utf8"))
      .split("\n")
      .slice(0, -1)) {
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        if (
          event.event === "server.ready" &&
          event.host === "127.0.0.1" &&
          event.port === 4310
        )
          ready = true;
      } catch {
        /* Other output is not service readiness evidence. */
      }
    }
    if (performance.now() - start > config.startupTimeoutSeconds * 1000)
      throw new Error(
        "Owned local service readiness or private control handshake missing before timeout",
      );
    await delay(50);
  }
  if (failure) throw failure;
  const response = await fetch("http://127.0.0.1:4310/api/health", {
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || ((await response.json()) as { ok?: boolean }).ok !== true)
    throw new Error("Owned local service health check failed");
  return { service, control };
}
interface MemorySample {
  phase: "startup" | "post-ready";
  elapsedMs: number;
  collectionMs: number;
  roots: ProcessMemorySnapshot[];
  combined: ReturnType<typeof mergeMemorySnapshots>;
}

/** Start-to-start timing for persisted rows only. Retain no unbounded series. */
export function createMemoryCadence(targetIntervalMs: number) {
  if (!Number.isFinite(targetIntervalMs) || targetIntervalMs <= 0)
    throw new Error("Memory sampling requires a positive interval.");
  let first: number | undefined;
  let last: number | undefined;
  let slot = -1;
  let observedIntervals = 0;
  let minIntervalMs = Infinity;
  let maxIntervalMs = 0;
  return {
    record(elapsedMs: number) {
      if (
        !Number.isFinite(elapsedMs) ||
        elapsedMs < 0 ||
        (last !== undefined && elapsedMs <= last)
      )
        throw new Error("Sample starts must be monotonic.");
      first ??= elapsedMs;
      if (last !== undefined) {
        const interval = elapsedMs - last;
        minIntervalMs = Math.min(minIntervalMs, interval);
        maxIntervalMs = Math.max(maxIntervalMs, interval);
        observedIntervals++;
      }
      last = elapsedMs;
      // A delayed wake-up contributes one real sample in the latest slot.
      slot = Math.max(
        slot + 1,
        Math.floor((elapsedMs - first) / targetIntervalMs),
      );
    },
    nextDueMs(afterWriteMs: number) {
      if (first === undefined) return 0;
      // Skip deadlines passed during collection and writes. Never add that
      // work to the requested period, or issue a burst of catch-up samples.
      const next = Math.max(
        slot + 1,
        Math.ceil((afterWriteMs - first) / targetIntervalMs),
      );
      return first + next * targetIntervalMs;
    },
    summary() {
      return {
        targetIntervalMs,
        observedIntervals,
        missedIntervals: Math.max(0, slot - observedIntervals),
        ...(observedIntervals && last !== undefined && first !== undefined
          ? {
              minIntervalMs,
              maxIntervalMs,
              meanIntervalMs: (last - first) / observedIntervals,
            }
          : {}),
      };
    },
  };
}
type MemoryMetric = "rssBytes" | "privateBytes" | "pssBytes";
interface MemoryMetricSummary {
  completeSamples: number;
  incompleteSamples: number;
  first?: number;
  last?: number;
  peak?: number;
}
type MemorySummary = Record<MemoryMetric, MemoryMetricSummary>;
interface MemorySummaryAccumulator {
  samples: number;
  metrics: MemorySummary;
}
function createMemorySummaryAccumulator(): MemorySummaryAccumulator {
  return {
    samples: 0,
    metrics: {
      rssBytes: { completeSamples: 0, incompleteSamples: 0 },
      privateBytes: { completeSamples: 0, incompleteSamples: 0 },
      pssBytes: { completeSamples: 0, incompleteSamples: 0 },
    },
  };
}
function addMemorySample(
  accumulator: MemorySummaryAccumulator,
  sample: MemorySample,
) {
  accumulator.samples++;
  for (const metric of ["rssBytes", "privateBytes", "pssBytes"] as const) {
    const summary = accumulator.metrics[metric];
    const value = sample.combined.totals[metric].value;
    if (value === undefined) {
      summary.incompleteSamples++;
      continue;
    }
    summary.completeSamples++;
    summary.first ??= value;
    summary.last = value;
    summary.peak = Math.max(summary.peak ?? value, value);
  }
}
/** Statistics describe complete rooted-tree samples only, never leak freedom. */
export function summarizeMemory(samples: MemorySample[]) {
  const accumulator = createMemorySummaryAccumulator();
  for (const sample of samples) addMemorySample(accumulator, sample);
  return accumulator.metrics;
}
export async function runNativeBenchmark(
  config: BenchmarkConfig,
  options: { signal?: AbortSignal } = {},
) {
  validateBenchmarkConfig(config);
  await regularFile(config.executable);
  await regularFile(config.serverScript);
  await regularFile(config.fixtureManifest);
  const fixture = await validateNativeBenchmarkFixture(
    config.fixtureManifest,
    config.project,
  );
  const selectedNodeExecutable = config.nodeExecutable ?? process.execPath;
  await regularFile(selectedNodeExecutable);
  const selectedNodeSha256 = await hashFile(selectedNodeExecutable);
  if (
    config.project &&
    (!isAbsolute(config.project) || !(await stat(config.project)).isDirectory())
  )
    throw new Error("project must be an existing absolute directory");
  await freeServicePort();
  const directory = resolve(config.outputDirectory);
  // Exclusive creation protects previous raw evidence; never overwrite a run.
  await mkdir(directory);
  const runtimeProject = config.project
    ? await copyNativeBenchmarkProject(
        config.fixtureManifest,
        fixture,
        join(directory, fixture.projectRelativePath),
      )
    : undefined;
  const runId = randomUUID();
  const eventPath = join(directory, "native-events.jsonl");
  await writeFile(eventPath, "", { flag: "wx" });
  await writeFile(join(directory, "operator-markers.jsonl"), "", {
    flag: "wx",
  });
  const start = performance.now();
  const manifest = {
    schemaVersion: "1.0.0",
    verification: "measurement-only",
    runId,
    config,
    fixtureCounts: fixture.counts,
    project: runtimeProject
      ? {
          template: config.project,
          runtime: runtimeProject,
          strategy: "verified-isolated-copy",
        }
      : undefined,
    createdAt: new Date().toISOString(),
    environment: {
      platform: platform(),
      release: release(),
      arch: arch(),
      cpu: cpus()[0]?.model,
      memoryBytes: totalmem(),
      node: process.version,
      serviceNode: undefined as ReturnType<
        typeof observeOwnedServiceControl
      >["runtime"],
    },
    identities: {
      executableSha256: await hashFile(config.executable),
      serverSha256: await hashFile(config.serverScript),
      fixtureManifestSha256: await hashFile(config.fixtureManifest),
      selectedNodeExecutable,
      selectedNodeSha256,
      serviceNodeSha256: undefined as string | undefined,
      projectInitialFiles: await projectFileHashes(runtimeProject),
    },
    ownership: {} as { serverPid?: number; nativePid?: number },
  };
  await writeFile(
    join(directory, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    { flag: "wx" },
  );
  let owned: Awaited<ReturnType<typeof startOwnedService>> | undefined;
  let native: ChildProcess | undefined;
  let nativeFailure: Error | undefined;
  let stopped = options.signal?.aborted ?? false;
  let status = "collecting";
  let failure: string | undefined;
  let serviceReadyMs: number | undefined;
  let nativeSpawnMs: number | undefined;
  let firstCheckpointObservedMs: number | undefined;
  let events: NativeEvent[] = [];
  const memory = createMemorySummaryAccumulator();
  const memoryCadence = createMemoryCadence(config.intervalSeconds * 1000);
  const startupMemory = createMemorySummaryAccumulator();
  const postReadyMemory = createMemorySummaryAccumulator();
  const expectedIdentities = new Map<number, string>();
  const interrupt = () => {
    stopped = true;
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  options.signal?.addEventListener("abort", interrupt, { once: true });
  const outputControl = observeBenchmarkOutput();
  const report = () => ({
    schemaVersion: "1.1.0",
    verification: "measurement-only",
    runId,
    candidateSha: config.candidateSha,
    environmentKind: config.environmentKind,
    status,
    failure,
    completedAt: new Date().toISOString(),
    elapsedMs: performance.now() - start,
    serviceReadyMs,
    nativeSpawnMs,
    firstCheckpointObservedMs,
    spawnToFirstCheckpointObservedMs:
      firstCheckpointObservedMs !== undefined && nativeSpawnMs !== undefined
        ? firstCheckpointObservedMs - nativeSpawnMs
        : undefined,
    checkpoints: summarizeNativeEvents(events),
    scenario: {
      expectedClipCount: fixture.counts.clips,
      matchingEditVisits: summarizeNativeEvents(events).editVisits.filter(
        (visit) => visit.clipCount === fixture.counts.clips,
      ).length,
      projectEditRequired: !!config.project,
    },
    memory: memory.metrics,
    memoryCadence: memoryCadence.summary(),
    memoryByPhase: {
      startup: {
        samples: startupMemory.samples,
        metrics: startupMemory.metrics,
      },
      postReady: {
        samples: postReadyMemory.samples,
        metrics: postReadyMemory.metrics,
      },
    },
    samples: memory.samples,
    nativeExit: native
      ? { code: native.exitCode, signal: native.signalCode }
      : undefined,
    limits: [
      "Candidate SHA and machine/display/cache/WebView metadata are operator declarations; artifact hashes bind actual inputs.",
      "Native elapsed time begins at Rust run entry, not OS process creation. Checkpoints are IPC receipts after two animation-frame opportunities, not verified screen presentation or media decode.",
      "Spawn-to-observed readiness includes file polling; it is an upper bound, not a renderer latency measure.",
      "Service readiness precedes shell launch. This measures checkout-built native runtime with an owned prestarted service, not installer or single-click packaged startup.",
      "Memory sampling begins after native process spawn and records startup and post-ready samples at the configured cadence. Short-lived peaks between samples can be missed; service startup is prestarted and packaged/cold-OS startup is not measured.",
      "Memory totals cover currently rooted native/service descendants; detached/reparented/shared helpers may be outside coverage. RSS may count shared pages repeatedly.",
      "No forced GC is requested. Peak, growth and partial samples do not certify retained memory or leak freedom.",
      "A completed collection is not a passed hardware QA gate; real workstation evidence still requires review.",
    ],
  });
  let finalReport: ReturnType<typeof report> | undefined;
  let finalizationFailure: AggregateError | undefined;
  const childrenLive = () => {
    if (outputControl.failure) throw outputControl.failure;
    if (nativeFailure) throw nativeFailure;
    if (
      owned &&
      (owned.service.exitCode !== null || owned.service.signalCode !== null)
    )
      throw new Error("Owned local service exited during measurement");
    if (native && (native.exitCode !== null || native.signalCode !== null)) {
      status = "app-exited";
      return false;
    }
    return true;
  };
  try {
    if (stopped)
      throw new Error("Measurement interrupted before service launch");
    owned = await startOwnedService(
      { ...config, project: runtimeProject },
      directory,
      () => stopped,
      async (service, control) => {
        owned = { service, control };
        manifest.ownership.serverPid = service.pid;
        await replaceBenchmarkManifest(
          join(directory, "manifest.json"),
          JSON.stringify(manifest, null, 2) + "\n",
        );
      },
    );
    serviceReadyMs = performance.now() - start;
    manifest.environment.serviceNode = owned.control.runtime;
    await regularFile(owned.control.runtime!.executable);
    manifest.identities.serviceNodeSha256 = await hashFile(
      owned.control.runtime!.executable,
    );
    manifest.ownership.serverPid = owned.service.pid;
    await replaceBenchmarkManifest(
      join(directory, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    if (stopped)
      throw new Error("Measurement interrupted before native launch");
    childrenLive();
    const output = openSync(join(directory, "native.log"), "wx");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OPENFILM_NATIVE_BENCHMARK_EVENTS: eventPath,
      OPENFILM_NATIVE_BENCHMARK_RUN_ID: runId,
    };
    // The runner owns the local service, so the shell must not spawn a second one.
    delete env.OPENFILM_SERVER_PATH;
    delete env.OPENFILM_NODE_PATH;
    nativeSpawnMs = performance.now() - start;
    native = spawn(config.executable, config.arguments ?? [], {
      env,
      stdio: ["ignore", output, output],
      detached: true,
    });
    closeSync(output);
    native.once("error", (error) => {
      nativeFailure = error;
    });
    await new Promise<void>((done, reject) => {
      native!.once("spawn", () => done());
      native!.once("error", reject);
    });
    if (!native.pid)
      throw new Error("Native executable did not create a process");
    manifest.ownership.nativePid = native.pid;
    await replaceBenchmarkManifest(
      join(directory, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
    );
    const startedOutputFailure = await outputControl.stdout(
      JSON.stringify({
        event: "native-benchmark.started",
        directory,
        runId,
        ...manifest.ownership,
      }) + "\n",
    );
    if (startedOutputFailure) throw startedOutputFailure;
    let nextSampleMs = 0;
    while (!stopped) {
      if (!childrenLive()) break;
      events = parseNativeEvents(
        await readFile(eventPath, "utf8"),
        runId,
        native.pid,
      );
      const ready = summarizeNativeEvents(events).firstUiReady;
      if (ready && firstCheckpointObservedMs === undefined)
        firstCheckpointObservedMs = performance.now() - start;
      if (native.exitCode !== null || native.signalCode !== null) {
        status = "app-exited";
        break;
      }
      if (
        firstCheckpointObservedMs === undefined &&
        performance.now() - start - nativeSpawnMs >
          config.startupTimeoutSeconds * 1000
      )
        throw new Error(
          "Native UI readiness checkpoint missing. Check native.log, configured display and benchmark-enabled binary.",
        );
      const elapsed = performance.now() - start;
      if (elapsed >= nextSampleMs) {
        const sampleStart = performance.now();
        const phase =
          firstCheckpointObservedMs === undefined ? "startup" : "post-ready";
        const roots = await Promise.all(
          [native.pid, owned.service.pid!].map((pid) =>
            sampleProcessMemory(pid, {
              expectedRootIdentity: expectedIdentities.get(pid),
            }),
          ),
        );
        // A sampler can outlive either owned child and the duration deadline.
        // Do not credit a stale snapshot or completion after that await.
        if (!childrenLive() || stopped) break;
        for (const root of roots) {
          if (root.rootState === "missing")
            throw new Error(
              "An owned process was missing during memory sampling",
            );
          if (root.rootState === "identity-mismatch")
            throw new Error(
              "An owned root PID changed identity; measurement stopped to avoid attributing unrelated memory",
            );
          if (root.rootIdentity)
            expectedIdentities.set(root.rootPid, root.rootIdentity);
        }
        const sample: MemorySample = {
          phase,
          elapsedMs: sampleStart - start,
          collectionMs: performance.now() - sampleStart,
          roots,
          combined: mergeMemorySnapshots(roots),
        };
        await appendFile(
          join(directory, "memory.jsonl"),
          JSON.stringify(sample) + "\n",
        );
        memoryCadence.record(sample.elapsedMs);
        addMemorySample(memory, sample);
        addMemorySample(
          phase === "startup" ? startupMemory : postReadyMemory,
          sample,
        );
        await writeFile(
          join(directory, "report.json"),
          JSON.stringify(report(), null, 2) + "\n",
        );
        nextSampleMs = memoryCadence.nextDueMs(performance.now() - start);
      }
      // Evidence writes also yield to child exit/cancellation events.
      if (!childrenLive() || stopped) break;
      if (
        firstCheckpointObservedMs !== undefined &&
        performance.now() - start - firstCheckpointObservedMs >=
          config.durationSeconds * 1000
      ) {
        // The final sample/writes may span newly delivered Edit checkpoints.
        events = parseNativeEvents(
          await readFile(eventPath, "utf8"),
          runId,
          native.pid,
        );
        if (!childrenLive() || stopped) break;
        status =
          config.project &&
          !summarizeNativeEvents(events).editVisits.some(
            (visit) => visit.clipCount === fixture.counts.clips,
          )
            ? "scenario-incomplete"
            : "completed";
        break;
      }
      const pollMs = firstCheckpointObservedMs === undefined ? 50 : 1000;
      const untilSample = nextSampleMs - (performance.now() - start);
      await delay(Math.max(1, Math.min(pollMs, Math.ceil(untilSample))));
    }
    if (stopped) status = "interrupted";
  } catch (error) {
    status = stopped ? "interrupted" : "failed";
    failure = error instanceof Error ? error.message : String(error);
  } finally {
    // Freeze collection duration before waiting for the user to close the app.
    finalReport = report();
    const finalizationErrors: Error[] = [];
    const rememberFailure = (error: unknown) => {
      const problem = error instanceof Error ? error : new Error(String(error));
      if (finalizationErrors.includes(problem)) return;
      finalizationErrors.push(problem);
      status = "failed";
      failure = [failure, `Finalization failed: ${problem.message}`]
        .filter(Boolean)
        .join("; ");
      finalReport = { ...finalReport!, status, failure };
    };
    try {
      await writeFile(
        join(directory, "report.json"),
        JSON.stringify(finalReport, null, 2) + "\n",
      );
    } catch (error) {
      rememberFailure(error);
    }
    const appLive =
      !!native?.pid &&
      !nativeFailure &&
      native.exitCode === null &&
      native.signalCode === null;
    try {
      const problem = await outputControl.stdout(
        JSON.stringify({
          event: "native-benchmark.collection-stopped",
          terminal: false,
          directory,
          collectionStatus: status,
          failure,
          appLeftRunning: appLive,
        }) + "\n",
      );
      if (problem) rememberFailure(problem);
    } catch (error) {
      rememberFailure(error);
    }
    try {
      // Even an unwritable evidence volume must not abandon a live app or
      // its owned service. Detached children do not receive terminal Ctrl+C.
      if (appLive) {
        try {
          const notice =
            "Collection stopped. Close the OpenFilm window normally to release its owned service.\n";
          const problem = await outputControl.stdout(notice);
          if (problem) {
            rememberFailure(problem);
            const fallback = await outputControl.stderr(
              `Benchmark output failed: ${problem.message}\n${notice}`,
            );
            if (fallback) rememberFailure(fallback);
          }
        } catch (error) {
          rememberFailure(error);
        }
        // The child may exit while terminal write callbacks are pending. Check
        // current state and subscribe synchronously so its exit cannot be lost.
        if (native!.exitCode === null && native!.signalCode === null)
          await new Promise<void>((done) => native!.once("exit", () => done()));
      }
      if (
        (status === "completed" || status === "scenario-incomplete") &&
        native?.pid &&
        (native.exitCode !== 0 || native.signalCode !== null)
      )
        rememberFailure(
          new Error(
            `Native app exited abnormally after collection (code ${native.exitCode}, signal ${native.signalCode})`,
          ),
        );
      // Collection may finish long before the user closes the native window.
      // Its service must remain live until we request intentional shutdown.
      // A native PID excludes service cleanup after pre-launch cancellation.
      if (
        status !== "failed" &&
        native?.pid &&
        owned &&
        (owned.service.exitCode !== null || owned.service.signalCode !== null)
      )
        rememberFailure(
          new Error(
            "Owned local service exited before native shutdown cleanup",
          ),
        );
    } catch (error) {
      rememberFailure(error);
    } finally {
      try {
        if (
          owned &&
          owned.service.exitCode === null &&
          owned.service.signalCode === null
        ) {
          await owned.control.close();
        }
      } catch (error) {
        rememberFailure(error);
      } finally {
        process.removeListener("SIGINT", interrupt);
        process.removeListener("SIGTERM", interrupt);
        options.signal?.removeEventListener("abort", interrupt);
        owned?.control.dispose();
        owned?.service.unref();
        native?.unref();
      }
    }
    try {
      await writeFile(
        join(directory, "lifecycle.json"),
        JSON.stringify(
          {
            runId,
            closedAt: new Date().toISOString(),
            nativeExit: native
              ? { code: native.exitCode, signal: native.signalCode }
              : undefined,
            ownedServiceRemaining:
              !!owned &&
              owned.service.exitCode === null &&
              owned.service.signalCode === null,
            serviceShutdown: owned?.control.shutdown,
            serviceExit: owned
              ? {
                  code: owned.service.exitCode,
                  signal: owned.service.signalCode,
                }
              : undefined,
            projectFinalFiles: await projectFileHashes(runtimeProject),
          },
          null,
          2,
        ) + "\n",
      );
    } catch (error) {
      rememberFailure(error);
    }
    if (outputControl.failure) rememberFailure(outputControl.failure);
    // Native shutdown, owned-service ACK/exit and lifecycle persistence can all
    // fail after collection. Publish the final report before announcing a
    // terminal outcome; the earlier collection-stopped event is provisional.
    try {
      await writeFile(
        join(directory, "report.json"),
        JSON.stringify(finalReport, null, 2) + "\n",
      );
    } catch (error) {
      rememberFailure(error);
    }
    try {
      const problem = await outputControl.stdout(
        JSON.stringify({
          event: "native-benchmark.finished",
          terminal: true,
          directory,
          status,
          failure,
          appLeftRunning:
            !!native?.pid &&
            native.exitCode === null &&
            native.signalCode === null,
        }) + "\n",
      );
      if (problem) rememberFailure(problem);
    } catch (error) {
      rememberFailure(error);
    }
    // Keep scoped stream supervision until the final callback/error turn has
    // drained. A broken terminal pipe fails the report/CLI without retrying a
    // terminal event that may have been partially delivered.
    await outputControl.dispose();
    if (outputControl.failure) rememberFailure(outputControl.failure);
    if (finalizationErrors.length) {
      // If only lifecycle persistence failed, make that failure visible in the
      // report too. A full volume may prevent both; cleanup already ran.
      try {
        await writeFile(
          join(directory, "report.json"),
          JSON.stringify(finalReport, null, 2) + "\n",
        );
      } catch (error) {
        rememberFailure(error);
      }
      finalizationFailure = new AggregateError(
        finalizationErrors,
        `Native benchmark finalization failed: ${finalizationErrors.map((error) => error.message).join("; ")}`,
      );
    }
  }
  if (finalizationFailure) throw finalizationFailure;
  if (!finalReport)
    throw new Error("Native measurement report was not finalized");
  return finalReport;
}

const operatorPhases = [
  "idle",
  "editing",
  "revisit",
  "playback",
  "idle-recovery",
];
async function main(argv: string[]) {
  if (
    argv[0] === "mark" &&
    argv.length === 3 &&
    operatorPhases.includes(argv[2]!)
  ) {
    const directory = resolve(argv[1]!);
    const manifest = JSON.parse(
      await readFile(join(directory, "manifest.json"), "utf8"),
    ) as { runId: string };
    await appendFile(
      join(directory, "operator-markers.jsonl"),
      JSON.stringify({
        runId: manifest.runId,
        phase: argv[2],
        unixMs: Date.now(),
        source: "operator",
      }) + "\n",
    );
    return;
  }
  if (argv.length !== 1)
    throw new Error(
      `Usage: native-benchmark <config.json> | mark <evidence-directory> ${operatorPhases.join("|")}`,
    );
  const result = await runNativeBenchmark(
    validateBenchmarkConfig(
      JSON.parse(await readFile(resolve(argv[0]!), "utf8")),
    ),
  );
  if (result.status !== "completed") process.exitCode = 1;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  main(process.argv.slice(2)).catch(async (error: unknown) => {
    process.exitCode = 1;
    const terminal = observeBenchmarkOutput();
    await terminal.stderr(
      (error instanceof Error ? error.message : String(error)) + "\n",
    );
    await terminal.dispose();
  });
