// SPDX-License-Identifier: Apache-2.0
import type { ChildProcess } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { expect, it, onTestFinished, vi } from "vitest";
import { silenceAuditionFixture } from "../fixtures/silence-audition.js";

async function waitingAudition() {
  const root = await mkdtemp(join(tmpdir(), "openfilm-audition-cancel-"));
  const { app } = await silenceAuditionFixture(root, 48000);
  onTestFinished(async () => {
    vi.restoreAllMocks();
    app.close();
    await rm(root, { recursive: true, force: true });
  });
  const { job } = await app.silenceJobs.create({
    projectId: app.project.id,
    requestId: "analysis",
    assetId: "voice",
    compositionId: "timeline",
  });
  await app.silenceJobs.run(job.id);
  const { review } = await app.silenceJobs.getReview(job.id);
  return { app, jobId: job.id, input: { ...review, requestId: "audition" } };
}

it.each(["freshness", "verification"] as const)(
  "cancels during %s source verification before renderer entry",
  async (stage) => {
    const { app, jobId, input } = await waitingAudition();
    const before = await readFile(join(app.directory, "project.json"));
    const controller = new AbortController();
    let entered!: () => void;
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const wait = (signal?: AbortSignal): Promise<never> => {
      expect(signal).toBe(controller.signal);
      entered();
      return new Promise((_, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason), {
          once: true,
        });
      });
    };
    if (stage === "freshness")
      vi.spyOn(app.intelligence, "sourceIdentity").mockImplementationOnce(
        (_id, options) => wait(options?.signal),
      );
    else
      vi.spyOn(app.silence, "verifyReviewedProposal").mockImplementationOnce(
        (_id, _proposal, _composition, _revision, signal) => wait(signal),
      );
    const render = vi.spyOn(app.recordAudioPreview, "prepare");
    const task = app.silenceJobs.audition(jobId, input, controller.signal);
    const rejected = expect(task).rejects.toMatchObject({
      name: "AbortError",
    });
    await ready;
    controller.abort();
    await rejected;
    expect(render).not.toHaveBeenCalled();
    expect(await readFile(join(app.directory, "project.json"))).toEqual(before);
  },
);

it.each(["before", "after"] as const)(
  "reaps the actual FFmpeg %s mix on cancellation and retries the same Review",
  async (phase) => {
    const { app, jobId, input } = await waitingAudition();
    const disk = await readFile(join(app.directory, "project.json"));
    const controller = new AbortController();
    let mixes = 0;
    let encoder: ChildProcess | undefined;
    let closed = false;
    // Observe the real child without replacing spawn or racing a timer.
    const children = channel("child_process");
    const observe = (message: unknown) => {
      const { process: child } = message as { process: ChildProcess };
      child.once("spawn", () => {
        if (
          !child.spawnargs.includes("pcm_s24le") ||
          basename(child.spawnargs.at(-1) ?? "") !== "mix.wav" ||
          ++mixes !== (phase === "before" ? 1 : 2)
        )
          return;
        encoder = child;
        child.once("close", () => {
          closed = true;
        });
        controller.abort();
      });
    };
    children.subscribe(observe);
    try {
      await expect(
        app.silenceJobs.audition(jobId, input, controller.signal),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      children.unsubscribe(observe);
    }
    expect(encoder?.pid).toBeGreaterThan(0);
    expect(encoder?.killed).toBe(true);
    expect(closed).toBe(true);
    const cache = join(app.directory, "cache", "record-audio");
    expect(await readdir(join(cache, "work"))).toEqual([]);
    expect(await readdir(join(cache, "ready"))).toEqual([]);
    expect(await readdir(cache)).not.toContain("prepare.lock");
    expect(app.silenceJobs.hasPendingAudition(jobId, input)).toBe(false);
    expect(await app.silenceJobs.getReview(jobId)).toMatchObject({
      job: { status: "waiting-review" },
      freshness: "current",
      review: { reviewId: input.reviewId },
    });
    const result = await app.silenceJobs.audition(jobId, input);
    for (const { id } of [result.before, result.after])
      expect(await app.recordAudioPreview.read(id, 0, 1)).toHaveLength(6);
    expect(await readFile(join(app.directory, "project.json"))).toEqual(disk);
  },
);

it("stops waiting for an identical audition without cancelling the original mixes", async () => {
  const { app, jobId, input } = await waitingAudition();
  const controller = new AbortController();
  const prepare = vi.spyOn(app.recordAudioPreview, "prepare");
  const owner = app.silenceJobs.audition(jobId, input);
  let cancellation: unknown;
  const waiter = app.silenceJobs
    .audition(jobId, input, controller.signal)
    .catch((error: unknown) => {
      cancellation = error;
    });
  controller.abort();
  // Let the rejection drain while the owner is still loading its Review.
  await setImmediate();
  const early = cancellation;
  const result = await owner;
  await waiter;
  expect(early).toMatchObject({ name: "AbortError" });
  expect(await app.silenceJobs.audition(jobId, input)).toEqual(result);
  expect(prepare).toHaveBeenCalledTimes(2);
});

it.each(["before", "after"] as const)(
  "honours cancellation during the cached %s check without discarding either mix",
  async (phase) => {
    const { app, jobId, input } = await waitingAudition();
    const result = await app.silenceJobs.audition(jobId, input);
    const controller = new AbortController();
    const prepare = vi.spyOn(app.recordAudioPreview, "prepare");
    const read = app.recordAudioPreview.read.bind(app.recordAudioPreview);
    const checks = vi
      .spyOn(app.recordAudioPreview, "read")
      .mockImplementation(async (...args) => {
        const bytes = await read(...args);
        if (args[0] === result[phase].id) controller.abort();
        return bytes;
      });
    await expect(
      app.silenceJobs.audition(jobId, input, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    if (phase === "before") expect(checks).toHaveBeenCalledTimes(1);
    checks.mockRestore();
    expect(await app.silenceJobs.audition(jobId, input)).toEqual(result);
    expect(prepare).not.toHaveBeenCalled();
  },
);
