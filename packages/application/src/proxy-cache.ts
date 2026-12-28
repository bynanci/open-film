// Modified by OpenFilm contributors on 2026-10-30. See LICENSE and NOTICE.
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import {
  link,
  lstat,
  mkdtemp,
  opendir,
  rm,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  ApplicationError,
  PROXY_CACHE_LIMITS,
  errorInfo,
  graphicSceneAssetIds,
  validateProxyCacheTask,
  validateProject,
  type Job,
  type MediaAsset,
  type OpenFilmProject,
  type ProxyCacheHealth,
  type ProxyCacheReceipt,
  type ProxySourceState,
  type ProxyCacheTask,
} from "@openfilm/core";
import type { ProjectCatalog } from "@openfilm/catalog";
import {
  checkAbort,
  createProxy,
  hashFile,
  localPath,
  previewIssue,
  runProcess,
  withVerifiedSourceFile,
} from "@openfilm/media";
import {
  createReviewOwner,
  ownsReviewOwner,
  reviewOwnerState,
} from "./review-owner.js";
import {
  ProxyCacheStore,
  fileIdentity,
  readProxyJson,
  proxyDigest,
  type ProxyWorkerLease,
} from "./proxy-cache-store.js";
import {
  proxyDerivationFingerprint,
  proxyInputFingerprint,
} from "./proxy-cache-identity.js";
export { proxyInputFingerprint } from "./proxy-cache-identity.js";
import { portableCacheUri } from "./portable-cache.js";
import { ProxyCacheMaintenance } from "./proxy-cache-maintenance.js";
import { proxyPathHasOriginalReference } from "./proxy-cache-source-guard.js";

export interface ProxyCacheHost {
  readonly directory: string;
  readonly project: OpenFilmProject;
  readonly catalog: ProjectCatalog;
  beginProxyWork(): void;
  endProxyWork(): void;
}
export interface ProxyQueueInput {
  projectId: string;
  requestId: string;
  assetIds: string[];
}
export interface ProxyRunResult {
  completed: number;
  failed: number;
  cancelled: number;
}
export interface ProxyCancelInput {
  projectId: string;
  jobIds?: string[];
}
export interface ProxyResumeInput {
  projectId: string;
  requestId: string;
  jobIds: string[];
}

const activeProxyOwners = new Set<string>();
function proxyOwnerState(
  owner: ProxyCacheTask["owner"],
): "alive" | "dead" | "unknown" {
  return ownsReviewOwner(owner) && !activeProxyOwners.has(owner.token)
    ? "dead"
    : reviewOwnerState(owner);
}

function invalid(message: string): never {
  throw new ApplicationError("request.invalid", message);
}
function boundedId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    value.trim() !== value ||
    value.length > 512 ||
    [...value].some(
      (character) =>
        character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    invalid("A bounded proxy request identifier is required.");
}
function ids(value: unknown): asserts value is string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > PROXY_CACHE_LIMITS.activeTasks ||
    new Set(value).size !== value.length
  )
    invalid("Choose 1–128 distinct proxy sources.");
  for (const id of value) boundedId(id);
}
function strict(value: object, allowed: string[]): void {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !allowed.includes(key))
  )
    invalid("Unsupported proxy request field.");
}

function addProtectedSources(project: OpenFilmProject, ids: Set<string>): void {
  for (const composition of project.timelines) {
    for (const track of composition.tracks) {
      for (const clip of track.clips) {
        ids.add(clip.assetId);
        if (clip.layout?.secondary) ids.add(clip.layout.secondary.assetId);
      }
    }
    for (const id of graphicSceneAssetIds(composition.graphicScenes ?? []))
      ids.add(id);
  }
}

export class ProxyCacheService {
  readonly store: ProxyCacheStore;
  private fifo: Promise<unknown> = Promise.resolve();
  private running?: Promise<ProxyRunResult>;
  private readonly controllers = new Map<string, AbortController>();
  private readonly imported = new Map<string, MediaAsset>();
  // The FIFO owns a single encoder. Keep its clock in memory so progress
  // cannot contend with project writes or overwrite a peer's cancellation.
  private encoding?: {
    jobId: string;
    task: ProxyCacheTask;
    signal: AbortSignal;
    progress: number;
    stage: "encoding" | "checking";
  };
  private readonly maintenance: ProxyCacheMaintenance;
  private diskProtection?: { identity: string; ids: Set<string> };
  private readonly streamed = new Map<string, string>();

  constructor(
    private readonly host: ProxyCacheHost,
    private readonly generator: typeof createProxy = createProxy,
  ) {
    this.store = new ProxyCacheStore(host.directory, host.project.id);
    this.maintenance = new ProxyCacheMaintenance({
      host,
      store: this.store,
      exclusive: (work) => this.exclusive(work),
      inventory: () => this.inventory(),
      protectedAssets: () => this.protectedAssets(),
    });
  }

  setPolicy(input: Parameters<ProxyCacheMaintenance["setPolicy"]>[0]) {
    return this.maintenance.setPolicy(input);
  }
  previewCleanup(
    input: Parameters<ProxyCacheMaintenance["previewCleanup"]>[0],
  ) {
    return this.maintenance.previewCleanup(input);
  }
  acceptCleanup(input: Parameters<ProxyCacheMaintenance["acceptCleanup"]>[0]) {
    return this.maintenance.acceptCleanup(input);
  }
  acceptSavedCleanup(
    input: Parameters<ProxyCacheMaintenance["acceptSavedCleanup"]>[0],
  ) {
    return this.maintenance.acceptSavedCleanup(input);
  }
  verify(input: Parameters<ProxyCacheMaintenance["verify"]>[0]) {
    return this.maintenance.verify(input);
  }

  get isRunning(): boolean {
    return !!this.running || this.controllers.size > 0;
  }

