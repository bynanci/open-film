import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import type {
  Composition,
  Job,
  MediaAsset,
  OpenFilmProject,
  ProjectContentLocale,
  SceneAnalysis,
  TimelineMarker,
  TranscriptDocument,
  WaveformData,
} from "@openfilm/core";
import { runProcess } from "@openfilm/media";
import { OpenFilmApplication } from "@openfilm/application";
import { formatDuration } from "../../apps/desktop/src/i18n/format";
import axe from "axe-core";
import {
  chooseImportFolder,
  createFilm,
  initialLocale,
  navigate,
  openFilm,
  uiText,
} from "./ui-helpers.js";

const base = "http://127.0.0.1:4310/api";
const videoName = "01-spoken-memory.mp4";
const sizes = [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 1024, height: 768 },
];
let root: string;
let mediaDirectory: string;
const originalHashes = new Map<string, string>();

type Intelligence = {
  sourceHash: string;
  transcript?: TranscriptDocument;
  transcriptTotal: number;
  waveform?: WaveformData;
  scenes?: SceneAnalysis;
  markers: TimelineMarker[];
};

test.use({ actionTimeout: 15_000, viewport: sizes[0] });
test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openfilm-precision-browser-"));
  mediaDirectory = join(root, "Synthetic memories 回憶 & #1");
  await mkdir(mediaDirectory);
  const ffmpeg = (args: string[]) =>
    runProcess("ffmpeg", [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-threads",
      "1",
      ...args,
    ]);
  // Original procedural imagery and synthesized speech/tones. This recording is
  // not a recognition benchmark: the explicit server test runner returns fixed
  // text and scaled word timing, while import/FFmpeg/jobs/storage/UI remain real.
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=320x180:r=24:d=4",
    "-f",
    "lavfi",
    "-i",
    "color=c=white:s=320x180:r=24:d=4",
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=320x180:r=24:d=4",
    "-f",
    "lavfi",
    "-i",
    "flite=text='Our favorite memory starts here. We will remember this day.':voice=slt,apad=whole_dur=12",
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]",
    "-map",
    "[v]",
    "-map",
    "3:a",
    "-t",
    "12",
    "-c:v",
    "libx264",
    "-threads",
    "1",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-movflags",
    "+faststart",
    "-y",
    join(mediaDirectory, videoName),
  ]);
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=0x246a75:s=320x180,drawbox=x=40:y=30:w=100:h=120:color=0xf7c88b:t=fill",
    "-frames:v",
    "1",
    "-threads",
    "1",
    "-update",
    "1",
    "-y",
    join(mediaDirectory, "02-memory.png"),
  ]);
  await ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=3",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=660:sample_rate=48000:duration=3",
    "-filter_complex",
    "[0:a][1:a]concat=n=2:v=0:a=1[a]",
    "-map",
    "[a]",
    "-c:a",
    "pcm_s16le",
    "-y",
    join(mediaDirectory, "03-procedural-music.wav"),
  ]);
  for (const name of [videoName, "02-memory.png", "03-procedural-music.wav"])
    originalHashes.set(
      name,
      createHash("sha256")
        .update(await readFile(join(mediaDirectory, name)))
        .digest("hex"),
    );
});
test.beforeEach(async ({ request }) => {
  await closeProject(request);
});
test.afterEach(async ({ page, request }) => {
  // Settle fixture reads and stop polling before closing their backing project.
  await page.unrouteAll({ behavior: "wait" });
  await page.close();
  await closeProject(request);
});
test.afterAll(async ({ request }) => {
  await closeProject(request);
  if (root) await rm(root, { recursive: true, force: true });
});

async function closeProject(request: APIRequestContext) {
  const closed = await request.post(`${base}/project/close`, { data: {} });
  if (closed.ok()) return;
  expect(closed.status()).toBe(409);
  const response = await request.get(`${base}/jobs`);
  expect(response.ok()).toBe(true);
  const active = ((await response.json()).jobs as Job[]).filter(
    (job) => job.status === "queued" || job.status === "running",
  );
  await Promise.all(
    active.map(async (job) => {
      const cancelled = await request.post(
        `${base}/jobs/${encodeURIComponent(job.id)}/cancel`,
        { data: {} },
      );
      // A job can finish between listing and cancellation.
      expect([200, 409]).toContain(cancelled.status());
    }),
  );
  await expect
    .poll(
      async () => {
        const jobs = await request.get(`${base}/jobs`);
        expect(jobs.ok()).toBe(true);
        return ((await jobs.json()).jobs as Job[]).filter(
          (job) => job.status === "queued" || job.status === "running",
        ).length;
      },
      { timeout: 30_000 },
    )
    .toBe(0);
  // Durable terminal status can precede release of the server's active guard.
  await expect
    .poll(
      async () =>
        (await request.post(`${base}/project/close`, { data: {} })).status(),
      { timeout: 30_000 },
    )
    .toBe(200);
}

async function project(request: APIRequestContext): Promise<OpenFilmProject> {
  const response = await request.get(`${base}/project`);
  expect(response.ok()).toBe(true);
  return (await response.json()).project;
}
async function intelligence(
  request: APIRequestContext,
  assetId: string,
): Promise<Intelligence> {
  const response = await request.get(
    `${base}/assets/${assetId}/intelligence?limit=100`,
  );
  expect(response.ok()).toBe(true);
  return response.json();
}
async function composition(request: APIRequestContext): Promise<Composition> {
  return (await project(request)).timelines.at(-1) as Composition;
}
const allClips = (cut: Composition) =>
  cut.tracks.flatMap((track) => track.clips);
const clipById = (cut: Composition, id: string) =>
  allClips(cut).find((clip) => clip.id === id)!;
const text = (locale: ProjectContentLocale, key: string) => uiText(locale, key);

