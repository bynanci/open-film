import {
  appendFile,
  mkdtemp,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import type { Composition, MediaAsset } from "@openfilm/core";
import { OpenFilmApplication } from "@openfilm/application";
import { hashFile } from "@openfilm/media";
import { initialLocale, navigate, openFilm } from "./ui-helpers.js";

const base = "http://127.0.0.1:4310/api";
const compositionId = "silence-review-cut";
const roots: string[] = [];

test.use({ viewport: { width: 1024, height: 768 }, actionTimeout: 15_000 });

function wave(duration: number): Buffer {
  const rate = 48_000;
  const samples = duration * rate;
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write("RIFF", 0);
  bytes.writeUInt32LE(36 + samples * 2, 4);
  bytes.write("WAVE", 8);
  bytes.write("fmt ", 12);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    const seconds = index / rate;
    const quiet =
      duration > 4
        ? seconds < duration - 1 && seconds % 1 >= 0.25
        : (seconds >= 0.75 && seconds < 1.5) ||
          (seconds >= 2 && seconds < 2.75);
    const value = quiet
      ? 0
      : Math.round(12_000 * Math.sin((2 * Math.PI * 440 * index) / rate));
    bytes.writeInt16LE(value, 44 + index * 2);
  }
  return bytes;
}

async function createProject(
  request: APIRequestContext,
  open = true,
  duration = 4,
) {
  const root = await mkdtemp(join(tmpdir(), "openfilm-silence-review-ui-"));
  roots.push(root);
  const source = join(root, "synthetic-voice.wav");
  await writeFile(source, wave(duration));
  const app = await OpenFilmApplication.create(
    join(root, "silence-review.openfilm"),
    "Synthetic silence review",
  );
  app.project.settings = { width: 320, height: 180, frameRate: 25 };
  const asset: MediaAsset = {
    id: "synthetic-voice",
    name: "synthetic-voice.wav",
    uri: pathToFileURL(source).href,
    contentHash: await hashFile(source),
    mediaType: "audio",
    duration,
    tags: [],
    state: {},
    metadata: {},
  };
  app.catalog.upsertAsset(asset);
  app.project.stories.push({
    id: "silence-review-story",
    title: "Synthetic voice",
    targetDuration: duration,
    maxDuration: duration * 2,
    beats: [
      {
        id: "voice-beat",
        title: "Voice",
        selectedAssetIds: [asset.id],
        candidateAssetIds: [asset.id],
      },
    ],
  });
  app.project.timelines.push({
    id: compositionId,
    storyId: "silence-review-story",
    duration,
    tracks: [
      {
        id: "voice-track",
        type: "audio",
        clips: [
          {
            id: "synthetic-voice-clip",
            assetId: asset.id,
            beatId: "voice-beat",
            sourceIn: 0,
            sourceOut: duration,
            timelineStart: 0,
            timelineDuration: duration,
          },
        ],
      },
    ],
  });
  await app.save();
  const projectId = app.project.id;
  const projectPath = app.directory;
  app.close();
  if (open) {
    const opened = await request.post(`${base}/project/open`, {
      data: { path: projectPath },
    });
    expect(opened.ok(), await opened.text()).toBe(true);
  }
  return { root, projectId, projectPath, source, asset };
}

async function composition(request: APIRequestContext): Promise<Composition> {
  const response = await request.get(`${base}/project`);
  expect(response.ok()).toBe(true);
  const project = (await response.json()).project;
  return project.timelines.find(
    (entry: Composition) => entry.id === compositionId,
  )!;
}