  private project(projectId: string): void {
    boundedId(projectId);
    if (
      projectId !== this.host.project.id ||
      projectId !== this.store.projectId
    )
      throw new ApplicationError(
        "proxy.stale",
        "This proxy request belongs to another project.",
        409,
      );
  }

  private checkedAsset(
    assetId: string,
    overrides?: ReadonlyMap<string, MediaAsset>,
  ): MediaAsset {
    const asset =
      overrides?.get(assetId) ?? this.host.catalog.getAsset(assetId);
    if (!asset)
      throw new ApplicationError(
        "media.notFound",
        "Proxy source was not found.",
        404,
      );
    if (
      !["video", "audio"].includes(asset.mediaType) ||
      previewIssue(asset) ||
      !asset.uri.startsWith("file:")
    )
      throw new ApplicationError(
        "media.unsupported",
        "This source requires a supported local video or audio export before preview preparation.",
        422,
      );
    if (
      !asset.contentHash ||
      !/^[a-f0-9]{64}$/u.test(asset.contentHash) ||
      !Number.isFinite(asset.duration) ||
      asset.duration! <= 0
    )
      throw new ApplicationError(
        "media.previewUnavailable",
        "Import this source with a complete content identity and duration before preparing a preview.",
        409,
      );
    return asset;
  }

  enqueue(input: ProxyQueueInput): Job[] {
    return this.enqueueAssets(input);
  }

  private enqueueAssets(
    input: ProxyQueueInput,
    overrides?: ReadonlyMap<string, MediaAsset>,
    retryOf?: ReadonlyMap<string, string>,
  ): Job[] {
    strict(input, ["projectId", "requestId", "assetIds"]);
    this.project(input.projectId);
    boundedId(input.requestId);
    ids(input.assetIds);
    const requestFingerprint = proxyDigest(input);
    return this.host.catalog.withProjectWrite(() => {
      const [prior] = this.host.catalog.listJobs({
        type: "proxy",
        proxyRequestId: input.requestId,
        limit: 1,
      });
      if (
        prior?.proxyCache?.requestFingerprint !== undefined &&
        prior.proxyCache.requestFingerprint !== requestFingerprint
      )
        throw new ApplicationError(
          "proxy.stale",
          "The proxy request ID was already used with another body.",
          409,
        );
      const active = this.host.catalog.listJobs({
        type: "proxy",
        statuses: ["queued", "running"],
        limit: 129,
      });
      const planned: Job[] = [];
      for (const assetId of input.assetIds) {
        const jobId = `proxy-${proxyDigest([input.projectId, input.requestId, assetId])}`;
        const existing = this.host.catalog.getJob(jobId);
        if (existing) {
          if (
            !existing.proxyCache ||
            validateProxyCacheTask(existing.proxyCache).requestFingerprint !==
              requestFingerprint
          )
            throw new ApplicationError(
              "proxy.stale",
              "The proxy request ID was already used with another body.",
              409,
            );
          planned.push(existing);
          continue;
        }
        const asset = this.checkedAsset(assetId, overrides);
        const fingerprint = proxyInputFingerprint(asset);
        const duplicate = active.find(
          (job) =>
            job.assetId === assetId &&
            job.proxyCache?.inputFingerprint === fingerprint &&
            job.proxyCache?.sourceHash === asset.contentHash,
        );
        if (duplicate) {
          if (overrides) {
            planned.push(duplicate);
            continue;
          }
          throw new ApplicationError(
            "jobs.busy",
            "This source already has a matching queued proxy task.",
            409,
          );
        }
        if (active.length >= PROXY_CACHE_LIMITS.activeTasks)
          throw new ApplicationError(
            "jobs.busy",
            "The proxy queue already contains 128 active tasks.",
            409,
          );
        const job: Job = {
          id: jobId,
          type: "proxy",
          assetId,
          status: "queued",
          progress: 0,
          stage: "queued",
          createdAt: new Date().toISOString(),
          proxyCache: {
            version: 1,
            projectId: input.projectId,
            assetId,
            mediaType: asset.mediaType as "video" | "audio",
            sourceHash: asset.contentHash!,
            inputFingerprint: fingerprint,
            recipe: "ffmpeg-preview-v2",
            requestId: input.requestId,
            requestFingerprint,
            generation: 1,
            owner: createReviewOwner(),
            ...(retryOf?.get(assetId) ? { retryOf: retryOf.get(assetId) } : {}),
          },
        };
        this.host.catalog.saveJob(job);
        active.push(job);
        planned.push(job);
      }
      return structuredClone(planned);
    });
  }

  cancel(input: ProxyCancelInput): Job[] {
    strict(input, ["projectId", "jobIds"]);
    this.project(input.projectId);
    if (input.jobIds !== undefined) ids(input.jobIds);
    return this.host.catalog.withProjectWrite(() => {
      const jobs = input.jobIds
        ? input.jobIds.map((id) => this.host.catalog.getJob(id))
        : this.host.catalog.listJobs({
            type: "proxy",
            statuses: ["queued", "running"],
            limit: 128,
          });
      for (const job of jobs) {
        if (
          !job ||
          job.type !== "proxy" ||
          !job.proxyCache ||
          job.proxyCache.projectId !== input.projectId
        )
          throw new ApplicationError(
            "request.notFound",
            "Proxy task was not found in this project.",
            404,
          );
      }
      return jobs.map((value) => {
        const job = value!;
        if (!["queued", "running"].includes(job.status)) return job;
        this.controllers.get(job.id)?.abort();
        const cancelled = {
          ...job,
          status:
            job.status === "running"
              ? ("running" as const)
              : ("cancelled" as const),
          stage: job.status === "running" ? "cancelling" : "cancelled",
          proxyCache: {
            ...job.proxyCache!,
            cancelRequestedAt: new Date().toISOString(),
          },
          updatedAt: new Date().toISOString(),
        };
        this.host.catalog.saveJob(cancelled);
        return cancelled;
      });
    });
  }