async function saved(page: Page, locale: ProjectContentLocale) {
  await expect(page.locator(".editor-save-state")).toHaveText(
    text(locale, "editor.save.saved"),
  );
}
async function applySourceRange(page: Page, locale: ProjectContentLocale) {
  await page
    .getByRole("button", {
      name: text(locale, "precision.applyRange"),
      exact: true,
    })
    .click();
  await saved(page, locale);
}
async function mode(
  page: Page,
  locale: ProjectContentLocale,
  value: "story" | "precision",
) {
  await page
    .getByRole("group", {
      name: text(locale, "precision.modeLabel"),
      exact: true,
    })
    .getByRole("button", {
      name: text(locale, `precision.${value}Mode`),
      exact: true,
    })
    .click();
}
async function createSourceFilm(
  page: Page,
  request: APIRequestContext,
  locale: ProjectContentLocale,
  suffix = "",
) {
  await initialLocale(page, locale);
  await page.goto("/");
  const path = join(root, `${locale}-precision${suffix}.openfilm`);
  await createFilm(
    page,
    {
      title: `${locale} precision memories`,
      path,
      contentLocale: locale,
      templateId: locale === "en-US" ? "proposal-film" : "blank",
      targetDuration: 18,
      maxDuration: 30,
    },
    locale,
  );
  await chooseImportFolder(page, mediaDirectory, locale);
  await expect(
    page.getByText(text(locale, "app.activity.import.complete"), {
      exact: true,
    }),
  ).toBeVisible({ timeout: 60_000 });
  const assetsResponse = await request.get(`${base}/assets?limit=100`);
  expect(assetsResponse.ok()).toBe(true);
  const assets = (await assetsResponse.json()).assets as MediaAsset[];
  expect(assets).toHaveLength(3);
  const video = assets.find((asset) => asset.name === videoName)!;
  const audio = assets.find((asset) => asset.mediaType === "audio")!;
  await navigate(page, "story", locale);
  await page
    .getByRole("button", {
      name: text(locale, "app.story.createFirst"),
      exact: true,
    })
    .click();
  await page
    .getByLabel(text(locale, "app.story.title"), { exact: true })
    .fill("Keep these words / この言葉を残す");
  // A click dispatches the handler without awaiting its asynchronous creation.
  // Wait for both the durable response and the rendered story before the
  // independent API context reads project state for the Precision fixture.
  const storyCreated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/stories" &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: text(locale, "app.story.plan"), exact: true })
    .click();
  expect((await storyCreated).status()).toBe(201);
  await page.getByTestId("perspective-tab-outline").click();
  await expect(page.locator(".beat-list button").first()).toBeVisible();
  const story = (await project(request)).stories[0]!;
  for (const asset of [video, audio]) {
    const beatIndex = story.beats.findIndex((beat) =>
      beat.candidateAssetIds?.includes(asset.id),
    );
    expect(beatIndex).toBeGreaterThanOrEqual(0);
    await page.locator(".beat-list button").nth(beatIndex).click();
    await page
      .getByRole("button", {
        name: uiText(locale, "media.card.select", { name: asset.name }),
        exact: true,
      })
      .click();
    await page
      .getByRole("button", {
        name: text(locale, "app.story.saveBeat"),
        exact: true,
      })
      .click();
    await expect
      .poll(
        async () =>
          (await project(request)).stories[0]!.beats[beatIndex]!
            .selectedAssetIds,
      )
      .toContain(asset.id);
  }
  await page
    .getByRole("button", {
      name: text(locale, "app.story.compose"),
      exact: true,
    })
    .click();
  await saved(page, locale);
  const cut = await composition(request);
  expect(
    new Set(
      allClips(cut).map(
        (entry) =>
          assets.find((asset) => asset.id === entry.assetId)?.mediaType,
      ),
    ),
  ).toEqual(new Set(["video", "image", "audio"]));
  const clip = allClips(cut).find((entry) => entry.assetId === video.id)!;
  const audioClip = allClips(cut).find((entry) => entry.assetId === audio.id)!;
  expect(clip).toBeDefined();
  expect(audioClip).toBeDefined();
  await mode(page, locale, "precision");
  await page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"))
    .selectOption(clip.id);
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  await expect
    .poll(() =>
      preview.evaluate((node) => (node as HTMLVideoElement).readyState),
    )
    .toBeGreaterThanOrEqual(1);
  return { path, video, clip, audioClip };
}
async function analyze(
  page: Page,
  request: APIRequestContext,
  locale: ProjectContentLocale,
  assetId: string,
  operation: "transcribe" | "waveform" | "scenes",
  whileRunning?: (jobId: string) => Promise<void>,
) {
  const key = {
    transcribe: "transcribe",
    waveform: "analyzeWaveform",
    scenes: "detectScenes",
  }[operation];
  const responseEvent = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/assets/${assetId}/intelligence` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("region", {
      name: text(locale, "precision.analysis"),
      exact: true,
    })
    .getByRole("button", {
      name: text(locale, `precision.${key}`),
      exact: true,
    })
    .click();
  const response = await responseEvent;
  expect(response.status()).toBe(202);
  const jobId = (await response.json()).job.id as string;
  if (whileRunning) await whileRunning(jobId);
  let result: Job | undefined;
  await expect
    .poll(
      async () => {
        const jobsResponse = await request.get(`${base}/jobs`);
        expect(jobsResponse.ok()).toBe(true);
        result = ((await jobsResponse.json()).jobs as Job[]).find(
          (job) => job.id === jobId,
        );
        return result?.status;
      },
      { timeout: 30_000 },
    )
    .toBe("completed");
  expect(result!.errors).toBeUndefined();
  await expect(
    page.locator(`.precision-job[data-job-id="${jobId}"]`),
  ).toContainText(text(locale, "precision.jobStatus.completed"));
  return result!;
}
async function analysisPanel(page: Page, locale: ProjectContentLocale) {
  await page
    .locator(".precision-panel-tabs")
    .getByRole("button", {
      name: text(locale, "precision.analysis"),
      exact: true,
    })
    .click();
  await expect(
    page.getByText(text(locale, "precision.modelReady"), { exact: true }),
  ).toBeVisible();
  await page
    .getByLabel(text(locale, "precision.execution"))
    .selectOption("cpu");
}
async function screenChecks(
  page: Page,
  locale: ProjectContentLocale | "en-XA",
) {
  for (const size of sizes) {
    await page.setViewportSize(size);
    await page.evaluate(() => window.scrollTo(0, 0));
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(size.width);
    await expect(page.locator(".precision-player-region")).toBeInViewport({
      ratio: 1,
    });
    await expect(page.locator(".precision-panel-tabs")).toBeInViewport({
      ratio: 1,
    });
    await expect(page.locator(".precision-panel")).toBeVisible();
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(
      /(?:^|\s)(?:precision|app|editor|media)\.[a-zA-Z][\w.-]+\b|\bundefined\b/u,
    );
    if (size.width === 1280) {
      await page.addScriptTag({ content: axe.source });
      const violations = await page.evaluate(async () => {
        const checker = (window as unknown as { axe: typeof axe }).axe;
        const result = await checker.run(document, {
          runOnly: {
            type: "tag",
            values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        });
        return result.violations.map((rule) => ({
          id: rule.id,
          help: rule.help,
          nodes: rule.nodes.map((node) => ({
            target: node.target,
            reason: node.failureSummary,
          })),
        }));
      });
      expect(violations, `${locale} precision accessibility`).toEqual([]);
    }
    await page.screenshot({
      path: test
        .info()
        .outputPath(`${locale}-precision-${size.width}x${size.height}.png`),
      fullPage: true,
    });
  }
  await page.setViewportSize(sizes[0]!);
}
async function seekWord(
  page: Page,
  locale: ProjectContentLocale,
  index: number,
  expected: number,
) {
  await page
    .locator(".precision-panel-tabs")
    .getByRole("button", {
      name: text(locale, "precision.transcript"),
      exact: true,
    })
    .click();
  await page.locator(".precision-words button").nth(index).click();
  await expect
    .poll(() =>
      page
        .getByLabel(text(locale, "precision.sourcePreview"), { exact: true })
        .evaluate((node) => (node as HTMLMediaElement).currentTime),
    )
    .toBeCloseTo(expected, 2);
}

async function seekSource(
  page: Page,
  locale: ProjectContentLocale,
  sourceTime: number,
) {
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  await preview.evaluate((node, at) => {
    const media = node as HTMLMediaElement;
    media.pause();
    media.currentTime = at;
  }, sourceTime);
  await expect
    .poll(() =>
      preview.evaluate((node) => (node as HTMLMediaElement).currentTime),
    )
    .toBeCloseTo(sourceTime, 4);
}

test("staged Source marks require one Apply transaction, one Undo, reject stale marks and reopen only accepted range", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { path, clip } = await createSourceFilm(
    page,
    request,
    locale,
    "-staged",
  );
  const before = await composition(request);
  const writes: unknown[] = [];
  page.on("request", (event) => {
    if (
      event.method() === "POST" &&
      new URL(event.url()).pathname === `/api/compositions/${before.id}/edit`
    )
      writes.push(event.postDataJSON());
  });
  const input = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  const apply = page.getByRole("button", {
    name: text(locale, "precision.applyRange"),
    exact: true,
  });
  const reset = page.getByRole("button", {
    name: text(locale, "precision.resetRange"),
    exact: true,
  });
  const waveform = page.locator(".precision-waveform");
  await expect(input).toBeEnabled();
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  const timecode = page.getByRole("textbox", {
    name: text(locale, "precision.sourceElapsed"),
    exact: true,
  });
  await timecode.fill("00:99:00:00");
  await timecode.press("Enter");
  await expect(timecode).toHaveAttribute("aria-invalid", "true");
  await timecode.press("Escape");
  await expect(timecode).toHaveAttribute("aria-invalid", "false");
  await timecode.fill("00:00:01:00");
  await timecode.press("Enter");
  await expect
    .poll(() =>
      preview.evaluate((node) => (node as HTMLMediaElement).currentTime),
    )
    .toBeCloseTo(1, 4);
  await waveform.press("l");
  await waveform.press("l");
  await waveform.press("l");
  await expect
    .poll(() =>
      preview.evaluate((node) => (node as HTMLMediaElement).playbackRate),
    )
    .toBe(4);
  await preview.evaluate((node) => (node as HTMLMediaElement).pause());
  await expect(
    page.getByText("Source speed 0×", { exact: true }),
  ).toBeVisible();
  await seekSource(page, locale, clip.sourceIn! + 0.2);
  await waveform.press("i");
  await seekSource(page, locale, clip.sourceOut! - 0.2);
  await waveform.press("o");
  const acceptedIn = clip.sourceIn! + 0.5;
  await input.fill(String(acceptedIn));
  await input.press("Tab");
  expect(await composition(request)).toEqual(before);
  expect(writes).toEqual([]);
  await expect(apply).toBeEnabled();
  await apply.click();
  await saved(page, locale);
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({
    commands: [{ type: "trim", clipId: clip.id, sourceIn: acceptedIn }],
  });
  const accepted = await composition(request);
  expect(clipById(accepted, clip.id).sourceIn).toBeCloseTo(acceptedIn, 6);
  await expect(apply).toBeDisabled();
  const undo = page.getByRole("button", { name: "Undo edit", exact: true });
  await undo.click();
  await saved(page, locale);
  expect(await composition(request)).toEqual(before);
  const redo = page.getByRole("button", { name: "Redo edit", exact: true });
  await redo.click();
  await saved(page, locale);
  await input.fill(String(acceptedIn + 0.1));
  await input.press("Tab");
  await undo.click();
  await saved(page, locale);
  await expect(
    page.getByText(text(locale, "precision.marksStale"), { exact: true }),
  ).toBeVisible();
  await expect(apply).toBeDisabled();
  expect(writes).toHaveLength(1);
  await reset.click();
  await input.fill(String(acceptedIn));
  await input.press("Tab");
  await apply.click();
  await saved(page, locale);
  await input.fill(String(acceptedIn + 0.25));
  await input.press("Tab");
  await page
    .getByRole("button", {
      name: text(locale, "app.navigation.switchProject"),
      exact: true,
    })
    .click();
  await openFilm(page, path, locale);
  await navigate(page, "edit", locale);
  await mode(page, locale, "precision");
  expect(clipById(await composition(request), clip.id).sourceIn).toBeCloseTo(
    acceptedIn,
    6,
  );
  await expect(apply).toBeDisabled();
});

test("transcription languages follow provider capabilities while valid user choices survive refresh and source reload", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  let advertised: string[] | undefined = ["en"];
  await page.route(
    (url) => url.pathname === "/api/intelligence/providers",
    async (route) => {
      const response = await route.fetch();
      const result = await response.json();
      if (advertised === undefined) delete result.transcription.capabilities;
      else result.transcription.capabilities.languages = advertised;
      await route.fulfill({ response, json: result });
    },
  );
  test.info().annotations.push({
    type: "fixture",
    description:
      "Provider language metadata is narrowed by an HTTP fixture; transcription uses the disclosed deterministic protocol runner with real jobs and storage.",
  });
  const submitted: string[] = [];
  page.on("request", (event) => {
    if (
      event.method() === "POST" &&
      new URL(event.url()).pathname.endsWith("/intelligence") &&
      event.postDataJSON()?.operation === "transcribe"
    )
      submitted.push(event.postDataJSON().language);
  });
  const { video, clip, audioClip } = await createSourceFilm(
    page,
    request,
    locale,
    "-provider-languages",
  );
  await analysisPanel(page, locale);
  const language = page.getByLabel(text(locale, "precision.language"), {
    exact: true,
  });
  const transcribe = page.getByRole("button", {
    name: text(locale, "precision.transcribe"),
    exact: true,
  });
  const options = () =>
    language
      .locator("option")
      .evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLOptionElement).value),
      );
  const reloadAvailability = async () => {
    const refreshed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/api/intelligence/providers",
    );
    await page
      .locator(".precision-analysis .editor-technical-details summary")
      .click();
    await page
      .getByRole("button", {
        name: text(locale, "precision.refreshProvider"),
        exact: true,
      })
      .click();
    await refreshed;
    await page
      .locator(".precision-analysis .editor-technical-details summary")
      .click();
  };
  await expect.poll(options).toEqual(["en"]);
  await expect(language).toHaveValue("en");
  await analyze(
    page,
    request,
    locale,
    video.id,
    "transcribe",
    async (jobId) => {
      await expect(
        page.locator(`.precision-job[data-job-id="${jobId}"] progress`),
      ).toBeVisible();
    },
  );
  expect(submitted).toEqual(["en"]);
  expect((await intelligence(request, video.id)).transcript?.language).toBe(
    "en",
  );
  await page
    .locator(".precision-panel-tabs")
    .getByRole("button", {
      name: text(locale, "precision.transcript"),
      exact: true,
    })
    .click();
  await expect(page.locator(".precision-words button").first()).toBeVisible();
  await analysisPanel(page, locale);

  advertised = ["en", "ja"];
  await reloadAvailability();
  await expect.poll(options).toEqual(["en", "ja"]);
  await expect(language).toHaveValue("en");
  await language.selectOption("ja");
  await reloadAvailability();
  await expect(language).toHaveValue("ja");
  const picker = page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"));
  await picker.selectOption(audioClip.id);
  await expect.poll(options).toEqual(["en", "ja"]);
  await expect(language).toHaveValue("ja");
  await picker.selectOption(clip.id);
  await expect.poll(options).toEqual(["en", "ja"]);
  await expect(language).toHaveValue("ja");
  await analyze(page, request, locale, video.id, "transcribe");
  expect(submitted).toEqual(["en", "ja"]);
  expect((await intelligence(request, video.id)).transcript?.language).toBe(
    "ja",
  );
  expect((await project(request)).projectContentLocale).toBe(locale);
  await expect(language.locator('option[value="ja"]')).toHaveText(
    text(locale, "precision.languageJa"),
  );

  advertised = ["en"];
  await reloadAvailability();
  await expect.poll(options).toEqual(["en"]);
  await expect(language).toHaveValue("en");
  advertised = undefined;
  await reloadAvailability();
  await expect.poll(options).toEqual(["auto", "zh", "en", "ja"]);
  await expect(language).toHaveValue("en");
  const noLanguages = page.getByText(
    text(locale, "precision.languagesUnavailable"),
    { exact: true },
  );
  for (const unsupported of [[], ["fr", "en-US", "EN"]]) {
    advertised = unsupported;
    await reloadAvailability();
    await expect.poll(options).toEqual([]);
    await expect(language).toBeDisabled();
    await expect(transcribe).toBeDisabled();
    await expect(noLanguages).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: text(locale, "precision.analyzeWaveform"),
        exact: true,
      }),
    ).toBeEnabled();
  }
  advertised = ["fr", "en", "en"];
  await reloadAvailability();
  await expect.poll(options).toEqual(["en"]);
  await expect(language).toHaveValue("en");
  await expect(transcribe).toBeEnabled();
  await expect(noLanguages).toHaveCount(0);
  expect(submitted).toEqual(["en", "ja"]);
});

test("unavailable remote transcription is disabled without local Whisper setup guidance", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  let available = false;
  await page.route(
    (url) => url.pathname === "/api/intelligence/providers",
    async (route) => {
      const response = await route.fetch();
      const result = await response.json();
      result.transcription = {
        ...result.transcription,
        providerId: "fixture-remote-unavailable",
        execution: "remote",
        available,
        capabilities: {
          ...result.transcription.capabilities,
          languages: ["en"],
        },
      };
      await route.fulfill({ response, json: result });
    },
  );
  test.info().annotations.push({
    type: "fixture",
    description:
      "An unavailable remote-provider descriptor is an HTTP UI fixture; no remote provider or consent flow is invoked.",
  });
  let transcriptionRequests = 0;
  page.on("request", (event) => {
    if (
      event.method() === "POST" &&
      new URL(event.url()).pathname.endsWith("/intelligence") &&
      event.postDataJSON()?.operation === "transcribe"
    )
      transcriptionRequests++;
  });
  const { video } = await createSourceFilm(
    page,
    request,
    locale,
    "-remote-unavailable",
  );
  await page
    .locator(".precision-panel-tabs")
    .getByRole("button", {
      name: text(locale, "precision.analysis"),
      exact: true,
    })
    .click();
  await expect(
    page.getByText(text(locale, "precision.remoteUnavailable"), {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByText(text(locale, "precision.modelMissing"), { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByText(text(locale, "precision.modelSetup"), { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: text(locale, "precision.transcribe"),
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    page.getByLabel(text(locale, "precision.language"), { exact: true }),
  ).toHaveValue("en");
  await analyze(page, request, locale, video.id, "waveform");
  expect((await intelligence(request, video.id)).waveform).toBeDefined();
  expect(transcriptionRequests).toBe(0);
  available = true;
  const refreshed = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/intelligence/providers",
  );
  await page
    .locator(".precision-analysis .editor-technical-details summary")
    .click();
  await page
    .getByRole("button", {
      name: text(locale, "precision.refreshProvider"),
      exact: true,
    })
    .click();
  await refreshed;
  await expect(
    page.getByText(text(locale, "precision.modelReady"), { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(text(locale, "precision.remoteUnavailable"), {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", {
      name: text(locale, "precision.transcribe"),
      exact: true,
    }),
  ).toBeEnabled();
  expect(transcriptionRequests).toBe(0);
});

test("precision split respects a retimed incoming crossfade and permits its exact boundary", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { clip } = await createSourceFilm(page, request, locale, "-crossfade");
  await mode(page, locale, "story");
  await page
    .getByRole("button", {
      name: uiText(locale, "editor.clip.speedPreset", { speed: 2 }),
      exact: true,
    })
    .click();
  await page
    .getByLabel(text(locale, "editor.clip.transitionLabel"), { exact: true })
    .selectOption("crossfade");
  const fade = page.getByLabel(text(locale, "editor.clip.fadeDurationLabel"), {
    exact: true,
  });
  await fade.fill("0.5");
  await fade.press("Tab");
  await saved(page, locale);
  const before = await composition(request);
  const retimed = clipById(before, clip.id);
  expect(retimed.transform?.speed).toBe(2);
  expect(retimed.transition?.duration).toBe(0.5);
  const preview = text(locale, "editor.clip.microPreview");
  await page.getByRole("button", { name: preview, exact: true }).click();
  const monitor = page.locator(".transition-picture .record-monitor");
  await expect(monitor).toBeVisible();
  await expect(monitor).toHaveAttribute("data-frame", /\d+/);
  const firstFrame = await monitor.getAttribute("data-frame");
  const slider = page.getByRole("slider", { name: preview, exact: true });
  await slider.fill("0.5");
  await expect(monitor).not.toHaveAttribute("data-frame", firstFrame!);
  await expect(monitor.locator("audio")).toHaveCount(0);
  await slider
    .locator("../..")
    .getByRole("button", {
      name: text(locale, "editor.cancel"),
      exact: true,
    })
    .click();
  await expect(monitor).toHaveCount(0);
  expect(await composition(request)).toEqual(before);
  await mode(page, locale, "precision");
  await expect(
    page.getByRole("spinbutton", {
      name: text(locale, "precision.trimIn"),
      exact: true,
    }),
  ).toBeEnabled();
  const split = page.getByRole("button", {
    name: text(locale, "precision.split"),
    exact: true,
  });
  await seekSource(page, locale, retimed.sourceIn! + 0.75);
  await expect(split).toBeDisabled();
  await expect(
    page.getByText(text(locale, "precision.splitCrossfade"), { exact: true }),
  ).toBeVisible();
  await page.locator(".precision-waveform").press("b");
  expect(await composition(request)).toEqual(before);
  await expect(page.locator(".editor-message.error")).toHaveCount(0);

  const boundary = retimed.sourceIn! + 1;
  await seekSource(page, locale, boundary);
  await expect(split).toBeEnabled();
  await split.click();
  await saved(page, locale);
  const atBoundary = await composition(request);
  expect(allClips(atBoundary)).toHaveLength(allClips(before).length + 1);
  const left = clipById(atBoundary, clip.id);
  expect(left.sourceOut).toBeCloseTo(boundary, 6);
  expect(left.timelineDuration).toBeCloseTo(0.5, 6);
  expect(left.transition).toEqual({ type: "crossfade", duration: 0.5 });
  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await saved(page, locale);
  expect(await composition(request)).toEqual(before);
  await seekSource(page, locale, boundary + 0.25);
  await expect(split).toBeEnabled();
  await page.locator(".precision-waveform").press("b");
  await saved(page, locale);
  expect(allClips(await composition(request))).toHaveLength(
    allClips(before).length + 1,
  );
});

test("source analysis waits for project jobs on other sources and recovers after cancellation or completion", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { video, clip, audioClip } = await createSourceFilm(
    page,
    request,
    locale,
    "-project-jobs",
  );
  await analysisPanel(page, locale);
  const picker = page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"));
  const transcribe = page.getByRole("button", {
    name: text(locale, "precision.transcribe"),
    exact: true,
  });
  const waveform = page.getByRole("button", {
    name: text(locale, "precision.analyzeWaveform"),
    exact: true,
  });
  const busyMessage = page.getByText(text(locale, "precision.projectJobBusy"), {
    exact: true,
  });
  const start = async () => {
    await picker.selectOption(clip.id);
    await expect(transcribe).toBeEnabled();
    const started = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/assets/${video.id}/intelligence` &&
        response.request().method() === "POST",
    );
    await transcribe.click();
    const response = await started;
    expect(response.status()).toBe(202);
    return (await response.json()).job.id as string;
  };
  const switchToWaitingSource = async (jobId: string) => {
    await picker.selectOption(audioClip.id);
    await expect(page.locator(".precision-player-region audio")).toBeVisible();
    await expect(busyMessage).toBeVisible();
    await expect(transcribe).toBeDisabled();
    await expect(waveform).toBeDisabled();
    await expect(
      page.locator(`.precision-job[data-job-id="${jobId}"]`),
    ).toHaveCount(0);
  };
  const cancelledId = await start();
  await switchToWaitingSource(cancelledId);
  await picker.selectOption(clip.id);
  await page
    .locator(`.precision-job[data-job-id="${cancelledId}"]`)
    .getByRole("button", {
      name: text(locale, "precision.cancelJob"),
      exact: true,
    })
    .click();
  await picker.selectOption(audioClip.id);
  await expect(waveform).toBeEnabled();
  await expect(busyMessage).toHaveCount(0);

  const completedId = await start();
  await switchToWaitingSource(completedId);
  await expect
    .poll(
      async () => {
        const jobs = (await (await request.get(`${base}/jobs`)).json())
          .jobs as Job[];
        return jobs.find((job) => job.id === completedId)?.status;
      },
      { timeout: 30_000 },
    )
    .toBe("completed");
  await expect(waveform).toBeEnabled();
  await expect(busyMessage).toHaveCount(0);

  // Import/render jobs share the backend guard. Inject only their job status to
  // verify the global UI guard while all source reads and media remain real.
  test.info().annotations.push({
    type: "fixture",
    description:
      "One render-job status fixture supplements real analysis jobs.",
  });
  let renderStatus: Job["status"] = "running";
  await page.route(
    (url) => url.pathname === "/api/jobs",
    async (route) => {
      const response = await route.fetch();
      const result = (await response.json()) as { jobs: Job[] };
      result.jobs.push({
        id: "fixture-render",
        type: "render",
        status: renderStatus,
      });
      await route.fulfill({ response, json: result });
    },
  );
  await picker.selectOption(clip.id);
  await expect(busyMessage).toBeVisible();
  await expect(transcribe).toBeDisabled();
  await expect(waveform).toBeDisabled();
  await expect(
    page.getByRole("button", {
      name: text(locale, "precision.detectScenes"),
      exact: true,
    }),
  ).toBeDisabled();
  renderStatus = "completed";
  await expect(waveform).toBeEnabled();
  await expect(busyMessage).toHaveCount(0);
});

