// SPDX-License-Identifier: Apache-2.0
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { OpenFilmApplication } from "@openfilm/application";
import type { Composition } from "@openfilm/core";
import { hashFile, runProcess } from "@openfilm/media";
import {
  decodePolicyAudio,
  spectralAmplitude,
} from "../fixtures/audio-policy.js";
import { professionalCutDeskFixture } from "../fixtures/professional-cut-desk.js";
import { initialLocale, navigate, uiText } from "./ui-helpers.js";

const api = "http://127.0.0.1:4310/api";
let root: string;
let media: Awaited<ReturnType<typeof professionalCutDeskFixture>>;

test.use({ viewport: { width: 1440, height: 900 }, actionTimeout: 15_000 });
test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openfilm-key-"));
  media = await professionalCutDeskFixture(root);
});
test.afterEach(async ({ page, request }) => {
  await page.close();
  expect((await request.post(`${api}/project/close`)).ok()).toBe(true);
  expect(await Promise.all(media.paths.map((path) => hashFile(path)))).toEqual(
    media.hashes,
  );
});
test.afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function openProject(request: APIRequestContext, path: string) {
  const response = await request.post(`${api}/project/open`, {
    data: { path },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

async function createProject(
  request: APIRequestContext,
  screen: "green" | "blue",
  includeBackground = true,
) {
  const path = join(
    root,
    `${screen}-${includeBackground ? "layers" : "single"}.openfilm`,
  );
  const app = await OpenFilmApplication.create(path, "Chroma key", {
    timebase: media.settings.timebase,
  });
  try {
    app.project.settings = structuredClone(media.settings);
    const foreground = media.assets[screen === "green" ? 1 : 2]!;
    const background = media.assets[0]!;
    for (const asset of [foreground, background])
      app.catalog.upsertAsset(asset);
    const layers = includeBackground ? [background, foreground] : [foreground];
    app.project.stories.push({
      id: "story",
      title: "Key over red",
      beats: [
        { id: "scene", title: "Scene", candidateAssetIds: [foreground.id] },
      ],
    });
    app.project.timelines.push({
      id: "cut",
      storyId: "story",
      duration: 1.001,
      tracks: layers.map((asset, index) => ({
        id: `track-${index}`,
        type: index ? "overlay" : "video",
        clips: [
          {
            id: asset === foreground ? "foreground" : "background",
            assetId: asset.id,
            beatId: "scene",
            timelineStart: 0,
            timelineDuration: 1.001,
            sourceIn: 0,
            sourceOut: 1.001,
            locked: asset === background,
          },
        ],
      })),
    });
    await app.save();
  } finally {
    app.close();
  }
  await openProject(request, path);
  return path;
}

async function state(request: APIRequestContext): Promise<Composition> {
  const response = await request.get(`${api}/compositions/cut/editor`);
  expect(response.ok()).toBe(true);
  return (await response.json()).composition;
}

async function exportMp4(request: APIRequestContext): Promise<string> {
  const result = await request.post(`${api}/export`, {
    data: { format: "mp4", compositionId: "cut" },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).path;
}

async function record(page: Page, backgroundId = "background") {
  const monitor = page.locator(".record-monitor");
  await expect(monitor).toHaveAttribute("aria-busy", "false");
  for (const id of ["foreground", backgroundId])
    await expect(
      monitor.locator(`[data-record-layer="${id}"] video`),
    ).toBeVisible();
  const path = join(root, "monitor.png");
  await monitor.locator(".record-canvas").screenshot({ path });
  return path;
}

// The 160x90 fixture has white boxes at different positions on each layer.
// Check the background, the keyed subject and the box underneath independently.
async function checkPixels(
  path: string,
  screen: "green" | "blue",
  matte: "original" | "soft" | "keyed",
) {
  const { stdout: row } = await runProcess("ffmpeg", [
    "-v",
    "error",
    "-i",
    path,
    "-vf",
    "format=rgb24,crop=iw:1:0:floor(ih*38/90)",
    "-frames:v",
    "1",
    "-threads",
    "1",
    "-f",
    "rawvideo",
    "-",
  ]);
  const white = [255, 255, 255];
  const unkeyed = screen === "green" ? [0, 255, 0] : [0, 0, 255];
  const check = (x: number, expected: number[]) => {
    const position = 3 * Math.floor(((row.length / 3) * x) / 160);
    const rgb = [...row.subarray(position, position + 3)];
    expect(rgb).toHaveLength(3);
    rgb.forEach((value, channel) =>
      expect(
        Math.abs(value - expected[channel]!),
        `x=${x}, RGB ${rgb} vs ${expected}`,
      ).toBeLessThanOrEqual(12),
    );
  };
  const over = (lower: number[]) => {
    if (matte === "original") return unkeyed;
    if (matte === "keyed") return lower;
    return lower.map((value, channel) =>
      Math.round((value + unkeyed[channel]!) / 2),
    );
  };
  check(96, over([255, 0, 0]));
  check(screen === "green" ? 72 : 128, white);
  check(16, over(white));
}

for (const screen of ["green", "blue"] as const)
  test(`${screen} screen keeps its subject over a lower layer through preview, Apply and MP4 export`, async ({
    page,
    request,
  }) => {
    const project = await createProject(request, screen);
    const locale = screen === "green" ? "en-US" : "zh-TW";
    const message = (key: string) => uiText(locale, key);
    await initialLocale(page, locale);
    await page.goto("/");
    await navigate(page, "edit", locale);
    await page
      .getByRole("combobox", {
        name: message("app.workspaceMode.label"),
        exact: true,
      })
      .selectOption("expert");
    await page.locator("#clip-foreground").click();
    const original = await state(request);
    await checkPixels(await record(page), screen, "original");
    const control = (id: string) => page.getByTestId(`chroma-key-${id}`);
    const preset = control(screen);
    const color = screen === "green" ? "#00ff00" : "#0000ff";
    const apply = control("apply");
    // Like other direct clip edits, applying or clearing the key keeps a User Pin.
    const cleared = structuredClone(original);
    cleared.tracks[1]!.clips[0]!.userOverrides = {
      version: 1,
      isUserPinned: true,
      lockedAttributes: ["timing"],
    };
    const expected = structuredClone(cleared);
    expected.tracks[1]!.clips[0]!.chromaKey = {
      version: 1,
      color,
      similarity: 0.2,
      blend: 0.1,
    };
    const assertSaved = async (composition: Composition) => {
      await expect.poll(() => state(request)).toEqual(composition);
      await expect(page.getByTestId("editor-save-state")).toHaveText(
        message("editor.save.saved"),
      );
    };

    await expect(control("remove")).toBeDisabled();
    await preset.click();
    await expect(control("preview")).toBeVisible();
    await checkPixels(await record(page), screen, "keyed");

    // Pick from the ungraded video, even while the Record monitor shows the
    // red layer underneath. Exercise both pointer and keyboard selection.
    await control("color").fill(screen === "green" ? "#10ff10" : "#1010ff");
    const sampler = control("sample");
    const frame = control("sample-frame");
    await sampler.click();
    await expect(frame).toBeFocused();
    await frame.press("Escape");
    await expect(sampler).toBeFocused();
    await sampler.click();
    await expect(frame).toBeFocused();
    if (screen === "green") {
      const bounds = await frame.boundingBox();
      await frame.click({
        position: { x: bounds!.width * 0.6, y: bounds!.height * 0.7 },
      });
    } else {
      await frame.press("ArrowRight");
      await frame.press("Enter");
    }
    await expect(sampler).toBeFocused();
    const sampled = (await control("color").inputValue())
      .slice(1)
      .match(/../g)!
      .map((hex) => Number.parseInt(hex, 16));
    const keyChannel = screen === "green" ? 1 : 2;
    expect(sampled[keyChannel]).toBeGreaterThan(245);
    expect(
      Math.max(...sampled.filter((_, i) => i !== keyChannel)),
    ).toBeLessThan(10);
    expect(await state(request)).toEqual(original);

    await control("cancel").click();
    await checkPixels(await record(page), screen, "original");

    // A 111/255 offset in one channel is about 0.25 of the RGB diagonal,
    // halfway through a 0.20–0.30 softness ramp. The subject stays opaque.
    await control("color").fill(screen === "green" ? "#6fff00" : "#6f00ff");
    await control("similarity").fill("0.2");
    await control("blend").fill("0.1");
    await checkPixels(await record(page), screen, "soft");
    await expect(control("green")).toHaveAttribute("aria-pressed", "false");
    await expect(control("blue")).toHaveAttribute("aria-pressed", "false");
    await control("similarity").fill("0");
    await expect(control("invalid")).toBeVisible();
    await expect(apply).toBeDisabled();
    await page.locator("#clip-background").click();
    await expect(apply).toBeDisabled();
    await expect(control("color")).toBeDisabled();
    await page.locator("#clip-foreground").click();
    await expect(control("color")).toHaveValue("#00ff00");
    await expect(control("similarity")).toHaveValue("0.25");

    await preset.click();
    await expect(control("color")).toHaveValue(color);
    await control("similarity").fill("0.2");
    await control("blend").fill("0.1");
    await expect(control("preview")).toBeVisible();
    expect(await state(request)).toEqual(original);
    await apply.press("Enter");
    await assertSaved(expected);
    await expect(apply).toBeDisabled();
    await checkPixels(await record(page), screen, "keyed");

    await expect(page.getByTestId("chroma-background-browse")).toHaveCount(0);
    await checkPixels(await exportMp4(request), screen, "keyed");
    await page
      .getByRole("button", { name: message("editor.undoLabel"), exact: true })
      .click();
    await assertSaved(original);
    await page
      .getByRole("button", { name: message("editor.redoLabel"), exact: true })
      .click();
    await assertSaved(expected);

    expect((await request.post(`${api}/project/close`)).ok()).toBe(true);
    await openProject(request, project);
    await page.reload();
    await navigate(page, "edit", locale);
    await page.locator("#clip-foreground").click();
    await expect(control("color")).toHaveValue(color);
    await expect(control("similarity")).toHaveValue("0.2");
    await expect(control("blend")).toHaveValue("0.1");
    await checkPixels(await record(page), screen, "keyed");
    await control("remove").click();
    await assertSaved(cleared);
    await checkPixels(await record(page), screen, "original");
  });

test("adds a silent Catalog video under a single keyed track and undoes it independently", async ({
  page,
  request,
}) => {
  const project = await createProject(request, "green", false);
  await initialLocale(page);
  await page.goto("/");
  await navigate(page, "edit");
  await page
    .getByRole("combobox", { name: "Workspace mode", exact: true })
    .selectOption("expert");
  await page.locator("#clip-foreground").click();
  const browse = page.getByTestId("chroma-background-browse");
  await expect(browse).toHaveCount(0);
  await page.getByTestId("chroma-key-apply").click();
  await expect(browse).toBeEnabled();
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  const keyed = await state(request);
  expect(keyed.tracks).toHaveLength(1);
  expect(keyed.tracks[0]!.clips[0]!.chromaKey?.color).toBe("#00ff00");

  const background = media.assets[0]!;
  await browse.click();
  await page.getByTestId("chroma-background-asset").selectOption(background.id);
  await page.getByTestId("chroma-background-add").click();
  await expect.poll(async () => (await state(request)).tracks.length).toBe(2);
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  const result = await state(request);
  expect(result.duration).toBe(keyed.duration);
  expect(result.tracks[1]).toEqual(keyed.tracks[0]);
  const clip = result.tracks[0]!.clips[0]!;
  expect(clip).toMatchObject({
    assetId: background.id,
    timelineStart: 0,
    timelineDuration: keyed.duration,
    transform: { volume: 0 },
  });
  await expect(browse).toHaveCount(0);
  await checkPixels(await record(page, clip.id), "green", "keyed");
  const output = await exportMp4(request);
  await checkPixels(output, "green", "keyed");
  // The green video carries 660 Hz. The red video's 440 Hz must be absent.
  const { samples } = await decodePolicyAudio(output);
  const subject = spectralAmplitude(samples, 660, 0.3);
  expect(subject).toBeGreaterThan(0.01);
  expect(spectralAmplitude(samples, 440, 0.3)).toBeLessThan(subject / 100);

  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await expect.poll(() => state(request)).toEqual(keyed);
  await expect(browse).toBeEnabled();

  await page.getByRole("button", { name: "Redo edit", exact: true }).click();
  await expect.poll(() => state(request)).toEqual(result);
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  expect((await request.post(`${api}/project/close`)).ok()).toBe(true);
  await openProject(request, project);
  await page.reload();
  await navigate(page, "edit");
  await expect(page.locator("#clip-foreground")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(`#clip-${clip.id}`)).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