async function openSilenceReview(page: Page) {
  await page.goto("/");
  await navigate(page, "edit");
  await expect(page.locator("#clip-synthetic-voice-clip")).toBeVisible();
  await page
    .getByRole("group", { name: "Editing mode", exact: true })
    .getByRole("button", { name: "Precision", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Silence review", exact: true })
    .click();
  await expect(page.locator(".silence-review")).toBeVisible();
}

test.beforeEach(async ({ request }) => {
  const closed = await request.post(`${base}/project/close`, { data: {} });
  expect(closed.ok()).toBe(true);
});

test.afterEach(async ({ request }) => {
  const closed = await request.post(`${base}/project/close`, { data: {} });
  expect(closed.ok()).toBe(true);
  await Promise.all(
    roots.splice(0).map((root) =>
      rm(root, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 100,
      }),
    ),
  );
});

test("analyzes, revises an immutable Review, applies through the editor history, and reopens", async ({
  page,
  request,
}) => {
  const fixture = await createProject(request);
  await initialLocale(page, "en-US");
  await openSilenceReview(page);

  const analyze = page.getByRole("button", {
    name: "Analyze silence",
    exact: true,
  });
  await analyze.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".silence-candidate")).toHaveCount(2, {
    timeout: 30_000,
  });
  await expect(
    page.getByRole("status").filter({ hasText: "Review candidates" }),
  ).toBeVisible();

  const checkboxes = page.locator(".silence-candidate input[type=checkbox]");
  await expect(checkboxes).toHaveCount(2);
  await expect(page.locator(".silence-pages")).toHaveCount(0);
  await checkboxes.nth(1).focus();
  await page.keyboard.press("Space");
  await expect(page.getByText(/Create a new durable Review/)).toBeVisible();

  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => window.scrollTo(0, 0));
    const panel = page.locator(".silence-review");
    await expect(panel).toBeVisible();
    const overflow = await panel.evaluate((node) => ({
      width: node.clientWidth,
      scrollWidth: node.scrollWidth,
      offenders: Array.from(node.querySelectorAll<HTMLElement>("*"))
        .filter((child) => child.scrollWidth > child.clientWidth + 1)
        .map((child) => ({
          tag: child.tagName,
          className: child.className,
          width: child.clientWidth,
          scrollWidth: child.scrollWidth,
          text: child.textContent?.slice(0, 60),
        }))
        .slice(0, 8),
    }));
    expect(
      overflow.scrollWidth <= overflow.width,
      JSON.stringify(overflow),
    ).toBe(true);
    const reducedMotion = await panel.evaluate(
      () => matchMedia("(prefers-reduced-motion: reduce)").matches,
    );
    expect(reducedMotion).toBe(true);
    const transitionDuration = await analyze.evaluate(
      (node) => getComputedStyle(node).transitionDuration,
    );
    expect(transitionDuration).toMatch(/^(0ms|0s)$/u);
    const screenshotDirectory = join(process.cwd(), "docs", "screenshots");
    await mkdir(screenshotDirectory, { recursive: true });
    await page.screenshot({
      path: join(
        screenshotDirectory,
        `silence-review-${viewport.width}x${viewport.height}.png`,
      ),
      fullPage: true,
      animations: "disabled",
    });
  }

  const jobsResponse = await request.get(`${base}/jobs`);
  expect(jobsResponse.ok()).toBe(true);
  const jobs = (await jobsResponse.json()).jobs as Array<{
    id: string;
    type: string;
    silenceAnalysis?: { projectId: string; compositionId: string };
  }>;
  const originalJob = jobs.find(
    (job) =>
      job.type === "silence-analysis" &&
      job.silenceAnalysis?.projectId === fixture.projectId &&
      job.silenceAnalysis.compositionId === compositionId,
  )!;
  const originalResponse = await request.get(
    `${base}/silence/jobs/${encodeURIComponent(originalJob.id)}/review`,
  );
  expect(originalResponse.ok()).toBe(true);
  const originalReview = await originalResponse.json();
  const selectedCheckbox = checkboxes.nth(0);
  await expect(selectedCheckbox).toBeChecked();

  const reviseResponsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/silence/jobs/${originalJob.id}/review` &&
      response.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Create updated Review", exact: true })
    .click();
  const reviseResponse = await reviseResponsePromise;
  expect(reviseResponse.status()).toBe(202);
  await expect(
    page.getByRole("button", { name: "Accept removal", exact: true }),
  ).toBeEnabled({
    timeout: 30_000,
  });
  const childJob = (await reviseResponse.json()).job;
  const revisedResponse = await request.get(
    `${base}/silence/jobs/${encodeURIComponent(childJob.id)}/review`,
  );
  expect(revisedResponse.ok()).toBe(true);
  const revisedReview = await revisedResponse.json();
  expect(originalReview.review.proposal.selectedCandidateIds).toHaveLength(2);
  expect(revisedReview.review.proposal.selectedCandidateIds).toHaveLength(1);
  expect(revisedReview.review.proposal.sourceHash).toBe(
    originalReview.review.proposal.sourceHash,
  );

  const candidate = page.locator(".silence-candidate").first();
  const preview = candidate.getByRole("button", {
    name: "Preview",
    exact: true,
  });
  await preview.click();
  const audio = page.locator(".precision-player-region audio");
  await expect
    .poll(
      () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime),
      {
        timeout: 5_000,
      },
    )
    .toBeGreaterThan(0.5);

  const beforeAudition = await composition(request);
  const audition = page.getByRole("region", {
    name: "Rendered seam audition",
    exact: true,
  });
  const auditionResponsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith(
        `/silence/jobs/${childJob.id}/audition`,
      ) && response.request().method() === "POST",
  );
  const prepareAudition = audition.getByRole("button", {
    name: "Render before / after",
    exact: true,
  });
  await prepareAudition.focus();
  await page.keyboard.press("Enter");
  const auditionResponse = await auditionResponsePromise;
  expect(auditionResponse.ok(), await auditionResponse.text()).toBe(true);
  const rendered = await auditionResponse.json();
  expect(rendered.parity).toBe("renderer");
  expect(rendered.reviewId).toBe(revisedReview.review.reviewId);
  expect(rendered.seams.length).toBeGreaterThan(0);
  for (const name of ["Play original mix", "Play edited mix"]) {
    const pcmResponse = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname.includes("/record-audio-preview/") &&
        new URL(response.url()).pathname.endsWith("/pcm"),
    );
    await audition.getByRole("button", { name, exact: true }).click();
    const pcm = await pcmResponse;
    expect(pcm.ok(), await pcm.text()).toBe(true);
    expect(pcm.headers()["x-openfilm-pcm-sample-rate"]).toBe("48000");
    expect(pcm.headers()["x-openfilm-pcm-channels"]).toBe("2");
    await expect
      .poll(() => audio.evaluate((node) => (node as HTMLAudioElement).paused))
      .toBe(true);
    await audition
      .getByRole("button", { name: "Stop audition", exact: true })
      .click();
  }
  // Switching back to the native source controls must retire a buffered
  // comparison even when its first block has not arrived yet.
  const originalMix = audition.getByRole("button", {
    name: "Play original mix",
    exact: true,
  });
  const pcmUrl = /\/record-audio-preview\/[^/]+\/pcm\?/;
  // Leave PCM pending until the player itself aborts the request.
  await page.route(pcmUrl, () => undefined);
  try {
    const started = page.waitForRequest(pcmUrl);
    await originalMix.click();
    const pending = await started;
    await expect(originalMix).toHaveAttribute("aria-pressed", "true");
    const aborted = page.waitForEvent("requestfailed", {
      predicate: (req) => req === pending,
      timeout: 5000,
    });
    await audio.evaluate((node: HTMLAudioElement) => node.play());
    await aborted;
    await expect(originalMix).toHaveAttribute("aria-pressed", "false");
    expect(await audio.evaluate((node: HTMLAudioElement) => node.paused)).toBe(
      false,
    );
  } finally {
    await page.unroute(pcmUrl);
    await audio.evaluate((node: HTMLAudioElement) => node.pause());
  }
  await expect(originalMix).toBeEnabled();
  expect(await composition(request)).toEqual(beforeAudition);
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1920, height: 1080 },
  ]) {
    await page.setViewportSize(viewport);
    const afterControl = audition.getByRole("button", {
      name: "Play edited mix",
      exact: true,
    });
    await audition
      .getByText(/^Reviewed removal:/)
      .evaluate((node) =>
        node.scrollIntoView({ block: "start", inline: "nearest" }),
      );
    await page.evaluate(() => window.scrollTo(0, 0));
    await expect(afterControl).toBeVisible();
    await expect(
      audition.getByRole("button", { name: "Play original mix", exact: true }),
    ).toBeVisible();
    await expect(
      audition.getByRole("button", { name: "Stop audition", exact: true }),
    ).toBeVisible();
    await afterControl.evaluate((node) =>
      (node as HTMLElement).focus({ preventScroll: true }),
    );
    await expect(afterControl).toBeFocused();
    expect(
      await audition.evaluate((node) => node.scrollWidth <= node.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: join(
        process.cwd(),
        "docs",
        "screenshots",
        `silence-audition-${viewport.width}x${viewport.height}.png`,
      ),
      fullPage: true,
      animations: "disabled",
    });
  }

  const accept = page.getByRole("button", {
    name: "Accept removal",
    exact: true,
  });
  await accept.click();
  const confirmation = page.getByRole("dialog", {
    name: "Remove selected silence?",
  });
  await expect(confirmation).toBeVisible();
  await expect(confirmation).toContainText("synthetic-voice.wav");
  await page.keyboard.press("Escape");
  await expect(confirmation).toHaveCount(0);
  await expect(accept).toBeFocused();

  await accept.click();
  await expect(confirmation).toBeVisible();
  const applyUrl = `**/api/silence/jobs/${childJob.id}/apply`;
  await page.route(applyUrl, (route) =>
    route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({ error: { code: "revision.conflict" } }),
    }),
  );
  await confirmation
    .getByRole("button", { name: "Apply reviewed edit", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "The source or edit changed" }),
  ).toBeVisible();
  expect((await composition(request)).duration).toBe(4);
  await page.unroute(applyUrl);
  const applyResponsePromise = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname ===
        `/api/silence/jobs/${childJob.id}/apply` &&
      response.request().method() === "POST",
  );
  await confirmation
    .getByRole("button", { name: "Apply reviewed edit", exact: true })
    .click();
  expect((await applyResponsePromise).ok()).toBe(true);
  await expect(
    page.getByRole("heading", { name: "Silence review", exact: true }),
  ).toBeFocused();
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");

  const applied = await composition(request);
  await expect(page.locator(".precision-silence-candidate")).toHaveCount(0);
  expect(applied.duration).toBeCloseTo(
    4 - revisedReview.review.proposal.totalDurationReduced,
    2,
  );
  expect(applied.tracks[0]!.clips.length).toBeGreaterThan(1);

  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await expect.poll(async () => (await composition(request)).duration).toBe(4);
  await page.getByRole("button", { name: "Redo edit", exact: true }).click();
  await expect
    .poll(async () => (await composition(request)).duration)
    .toBeCloseTo(applied.duration, 2);
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");

  const closed = await request.post(`${base}/project/close`, { data: {} });
  expect(closed.ok()).toBe(true);
  const reopened = await request.post(`${base}/project/open`, {
    data: { path: fixture.projectPath },
  });
  expect(reopened.ok(), await reopened.text()).toBe(true);
  await page.reload();
  await navigate(page, "edit");
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  await expect
    .poll(async () => (await composition(request)).duration)
    .toBeCloseTo(applied.duration, 2);
  const reopenedJobs = await request.get(`${base}/jobs`);
  expect(reopenedJobs.ok()).toBe(true);
  expect(
    (await reopenedJobs.json()).jobs.some(
      (job: { id: string; status: string }) =>
        job.id === childJob.id && job.status === "completed",
    ),
  ).toBe(true);
});

test("keeps selections and waveform markers across pages and saves the exact ordered review", async ({
  page,
  request,
}) => {
  const fixture = await createProject(request, true, 54);
  const before = await composition(request);
  await initialLocale(page, "en-US");
  await openSilenceReview(page);
  const waitForReview = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        /^\/api\/silence\/jobs\/[^/]+\/review$/.test(
          new URL(response.url()).pathname,
        ),
    );
  const analysis = waitForReview();
  await page
    .getByRole("button", { name: "Analyze silence", exact: true })
    .click();
  const original = (await (await analysis).json()).review.proposal;
  expect(original.candidates).toHaveLength(53);
  expect(original.selectedCandidateIds).toHaveLength(53);
  const rows = page.locator(".silence-candidate");
  const inputs = rows.getByRole("checkbox");
  const marks = page.locator(".precision-silence-candidate");
  const range = page.getByRole("combobox", { name: "Silence candidate range" });
  const next = page.getByRole("button", { name: "Next silence candidates" });
  const previous = page.getByRole("button", {
    name: "Previous silence candidates",
  });
  const accept = page.getByRole("button", {
    name: "Accept removal",
    exact: true,
  });
  await expect(rows).toHaveCount(25);
  await expect(marks).toHaveCount(53);
  await expect(range.locator("option")).toHaveText([
    "1–25 of 53",
    "26–50 of 53",
    "51–53 of 53",
  ]);
  await expect(previous).toBeDisabled();
  await expect(accept).toBeEnabled();
  await inputs.first().press("Space");
  await expect(marks.first()).toHaveClass(/excluded/);
  await expect(accept).toBeDisabled();

  await next.press("Enter");
  await expect(range).toHaveValue("1");
  await expect(rows.first()).toHaveAttribute("aria-posinset", "26");
  await expect(rows.first()).toHaveAttribute("aria-setsize", "53");
  await inputs.nth(2).uncheck();
  await expect(marks.nth(27)).toHaveClass(/excluded/);
  await next.press("Enter");
  await expect(range).toBeFocused();
  await expect(next).toBeDisabled();
  await expect(rows).toHaveCount(3);
  await expect(rows.last().locator(".silence-candidate-index")).toHaveText(
    "53",
  );
  await inputs.last().uncheck();
  await expect(page.locator(".silence-summary strong").first()).toHaveText(
    "50",
  );
  await expect(
    page.locator(".precision-silence-candidate.excluded"),
  ).toHaveCount(3);
  const toolbar = page.locator(".precision-wave-toolbar");
  const beforeZoom = Number(await marks.first().getAttribute("x"));
  await toolbar.getByRole("button", { name: "Zoom in", exact: true }).click();
  await expect(marks).toHaveCount(27);
  expect(Number(await marks.first().getAttribute("x"))).toBeCloseTo(
    beforeZoom * 2,
  );
  await toolbar.getByRole("button", { name: "Zoom out", exact: true }).click();
  await expect(marks).toHaveCount(53);
  await expect(marks.last()).toHaveClass(/excluded/);

  await previous.click();
  await expect(inputs.nth(2)).not.toBeChecked();
  await range.selectOption("0");
  await expect(inputs.first()).not.toBeChecked();
  await range.selectOption("2");
  await expect(inputs.last()).not.toBeChecked();
  await rows
    .last()
    .getByRole("button", { name: "Preview", exact: true })
    .click();
  await expect
    .poll(() =>
      page
        .locator(".precision-player-region audio")
        .evaluate((node) => (node as HTMLAudioElement).currentTime),
    )
    .toBeGreaterThan(52);
  await page.getByRole("button", { name: "Jump to review actions" }).click();
  await expect(page.locator(".silence-review-actions")).toBeFocused();
  const revised = waitForReview();
  await page
    .getByRole("button", { name: "Create updated Review", exact: true })
    .click();
  const saved = (await (await revised).json()).review.proposal;
  expect(saved.selectedCandidateIds).toEqual(
    original.selectedCandidateIds.filter(
      (_id: string, index: number) => ![0, 27, 52].includes(index),
    ),
  );
  await expect(accept).toBeEnabled();
  await expect(range).toHaveValue("0");
  await expect(inputs.first()).not.toBeChecked();
  expect(await composition(request)).toEqual(before);
  await range.selectOption("2");
  await appendFile(fixture.source, Buffer.from([0]));
  await page
    .getByRole("button", { name: "Reconnect to job", exact: true })
    .click();
  await expect(page.locator(".silence-status")).toHaveText(
    "Edit changed · review again",
  );
  await expect(inputs.last()).toBeDisabled();
  await expect(accept).toBeDisabled();
  await range.selectOption("1");
  await expect(inputs.nth(2)).not.toBeChecked();
  await expect(inputs.nth(2)).toBeDisabled();
  expect(await composition(request)).toEqual(before);

  // Once the original bytes are back, the saved selection still owns the
  // edit, including the exclusions that are not on the current page.
  await writeFile(fixture.source, wave(54));
  await page
    .getByRole("button", { name: "Reconnect to job", exact: true })
    .click();
  await expect(accept).toBeEnabled();
  await accept.click();
  const applied = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      /^\/api\/silence\/jobs\/[^/]+\/apply$/.test(
        new URL(response.url()).pathname,
      ),
  );
  await page
    .getByRole("button", { name: "Apply reviewed edit", exact: true })
    .click();
  expect((await applied).ok()).toBe(true);
  await expect(marks).toHaveCount(0);
  const cut = await composition(request);
  expect(cut.duration).toBeCloseTo(54 - saved.totalDurationReduced, 2);
  expect(cut.tracks[0]!.clips).toHaveLength(51);
});

test("blocks acceptance after the analyzed source becomes stale", async ({
  page,
  request,
}) => {
  const fixture = await createProject(request);
  await initialLocale(page, "en-US");
  await openSilenceReview(page);
  await page
    .getByRole("button", { name: "Analyze silence", exact: true })
    .click();
  await expect(page.locator(".silence-candidate").first()).toBeVisible({
    timeout: 30_000,
  });

  await appendFile(fixture.source, Buffer.from([0]));
  await page
    .getByRole("button", { name: "Reconnect to job", exact: true })
    .click();
  await expect(page.locator(".silence-status")).toHaveText(
    "Edit changed · review again",
    { timeout: 10_000 },
  );
  await expect(
    page.getByRole("button", { name: "Accept removal", exact: true }),
  ).toBeDisabled();
  expect((await composition(request)).duration).toBe(4);
});

test("keeps Silence Review controls translated in Traditional Chinese and Japanese", async ({
  page,
  request,
}) => {
  await createProject(request);
  for (const [locale, label] of [
    ["zh-TW", "靜音審閱"],
    ["ja-JP", "無音レビュー"],
  ] as const) {
    await initialLocale(page, locale);
    await page.goto("/");
    await navigate(page, "edit", locale);
    await page
      .getByRole("group", {
        name: locale === "ja-JP" ? "編集モード" : "剪輯模式",
        exact: true,
      })
      .getByRole("button", {
        name: locale === "ja-JP" ? "精密" : "精準",
        exact: true,
      })
      .click();
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(page.locator(".silence-review")).toBeVisible();
    await expect(
      page.getByLabel(locale === "ja-JP" ? "無音しきい値" : "靜音門檻"),
    ).toBeVisible();
  }
});

test("discards prepared audition when switching films with reused source and clip IDs", async ({
  page,
  request,
}) => {
  const first = await createProject(request);
  const second = await createProject(request, false);
  await initialLocale(page, "en-US");
  await openSilenceReview(page);
  const originalCut = await composition(request);
  await page
    .getByRole("button", { name: "Analyze silence", exact: true })
    .click();
  await expect(page.locator(".silence-candidate")).toHaveCount(2, {
    timeout: 30_000,
  });
  const audition = page.getByRole("region", {
    name: "Rendered seam audition",
    exact: true,
  });
  const preparedResponse = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/audition") &&
      response.request().method() === "POST",
  );
  await audition
    .getByRole("button", { name: "Render before / after", exact: true })
    .click();
  const response = await preparedResponse;
  expect(response.ok(), await response.text()).toBe(true);
  const prepared = await response.json();
  await expect(
    audition.getByRole("button", { name: "Play edited mix", exact: true }),
  ).toBeEnabled();
  const oldPcmUrl = `${base}/record-audio-preview/${encodeURIComponent(prepared.after.id)}/pcm?startSample=0&count=1`;
  expect((await request.get(oldPcmUrl)).status()).toBe(200);
  expect(await composition(request)).toEqual(originalCut);
  await page
    .getByRole("button", { name: "Switch project", exact: true })
    .click();
  await expect(page.locator(".launcher-actions")).toBeVisible();
  await openFilm(page, second.projectPath);
  await navigate(page, "edit");
  await expect(page.locator("#clip-synthetic-voice-clip")).toBeVisible();
  await page
    .getByRole("group", { name: "Editing mode", exact: true })
    .getByRole("button", { name: "Precision", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Silence review", exact: true })
    .click();
  await expect(page.locator(".silence-review")).toBeVisible();
  await expect(page.locator(".silence-candidate")).toHaveCount(0);
  await expect(page.locator(".silence-audition")).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Play edited mix", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByText(/^Reviewed removal:/)).toHaveCount(0);
  const retiredPcm = await request.get(oldPcmUrl);
  expect(retiredPcm.status()).toBe(404);
  expect((await retiredPcm.json()).code).toBe("request.notFound");
  const currentProject = await request.get(`${base}/project`);
  expect(currentProject.ok()).toBe(true);
  expect((await currentProject.json()).project.id).toBe(second.projectId);
  expect(await composition(request)).toEqual(originalCut);
  const savedFirst = JSON.parse(
    await readFile(join(first.projectPath, "project.json"), "utf8"),
  );
  expect(
    savedFirst.timelines.find((cut: Composition) => cut.id === compositionId),
  ).toEqual(originalCut);
});