test("dense source markers stay paged with keyboard navigation, full counts and source/view resets", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { video, clip, audioClip } = await createSourceFilm(
    page,
    request,
    locale,
    "-marker-pages",
  );
  test.info().annotations.push({
    type: "fixture",
    description:
      "20,000 mixed manual/scene markers supplement a real verified source read; this is a UI density fixture.",
  });
  const dense: TimelineMarker[] = Array.from(
    { length: 20_000 },
    (_, index) => ({
      id: `dense-marker-${index}`,
      assetId: video.id,
      time: (index / 20_000) * video.duration! * 0.9,
      type: index % 2 === 0 ? "scene-cut" : "manual",
      label: `${index % 2 === 0 ? "Scene" : "Manual"} marker ${index}`,
    }),
  );
  let markerCount = dense.length;
  await page.route(
    (url) => url.pathname === `/api/assets/${video.id}/intelligence`,
    async (route) => {
      const response = await route.fetch();
      const result = await response.json();
      const markers = dense.slice(0, markerCount);
      await route.fulfill({
        response,
        json: {
          ...result,
          markers,
          scenes: {
            assetId: video.id,
            markers: markers.filter((marker) => marker.type === "scene-cut"),
            provenance: {
              providerId: "fixture-marker-density",
              version: "1",
              sourceHash: result.sourceHash,
              createdAt: "2026-10-06T00:00:00.000Z",
            },
          },
        },
      });
    },
  );
  const panel = (name: "analysis" | "markers") =>
    page.locator(".precision-panel-tabs").getByRole("button", {
      name: text(locale, `precision.${name}`),
      exact: true,
    });
  await panel("analysis").click();
  await page
    .getByRole("button", {
      name: text(locale, "precision.refresh"),
      exact: true,
    })
    .click();
  await panel("markers").click();
  const markerPanel = page.locator(".precision-markers");
  await expect(markerPanel).toContainText("20,000");
  await expect(page.locator(".precision-marker")).toHaveCount(100);
  await expect(page.locator(".precision-marker-line")).toHaveCount(200);
  const previous = markerPanel.getByRole("button", {
    name: text(locale, "precision.previousMarkersPage"),
    exact: true,
  });
  const next = markerPanel.getByRole("button", {
    name: text(locale, "precision.nextMarkersPage"),
    exact: true,
  });
  const last = markerPanel.getByRole("button", {
    name: text(locale, "precision.lastMarkersPage"),
    exact: true,
  });
  await expect(previous).toBeDisabled();
  await next.press("Enter");
  await expect(markerPanel.getByRole("status")).toHaveText(
    uiText(locale, "precision.markersPage", { page: 2, pages: 200 }),
  );
  await previous.press("Enter");
  await last.press("Enter");
  await expect(markerPanel.getByRole("status")).toHaveText(
    uiText(locale, "precision.markersPage", { page: 200, pages: 200 }),
  );
  await expect(next).toBeDisabled();
  await expect(page.locator(".precision-marker")).toHaveCount(100);
  await markerPanel
    .getByRole("button", { name: "Manual marker 19999", exact: true })
    .click();
  await expect
    .poll(() =>
      page
        .getByLabel(text(locale, "precision.sourcePreview"), { exact: true })
        .evaluate((node) => (node as HTMLMediaElement).currentTime),
    )
    .toBeCloseTo(dense.at(-1)!.time, 3);
  markerCount = 19_900;
  await panel("analysis").click();
  await page
    .getByRole("button", {
      name: text(locale, "precision.refresh"),
      exact: true,
    })
    .click();
  await panel("markers").click();
  await expect(markerPanel.getByRole("status")).toHaveText(
    uiText(locale, "precision.markersPage", { page: 199, pages: 199 }),
  );
  await page
    .getByRole("button", {
      name: text(locale, "precision.zoomIn"),
      exact: true,
    })
    .click();
  await expect(previous).toBeDisabled();
  await expect(page.locator(".precision-marker")).toHaveCount(100);
  await page
    .getByRole("button", {
      name: text(locale, "precision.wholeSource"),
      exact: true,
    })
    .click();
  await last.press("Enter");
  const picker = page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"));
  await picker.selectOption(audioClip.id);
  await expect(page.locator(".precision-marker")).toHaveCount(0);
  await picker.selectOption(clip.id);
  await expect(markerPanel.getByRole("status")).toHaveText(
    uiText(locale, "precision.markersPage", { page: 1, pages: 199 }),
  );
  await expect(previous).toBeDisabled();
  await expect(page.locator(".precision-marker")).toHaveCount(100);
});