  resume(input: ProxyResumeInput): Job[] {
    strict(input, ["projectId", "requestId", "jobIds"]);
    this.project(input.projectId);
    ids(input.jobIds);
    boundedId(input.requestId);
    const jobs = input.jobIds.map((id) => this.host.catalog.getJob(id));
    const retry = new Map<string, string>();
    for (const job of jobs) {
      if (
        !job ||
        job.type !== "proxy" ||
        !job.proxyCache ||
        !["failed", "cancelled"].includes(job.status) ||
        job.proxyCache.projectId !== input.projectId
      )
        invalid("Only a failed or cancelled proxy task can be resumed.");
      if (retry.has(job.assetId!))
        invalid("Choose only one prior task for each source.");
      retry.set(job.assetId!, job.id);
    }
    return this.enqueueAssets(
      {
        projectId: input.projectId,
        requestId: input.requestId,
        assetIds: [...retry.keys()],
      },
      undefined,
      retry,
    );
  }

  recoverInterrupted(): void {
    this.host.catalog.withProjectWrite(() => {
      for (const job of this.host.catalog.listJobs({
        type: "proxy",
        statuses: ["running"],
        limit: 129,
      })) {
        if (job.proxyCache && proxyOwnerState(job.proxyCache.owner) === "dead")
          this.host.catalog.saveJob({
            ...job,
            status: "failed",
            stage: "interrupted",
            updatedAt: new Date().toISOString(),
            errors: [
              {
                uri: "",
                stage: "interrupted",
                code: "media.previewUnavailable",
                message:
                  "The previous proxy worker stopped. Resume explicitly to retry.",
              },
            ],
          });
      }
      this.cleanStoppedWork();
    });
  }

  private cleanStoppedWork(
    confirmedTokens: ReadonlySet<string> = new Set(),
  ): void {
    this.store.cleanStoppedWork(
      (owner) =>
        proxyOwnerState(owner) === "dead" || confirmedTokens.has(owner.token),
      (path) =>
        proxyPathHasOriginalReference(this.host.catalog, path, "directory"),
    );
  }

  private recoveryInfo() {
    const worker = this.store.recovery();
    const jobs = this.host.catalog.listJobs({
      type: "proxy",
      statuses: ["running"],
      limit: 129,
    });
    const readers = this.store.readerRecoveries();
    if (
      !worker &&
      !jobs.length &&
      !readers.some((reader) => reader.ownerState !== "alive")
    )
      return undefined;
    const states = [
      ...jobs.map((job) =>
        job.proxyCache ? proxyOwnerState(job.proxyCache.owner) : "unknown",
      ),
      ...readers.map((reader) => reader.ownerState),
      ...(worker ? [worker.ownerState] : []),
    ];
    const fingerprint = proxyDigest([
      worker,
      jobs.map((job) => [job.id, job.proxyCache, job.status]),
      readers,
    ]);
    return {
      fingerprint,
      ownerState: states.includes("alive")
        ? ("alive" as const)
        : states.includes("unknown")
          ? ("unknown" as const)
          : ("dead" as const),
    };
  }

  recover(input: {
    projectId: string;
    fingerprint: string;
    confirmedStopped: boolean;
  }): { recovered: number } {
    strict(input, ["projectId", "fingerprint", "confirmedStopped"]);
    this.project(input.projectId);
    return this.host.catalog.withProjectWrite(() => {
      const current = this.recoveryInfo();
      if (
        input.confirmedStopped !== true ||
        !current ||
        current.fingerprint !== input.fingerprint
      )
        throw new ApplicationError(
          "proxy.stale",
          "Confirm the exact stopped-worker receipt before recovery.",
          409,
        );
      if (current.ownerState === "alive")
        throw new ApplicationError(
          "jobs.busy",
          "Live preview workers or readers cannot be recovered.",
          409,
        );
      const jobs = this.host.catalog.listJobs({
        type: "proxy",
        statuses: ["running"],
        limit: 129,
      });
      const readers = this.store.readerRecoveries();
      const worker = this.store.recovery();
      const recoveredWorker = worker
        ? this.store.recover(worker.fingerprint, true)
        : undefined;
      this.store.recoverReaders(readers);
      for (const job of jobs) {
        if (!job.proxyCache) continue;
        this.host.catalog.saveJob({
          ...job,
          status: "failed",
          stage: "interrupted",
          proxyCache: {
            ...job.proxyCache,
            generation: job.proxyCache.generation + 1,
          },
          errors: [
            {
              uri: "",
              stage: "interrupted",
              code: "media.previewUnavailable",
              message:
                "The stopped preview worker was explicitly recovered. Resume with a new request.",
            },
          ],
          updatedAt: new Date().toISOString(),
        });
      }
      this.cleanStoppedWork(
        new Set([
          ...jobs.flatMap((job) =>
            job.proxyCache ? [job.proxyCache.owner.token] : [],
          ),
          ...(recoveredWorker ? [recoveredWorker.token] : []),
        ]),
      );
      return { recovered: jobs.length + readers.length + Number(!!worker) };
    });
  }

  private exclusive<T>(
    work: (lease: ProxyWorkerLease) => Promise<T>,
  ): Promise<T> {
    this.host.beginProxyWork();
    const result = this.fifo.then(async () => {
      const lease = this.store.lease();
      activeProxyOwners.add(lease.owner.token);
      try {
        return await work(lease);
      } finally {
        activeProxyOwners.delete(lease.owner.token);
        lease.release();
      }
    });
    this.fifo = result.then(
      () => undefined,
      () => undefined,
    );
    return result.finally(() => this.host.endProxyWork());
  }

  queuedPreviews(projectId: string, jobIds: unknown): Job[] {
    this.project(projectId);
    ids(jobIds);
    return jobIds.map((jobId) => {
      const job = this.host.catalog.getJob(jobId);
      if (
        !job ||
        job.type !== "proxy" ||
        job.status !== "queued" ||
        job.proxyCache?.projectId !== projectId ||
        job.proxyCache.assetId !== job.assetId
      )
        throw new ApplicationError(
          "proxy.stale",
          "This preview job is no longer queued for the active project.",
          409,
        );
      return job;
    });
  }

