import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateSampleMedia } from "../../../fixtures/sample-media/generate.mjs";
import { hashFile, runProcess } from "@openfilm/media";
import { OpenFilmApplication } from "../src/index";

let directory: string;
let sources: string;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "openfilm-application-"));
  sources = join(directory, "originals");
  await generateSampleMedia(sources);
  await writeFile(join(sources, "bad.mp4"), "corrupt movie");
});
afterAll(async () => {
  await rm(directory, { recursive: true, force: true });
});

describe("offline application workflow", () => {
  it("isolates malformed files, resumes idempotently, renders, exports and reopens durable edits", async () => {
    const paths = [
      "01-photo.png",
      "02-photo-copy.png",
      "03-evening.png",
      "04-motion.mp4",
      "05-tone.wav",
    ];
    const hashes = await Promise.all(
      paths.map((path) => hashFile(join(sources, path))),
    );
    let app = await OpenFilmApplication.create(
      join(directory, "film.openfilm"),
      "Generated memories",
    );
    app.project.settings = { width: 320, height: 180, frameRate: 24 };
    const observations: string[] = [];
    const imported = await app.importFolder(sources, {
      onProgress: (job) => {
        observations.push(job.status);
        job.status = "failed";
      },
    });
    expect(imported.imported, JSON.stringify(imported.job.errors)).toBe(5);
    expect(imported.failed).toBe(1);
    expect(imported.job.status).toBe("completed");
    expect(imported.job.errors?.[0]?.stage).toBe("inspect");
    expect(observations).toContain("running");
    const image = app.catalog
      .listAssets()
      .find((asset) => asset.name === "01-photo.png")!;
    const video = app.catalog
      .listAssets()
      .find((asset) => asset.mediaType === "video")!;
    expect(image.uri).toContain("/originals/");
    expect(image.thumbnailUri).toMatch(/^cache\/thumbnails\//);
    expect(
      await readFile(join(app.directory, image.thumbnailUri!)),
    ).not.toHaveLength(0);
    expect(video.proxyUri).toMatch(/^cache\/proxies\//);
    expect(
      await readFile(join(app.directory, video.proxyUri!)),
    ).not.toHaveLength(0);
    app.catalog.updateAsset(image.id, {
      rating: 5,
      state: { favorite: true, locked: true },
      tags: ["memory"],
    });
    const repeated = await app.importFolder(sources);
    expect(repeated.skipped).toBe(5);
    expect(repeated.imported).toBe(0);
    expect(repeated.failed).toBe(1);
    const analyzed = app.analyze();
    expect(analyzed.events.length).toBeGreaterThan(0);
    expect(
      analyzed.duplicates.some(
        (group) => group.kind === "exact" && group.assetIds.includes(image.id),
      ),
    ).toBe(true);
    const story = app.generateStory({
      title: "First chapter",
      targetDuration: 4,
      maxDuration: 4,
    });
    const composition = app.compose(story.id);
    expect(composition.duration).toBeLessThanOrEqual(4);
    const renderProgress: number[] = [];
    const preview = await app.render(composition.id, {
      onProgress: (progress) => renderProgress.push(progress),
    });
    expect(renderProgress.length).toBeGreaterThan(0);
    expect(
      renderProgress.every(
        (progress, index) =>
          progress >= 0 &&
          progress <= 0.99 &&
          (index === 0 || progress >= renderProgress[index - 1]!),
      ),
    ).toBe(true);
    const probe = await runProcess("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "json",
      preview,
    ]);
    const duration = Number(
      (JSON.parse(probe.stdout.toString()) as { format: { duration: string } })
        .format.duration,
    );
    expect(duration).toBeLessThanOrEqual(4.05);
    expect(duration).toBeCloseTo(composition.duration, 1);
    const exported = await app.export("otio", composition.id);
    expect(await readFile(exported, "utf8")).toContain("Timeline.1");
    expect(
      await Promise.all(paths.map((path) => hashFile(join(sources, path)))),
    ).toEqual(hashes);
    app.close();
    app = await OpenFilmApplication.open(join(directory, "film.openfilm"));
    expect(app.project.stories[0]?.title).toBe("First chapter");
    expect(app.project.timelines[0]?.id).toBe(composition.id);
    expect(app.catalog.getAsset(image.id)?.state.locked).toBe(true);
    expect(app.catalog.getAsset(image.id)?.rating).toBe(5);
    expect(
      app.catalog
        .listJobs()
        .some((job) => job.status === "completed" && job.type === "render"),
    ).toBe(true);
    expect(
      app.catalog
        .listJobs()
        .find((job) => job.status === "completed" && job.type === "render")
        ?.progress,
    ).toBe(1);
    app.close();
  }, 60000);

  it("persists cancellation and protects nonproject content", async () => {
    await expect(
      OpenFilmApplication.create(sources, "Overwrite"),
    ).rejects.toThrow("not empty");
    const app = await OpenFilmApplication.create(
      join(directory, "cancelled.openfilm"),
      "Cancelled import",
    );
    const controller = new AbortController();
    const cancelled = await app.importFolder(sources, {
      jobId: "known-job",
      signal: controller.signal,
      onProgress: (job) => {
        if (job.status === "running") controller.abort();
      },
    });
    expect(cancelled.job.status).toBe("cancelled");
    expect(app.catalog.countAssets()).toBe(0);
    expect(app.catalog.listJobs()[0]?.id).toBe("known-job");
    app.close();
    const reopened = await OpenFilmApplication.open(
      join(directory, "cancelled.openfilm"),
    );
    expect(reopened.catalog.listJobs()[0]?.status).toBe("cancelled");
    reopened.close();
  });

  it("cancels an import with work in flight and resumes completed cache stages", async () => {
    const app = await OpenFilmApplication.create(
      join(directory, "midway.openfilm"),
      "Midway",
    );
    const controller = new AbortController();
    const cancelled = await app.importFolder(sources, {
      signal: controller.signal,
      onProgress: (job) => {
        if (job.status === "running" && (job.progress ?? 0) > 0)
          controller.abort();
      },
    });
    expect(cancelled.job.status).toBe("cancelled");
    expect(cancelled.imported).toBeLessThan(5);
    const thumbnailFiles = await readdir(
      join(app.directory, "cache", "thumbnails"),
    );
    expect(thumbnailFiles.some((name) => name.includes("partial"))).toBe(false);
    const resumed = await app.importFolder(sources);
    expect(resumed.job.status).toBe("completed");
    expect(resumed.imported + resumed.skipped).toBe(5);
    expect(app.catalog.countAssets()).toBe(5);
    app.close();
  });

  it("reindexes externally changed media while preserving ratings and identity", async () => {
    const source = join(directory, "changing");
    await mkdir(source);
    const path = join(source, "photo.png");
    await copyFile(join(sources, "01-photo.png"), path);
    const app = await OpenFilmApplication.create(
      join(directory, "changing.openfilm"),
      "Changing",
    );
    await app.importFolder(source);
    const original = app.catalog.listAssets()[0]!;
    app.catalog.updateAsset(original.id, {
      rating: 4,
      state: { favorite: true },
      tags: ["retain"],
    });
    await copyFile(join(sources, "03-evening.png"), path);
    const hash = await hashFile(path);
    const imported = await app.importFolder(source);
    expect(imported.imported).toBe(1);
    const changed = app.catalog.getAsset(original.id)!;
    expect(changed.contentHash).toBe(hash);
    expect(changed.contentHash).not.toBe(original.contentHash);
    expect(changed.rating).toBe(4);
    expect(changed.state.favorite).toBe(true);
    expect(changed.tags).toEqual(["retain"]);
    expect(changed.thumbnailUri).not.toBe(original.thumbnailUri);
    expect(await hashFile(path)).toBe(hash);
    app.close();
  });
  it.each(["current", "stale"] as const)(
    "preserves the catalog binding when a keyed video is replaced by audio at the same path in a %s session",
    async (session) => {
      const path = join(directory, `keyed-${session}.mp4`);
      await copyFile(join(sources, "04-motion.mp4"), path);
      const app = await OpenFilmApplication.create(
        join(directory, `keyed-${session}.openfilm`),
        "Keyed video",
      );
      let stale: OpenFilmApplication | undefined;
      try {
        expect(
          (await app.importFiles([path], { proxies: false })).imported,
        ).toBe(1);
        const source = app.catalog.listAssets()[0]!;
        if (session === "stale")
          stale = await OpenFilmApplication.open(app.directory);
        app.project.schemaVersion = "1.5.0";
        app.project.stories.push({ id: "story", title: "Story", beats: [] });
        app.project.timelines.push({
          id: "cut",
          storyId: "story",
          duration: 1,
          tracks: [
            {
              id: "track",
              type: "video",
              clips: [
                {
                  id: "clip",
                  assetId: source.id,
                  timelineStart: 0,
                  timelineDuration: 1,
                  chromaKey: {
                    version: 1,
                    color: "#00ff00",
                    similarity: 0.1,
                    blend: 0.05,
                  },
                },
              ],
            },
          ],
        });
        await app.save();
        await copyFile(join(sources, "05-tone.wav"), path);
        const result = await (stale ?? app).importFiles([path], {
          proxies: false,
        });
        expect(result.imported).toBe(0);
        if (stale) {
          // The final workspace save also sees the changed project baseline.
          expect(result.job.status).toBe("failed");
          expect(result.job.errors?.at(-1)?.code).toBe("story.planConflict");
        } else expect(result.failed).toBe(1);
        expect(result.job.errors?.[0]?.stage).toBe("index");
        expect(result.job.errors?.[0]?.message).toMatch(/flat video source/);
        expect(app.catalog.getAsset(source.id)).toEqual(source);
      } finally {
        stale?.close();
        app.close();
      }
      const reopened = await OpenFilmApplication.open(app.directory);
      try {
        expect(
          reopened.project.timelines[0]!.tracks[0]!.clips[0]!.chromaKey?.color,
        ).toBe("#00ff00");
      } finally {
        reopened.close();
      }
    },
  );
  it("exports media used only by a title track without adding it to render assets", async () => {
    const app = await OpenFilmApplication.create(
      join(directory, "title-track.openfilm"),
      "Title track export",
    );
    try {
      await app.importFolder(sources);
      const assets = app.catalog.listAssets({ limit: 100 });
      const image = assets.find((asset) => asset.name === "01-photo.png")!;
      const video = assets.find((asset) => asset.name === "04-motion.mp4")!;
      app.project.stories.push({
        id: "title-story",
        title: "Title story",
        beats: [{ id: "title-beat", title: "Opening" }],
      });
      app.project.timelines.push({
        id: "title-only-export",
        storyId: "title-story",
        duration: 4,
        tracks: [
          {
            id: "picture",
            type: "video",
            clips: [
              {
                id: "picture-clip",
                assetId: video.id,
                sourceIn: 0,
                sourceOut: 3,
                timelineStart: 0,
                timelineDuration: 3,
              },
            ],
          },
          {
            id: "titles",
            type: "titles",
            clips: [
              {
                id: "title-clip",
                assetId: image.id,
                timelineStart: 1,
                timelineDuration: 1,
                title: "Opening",
              },
            ],
          },
        ],
      });
      const path = await app.export("otio", "title-only-export");
      const exported = JSON.parse(await readFile(path, "utf8"));
      expect(JSON.stringify(exported)).toContain(image.uri);
      expect(exported.tracks.children).toHaveLength(2);
    } finally {
      app.close();
    }
  }, 60000);
});