test("missing source duration preserves playback but disables duration-dependent actions until metadata is repaired", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { video, clip } = await createSourceFilm(
    page,
    request,
    locale,
    "-missing-duration",
  );
  const before = await composition(request);
  const editorPath = `/api/compositions/${before.id}/editor`;
  const editorRoute = (url: URL) => url.pathname === editorPath;
  test.info().annotations.push({
    type: "fixture",
    description:
      "The editor response omits only source duration; source playback, intelligence and saved edits remain real.",
  });
  await page.route(editorRoute, async (route) => {
    const response = await route.fetch();
    const state = await response.json();
    delete state.assets.find((asset: MediaAsset) => asset.id === video.id)
      .duration;
    await route.fulfill({ response, json: state });
  });
  const openPrecision = async () => {
    await page.reload();
    await navigate(page, "edit", locale);
    await mode(page, locale, "precision");
    await page
      .locator(".precision-source-picker")
      .getByLabel(text(locale, "precision.selectedClip"))
      .selectOption(clip.id);
    await expect
      .poll(() =>
        page
          .getByLabel(text(locale, "precision.sourcePreview"), { exact: true })
          .evaluate((node) => (node as HTMLMediaElement).readyState),
      )
      .toBeGreaterThanOrEqual(1);
  };
  await openPrecision();
  await expect(
    page.getByText(text(locale, "precision.durationUnavailable"), {
      exact: true,
    }),
  ).toBeVisible();
  const trimIn = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  await expect(trimIn).toBeDisabled();
  for (const edge of ["trimIn", "trimOut"]) {
    await expect(
      page.getByRole("slider", {
        name: text(locale, `precision.${edge}`),
        exact: true,
      }),
    ).toBeDisabled();
  }
  for (const action of ["setIn", "setOut", "split", "addMarker"]) {
    await expect(
      page.getByRole("button", {
        name: text(locale, `precision.${action}`),
        exact: true,
      }),
    ).toBeDisabled();
  }
  const sourceTime = (clip.sourceIn! + clip.sourceOut!) / 2;
  await seekSource(page, locale, sourceTime);
  await page
    .getByRole("button", {
      name: text(locale, "precision.frameForward"),
      exact: true,
    })
    .click();
  await page
    .getByRole("button", { name: text(locale, "precision.play"), exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: text(locale, "precision.pause"),
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: text(locale, "precision.pause"), exact: true })
    .click();
  await page.locator(".precision-waveform").press("b");
  await page.locator(".precision-waveform").press("m");
  expect(await composition(request)).toEqual(before);
  await expect(page.locator(".editor-message.error")).toHaveCount(0);
  await analysisPanel(page, locale);
  for (const action of ["transcribe", "analyzeWaveform", "detectScenes"]) {
    await expect(
      page
        .getByRole("region", {
          name: text(locale, "precision.analysis"),
          exact: true,
        })
        .getByRole("button", {
          name: text(locale, `precision.${action}`),
          exact: true,
        }),
    ).toBeDisabled();
  }
  await page.unroute(editorRoute);
  await openPrecision();
  await expect(
    page.getByText(text(locale, "precision.durationUnavailable"), {
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(trimIn).toBeEnabled();
  const newIn = clip.sourceIn! + 0.1;
  await trimIn.fill(String(newIn));
  await trimIn.press("Tab");
  await applySourceRange(page, locale);
  const repaired = await composition(request);
  expect(clipById(repaired, clip.id).sourceIn).toBeCloseTo(newIn, 6);
  await seekSource(page, locale, sourceTime);
  await expect(
    page.getByRole("button", {
      name: text(locale, "precision.split"),
      exact: true,
    }),
  ).toBeEnabled();
  await page.locator(".precision-waveform").press("b");
  await saved(page, locale);
  expect(allClips(await composition(request))).toHaveLength(
    allClips(repaired).length + 1,
  );
});

test("source and clip locks allow transient button and keyboard Source marks while blocking Apply and split, then unlocking restores trims", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const path = join(root, "precision-overlay-source-lock.openfilm");
  const app = await OpenFilmApplication.create(path, "Protected overlays", {
    projectContentLocale: locale,
  });
  let overlays: { clipId: string; asset: MediaAsset }[];
  try {
    await app.importFolder(mediaDirectory);
    const assets = app.catalog.listAssets({ limit: 100 });
    const video = assets.find((asset) => asset.mediaType === "video")!;
    const audio = assets.find((asset) => asset.mediaType === "audio")!;
    overlays = [
      { clipId: "protected-video-overlay", asset: video },
      { clipId: "protected-audio-overlay", asset: audio },
    ];
    app.project.stories.push({
      id: "overlay-story",
      title: "Overlays",
      beats: [],
    });
    app.project.timelines.push({
      id: "overlay-cut",
      storyId: "overlay-story",
      duration: 4,
      tracks: [
        {
          id: "primary-video",
          type: "video",
          clips: [
            {
              id: "locked-primary-clip",
              assetId: video.id,
              sourceIn: 0.5,
              sourceOut: 4.5,
              timelineStart: 0,
              timelineDuration: 4,
              locked: true,
            },
          ],
        },
        ...overlays.map(({ clipId, asset }) => ({
          id: `${clipId}-track`,
          type:
            asset.mediaType === "video"
              ? ("video" as const)
              : ("music" as const),
          timing: "overlay" as const,
          clips: [
            {
              id: clipId,
              assetId: asset.id,
              sourceIn: 0.5,
              sourceOut: 3.5,
              timelineStart: 0.5,
              timelineDuration: 3,
            },
          ],
        })),
      ],
    });
    for (const { asset } of overlays)
      app.catalog.updateAsset(asset.id, { state: { locked: true } });
    await app.save();
  } finally {
    app.close();
  }
  const opened = await request.post(`${base}/project/open`, { data: { path } });
  expect(opened.ok(), await opened.text()).toBe(true);
  await initialLocale(page, locale);
  await page.goto("/");
  await navigate(page, "edit", locale);
  await mode(page, locale, "precision");
  const picker = page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"));
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  const trimIn = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  const waveform = page.locator(".precision-waveform");
  const sourceNotice = page
    .locator(".precision-editor")
    .getByText(text(locale, "editor.clip.sourceProtected"), { exact: true });
  const selectClip = async (clipId: string) => {
    await picker.selectOption(clipId);
    await expect
      .poll(() =>
        preview.evaluate((node) => (node as HTMLMediaElement).readyState),
      )
      .toBeGreaterThanOrEqual(1);
    // Source verification must finish before testing the protection state.
    await expect(
      page.getByLabel(text(locale, "precision.snap"), { exact: true }),
    ).toBeEnabled();
  };
  const expectProtectedApplyAndSplit = async () => {
    for (const edge of ["trimIn", "trimOut"]) {
      for (const role of ["spinbutton", "slider"] as const)
        await expect(
          page.getByRole(role, {
            name: text(locale, `precision.${edge}`),
            exact: true,
          }),
        ).toBeEnabled();
    }
    for (const action of ["setIn", "setOut"])
      await expect(
        page.getByRole("button", {
          name: text(locale, `precision.${action}`),
          exact: true,
        }),
      ).toBeEnabled();
    for (const action of ["applyRange", "split"])
      await expect(
        page.getByRole("button", {
          name: text(locale, `precision.${action}`),
          exact: true,
        }),
      ).toBeDisabled();
  };
  const before = await composition(request);
  const editWrites: string[] = [];
  page.on("request", (sent) => {
    if (
      sent.method() === "POST" &&
      new URL(sent.url()).pathname === `/api/compositions/${before.id}/edit`
    )
      editWrites.push(sent.url());
  });
  const assertTransientStaging = async () => {
    await preview.evaluate((node) => {
      const media = node as HTMLMediaElement;
      media.pause();
      media.currentTime = 1;
      media.dispatchEvent(new Event("timeupdate"));
    });
    await page
      .getByRole("button", {
        name: text(locale, "precision.setIn"),
        exact: true,
      })
      .click();
    await expect(trimIn).toHaveValue("1");
    await preview.evaluate((node) => {
      const media = node as HTMLMediaElement;
      media.currentTime = 2;
      media.dispatchEvent(new Event("timeupdate"));
    });
    await waveform.press("o");
    await expect(
      page.getByRole("spinbutton", {
        name: text(locale, "precision.trimOut"),
        exact: true,
      }),
    ).toHaveValue("2");
    await expectProtectedApplyAndSplit();
    expect(await composition(request)).toEqual(before);
    expect(editWrites).toEqual([]);
    await page
      .getByRole("button", {
        name: text(locale, "precision.resetRange"),
        exact: true,
      })
      .click();
  };
  for (const { clipId, asset } of overlays) {
    expect(clipById(before, clipId).locked).not.toBe(true);
    await selectClip(clipId);
    await expectProtectedApplyAndSplit();
    await assertTransientStaging();
    await expect(sourceNotice).toBeVisible();
    await expect(sourceNotice).toContainText("Library");
    const bounds = (await waveform.boundingBox())!;
    await waveform.click({
      position: {
        x: (2 / asset.duration!) * bounds.width,
        y: bounds.height / 2,
      },
    });
    await expect
      .poll(() =>
        preview.evaluate((node) => (node as HTMLMediaElement).currentTime),
      )
      .toBeCloseTo(2, 1);
    const beforeStep = await preview.evaluate(
      (node) => (node as HTMLMediaElement).currentTime,
    );
    await page
      .getByRole("button", {
        name: text(locale, "precision.frameForward"),
        exact: true,
      })
      .click();
    await expect
      .poll(() =>
        preview.evaluate((node) => (node as HTMLMediaElement).currentTime),
      )
      .toBeGreaterThan(beforeStep);
    await page
      .getByRole("button", {
        name: text(locale, "precision.play"),
        exact: true,
      })
      .click();
    await expect
      .poll(() => preview.evaluate((node) => (node as HTMLMediaElement).paused))
      .toBe(false);
    await page
      .getByRole("button", {
        name: text(locale, "precision.pause"),
        exact: true,
      })
      .click();
    await waveform.press("b");
    await analysisPanel(page, locale);
    await expect(
      page.getByRole("button", {
        name: text(locale, "precision.analyzeWaveform"),
        exact: true,
      }),
    ).toBeEnabled();
  }
  expect(await composition(request)).toEqual(before);
  await expect(page.locator(".editor-message.error")).toHaveCount(0);
  await selectClip("locked-primary-clip");
  await expectProtectedApplyAndSplit();
  await assertTransientStaging();
  await expect(
    page.getByText(text(locale, "precision.locked"), { exact: true }),
  ).toBeVisible();
  await expect(sourceNotice).toHaveCount(0);

  for (const { clipId, asset } of overlays) {
    const unlocked = await request.patch(`${base}/assets/${asset.id}`, {
      data: { state: { locked: false } },
    });
    expect(unlocked.ok(), await unlocked.text()).toBe(true);
    expect((await unlocked.json()).asset.state.locked).toBe(false);
    await page.reload();
    await navigate(page, "edit", locale);
    await mode(page, locale, "precision");
    await selectClip(clipId);
    await expect(sourceNotice).toHaveCount(0);
    await expect(trimIn).toBeEnabled();
    await trimIn.fill("0.75");
    await trimIn.press("Tab");
    await applySourceRange(page, locale);
    await expect
      .poll(async () => clipById(await composition(request), clipId).sourceIn)
      .toBe(0.75);
  }
  await selectClip("locked-primary-clip");
  await expectProtectedApplyAndSplit();
  expect(clipById(await composition(request), "locked-primary-clip")).toEqual(
    clipById(before, "locked-primary-clip"),
  );
});

test("primary source lock prevents precision splits while allowing staged trims, then unlocking restores splitting", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { video, clip } = await createSourceFilm(
    page,
    request,
    locale,
    "-asset-lock",
  );
  expect(clip.locked).not.toBe(true);
  const before = await composition(request);
  const split = page.getByRole("button", {
    name: text(locale, "precision.split"),
    exact: true,
  });
  const trimIn = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  const waveform = page.locator(".precision-waveform");
  const sourceTime = (clip.sourceIn! + clip.sourceOut!) / 2;
  const seekInterior = async () => {
    const bounds = (await waveform.boundingBox())!;
    await waveform.click({
      position: {
        x: (sourceTime / video.duration!) * bounds.width,
        y: bounds.height / 2,
      },
    });
  };
  await seekInterior();
  await expect(split).toBeEnabled();
  const libraryLock = async (locked: boolean) => {
    await navigate(page, "library", locale);
    const changed = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/assets/${video.id}` &&
        response.request().method() === "PATCH",
    );
    await page
      .getByRole("button", {
        name: uiText(locale, locked ? "media.card.lock" : "media.card.unlock", {
          name: videoName,
        }),
        exact: true,
      })
      .click();
    const response = await changed;
    expect(response.ok()).toBe(true);
    expect((await response.json()).asset.state.locked).toBe(locked);
    await navigate(page, "edit", locale);
    await mode(page, locale, "precision");
    await expect(trimIn).toBeEnabled();
    await seekInterior();
  };
  await libraryLock(true);
  expect(clipById(await composition(request), clip.id).locked).not.toBe(true);
  await expect(split).toBeDisabled();
  await expect(
    page.getByText(text(locale, "precision.assetLocked"), { exact: true }),
  ).toBeVisible();
  await waveform.press("b");
  expect(await composition(request)).toEqual(before);
  await expect(page.locator(".editor-message.error")).toHaveCount(0);

  // The Library source lock only protects splitting. A manual trim on the
  // unlocked timeline clip still commits through the normal command path.
  const newIn = clip.sourceIn! + (sourceTime - clip.sourceIn!) / 2;
  await trimIn.fill(String(newIn));
  await trimIn.press("Tab");
  expect(await composition(request)).toEqual(before);
  await applySourceRange(page, locale);
  const trimmed = await composition(request);
  expect(clipById(trimmed, clip.id).sourceIn).toBeCloseTo(newIn, 6);
  expect(allClips(trimmed)).toHaveLength(allClips(before).length);
  await expect(split).toBeDisabled();

  await libraryLock(false);
  await expect(
    page.getByText(text(locale, "precision.assetLocked"), { exact: true }),
  ).toHaveCount(0);
  await expect(split).toBeEnabled();
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  const pixelTolerance =
    (video.duration! / (await waveform.boundingBox())!.width) * 2;
  let splitTime = 0;
  // Pointer coordinates are quantized to pixels. Verify the seek, then compare
  // the split with the actual paused source playhead rather than the ideal x.
  await expect
    .poll(async () => {
      const source = await preview.evaluate((node) => {
        const media = node as HTMLMediaElement;
        return { time: media.currentTime, paused: media.paused };
      });
      splitTime = source.time;
      return (
        source.paused &&
        splitTime > newIn &&
        splitTime < clip.sourceOut! &&
        Math.abs(splitTime - sourceTime) <= pixelTolerance
      );
    })
    .toBe(true);
  await waveform.press("b");
  await saved(page, locale);
  const divided = await composition(request);
  expect(allClips(divided)).toHaveLength(allClips(trimmed).length + 1);
  const halves = allClips(divided).filter(
    (entry) => entry.assetId === video.id,
  );
  expect(halves).toHaveLength(2);
  expect(halves[0]!.sourceOut).toBeCloseTo(splitTime, 3);
  expect(halves[1]!.sourceIn).toBeCloseTo(splitTime, 3);
});

test("invalidates source evidence after rejected reads, marker writes and failed jobs, then recovers on refresh", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const original = await readFile(join(mediaDirectory, videoName));
  const changed = Buffer.concat([
    original,
    Buffer.from("precision-source-verification-regression"),
  ]);
  const { video } = await createSourceFilm(
    page,
    request,
    locale,
    "-source-invalidation",
  );
  const before = await composition(request);
  let wordCount = 0;
  const panel = (name: "analysis" | "transcript") =>
    page.locator(".precision-panel-tabs").getByRole("button", {
      name: text(locale, `precision.${name}`),
      exact: true,
    });
  const trimIn = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  const marker = page.getByRole("button", {
    name: text(locale, "precision.addMarker"),
    exact: true,
  });
  const refresh = page.getByRole("button", {
    name: text(locale, "precision.refresh"),
    exact: true,
  });
  const startTranscription = async () => {
    const started = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/assets/${video.id}/intelligence` &&
        response.request().method() === "POST",
    );
    await page
      .getByRole("region", {
        name: text(locale, "precision.analysis"),
        exact: true,
      })
      .getByRole("button", {
        name: text(locale, "precision.transcribe"),
        exact: true,
      })
      .click();
    const response = await started;
    expect(response.status()).toBe(202);
    return (await response.json()).job.id as string;
  };
  const expectEvidence = async (available: boolean) => {
    await panel("transcript").click();
    await expect(page.locator(".precision-words button")).toHaveCount(
      available ? wordCount : 0,
    );
    if (available)
      await expect(page.locator(".precision-wave-path")).not.toHaveAttribute(
        "d",
        "",
      );
    else
      await expect(page.locator(".precision-wave-path")).toHaveAttribute(
        "d",
        "",
      );
    await expect(page.locator(".precision-marker-line")).toHaveCount(
      available ? 1 : 0,
    );
    if (available) {
      await expect(trimIn).toBeEnabled();
      await expect(marker).toBeEnabled();
      await expect(
        page.getByLabel(text(locale, "precision.snap"), { exact: true }),
      ).toBeEnabled();
    } else {
      await expect(trimIn).toBeDisabled();
      await expect(marker).toBeDisabled();
      await expect(
        page.getByLabel(text(locale, "precision.snap"), { exact: true }),
      ).toBeDisabled();
      await expect(page.locator("#precision-snap-guidance")).toContainText(
        text(locale, "precision.snapCheckFailed"),
      );
      await page.locator(".precision-waveform").press("m");
      await page.locator(".precision-waveform").press("b");
    }
    expect(await composition(request)).toEqual(before);
  };
  const recover = async () => {
    await writeFile(join(mediaDirectory, videoName), original);
    await panel("analysis").click();
    await refresh.click();
    await expectEvidence(true);
    await expect(page.locator(".precision-editor [role=alert]")).toHaveCount(0);
  };
  try {
    await analysisPanel(page, locale);
    await analyze(page, request, locale, video.id, "transcribe");
    await analyze(page, request, locale, video.id, "waveform");
    await marker.click();
    await expect
      .poll(async () => (await intelligence(request, video.id)).markers.length)
      .toBe(1);
    const evidence = await intelligence(request, video.id);
    wordCount = evidence.transcript!.segments.reduce(
      (count, segment) => count + (segment.words?.length ?? 0),
      0,
    );
    expect(wordCount).toBeGreaterThan(0);
    // Cancelling a replacement analysis keeps already verified evidence usable.
    const cancelledId = await startTranscription();
    await page
      .locator(`.precision-job[data-job-id="${cancelledId}"]`)
      .getByRole("button", {
        name: text(locale, "precision.cancelJob"),
        exact: true,
      })
      .click();
    await expect(
      page.locator(`.precision-job[data-job-id="${cancelledId}"]`),
    ).toContainText(text(locale, "precision.jobStatus.cancelled"));
    expect((await intelligence(request, video.id)).transcript).toEqual(
      evidence.transcript,
    );
    await expectEvidence(true);

    // Returning from Story re-verifies the bytes even when the asset ID, URI and
    // imported hash are unchanged. The failed read must remove old snap evidence.
    await mode(page, locale, "story");
    await writeFile(join(mediaDirectory, videoName), changed);
    const rejectedRead = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/assets/${video.id}/intelligence` &&
        response.request().method() === "GET",
    );
    await mode(page, locale, "precision");
    expect((await rejectedRead).status()).toBe(409);
    await expectEvidence(false);
    await recover();

    // Marker mutations can discover a changed source while the view is active.
    await writeFile(join(mediaDirectory, videoName), changed);
    const rejectedMarker = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          `/api/assets/${video.id}/markers` &&
        response.request().method() === "POST",
    );
    await marker.click();
    expect((await rejectedMarker).status()).toBe(409);
    await expectEvidence(false);
    await recover();

    // A job verifies the source again before persisting its result. A failure
    // delivered through job polling must invalidate the same evidence.
    await panel("analysis").click();
    const failedId = await startTranscription();
    await expect
      .poll(async () => {
        const jobs = (await (await request.get(`${base}/jobs`)).json())
          .jobs as Job[];
        return jobs.find((job) => job.id === failedId)?.stage;
      })
      .toBe("transcribing");
    await writeFile(join(mediaDirectory, videoName), changed);
    await expect(
      page.locator(`.precision-job[data-job-id="${failedId}"]`),
    ).toContainText(text(locale, "precision.jobStatus.failed"), {
      timeout: 30_000,
    });
    const jobs = (await (await request.get(`${base}/jobs`)).json())
      .jobs as Job[];
    expect(jobs.find((job) => job.id === failedId)?.errors?.[0]?.code).toBe(
      "source.changed",
    );
    await expectEvidence(false);
    await recover();
    expect((await intelligence(request, video.id)).transcript).toEqual(
      evidence.transcript,
    );
  } finally {
    await writeFile(join(mediaDirectory, videoName), original);
  }
});

test("uses real source analysis, a disclosed protocol transcript, snapped trim and shared split history", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const missingKeys: string[] = [];
  page.on("console", (message) => {
    if (/Missing translation|Not found.*key/.test(message.text()))
      missingKeys.push(message.text());
  });
  test.info().annotations.push({
    type: "provider",
    description:
      "Deterministic subprocess fixture, not ASR; FFmpeg source analysis and editing are real.",
  });
  const { path, video, clip, audioClip } = await createSourceFilm(
    page,
    request,
    locale,
  );
  await mode(page, locale, "story");
  await page.getByRole("button", { name: "Mute clip", exact: true }).click();
  await saved(page, locale);
  await mode(page, locale, "precision");
  await expect
    .poll(() =>
      page
        .getByLabel(text(locale, "precision.sourcePreview"), { exact: true })
        .evaluate((node) => (node as HTMLMediaElement).volume),
    )
    .toBe(0);
  await mode(page, locale, "story");
  await page.getByRole("button", { name: "Unmute clip", exact: true }).click();
  await saved(page, locale);
  await mode(page, locale, "precision");
  await expect
    .poll(() =>
      page
        .getByLabel(text(locale, "precision.sourcePreview"), { exact: true })
        .evaluate((node) => (node as HTMLMediaElement).volume),
    )
    .toBe(1);
  const beforeAnalysis = await composition(request);
  const setEdge = async (edge: "In" | "Out", value: number) => {
    const input = page.getByRole("spinbutton", {
      name: text(locale, `precision.trim${edge}`),
      exact: true,
    });
    await input.fill(String(value));
    await input.press("Tab");
    await applySourceRange(page, locale);
  };
  const undoEdits = async (count: number) => {
    for (let index = 0; index < count; index++) {
      await page
        .getByRole("button", { name: "Undo edit", exact: true })
        .click();
      await saved(page, locale);
    }
    expect(await composition(request)).toEqual(beforeAnalysis);
  };
  // Valid sub-frame selections stay positive at either source boundary. A
  // keyboard frame step must clamp within the tiny span rather than invert it.
  await setEdge("Out", 0.005);
  await page
    .getByRole("slider", {
      name: text(locale, "precision.trimOut"),
      exact: true,
    })
    .press("ArrowLeft");
  await applySourceRange(page, locale);
  const tinyStart = clipById(await composition(request), clip.id);
  expect(tinyStart.sourceIn).toBe(0);
  expect(tinyStart.sourceOut).toBeGreaterThan(0);
  expect(tinyStart.sourceOut).toBeLessThan(0.005);
  await undoEdits(2);
  await setEdge("Out", video.duration!);
  await setEdge("In", video.duration! - 0.005);
  await page
    .getByRole("slider", {
      name: text(locale, "precision.trimIn"),
      exact: true,
    })
    .press("ArrowRight");
  await applySourceRange(page, locale);
  const tinyEnd = clipById(await composition(request), clip.id);
  expect(tinyEnd.sourceIn).toBeGreaterThan(video.duration! - 0.005);
  expect(tinyEnd.sourceIn).toBeLessThan(video.duration!);
  expect(tinyEnd.sourceOut).toBe(video.duration!);
  await undoEdits(3);
  await analysisPanel(page, locale);
  await page.getByLabel(text(locale, "precision.language")).selectOption("en");
  const returnToRunningSource = async (jobId: string) => {
    const picker = page
      .locator(".precision-source-picker")
      .getByLabel(text(locale, "precision.selectedClip"));
    await picker.selectOption(audioClip.id);
    await expect(page.locator(".precision-player-region audio")).toBeVisible();
    await picker.selectOption(clip.id);
    await expect(page.locator(".precision-player-region video")).toBeVisible();
    await expect(
      page
        .locator(`.precision-job[data-job-id="${jobId}"]`)
        .getByRole("button", {
          name: text(locale, "precision.cancelJob"),
          exact: true,
        }),
    ).toBeEnabled();
    await expect(
      page.locator(`.precision-job[data-job-id="${jobId}"] progress`),
    ).toBeVisible();
    await expect(
      page
        .getByRole("region", {
          name: text(locale, "precision.analysis"),
          exact: true,
        })
        .getByRole("button", {
          name: text(locale, "precision.transcribe"),
          exact: true,
        }),
    ).toBeDisabled();
  };
  const started = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/assets/${video.id}/intelligence` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", {
      name: text(locale, "precision.transcribe"),
      exact: true,
    })
    .click();
  const cancelledResponse = await started;
  expect(cancelledResponse.status()).toBe(202);
  const cancelledId = (await cancelledResponse.json()).job.id;
  await returnToRunningSource(cancelledId);
  await page
    .locator(".precision-job")
    .getByRole("button", {
      name: text(locale, "precision.cancelJob"),
      exact: true,
    })
    .click();
  await expect
    .poll(async () => {
      const jobs = (await (await request.get(`${base}/jobs`)).json())
        .jobs as Job[];
      return jobs.find((job) => job.id === cancelledId)?.status;
    })
    .toBe("cancelled");
  await expect(
    page.locator(`.precision-job[data-job-id="${cancelledId}"]`),
  ).toContainText(text(locale, "precision.jobStatus.cancelled"));
  expect((await intelligence(request, video.id)).transcript).toBeUndefined();
  await analyze(
    page,
    request,
    locale,
    video.id,
    "transcribe",
    returnToRunningSource,
  );
  let evidence = await intelligence(request, video.id);
  expect(evidence.transcript).toMatchObject({
    assetId: video.id,
    language: "en",
    provenance: {
      model: "fixture-protocol-not-asr",
      sourceHash: video.contentHash,
    },
  });
  expect(evidence.transcriptTotal).toBe(2);
  expect(evidence.transcript!.segments[0]!.text).toBe(
    "Our favorite memory starts here.",
  );
  expect(
    evidence.transcript!.segments.every((segment) => segment.words!.length > 0),
  ).toBe(true);
  await analyze(page, request, locale, video.id, "waveform");
  await expect(page.locator(".precision-wave-path")).not.toHaveAttribute(
    "d",
    "",
  );
  await analyze(page, request, locale, video.id, "scenes");
  evidence = await intelligence(request, video.id);
  expect(evidence.waveform!.peaks.some((peak) => peak > 0.01)).toBe(true);
  expect(evidence.waveform!.provenance.providerId).toBe(
    "openfilm.ffmpeg-waveform",
  );
  for (const cut of [4, 8])
    expect(
      evidence.scenes!.markers.some(
        (marker) => Math.abs(marker.time - cut) < 1 / 24,
      ),
    ).toBe(true);
  expect(await composition(request)).toEqual(beforeAnalysis);

  const trimOut = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimOut"),
    exact: true,
  });
  await trimOut.fill("10");
  await trimOut.press("Tab");
  await applySourceRange(page, locale);
  const words = evidence.transcript!.segments.flatMap(
    (segment) => segment.words!,
  );
  const markerTime = words[2]!.start;
  await seekWord(page, locale, 2, markerTime);
  await expect(
    page.locator(
      ".precision-transcript textarea, .precision-transcript [contenteditable=true]",
    ),
  ).toHaveCount(0);
  await page
    .getByRole("button", {
      name: text(locale, "precision.addMarker"),
      exact: true,
    })
    .click();
  await expect
    .poll(
      async () =>
        (await intelligence(request, video.id)).markers.filter(
          (entry) => entry.type === "manual",
        ).length,
    )
    .toBe(1);
  const storedMarkers = (await intelligence(request, video.id)).markers;
  const marker = storedMarkers.find((entry) => entry.type === "manual")!;
  expect(storedMarkers.filter((entry) => entry.type === "scene-cut")).toEqual(
    evidence.scenes!.markers,
  );
  expect(marker.time).toBeCloseTo(markerTime, 3);
  await screenChecks(page, locale);

  await page
    .getByRole("button", {
      name: text(locale, "precision.wholeSource"),
      exact: true,
    })
    .click();
  await expect(
    page.getByLabel(text(locale, "precision.snap"), { exact: true }),
  ).toBeChecked();
  const waveform = page.locator(".precision-waveform");
  const bounds = (await waveform.boundingBox())!;
  const handle = (await page
    .getByRole("slider", {
      name: text(locale, "precision.trimIn"),
      exact: true,
    })
    .boundingBox())!;
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + (markerTime / video.duration!) * bounds.width + 3,
    bounds.y + bounds.height / 2,
    { steps: 5 },
  );
  await expect(page.locator(".precision-snap-result")).toContainText(
    "Snapped to marker",
  );
  await page.mouse.up();
  await applySourceRange(page, locale);
  const trimmed = await composition(request);
  expect(clipById(trimmed, clip.id).sourceIn).toBeCloseTo(markerTime, 3);
  expect(clipById(trimmed, clip.id).sourceOut).toBe(10);

  // Keyboard adjustment remains exact with Snap on, even when the handle starts
  // at a marker. It must not snap back and swallow the requested frame.
  await page
    .getByRole("slider", {
      name: text(locale, "precision.trimIn"),
      exact: true,
    })
    .press("ArrowRight");
  await applySourceRange(page, locale);
  expect(clipById(await composition(request), clip.id).sourceIn).toBeCloseTo(
    markerTime + 1 / video.frameRate!,
    6,
  );
  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await saved(page, locale);
  expect(await composition(request)).toEqual(trimmed);

  const splitTime = evidence.transcript!.segments[1]!.start;
  await seekWord(
    page,
    locale,
    evidence.transcript!.segments[0]!.words!.length,
    splitTime,
  );
  await page
    .getByRole("button", { name: text(locale, "precision.split"), exact: true })
    .click();
  await saved(page, locale);
  const split = await composition(request);
  expect(allClips(split)).toHaveLength(allClips(trimmed).length + 1);
  const halves = allClips(split).filter((entry) => entry.assetId === video.id);
  expect(halves).toHaveLength(2);
  expect(halves[0]!.sourceOut).toBeCloseTo(splitTime, 3);
  expect(halves[1]!.sourceIn).toBeCloseTo(splitTime, 3);
  expect(
    halves.reduce((sum, entry) => sum + entry.timelineDuration, 0),
  ).toBeCloseTo(clipById(trimmed, clip.id).timelineDuration, 6);
  await mode(page, locale, "story");
  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await saved(page, locale);
  expect(await composition(request)).toEqual(trimmed);
  await page.getByRole("button", { name: "Redo edit", exact: true }).click();
  await saved(page, locale);
  expect(await composition(request)).toEqual(split);
  await page
    .getByRole("button", {
      name: text(locale, "app.navigation.switchProject"),
      exact: true,
    })
    .click();
  await openFilm(page, path, locale);
  await navigate(page, "edit", locale);
  await saved(page, locale);
  expect(await composition(request)).toEqual(split);
  await mode(page, locale, "precision");
  await page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"))
    .selectOption(clip.id);
  await expect(page.locator(".precision-segment")).toHaveCount(2);
  expect((await intelligence(request, video.id)).markers).toEqual(
    storedMarkers,
  );
  await page
    .getByRole("button", { name: "Render preview", exact: true })
    .click();
  const rendered = page.getByLabel("Film preview", { exact: true });
  await expect(rendered).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(() =>
      rendered.evaluate((node) => (node as HTMLVideoElement).duration),
    )
    .toBeCloseTo(split.duration, 1);
  await rendered.evaluate((node) => (node as HTMLVideoElement).play());
  await expect
    .poll(() =>
      rendered.evaluate((node) => (node as HTMLVideoElement).currentTime),
    )
    .toBeGreaterThan(0);
  await rendered.evaluate((node) => (node as HTMLVideoElement).pause());
  const mp4 = await request.get(`${base}/preview`);
  expect(mp4.ok()).toBe(true);
  const movie = await mp4.body();
  expect(movie.length).toBeGreaterThan(1000);
  await writeFile(
    test.info().outputPath("precision-proposal-preview.mp4"),
    movie,
  );
  expect(await composition(request)).toEqual(split);
  expect(missingKeys).toEqual([]);
  for (const [name, hash] of originalHashes)
    expect(
      createHash("sha256")
        .update(await readFile(join(mediaDirectory, name)))
        .digest("hex"),
    ).toBe(hash);
});