  runPending(input: {
    projectId: string;
    jobIds?: string[];
    signal?: AbortSignal;
  }): Promise<ProxyRunResult> {
    strict(input, ["projectId", "jobIds", "signal"]);
    const { projectId } = input;
    this.project(projectId);
    let selected: string[] | undefined;
    if (input.jobIds !== undefined) {
      ids(input.jobIds);
      selected = [...input.jobIds];
      if (this.running)
        throw new ApplicationError(
          "jobs.busy",
          "A preview worker is active.",
          409,
        );
    }
    if (this.running) return this.running;
    const work = this.exclusive(async (lease) => {
      const result: ProxyRunResult = { completed: 0, failed: 0, cancelled: 0 };
      // Recheck the whole selection under the lease. A cancelled or stale
      // selection must never fall back to running the full queue.
      const jobs =
        selected !== undefined
          ? this.queuedPreviews(projectId, selected)
          : this.host.catalog.listJobs({
              type: "proxy",
              statuses: ["queued"],
              limit: 128,
              oldestFirst: true,
            });
      for (const job of jobs) {
        if (input.signal?.aborted) {
          this.cancel({ projectId: input.projectId, jobIds: [job.id] });
          result.cancelled++;
          continue;
        }
        const status = await this.runOne(job.id, lease, input.signal);
        if (status === "completed") result.completed++;
        else if (status === "cancelled") result.cancelled++;
        else result.failed++;
      }
      return result;
    });
    this.running = work.finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Trusted importer preserves its synchronous completion while sharing the FIFO. */
  async prepareImportedAsset(
    asset: MediaAsset,
    signal?: AbortSignal,
  ): Promise<string> {
    const [job] = this.enqueueAssets(
      {
        projectId: this.host.project.id,
        requestId: `import-${randomUUID()}`,
        assetIds: [asset.id],
      },
      new Map([[asset.id, asset]]),
    );
    this.imported.set(job!.id, structuredClone(asset));
    try {
      await this.exclusive((lease) => this.runOne(job!.id, lease, signal));
      const completed = this.host.catalog.getJob(job!.id);
      if (completed?.status !== "completed" || !completed.proxyCache?.output)
        throw new ApplicationError(
          errorInfo(completed?.errors?.[0], "media.previewUnavailable").code,
          "Preview preparation did not complete.",
          409,
        );
      return completed.proxyCache.output.uri;
    } finally {
      this.imported.delete(job!.id);
    }
  }

  withLiveProgress(job: Job): Job {
    const live = this.encoding;
    const task = job.proxyCache;
    if (
      !live ||
      live.signal.aborted ||
      job.id !== live.jobId ||
      job.type !== "proxy" ||
      job.status !== "running" ||
      !task ||
      task.cancelRequestedAt !== undefined ||
      task.projectId !== live.task.projectId ||
      task.assetId !== live.task.assetId ||
      task.generation !== live.task.generation ||
      task.owner.token !== live.task.owner.token ||
      task.inputFingerprint !== live.task.inputFingerprint
    )
      return job;
    return { ...job, stage: live.stage, progress: live.progress };
  }

  private currentTask(
    id: string,
    task: ProxyCacheTask,
    lease: ProxyWorkerLease,
    signal: AbortSignal,
  ): Job {
    checkAbort(signal);
    lease.assertOwned();
    const current = this.host.catalog.getJob(id);
    if (
      !current?.proxyCache ||
      current.status !== "running" ||
      current.proxyCache.generation !== task.generation ||
      current.proxyCache.owner.token !== task.owner.token ||
      current.proxyCache.cancelRequestedAt !== undefined ||
      current.proxyCache.inputFingerprint !== task.inputFingerprint
    )
      throw new ApplicationError(
        "proxy.stale",
        "This proxy attempt is no longer current.",
        409,
      );
    return current;
  }

  private async runOne(
    jobId: string,
    lease: ProxyWorkerLease,
    parent?: AbortSignal,
  ): Promise<Job["status"]> {
    const claimed = this.host.catalog.withProjectWrite(() => {
      lease.assertOwned();
      const previous = this.host.catalog.getJob(jobId);
      if (!previous)
        throw new ApplicationError(
          "proxy.stale",
          "The proxy queue changed before claim.",
          409,
        );
      if (previous.status !== "queued") return previous;
      const initial = validateProxyCacheTask(previous.proxyCache);
      this.project(initial.projectId);
      const job: Job = {
        ...previous,
        proxyCache: {
          ...initial,
          generation: initial.generation + 1,
          owner: lease.owner,
        },
        status: "running",
        stage: "verifying",
        updatedAt: new Date().toISOString(),
      };
      this.host.catalog.saveJob(job);
      return job;
    });
    if (claimed.status !== "running") return claimed.status;
    const task = claimed.proxyCache!;
    const controller = new AbortController();
    this.controllers.set(jobId, controller);
    const signal = parent
      ? AbortSignal.any([parent, controller.signal])
      : controller.signal;
    const monitor = setInterval(() => {
      try {
        const latest = this.host.catalog.getJob(jobId);
        if (
          !latest?.proxyCache ||
          latest.status !== "running" ||
          latest.proxyCache.generation !== task.generation ||
          latest.proxyCache.owner.token !== task.owner.token ||
          latest.proxyCache.cancelRequestedAt
        )
          controller.abort();
      } catch {
        controller.abort();
      }
    }, 100);
    monitor.unref?.();
    let work: string | undefined;
    try {
      checkAbort(signal);
      const asset = this.checkedAsset(
        task.assetId,
        this.imported.has(jobId)
          ? new Map([[task.assetId, this.imported.get(jobId)!]])
          : undefined,
      );
      if (
        asset.contentHash !== task.sourceHash ||
        proxyInputFingerprint(asset) !== task.inputFingerprint
      )
        throw new ApplicationError(
          "source.changed",
          "The queued source changed before proxy preparation.",
          409,
        );
      lease.assertOwned();
      this.store.ensure();
      work = await mkdtemp(join(this.store.work, `${jobId}-`));
      await writeFile(
        join(work, "owner.json"),
        JSON.stringify({
          version: 1,
          projectId: task.projectId,
          jobId,
          generation: task.generation,
          owner: lease.owner,
        }),
        { flag: "wx", mode: 0o600 },
      );
      const capacity = await statfs(work);
      const maximumBytes = Math.max(
        0,
        Math.min(
          Number.MAX_SAFE_INTEGER,
          capacity.bavail * capacity.bsize - 64 * 1024 ** 2,
        ),
      );
      const artifactId = proxyDigest([jobId, task.generation, randomUUID()]);
      const extension = task.mediaType === "audio" ? "mp3" : "mp4";
      const output = join(work, `preview.${extension}`);
      const preferred = this.store.preferred(asset.id);
      const previous = this.host.catalog.getAsset(asset.id);
      const keep = new Set(
        [preferred, this.store.artifactId(previous?.proxyUri)].filter(
          (id): id is string => !!id,
        ),
      );
      const reserve = Math.min(
        this.store.policy().quotaBytes,
        Math.max(
          64 * 1024,
          Math.ceil(
            (asset.duration! *
              (task.mediaType === "audio" ? 192_000 : 1_200_000)) /
              8,
          ) + PROXY_CACHE_LIMITS.receiptBytes,
        ),
      );
      await this.maintenance.makeRoom(reserve, lease, keep, signal);
      const inventory = await this.inventory();
      if (!inventory.complete)
        throw new ApplicationError(
          "proxy.storageUnavailable",
          "Proxy inventory is incomplete; review storage before generating more files.",
          409,
        );
      const sourceBytes = (await lstat(localPath(asset.uri))).size;
      const remaining = Math.min(
        maximumBytes - sourceBytes,
        this.store.policy().quotaBytes -
          inventory.managedBytes -
          PROXY_CACHE_LIMITS.receiptBytes,
      );
      if (remaining <= 0)
        throw new ApplicationError(
          "proxy.quotaExceeded",
          "Managed preview storage is full; review cleanup or increase its quota.",
          409,
        );
      await withVerifiedSourceFile(
        localPath(asset.uri),
        task.sourceHash,
        async (snapshot) => {
          this.currentTask(jobId, task, lease, signal);
          const live: NonNullable<ProxyCacheService["encoding"]> = {
            jobId,
            task,
            signal,
            progress: 0,
            stage: "encoding",
          };
          this.encoding = live;
          await this.generator(
            { ...asset, uri: pathToFileURL(snapshot).href },
            output,
            signal,
            {
              maximumBytes: remaining,
              // Synchronous import keeps its fixed wait. Only a queued
              // preview with visible progress may use a second time budget.
              followEncodingProgress: !this.imported.has(jobId),
              onProgress: (fraction) => {
                if (
                  signal.aborted ||
                  live.stage !== "encoding" ||
                  !Number.isFinite(fraction)
                )
                  return;
                // Whole percentages bound UI updates. Publication is the
                // only operation that can mark a preview 100% ready.
                live.progress = Math.max(
                  live.progress,
                  Math.min(98, Math.round(fraction * 100)) / 100,
                );
              },
            },
          );
          live.stage = "checking";
          live.progress = 0.99;
        },
        { signal, temporaryRoot: work, maximumBytes },
      );
      const outputInfo = await lstat(output);
      if (
        !outputInfo.isFile() ||
        outputInfo.isSymbolicLink() ||
        outputInfo.size > remaining
      )
        throw new ApplicationError(
          "proxy.quotaExceeded",
          "The preview does not fit its storage bound.",
          409,
        );
      const probe = JSON.parse(
        (
          await runProcess(
            "ffprobe",
            [
              "-v",
              "error",
              "-show_streams",
              "-show_format",
              "-of",
              "json",
              output,
            ],
            { signal, maxOutputBytes: 1024 ** 2 },
          )
        ).stdout.toString("utf8"),
      ) as {
        format: { duration?: string };
        streams: Array<{
          codec_type?: string;
          width?: number;
          height?: number;
        }>;
      };
      const duration = Number(probe.format?.duration);
      const video = probe.streams.find(
        (stream) => stream.codec_type === "video",
      );
      const tolerance = Math.max(0.1, 2 / (asset.frameRate ?? 30));
      if (
        !Number.isFinite(duration) ||
        duration <= 0 ||
        Math.abs(duration - asset.duration!) > tolerance ||
        (task.mediaType === "video"
          ? !video ||
            !video.width ||
            !video.height ||
            video.width > 640 ||
            video.height > 360
          : !probe.streams.some((stream) => stream.codec_type === "audio"))
      )
        throw new ApplicationError(
          "media.previewUnavailable",
          "The decoded preview does not preserve its expected streams, dimensions or duration.",
          409,
        );
      const outputHash = await hashFile(output, signal);
      const source = localPath(asset.uri);
      const sourceInfo = await lstat(source);
      if (
        !sourceInfo.isFile() ||
        sourceInfo.isSymbolicLink() ||
        (await hashFile(source, signal)) !== task.sourceHash
      )
        throw new ApplicationError(
          "source.changed",
          "The original source changed during preview preparation.",
          409,
        );
      const sourceIdentity = fileIdentity(lstatSync(source));
      if (fileIdentity(sourceInfo) !== sourceIdentity)
        throw new ApplicationError(
          "source.changed",
          "The original changed while its final hash was read.",
          409,
        );
      const receipt: ProxyCacheReceipt = {
        version: 1,
        projectId: task.projectId,
        artifactId,
        jobId,
        generation: task.generation,
        assetId: task.assetId,
        mediaType: task.mediaType,
        sourceHash: task.sourceHash,
        derivationFingerprint: proxyDerivationFingerprint(asset),
        recipe: task.recipe,
        createdAt: new Date().toISOString(),
        output: {
          uri: `cache/proxies/managed/${artifactId}.${extension}`,
          hash: outputHash,
          byteLength: outputInfo.size,
          duration,
          ...(video ? { width: video.width!, height: video.height! } : {}),
        },
      };
      const readyPath = this.store.outputPath(receipt);
      const latestInventory = await this.inventory();
      if (
        !latestInventory.complete ||
        latestInventory.managedBytes +
          receipt.output.byteLength +
          Buffer.byteLength(JSON.stringify(receipt)) >
          this.store.policy().quotaBytes
      )
        throw new ApplicationError(
          "proxy.quotaExceeded",
          "The managed preview quota changed before publication.",
          409,
        );
      this.currentTask(jobId, task, lease, signal);
      await link(output, readyPath);
      const published = lstatSync(readyPath);
      if (
        published.dev !== outputInfo.dev ||
        published.ino !== outputInfo.ino ||
        published.size !== outputInfo.size ||
        published.mtimeMs !== outputInfo.mtimeMs
      )
        throw new ApplicationError(
          "proxy.stale",
          "The linked proxy identity changed.",
          409,
        );
      // Finish the owned hard-link transition before recording ready identity.
      // Removing the scratch alias later changes ctime/nlink while a concurrent
      // reader is hashing, incorrectly fencing unchanged published bytes.
      await unlink(output);
      const publishedIdentity = fileIdentity(lstatSync(readyPath));
      this.store.saveReceipt(receipt);
      this.host.catalog.withProjectWrite(() => {
        const current = this.currentTask(jobId, task, lease, signal);
        const fresh = this.host.catalog.getAsset(task.assetId);
        if (
          (!fresh && !this.imported.has(jobId)) ||
          (fresh &&
            !this.imported.has(jobId) &&
            proxyInputFingerprint(fresh) !== task.inputFingerprint) ||
          fileIdentity(lstatSync(source)) !== sourceIdentity ||
          fileIdentity(lstatSync(readyPath)) !== publishedIdentity
        )
          throw new ApplicationError(
            "source.changed",
            "Source or preview identity changed before publication.",
            409,
          );
        // Preferences are private cache state. Rebuild must not alter a locked
        // source's canonical Named Version identity or any editor history.
        this.store.setPreferred(task.assetId, receipt.artifactId);
        this.host.catalog.saveJob({
          ...current,
          status: "completed",
          stage: "ready",
          progress: 1,
          updatedAt: new Date().toISOString(),
          proxyCache: { ...task, output: receipt.output },
        });
      });
      return "completed";
    } catch (error) {
      const current = this.host.catalog.getJob(jobId);
      const status =
        signal.aborted ||
        current?.status === "cancelled" ||
        current?.proxyCache?.cancelRequestedAt
          ? "cancelled"
          : "failed";
      if (
        current?.proxyCache?.generation === task.generation &&
        current.proxyCache.owner.token === task.owner.token &&
        ["running", "cancelled"].includes(current.status)
      )
        this.host.catalog.saveJob({
          ...current,
          status,
          stage: status,
          updatedAt: new Date().toISOString(),
          errors:
            status === "cancelled"
              ? []
              : [
                  {
                    uri: "",
                    stage: "proxy",
                    message:
                      "Preview preparation failed; inspect the typed reason and retry.",
                    code: errorInfo(error, "media.previewUnavailable").code,
                  },
                ],
        });
      return status;
    } finally {
      if (this.encoding?.signal === signal) this.encoding = undefined;
      clearInterval(monitor);
      if (this.controllers.get(jobId) === controller)
        this.controllers.delete(jobId);
      if (work) await rm(work, { recursive: true, force: true });
    }
  }

  protectedAssets(): Set<string> {
    const protectedIds = this.host.catalog.lockedAssetIds();
    addProtectedSources(this.host.project, protectedIds);
    const projectPath = join(this.host.directory, "project.json");
    const info = lstatSync(projectPath);
    if (!info.isFile() || info.isSymbolicLink())
      throw new ApplicationError(
        "proxy.storageUnavailable",
        "Project protection data is unavailable.",
        409,
      );
    const identity = fileIdentity(info);
    if (this.diskProtection?.identity !== identity) {
      const saved = readProxyJson(projectPath, 32 * 1024 ** 2);
      if (!saved)
        throw new ApplicationError(
          "proxy.stale",
          "Saved project protection changed.",
          409,
        );
      const project = validateProject(saved.value);
      if (project.id !== this.host.project.id)
        throw new ApplicationError(
          "proxy.stale",
          "Saved project identity changed.",
          409,
        );
      const ids = new Set<string>();
      addProtectedSources(project, ids);
      this.diskProtection = { identity: saved.identity, ids };
    }
    for (const id of this.diskProtection.ids) protectedIds.add(id);
    return protectedIds;
  }

  async isAvailable(asset: MediaAsset): Promise<boolean> {
    if (this.readyReceipt(asset)) return true;
    if (!asset.proxyUri) return false;
    const uri = portableCacheUri(asset, asset.proxyUri, "proxies");
    const root = join(this.host.directory, "cache/proxies");
    const path = resolve(this.host.directory, uri);
    const rel = relative(root, path);
    if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      return false;
    try {
      this.store.ensure();
      const artifactId = this.store.artifactId(uri);
      if (artifactId) {
        const receipt = this.store.receipt(artifactId)?.receipt;
        if (
          !receipt ||
          receipt.assetId !== asset.id ||
          receipt.sourceHash !== asset.contentHash ||
          receipt.derivationFingerprint !== proxyDerivationFingerprint(asset)
        )
          return false;
        const info = await lstat(path);
        return (
          info.isFile() &&
          !info.isSymbolicLink() &&
          info.size === receipt.output.byteLength
        );
      }
      if (rel.includes(sep)) return false;
      const info = await lstat(path);
      return info.isFile() && !info.isSymbolicLink();
    } catch {
      return false;
    }
  }

  readyReceipt(asset: MediaAsset): ProxyCacheReceipt | undefined {
    return this.findReadyReceipt(asset, this.store.preferred(asset.id));
  }

  private findReadyReceipt(
    asset: MediaAsset,
    preferred: string | undefined,
  ): ProxyCacheReceipt | undefined {
    const candidates = [preferred, this.store.artifactId(asset.proxyUri)];
    for (const id of new Set(candidates)) {
      if (!id) continue;
      const receipt = this.store.receipt(id)?.receipt;
      if (
        !receipt ||
        receipt.assetId !== asset.id ||
        receipt.sourceHash !== asset.contentHash ||
        receipt.derivationFingerprint !== proxyDerivationFingerprint(asset)
      )
        continue;
      try {
        const info = lstatSync(this.store.outputPath(receipt));
        if (
          info.isFile() &&
          !info.isSymbolicLink() &&
          info.size === receipt.output.byteLength
        ) {
          if (
            this.store.verification(id, fileIdentity(info))?.status === "stale"
          )
            continue;
          return receipt;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return undefined;
  }

  /** Register the read under the same SQLite boundary used by cache removal. */
  async acquirePreview(
    asset: MediaAsset,
    signal?: AbortSignal,
  ): Promise<{ uri: string; release: () => void } | undefined> {
    const read = this.host.catalog.withProjectWrite(() => {
      checkAbort(signal);
      const current = this.host.catalog.getAsset(asset.id);
      if (
        !current ||
        proxyInputFingerprint(current) !== proxyInputFingerprint(asset)
      )
        throw new ApplicationError(
          "proxy.stale",
          "The preview source changed.",
          409,
        );
      const receipt = this.readyReceipt(current);
      if (!receipt) {
        const id =
          this.store.preferred(current.id) ??
          this.store.artifactId(current.proxyUri);
        const recorded = id && this.store.receipt(id)?.receipt;
        if (recorded) {
          try {
            if (lstatSync(this.store.outputPath(recorded)).size === 0)
              throw new ApplicationError(
                "media.previewUnavailable",
                "The preview cache is empty or unavailable. Rebuild its preview.",
                404,
              );
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT")
              throw new ApplicationError(
                "media.previewUnavailable",
                "Preview proxy missing: rebuild its cached preview from the original source.",
                404,
              );
            throw error;
          }
        }
        return undefined;
      }
      const release = this.store.reader(receipt.artifactId);
      try {
        const data = this.store.receipt(receipt.artifactId)!;
        return {
          receipt,
          release,
          identity: fileIdentity(lstatSync(this.store.outputPath(receipt))),
          digest: data.digest,
        };
      } catch (error) {
        release();
        throw error;
      }
    });
    if (!read) return undefined;
    try {
      const path = this.store.outputPath(read.receipt);
      const key = proxyDigest([read.identity, read.digest]);
      if (this.streamed.get(read.receipt.artifactId) !== key) {
        const hash = await hashFile(path, signal);
        checkAbort(signal);
        if (
          fileIdentity(lstatSync(path)) !== read.identity ||
          this.store.receipt(read.receipt.artifactId)?.digest !== read.digest
        )
          throw new ApplicationError(
            "proxy.stale",
            "Preview bytes changed during verification.",
            409,
          );
        if (hash !== read.receipt.output.hash) {
          this.store.saveVerification(read.receipt.artifactId, read.identity, {
            status: "stale",
            sourceStatus: "unavailable",
          });
          throw new ApplicationError(
            "media.previewUnavailable",
            "Preview checksum failed; rebuild its managed cache.",
            409,
          );
        }
        if (this.streamed.size >= PROXY_CACHE_LIMITS.inventoryFiles)
          this.streamed.clear();
        this.streamed.set(read.receipt.artifactId, key);
      }
      const current = this.host.catalog.getAsset(asset.id);
      if (
        !current ||
        proxyInputFingerprint(current) !== proxyInputFingerprint(asset)
      )
        throw new ApplicationError(
          "proxy.stale",
          "The preview source changed.",
          409,
        );
      try {
        this.store.touch(read.receipt.artifactId);
      } catch (error) {
        if (
          !["EACCES", "EPERM", "EROFS"].includes(
            String((error as NodeJS.ErrnoException).code),
          )
        )
          throw error;
      }
      return { uri: read.receipt.output.uri, release: read.release };
    } catch (error) {
      read.release();
      throw error;
    }
  }

  async inventory(): Promise<{
    managedBytes: number;
    unmanagedBytes: number;
    temporaryBytes: number;
    complete: boolean;
  }> {
    this.store.ensure();
    let visited = 0;
    let complete = true;
    const scan = async (directory: string, depth: number): Promise<number> => {
      let bytes = 0;
      let dirHandle;
      try {
        dirHandle = await opendir(directory);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return 0;
        }
        complete = false;
        return 0;
      }
      try {
        for await (const entry of dirHandle) {
          if (++visited > PROXY_CACHE_LIMITS.inventoryFiles) {
            complete = false;
            break;
          }
          const path = join(directory, entry.name);
          let info;
          try {
            info = await lstat(path);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              // Disappeared concurrently during active worker temp cleanup or deletion
              continue;
            }
            complete = false;
            continue;
          }
          if (info.isSymbolicLink()) {
            complete = false;
            continue;
          }
          if (info.isFile()) bytes += info.size;
          else if (info.isDirectory() && depth > 0)
            bytes += await scan(path, depth - 1);
          else complete = false;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          complete = false;
        }
      }
      return bytes;
    };
    const managedBytes = await scan(this.store.managed, 0);
    let unmanagedBytes = 0;
    const unmanagedDir = join(this.host.directory, "cache/proxies");
    let unmanagedHandle;
    try {
      unmanagedHandle = await opendir(unmanagedDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        complete = false;
      }
    }
    if (unmanagedHandle) {
      try {
        for await (const entry of unmanagedHandle) {
          if (entry.name === "managed") continue;
          if (++visited > PROXY_CACHE_LIMITS.inventoryFiles) {
            complete = false;
            break;
          }
          let info;
          try {
            info = await lstat(join(unmanagedDir, entry.name));
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") {
              continue;
            }
            complete = false;
            continue;
          }
          if (info.isSymbolicLink() || !info.isFile()) {
            complete = false;
            continue;
          }
          unmanagedBytes += info.size;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          complete = false;
        }
      }
    }
    const temporaryBytes = await scan(this.store.work, 3);
    return { managedBytes, unmanagedBytes, temporaryBytes, complete };
  }

  private sourceEntry(
    asset: MediaAsset,
    job?: Pick<Job, "id" | "status"> & { cancelRequested: boolean },
  ): ProxySourceState {
    let status: ProxyCacheHealth["entries"][number]["status"] =
      job && ["queued", "running", "failed", "cancelled"].includes(job.status)
        ? (job.status as ProxyCacheHealth["entries"][number]["status"])
        : "missing";
    if (job?.status === "running" && job.cancelRequested) status = "cancelling";
    let bytes: number | undefined;
    let verification: "recorded" | "checked" | "unchecked" = "unchecked";
    if (!["queued", "running"].includes(job?.status ?? "")) {
      try {
        // Use one preference snapshot for this status and its fallback.
        const preferred = this.store.preferred(asset.id);
        const ready = this.findReadyReceipt(asset, preferred);
        if (ready) {
          status = "ready";
          bytes = ready.output.byteLength;
          const identity = fileIdentity(
            lstatSync(this.store.outputPath(ready)),
          );
          verification =
            this.store.verification(ready.artifactId, identity)?.status ===
            "verified"
              ? "checked"
              : "recorded";
        } else {
          const id = preferred ?? this.store.artifactId(asset.proxyUri);
          if (!id) status = asset.proxyUri ? "legacy" : status;
          else {
            const receipt = this.store.receipt(id)?.receipt;
            if (!receipt) status = "unavailable";
            else {
              const info = lstatSync(this.store.outputPath(receipt));
              status =
                receipt.derivationFingerprint !==
                  proxyDerivationFingerprint(asset) ||
                this.store.verification(id, fileIdentity(info))?.status ===
                  "stale" ||
                info.size !== receipt.output.byteLength
                  ? "stale"
                  : "unavailable";
            }
          }
        }
      } catch (error) {
        status =
          (error as NodeJS.ErrnoException).code === "ENOENT"
            ? "missing"
            : "unavailable";
      }
    }
    return { assetId: asset.id, status, bytes, jobId: job?.id, verification };
  }

  // The inspector can target a source beyond the current Library page. Reuse
  // the same receipt and stale-file checks without enumerating the cache.
  sourceState(input: { projectId: string; assetId: string }): ProxySourceState {
    strict(input, ["projectId", "assetId"]);
    this.project(input.projectId);
    boundedId(input.assetId);
    const asset = this.checkedAsset(input.assetId);
    const job = this.host.catalog.latestProxyJobs([asset.id]).get(asset.id);
    return this.sourceEntry(asset, job);
  }

  async health(input: {
    projectId: string;
    offset?: number;
    limit?: number;
  }): Promise<ProxyCacheHealth> {
    strict(input, ["projectId", "offset", "limit"]);
    this.project(input.projectId);
    const offset = input.offset ?? 0;
    const limit = input.limit ?? PROXY_CACHE_LIMITS.pageSize;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > PROXY_CACHE_LIMITS.pageSize
    )
      invalid("Invalid proxy health page.");
    const inventory = await this.inventory();
    const protectedIds = this.protectedAssets();
    const videoCount = this.host.catalog.countAssets({ mediaType: "video" });
    const audioCount = this.host.catalog.countAssets({ mediaType: "audio" });
    const assets =
      offset < videoCount
        ? this.host.catalog.listAssets({
            mediaType: "video",
            offset,
            limit: Math.min(limit, videoCount - offset),
            order: "name",
          })
        : [];
    if (
      assets.length < limit &&
      offset + assets.length >= videoCount &&
      audioCount > Math.max(0, offset - videoCount)
    )
      assets.push(
        ...this.host.catalog.listAssets({
          mediaType: "audio",
          offset: Math.max(0, offset - videoCount),
          limit: limit - assets.length,
          order: "name",
        }),
      );
    const entries: ProxyCacheHealth["entries"] = [];
    const latest = this.host.catalog.latestProxyJobs(
      assets.map((asset) => asset.id),
    );
    for (const asset of assets) {
      if (!["video", "audio"].includes(asset.mediaType)) continue;
      const job = latest.get(asset.id);
      entries.push({
        ...this.sourceEntry(asset, job),
        name: asset.name,
        protected: protectedIds.has(asset.id),
      });
    }
    const queued = this.host.catalog.listJobs({
      type: "proxy",
      statuses: ["queued"],
      limit: 129,
    }).length;
    const total = videoCount + audioCount;
    return {
      version: 1,
      projectId: input.projectId,
      policy: this.store.policy(),
      managedBytes: inventory.managedBytes,
      unmanagedBytes: inventory.unmanagedBytes,
      temporaryBytes: inventory.temporaryBytes,
      inventoryComplete: inventory.complete,
      running:
        this.isRunning ||
        this.host.catalog.listJobs({
          type: "proxy",
          statuses: ["running"],
          limit: 1,
        }).length > 0,
      queued,
      recovery: this.recoveryInfo(),
      entries,
      total,
      offset,
      hasNext: offset + assets.length < total,
    };
  }
}
