import { createHash } from "node:crypto";
import { initialLocale, navigate, uiText } from "./ui-helpers.js";
import { link, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { test, expect } from "@playwright/test";
import { OpenFilmApplication } from "@openfilm/application";
import type { Clip, MediaAsset } from "@openfilm/core";
import { createThumbnail } from "@openfilm/media";
import { generateSampleMedia } from "../../fixtures/sample-media/generate.mjs";

test.use({ actionTimeout: 15_000, viewport: { width: 1280, height: 720 } });
test.beforeEach(async ({ page }) => {
  await initialLocale(page);
});

const base = "http://127.0.0.1:4310";
const roots: string[] = [];
test.afterAll(async ({ request }) => {
  expect(
    (await request.post(`${base}/api/project/close`, { data: {} })).ok(),
  ).toBe(true);
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
});

test("keeps 500 video clips on cached lazy thumbnails and decodes only the selected source", async ({
  page,
  request,
}) => {
  const root = await mkdtemp(join(tmpdir(), "openfilm-timeline-scale-"));
  roots.push(root);
  const generated = join(root, "generated");
  await generateSampleMedia(generated);
  const original = join(generated, "04-motion.mp4");
  const originalHash = createHash("sha256")
    .update(await readFile(original))
    .digest("hex");
  const media = join(root, "media");
  await mkdir(media);
  const project = join(root, "large-cut.openfilm");
  const app = await OpenFilmApplication.create(project, "Five hundred moments");
  const thumbnail = "cache/thumbnails/scale-reference.jpg";
  await mkdir(join(project, "cache", "thumbnails"), { recursive: true });
  const descriptor: MediaAsset = {
    id: "reference",
    uri: pathToFileURL(original).href,
    name: "Reference motion",
    mediaType: "video",
    duration: 3,
    dimensions: { width: 320, height: 180 },
    frameRate: 24,
    tags: [],
    state: {},
    metadata: {},
  };
  await createThumbnail(descriptor, join(project, thumbnail));
  const clips: Clip[] = [];
  // These are 500 actual local catalog locations and timeline entries. Hard links
  // share the generated source bytes; every browser source request still traverses
  // the normal catalog lookup, range response and real media decoder.
  for (let index = 0; index < 500; index++) {
    const suffix = String(index).padStart(3, "0");
    const path = join(media, `${suffix}-motion.mp4`);
    await link(original, path);
    const id = `asset-${suffix}`;
    app.catalog.upsertAsset({
      ...descriptor,
      id,
      uri: pathToFileURL(path).href,
      name: `${suffix}-motion.mp4`,
      thumbnailUri: thumbnail,
      contentHash: originalHash,
    });
    clips.push({
      id: `scale-${suffix}`,
      assetId: id,
      beatId: `beat-${Math.floor(index / 50)}`,
      sourceIn: 0,
      sourceOut: 3,
      timelineStart: index * 3,
      timelineDuration: 3,
    });
  }
  app.project.mediaLibraries.push({
    id: "library",
    name: "Generated motion library",
    uri: pathToFileURL(media).href,
  });
  app.project.stories.push({
    id: "large-story",
    title: "A substantial cut",
    targetDuration: 1500,
    maxDuration: 1800,
    beats: Array.from({ length: 10 }, (_, index) => ({
      id: `beat-${index}`,
      title: `Chapter ${index + 1}`,
      candidateAssetIds: clips
        .filter((clip) => clip.beatId === `beat-${index}`)
        .map((clip) => clip.assetId),
    })),
  });
  app.project.timelines.push({
    id: "large-cut",
    storyId: "large-story",
    duration: 1500,
    tracks: [{ id: "video", type: "video", clips }],
  });
  app.close();
  expect(
    (
      await request.post(`${base}/api/project/open`, {
        data: { path: project },
      })
    ).ok(),
  ).toBe(true);

  const requestedSources = new Set<string>();
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (entry) => {
    const path = new URL(entry.url()).pathname;
    if (path.startsWith("/api/source/"))
      requestedSources.add(
        decodeURIComponent(path.slice("/api/source/".length)),
      );
  });
  // Project data makes the navigation visible before the boot-time source check
  // finishes. Keep that real request pending to exercise slower startup (as on
  // CI): navigation must advertise its disabled state instead of dropping clicks.
  let releaseStatus!: () => void;
  const statusGate = new Promise<void>((resolve) => {
    releaseStatus = resolve;
  });
  let signalStatus!: () => void;
  const statusStarted = new Promise<void>((resolve) => {
    signalStatus = resolve;
  });
  await page.route(
    "**/api/media/status",
    async (route) => {
      signalStatus();
      await statusGate;
      await route.continue();
    },
    { times: 1 },
  );
  await page.goto("/");
  await statusStarted;
  const editTab = page
    .getByRole("navigation", {
      name: uiText("en-US", "app.navigation.label"),
      exact: true,
    })
    .getByRole("button", {
      name: uiText("en-US", "app.navigation.edit"),
      exact: true,
    });
  try {
    await expect(editTab).toBeDisabled();
  } finally {
    releaseStatus();
  }
  await expect(editTab).toBeEnabled();
  await navigate(page, "edit");
  const editor = page.getByRole("region", {
    name: "Composition timeline",
    exact: true,
  });
  await expect(
    editor.getByRole("status").filter({ hasText: /^Saved$/ }),
  ).toBeVisible();
  await expect(editor.locator(".editor-clip")).toHaveCount(500);
  const thumbnails = editor.locator(".editor-clip img");
  await expect(thumbnails.first()).toBeAttached();
  expect(await thumbnails.count()).toBeLessThan(500);
  expect(
    await thumbnails.evaluateAll((images) =>
      images.every(
        (image) =>
          image.getAttribute("loading") === "eager" &&
          new URL((image as HTMLImageElement).src).pathname.startsWith(
            "/api/thumbnail/",
          ),
      ),
    ),
  ).toBe(true);
  await expect
    .poll(() =>
      thumbnails
        .first()
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  // Browsers may prefetch native lazy images many lanes beyond the stage.
  // Preserve every keyboard target while keeping distant requests off the wire.
  const lastThumbnail = page.locator("#clip-scale-499 img");
  await expect(lastThumbnail).toHaveCount(0);
  await expect(thumbnails.first()).toHaveAttribute(
    "src",
    /\/thumbnail\/asset-000(?:\?|$)/,
  );
  const player = page.getByLabel("Selected clip source preview", {
    exact: true,
  });
  await expect(page.locator("video")).toHaveCount(1);
  await expect
    .poll(() =>
      player.evaluate((video) => (video as HTMLVideoElement).readyState),
    )
    .toBeGreaterThanOrEqual(1);

  const monitorState = async () =>
    (
      await (
        await request.get(`${base}/api/compositions/large-cut/editor`)
      ).json()
    ).composition;
  const compositionBeforeGuides = await monitorState();
  await editor
    .getByLabel("Preview framing guide", { exact: true })
    .selectOption("vertical");
  await editor.getByRole("button", { name: "Rule of thirds" }).click();
  await editor.getByRole("button", { name: "Action and title safe" }).click();
  const guide = editor.locator(".editor-monitor-guide-frame");
  await expect(guide).toBeVisible();
  const guideBox = (await guide.boundingBox())!;
  expect(Math.abs(guideBox.width / guideBox.height - 9 / 16)).toBeLessThan(
    0.02,
  );
  await editor.locator(".editor-story-rail").focus();
  await page.keyboard.press("g");
  await expect(guide).toBeHidden();
  await page.keyboard.press("g");
  await expect(guide).toBeVisible();
  expect(await monitorState()).toEqual(compositionBeforeGuides);
  await editor.getByRole("button", { name: "Rule of thirds" }).click();
  await editor.getByRole("button", { name: "Action and title safe" }).click();
  await editor
    .getByLabel("Preview framing guide", { exact: true })
    .selectOption("landscape");

  const timecode = editor.locator(".editor-monitor-transport time");
  await expect(timecode).toHaveText("00:00:00:00");
  await editor.getByRole("button", { name: "Step forward one frame" }).click();
  await expect(timecode).toHaveText("00:00:00:01");
  await editor.getByRole("button", { name: "Step back one frame" }).click();
  await expect(timecode).toHaveText("00:00:00:00");
  const sourceOut = editor.getByLabel("Source out", { exact: true });
  await sourceOut.fill("0.5");
  await sourceOut.press("Tab");
  await expect(
    editor.getByRole("status").filter({ hasText: /^Saved$/ }),
  ).toBeVisible();
  await editor.getByRole("button", { name: "Loop selected clip" }).click();
  const loopEnabled = editor.getByRole("button", {
    name: "Looping selected clip",
  });
  await expect(loopEnabled).toHaveAttribute("aria-pressed", "true");
  await editor.getByRole("button", { name: "Play clip", exact: true }).click();
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    return video instanceof HTMLVideoElement && video.currentTime > 0.35;
  });
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    return video instanceof HTMLVideoElement && video.currentTime < 0.12;
  });
  await editor.getByRole("button", { name: "Pause clip", exact: true }).click();
  await loopEnabled.click();
  await expect(
    editor.getByRole("button", { name: "Loop selected clip" }),
  ).toHaveAttribute("aria-pressed", "false");
  await editor.getByRole("button", { name: "Play clip", exact: true }).click();
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    return (
      video instanceof HTMLVideoElement &&
      video.paused &&
      video.currentTime >= 0.48
    );
  });
  await editor
    .getByLabel("Selected clip source preview", { exact: true })
    .evaluate(async (element) => {
      await (element as HTMLVideoElement).play();
    });
  await page.waitForFunction(() => {
    const video = document.querySelector("video");
    return (
      video instanceof HTMLVideoElement &&
      !video.paused &&
      video.currentTime < 0.12
    );
  });
  await editor.getByRole("button", { name: "Pause clip", exact: true }).click();
  await sourceOut.fill("3");
  await sourceOut.press("Tab");
  await expect(
    editor.getByRole("status").filter({ hasText: /^Saved$/ }),
  ).toBeVisible();

  const compositionFrame = editor.locator(".editor-composition-frame");
  await expect(compositionFrame).toBeVisible();
  const scaleInput = editor.getByLabel("Clip scale", { exact: true });
  await scaleInput.fill("");
  await expect(compositionFrame).toBeVisible();
  expect(pageErrors).toEqual([]);
  await scaleInput.fill("1.2");
  await scaleInput.press("Tab");
  await expect(
    editor.getByRole("status").filter({ hasText: /^Saved$/ }),
  ).toBeVisible();

  const sourceScreen = editor.locator(".editor-source-screen");
  const frameAspect = app.project.settings.width / app.project.settings.height;
  async function expectCurrentViewportFit() {
    await expect
      .poll(async () => {
        const viewport = await sourceScreen.evaluate((element) => ({
          width: element.clientWidth,
          height: element.clientHeight,
        }));
        const frame = (await compositionFrame.boundingBox())!;
        const width = Math.min(viewport.width, viewport.height * frameAspect);
        return Math.max(
          Math.abs(frame.width - width),
          Math.abs(frame.height - width / frameAspect),
        );
      })
      .toBeLessThan(1);
  }
  // Height-limited frames correctly stay the same size when an inspector closes.
  // Use enough vertical space to make both inspector layouts width-limited, so a
  // missed subscription to the asynchronously mounted source viewport is visible.
  await page.setViewportSize({ width: 1280, height: 1800 });
  await expectCurrentViewportFit();
  const beforeSourceWidth = await sourceScreen.evaluate(
    (element) => element.clientWidth,
  );
  const beforeFrameWidth = (await compositionFrame.boundingBox())!.width;
  await editor
    .getByRole("button", { name: "Hide inspector", exact: true })
    .click();
  await expect
    .poll(() => sourceScreen.evaluate((element) => element.clientWidth))
    .toBeGreaterThan(beforeSourceWidth);
  await expect
    .poll(async () => (await compositionFrame.boundingBox())!.width)
    .toBeGreaterThan(beforeFrameWidth);
  await expect
    .poll(() =>
      sourceScreen.evaluate(
        (element, aspect) =>
          element.clientHeight - element.clientWidth / aspect,
        frameAspect,
      ),
    )
    .toBeGreaterThan(0);
  await expectCurrentViewportFit();
  await editor
    .getByRole("button", { name: "Show inspector", exact: true })
    .click();
  await expect
    .poll(() => sourceScreen.evaluate((element) => element.clientWidth))
    .toBeLessThanOrEqual(beforeSourceWidth + 1);
  await expectCurrentViewportFit();
  await editor.getByRole("button", { name: "Precision", exact: true }).click();
  await expect(sourceScreen).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 900 });
  await editor.getByRole("button", { name: "Story", exact: true }).click();
  await expect(sourceScreen).toBeVisible();
  await expectCurrentViewportFit();
  await page.setViewportSize({ width: 1280, height: 720 });
  await expectCurrentViewportFit();
  const stableHeights = await editor.locator(".editor-workspace").evaluate(
    (element) =>
      new Promise<number[]>((resolve) => {
        const values: number[] = [];
        const sample = () => {
          values.push(element.getBoundingClientRect().height);
          if (values.length >= 12) resolve(values);
          else requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      }),
  );
  expect(
    Math.max(...stableHeights) - Math.min(...stableHeights),
  ).toBeLessThanOrEqual(1);
  // A workspace measurement must not cascade into all 500 clip subtrees.
  const heightVariable = await editor
    .locator(".editor-workspace")
    .evaluate((workspace) => {
      const name = "--editor-workspace-height";
      const clip = workspace.querySelector(".editor-clip")!;
      return {
        workspace: getComputedStyle(workspace).getPropertyValue(name),
        clip: getComputedStyle(clip).getPropertyValue(name),
      };
    });
  expect(parseFloat(heightVariable.workspace)).toBeGreaterThan(0);
  expect(heightVariable.clip).toBe("");
  expect(pageErrors).toEqual([]);

  expect([...requestedSources]).toEqual(["asset-000"]);

  // Editing a large cut should not keep the entire replacement menu in
  // the DOM. Focusing the native select must still support keyboard access.
  const replacement = editor.getByLabel("Replacement media", { exact: true });
  const options = replacement.locator("option");
  await expect(options).toHaveCount(1);
  await replacement.focus();
  await expect(options).toHaveCount(500);
  await expect(replacement.locator('option[value="asset-000"]')).toHaveCount(0);
  await replacement.selectOption("asset-001");
  await expect(replacement).toHaveValue("asset-001");

  const monitor = editor.locator(".editor-player-region");
  const storyRail = editor.locator(".editor-story-rail");
  await expect(monitor).toBeInViewport({ ratio: 1 });
  const initialMonitor = (await monitor.boundingBox())!;
  const initialDocumentScroll = await page.evaluate(() => window.scrollY);
  expect(
    await storyRail.evaluate((rail) => rail.scrollHeight > rail.clientHeight),
  ).toBe(true);
  await storyRail.hover();
  await page.mouse.wheel(0, 10_000);
  await expect
    .poll(() => storyRail.evaluate((rail) => rail.scrollTop))
    .toBeGreaterThan(0);
  await expect(monitor).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(initialDocumentScroll);
  expect(
    Math.abs((await monitor.boundingBox())!.y - initialMonitor.y),
  ).toBeLessThanOrEqual(1);

  await page.locator("#clip-scale-499").scrollIntoViewIfNeeded();
  await expect(lastThumbnail).toHaveAttribute(
    "src",
    /\/thumbnail\/asset-499(?:\?|$)/,
  );
  await expect
    .poll(() =>
      lastThumbnail.evaluate(
        (image) => (image as HTMLImageElement).naturalWidth,
      ),
    )
    .toBeGreaterThan(0);
  expect([...requestedSources]).toEqual(["asset-000"]);
  await page.locator("#clip-scale-499").click();
  await expect(page.locator("#clip-scale-499")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(player).toHaveAttribute("src", /\/source\/asset-499(?:\?|$)/);
  await expect(editor.locator(".editor-clip")).toHaveCount(500);
  await expect(options).toHaveCount(1);
  await expect(replacement).toHaveValue("");
  await replacement.focus();
  await expect(options).toHaveCount(500);
  await replacement.press("ArrowDown");
  await expect(replacement).not.toHaveValue("");
  await expect(replacement.locator('option[value="asset-499"]')).toHaveCount(0);
  await page.locator("#clip-scale-499").focus();
  const finalLane = editor.getByRole("group", {
    name: "Chapter 10 clips",
    exact: true,
  });
  await expect
    .poll(() => finalLane.evaluate((lane) => lane.scrollLeft))
    .toBeGreaterThan(0);
  await expect(monitor).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(initialDocumentScroll);
  await expect
    .poll(() =>
      player.evaluate((video) => (video as HTMLVideoElement).readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#clip-scale-498")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(player).toHaveAttribute("src", /\/source\/asset-498(?:\?|$)/);
  await expect(replacement).toHaveValue("");
  await expect(options).toHaveCount(1);
  await expect(page.locator("#clip-scale-498")).toBeInViewport({ ratio: 1 });
  await expect(monitor).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(initialDocumentScroll);
  expect(
    Math.abs((await monitor.boundingBox())!.y - initialMonitor.y),
  ).toBeLessThanOrEqual(1);
  await expect
    .poll(() =>
      player.evaluate((video) => (video as HTMLVideoElement).readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await page.getByRole("button", { name: "Play clip", exact: true }).click();
  await expect
    .poll(() =>
      player.evaluate((video) => (video as HTMLVideoElement).currentTime),
    )
    .toBeGreaterThan(0);
  await player.evaluate((video) => (video as HTMLVideoElement).pause());
  await page.getByRole("button", { name: "Mute clip", exact: true }).click();
  await expect(
    editor.getByRole("status").filter({ hasText: /^Saved$/ }),
  ).toBeVisible();
  const state = await (
    await request.get(`${base}/api/compositions/large-cut/editor`)
  ).json();
  expect(state.assets).toHaveLength(500);
  expect(state.composition.tracks[0].clips).toHaveLength(500);
  expect(state.composition.tracks[0].clips[498].transform.volume).toBe(0);
  await expect(page.locator("video")).toHaveCount(1);
  expect(pageErrors).toEqual([]);
  expect([...requestedSources].sort()).toEqual([
    "asset-000",
    "asset-498",
    "asset-499",
  ]);
  expect(
    createHash("sha256")
      .update(await readFile(original))
      .digest("hex"),
  ).toBe(originalHash);
  await page.screenshot({
    path: test.info().outputPath("timeline-500-clips.png"),
  });
});