for (const locale of ["zh-TW", "ja-JP"] as const) {
  test(`${locale} precision smoke keeps source analysis and navigation localized at desktop sizes`, async ({
    page,
    request,
  }) => {
    const missingKeys: string[] = [];
    page.on("console", (message) => {
      if (/Missing translation|Not found.*key/.test(message.text()))
        missingKeys.push(message.text());
    });
    const { video } = await createSourceFilm(page, request, locale);
    await analysisPanel(page, locale);
    await page
      .getByLabel(text(locale, "precision.language"))
      .selectOption(locale === "zh-TW" ? "zh" : "ja");
    await analyze(page, request, locale, video.id, "transcribe");
    await analyze(page, request, locale, video.id, "waveform");
    const evidence = await intelligence(request, video.id);
    expect(evidence.transcript!.provenance.model).toBe(
      "fixture-protocol-not-asr",
    );
    expect(evidence.transcript!.language).toBe(
      locale === "zh-TW" ? "zh" : "ja",
    );
    await seekWord(
      page,
      locale,
      1,
      evidence.transcript!.segments[0]!.words![1]!.start,
    );
    await screenChecks(page, locale);
    if (locale === "zh-TW") {
      // Exercise the actual runtime locale resolver without rebuilding media or
      // adding a production test hook. The pseudo locale is development-only.
      const beforeLocaleSwitch = await composition(request);
      const switchedLocale = await page.evaluate(async () => {
        const modulePath = "/src/i18n/index.ts";
        const { setUiLocale, uiLocale } = await import(modulePath);
        await setUiLocale("en-XA");
        return uiLocale.value;
      });
      expect(switchedLocale).toBe("en-XA");
      await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
      await screenChecks(page, "en-XA");
      expect(await composition(request)).toEqual(beforeLocaleSwitch);
    }
    expect(missingKeys).toEqual([]);
  });
}

test("a first-visit Precision editor retains mutation barriers and history across workspace navigation", async ({
  page,
  request,
}) => {
  const locale = "en-US";
  const { video, clip, audioClip } = await createSourceFilm(
    page,
    request,
    locale,
    "-lazy-mutation-barrier",
  );
  const filmId = (await project(request)).id;
  const cutId = (await composition(request)).id;

  // Prepare with the regular product flow, then start a fresh app session in
  // Library. This deliberately exercises the first lazy editor mount.
  await navigate(page, "library");
  let editorReads = 0;
  const editorPath = `/api/compositions/${cutId}/editor`;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === editorPath) editorReads++;
  });
  await page.reload();
  await expect(page.locator(".asset-card")).toHaveCount(3);
  await expect(page.locator(".workspace-library")).toBeVisible();
  await expect(page.locator(".timeline-editor")).toHaveCount(0);
  expect(editorReads).toBe(0);
  await navigate(page, "edit");
  await saved(page, locale);
  expect(editorReads).toBe(1);
  await page.locator(`[id="clip-${clip.id}"]`).click();
  await mode(page, locale, "precision");
  const trimIn = page.getByRole("spinbutton", {
    name: text(locale, "precision.trimIn"),
    exact: true,
  });
  await expect(trimIn).toBeEnabled();
  const beforeEdits = await composition(request);
  const initialIn = clipById(beforeEdits, clip.id).sourceIn ?? 0;
  for (const offset of [0.25, 0.5]) {
    await trimIn.fill(String(initialIn + offset));
    await trimIn.press("Tab");
    await applySourceRange(page, locale);
    expect(clipById(await composition(request), clip.id).sourceIn).toBeCloseTo(
      initialIn + offset,
      6,
    );
  }
  const undo = page.getByRole("button", { name: "Undo edit", exact: true });
  const redo = page.getByRole("button", { name: "Redo edit", exact: true });
  await undo.click();
  await saved(page, locale);
  const beforeMarker = await composition(request);
  expect(clipById(beforeMarker, clip.id).sourceIn).toBeCloseTo(
    initialIn + 0.25,
    6,
  );
  const assertVisibleStoryTiming = async (acknowledged: Composition) => {
    const selected = clipById(acknowledged, clip.id);
    const beatClips = allClips(acknowledged).filter(
      (entry) => entry.beatId === selected.beatId,
    );
    const beatSpan =
      Math.max(
        ...beatClips.map(
          (entry) => entry.timelineStart + entry.timelineDuration,
        ),
      ) - Math.min(...beatClips.map((entry) => entry.timelineStart));
    // Precision commits while the Story rail is hidden. A visible return must
    // show the acknowledged trim, including the beat's full timeline span.
    await mode(page, locale, "story");
    const railClip = page.locator(`[id="clip-${clip.id}"]`);
    await expect(railClip).toBeVisible();
    await expect(railClip).toHaveAttribute("aria-pressed", "true");
    const beat = page.locator(".editor-beat").filter({ has: railClip });
    const directText = (element: Element) =>
      Array.from(element.childNodes)
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent)
        .join("")
        .trim();
    await expect
      .poll(() =>
        railClip.locator(".editor-clip-meta > small").evaluate(directText),
      )
      .toBe(formatDuration(selected.timelineDuration));
    await expect
      .poll(() => beat.locator(".editor-beat-time").evaluate(directText))
      .toBe(formatDuration(beatSpan));
    expect(await composition(request)).toEqual(acknowledged);
    await mode(page, locale, "precision");
    await expect(trimIn).toBeVisible();
  };
  expect(clipById(beforeMarker, clip.id).timelineDuration).not.toBe(
    clipById(beforeEdits, clip.id).timelineDuration,
  );
  await assertVisibleStoryTiming(beforeMarker);
  // Both histories are genuinely available before the held request.
  await expect(undo).toBeEnabled();
  await expect(redo).toBeEnabled();
  const previousMarkers = (await intelligence(request, video.id)).markers;
  const instance = page.locator(".timeline-editor");
  await instance.evaluate((node) =>
    node.setAttribute("data-integration-instance", "retained"),
  );
  const preview = page.getByLabel(text(locale, "precision.sourcePreview"), {
    exact: true,
  });
  const previewSource = await preview.getAttribute("src");
  const sourcePicker = page
    .locator(".precision-source-picker")
    .getByLabel(text(locale, "precision.selectedClip"));
  const markerButton = page.getByRole("button", {
    name: text(locale, "precision.addMarker"),
    exact: true,
  });
  const waveform = page.getByRole("group", {
    name: text(locale, "precision.waveform"),
    exact: true,
  });
  const modes = page.getByRole("group", {
    name: text(locale, "precision.modeLabel"),
    exact: true,
  });
  const navigation = page.getByRole("navigation", {
    name: text(locale, "app.navigation.label"),
    exact: true,
  });
  let releaseMarker!: () => void;
  const markerGate = new Promise<void>((resolve) => {
    releaseMarker = resolve;
  });
  let heldMarker: TimelineMarker | undefined;
  const markerPath = `/api/assets/${video.id}/markers`;
  const competingWrites: string[] = [];
  let recordCompetingWrites = true;
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (
      recordCompetingWrites &&
      request.method() === "POST" &&
      (path === `/api/compositions/${cutId}/undo` ||
        path === `/api/compositions/${cutId}/redo` ||
        path === "/api/project/close")
    )
      competingWrites.push(path);
  });
  await page.route(`**${markerPath}`, async (route) => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    // The write is real and successful; only its acknowledgement is held.
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    heldMarker = (await response.json()).marker as TimelineMarker;
    await markerGate;
    await route.fulfill({ response });
  });
  try {
    await waveform.press("Shift+ArrowRight");
    await markerButton.click();
    await expect.poll(() => heldMarker?.id).toBeTruthy();
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    await waveform.press("ControlOrMeta+z");
    await waveform.press("ControlOrMeta+Shift+z");

    await sourcePicker.selectOption(audioClip.id);
    await expect(preview).toHaveAttribute("src", previewSource!);
    await expect(page.locator(`[id="clip-${clip.id}"]`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await mode(page, locale, "story");
    await expect(
      modes.getByRole("button", {
        name: text(locale, "precision.precisionMode"),
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await navigate(page, "export");
    await expect(
      navigation.getByRole("button", {
        name: text(locale, "app.navigation.edit"),
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");
    await page
      .getByRole("button", { name: "Switch project", exact: true })
      .click();
    await expect(instance).toBeVisible();
    expect((await project(request)).id).toBe(filmId);
    expect(await composition(request)).toEqual(beforeMarker);
    expect(competingWrites).toEqual([]);

    releaseMarker();
    await expect(markerButton).toBeEnabled();
    await expect(undo).toBeEnabled();
    await expect(redo).toBeEnabled();
    recordCompetingWrites = false;
    const persisted = (await intelligence(request, video.id)).markers;
    expect(persisted).toHaveLength(previousMarkers.length + 1);
    expect(persisted).toContainEqual(heldMarker);
    expect(heldMarker).toMatchObject({ assetId: video.id, type: "manual" });
    expect(await composition(request)).toEqual(beforeMarker);

    await navigate(page, "library");
    await expect(page.locator(".workspace-library")).toBeVisible();
    await expect(instance).toHaveAttribute(
      "data-integration-instance",
      "retained",
    );
    await navigate(page, "edit");
    await saved(page, locale);
    await expect(instance).toHaveAttribute(
      "data-integration-instance",
      "retained",
    );
    await expect(
      modes.getByRole("button", {
        name: text(locale, "precision.precisionMode"),
        exact: true,
      }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(undo).toBeEnabled();
    await expect(redo).toBeEnabled();
    await redo.click();
    await saved(page, locale);
    expect(clipById(await composition(request), clip.id).sourceIn).toBeCloseTo(
      initialIn + 0.5,
      6,
    );
    await assertVisibleStoryTiming(await composition(request));
    await undo.click();
    await saved(page, locale);
    expect(await composition(request)).toEqual(beforeMarker);
    await assertVisibleStoryTiming(beforeMarker);
    expect((await intelligence(request, video.id)).markers).toContainEqual(
      heldMarker,
    );
  } finally {
    releaseMarker();
    // Release our held route before the suite's wait-for-routes teardown.
    await page.unrouteAll({ behavior: "wait" });
  }
});
