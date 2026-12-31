import { link, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { OpenFilmApplication } from "@openfilm/application";
import { createThumbnail, runProcess } from "@openfilm/media";
import type { EditorState } from "../../apps/desktop/src/api.js";
import { initialLocale, navigate, openFilm } from "./ui-helpers.js";

const base = "http://127.0.0.1:4310/api";
const compositionId = "shared-cut-id";
let root: string;
let source: string;
let sourceHash: string;

test.use({ actionTimeout: 15_000, viewport: { width: 1280, height: 720 } });
async function createPhoto(path: string, color: string) {
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-f",
    "lavfi",
    "-i",
    `color=${color}:s=96x64`,
    "-frames:v",
    "1",
    "-threads",
    "1",
    "-y",
    path,
  ]);
}

test.beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openfilm-editor-mount-"));
  source = join(root, "generated.png");
  await createPhoto(source, "teal");
  sourceHash = createHash("sha256")
    .update(await readFile(source))
    .digest("hex");
});
test.beforeEach(async ({ page, request }) => {
  expect((await request.post(`${base}/project/close`, { data: {} })).ok()).toBe(
    true,
  );
  await initialLocale(page);
});
test.afterEach(async ({ request }) => {
  expect((await request.post(`${base}/project/close`, { data: {} })).ok()).toBe(
    true,
  );
});
test.afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function prepareProject(
  name: string,
  withOtherComposition = false,
  splitBeats = false,
) {
  const path = join(root, `${name}.openfilm`);
  const app = await OpenFilmApplication.create(path, name);
  const id = app.project.id;
  try {
    for (let index = 0; index < 2; index++) {
      const assetSource = join(root, `${name}-${index}.png`);
      await link(source, assetSource);
      app.catalog.upsertAsset({
        id: `asset-${index}`,
        name: `${name}-${index}.png`,
        uri: pathToFileURL(assetSource).href,
        mediaType: "image",
        dimensions: { width: 96, height: 64 },
        contentHash: sourceHash,
        tags: [],
        state: {},
        metadata: {},
      });
    }
    app.project.stories.push({
      id: "shared-story-id",
      title: name,
      targetDuration: 8,
      maxDuration: 12,
      beats: [
        {
          id: "beat",
          title: "Our memories",
          targetDuration: 8,
          candidateAssetIds: ["asset-0", "asset-1"],
        },
      ],
    });
    app.project.timelines.push({
      id: compositionId,
      storyId: "shared-story-id",
      duration: 8,
      tracks: [
        {
          id: "visual",
          type: "video",
          clips: [0, 1].map((index) => ({
            id: `clip-${index}`,
            assetId: `asset-${index}`,
            beatId: "beat",
            timelineStart: index * 4,
            timelineDuration: 4,
          })),
        },
      ],
    });
    if (splitBeats) {
      const beats = app.project.stories[0]!.beats;
      beats[0]!.targetDuration = 4;
      beats.push({
        id: "arrival",
        title: "The arrival",
        targetDuration: 4,
        candidateAssetIds: ["asset-1"],
      });
      app.project.timelines[0]!.tracks[0]!.clips[1]!.beatId = "arrival";
    }
    if (withOtherComposition) {
      const other = structuredClone(app.project.timelines[0]!);
      other.id = "other-cut";
      for (const track of other.tracks)
        for (const clip of track.clips) clip.id = `other-${clip.id}`;
      // The initial active composition remains the final entry.
      app.project.timelines.unshift(other);
    }
    await app.save();
  } finally {
    app.close();
  }
  return { id, path, storageKey: `openfilm:editor:${id}:${compositionId}` };
}
async function open(request: APIRequestContext, path: string) {
  expect(
    (await request.post(`${base}/project/open`, { data: { path } })).ok(),
  ).toBe(true);
}
async function readEditor(
  request: APIRequestContext,
  id = compositionId,
): Promise<EditorState> {
  const response = await request.get(`${base}/compositions/${id}/editor`);
  expect(response.ok()).toBe(true);
  return response.json();
}
async function libraryReady(page: Page) {
  await expect(
    page.getByRole("button", { name: "Switch project", exact: true }),
  ).toBeEnabled();
  await expect(page.locator(".workspace-library")).toBeVisible();
  await expect(page.locator(".asset-card")).toHaveCount(2);
}
function editorRequests(page: Page) {
  const paths: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith(`/compositions/${compositionId}/editor`))
      paths.push(path);
  });
  return paths;
}

test("defers an untouched editor, then retains selection and history across workspace navigation", async ({
  page,
  request,
}) => {
  const project = await prepareProject("First visit");
  await open(request, project.path);
  const reads = editorRequests(page);
  await page.goto("/");
  await libraryReady(page);
  await expect(page.locator(".timeline-editor")).toHaveCount(0);
  expect(reads).toHaveLength(0);

  const edit = page.locator(".main-nav").getByRole("button", {
    name: "Edit",
    exact: true,
  });
  const scriptRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/TimelineEditor.vue"))
      scriptRequests.push(request.url());
  });
  await edit.focus();
  await expect.poll(() => scriptRequests.length).toBe(1);
  await edit.hover();
  await expect(page.locator(".timeline-editor")).toHaveCount(0);
  expect(reads).toHaveLength(0);

  const card = page.locator(".contact-sheet .asset-card").first();
  await card.evaluate((element) =>
    element.setAttribute("data-page", "original"),
  );
  await page
    .locator(".proxy-storage")
    .evaluate((element) =>
      element.setAttribute("data-disposal", "before-edit"),
    );
  await navigate(page, "edit");
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  await expect(page.locator(".library-workspace")).toHaveCount(0);
  expect(reads).toHaveLength(1);
  expect(scriptRequests).toHaveLength(1);
  const second = page.locator("#clip-clip-1");
  await second.click();
  await expect(second).toHaveAttribute("aria-pressed", "true");
  await second.evaluate((element) =>
    element.setAttribute("data-instance-proof", "retained"),
  );
  await page
    .getByRole("button", {
      name: "Set photo duration to 5 seconds",
      exact: true,
    })
    .click();
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[1]!
      .timelineDuration,
  ).toBe(5);

  for (let round = 0; round < 3; round++) {
    await navigate(page, "library");
    await libraryReady(page);
    await expect(card).toHaveAttribute("data-page", "original");
    // The proxy panel owns a polling timer and a cleanup confirmation. Both
    // must be retired while the detached contact sheet remains reusable.
    await expect(page.locator(".proxy-storage")).toHaveCount(1);
    await expect(page.locator(".proxy-storage")).not.toHaveAttribute(
      "data-disposal",
      "before-edit",
    );
    await expect(page.locator(".timeline-editor")).toHaveCount(1);
    await expect(page.locator(".editor-clip")).toHaveCount(2);
    await expect(second).toHaveAttribute("data-instance-proof", "retained");
    await navigate(page, "edit");
    await expect(page.locator(".editor-save-state")).toHaveText("Saved");
    await expect(second).toHaveAttribute("aria-pressed", "true");
    await expect(second).toHaveAttribute("data-instance-proof", "retained");
    // Returning keeps the existing one-snapshot refresh, without remounting
    // another editor or adding a second initialization request.
    expect(reads).toHaveLength(round + 2);
  }
  await page.getByRole("button", { name: "Undo edit", exact: true }).click();
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[1]!
      .timelineDuration,
  ).toBe(4);
});

async function prepareColorProject(color: "red" | "blue") {
  const project = await prepareProject(color);
  const path = join(root, `${color}.png`);
  await createPhoto(path, color);
  const app = await OpenFilmApplication.open(project.path);
  try {
    const asset = {
      ...app.catalog.getAsset("asset-0")!,
      uri: pathToFileURL(path).href,
      contentHash: createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
      thumbnailUri: "cache/thumbnails/photo.jpg",
    };
    await mkdir(join(project.path, "cache", "thumbnails"), { recursive: true });
    await createThumbnail(asset, join(project.path, asset.thumbnailUri));
    app.catalog.upsertAsset(asset);
    app.project.stories[0]!.beats[0]!.selectedAssetIds = [asset.id];
    await app.save();
  } finally {
    app.close();
  }
  return project;
}

test("a project switch refreshes decoded thumbnails and Storyboard photos with reused asset IDs", async ({
  page,
  request,
}) => {
  const first = await prepareColorProject("red");
  const second = await prepareColorProject("blue");
  await open(request, first.path);
  await page.goto("/");

  // Browsers may reuse decoded pixels while previous elements are still
  // alive, even with no-store. Do not rely on GC between projects.
  const images = await page.evaluateHandle(() => new Set<HTMLImageElement>());
  const sample = async (selector: string) => {
    await expect(page.locator(selector)).toBeVisible();
    return images.evaluate(async (held, selector) => {
      const image = document.querySelector<HTMLImageElement>(selector)!;
      await image.decode();
      held.add(image);
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0, 1, 1);
      const pixel = context.getImageData(0, 0, 1, 1).data;
      return {
        url: image.currentSrc,
        color: pixel[0]! > 200 ? "red" : pixel[2]! > 200 ? "blue" : "other",
      };
    }, selector);
  };
  const visit = async (color: string) => {
    await libraryReady(page);
    const card = await sample(".contact-sheet .asset-image-button img");
    await navigate(page, "story");
    await page.getByTestId("perspective-tab-storyboard").click();
    await page.getByTestId("storyboard-preview-asset-0").click();
    const preview = await sample(".storyboard-media-preview img");
    await navigate(page, "edit");
    await expect(page.locator(".editor-save-state")).toHaveText("Saved");
    const clip = await sample("#clip-clip-0 img");
    expect([card.color, preview.color, clip.color]).toEqual([
      color,
      color,
      color,
    ]);
    expect(clip.url).toBe(card.url);
    return { card: card.url, preview: preview.url };
  };
  try {
    const before = await visit("red");
    await page
      .getByRole("button", { name: "Switch project", exact: true })
      .click();
    await openFilm(page, second.path);
    const after = await visit("blue");
    for (const url of [before.card, before.preview])
      expect(new URL(url).searchParams.get("projectId")).toBe(first.id);
    for (const url of [after.card, after.preview])
      expect(new URL(url).searchParams.get("projectId")).toBe(second.id);
  } finally {
    await images.dispose();
  }
});

async function holdScriptReview(page: Page) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/StoryScriptReview.vue*", async (route) => {
    await gate;
    await route.continue();
  });
  return release;
}

test("a quick return from Story honors the edit request even if the review code is slow", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Quick Story return");
  await open(request, project.path);
  const reads = editorRequests(page);
  const pageErrors: string[] = [];
  page.on("pageerror", (event) => pageErrors.push(event.message));
  await page.goto("/");
  await libraryReady(page);
  await navigate(page, "edit");
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await page.locator("#clip-clip-1").click();

  // Hold any newly requested review code past the loading placeholder.
  // The outline is already usable. With no pending acceptance, a single
  // click can complete the return before this module finishes loading.
  const release = await holdScriptReview(page);
  try {
    await navigate(page, "story");
    await expect(page.locator(".beat-list button")).toHaveCount(1);
    await expect(
      page.locator(".story-writing-tools .workspace-loading"),
    ).toHaveCount(1);
    await navigate(page, "edit");
    await expect(page.locator(".workspace-edit")).toBeVisible();
    await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  } finally {
    release();
  }
  await expect(page.locator(".workspace-edit")).toBeVisible();
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await expect(page.locator("#clip-clip-1")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(reads).toHaveLength(2);
  expect(pageErrors).toEqual([]);
});

for (const arrival of ["before", "during", "saving"]) {
  const timing =
    arrival === "saving"
      ? "during the title save"
      : `${arrival} review loading`;
  test(`a receipt written ${timing} blocks Edit until acceptance is confirmed`, async ({
    page,
    request,
  }) => {
    const project = await prepareProject(`First visit receipt ${arrival}`);
    await open(request, project.path);
    const reads = editorRequests(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (event) => pageErrors.push(event.message));
    await page.goto("/");
    await libraryReady(page);
    const other = arrival === "saving" ? await page.context().newPage() : null;
    if (other) {
      other.on("pageerror", (event) => pageErrors.push(event.message));
      await other.goto("/");
      await libraryReady(other);
      await page.bringToFront();
    }
    await navigate(page, "edit");
    await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
    const key = `openfilm:script-review-accept:${project.id}`;
    const value = JSON.stringify({
      storyId: "shared-story-id",
      beatId: "beat",
      field: "narration",
      suggestionId: "unconfirmed",
      receipt: { baseRevision: "pending", requestId: "unconfirmed-receipt" },
    });
    const saveReceipt = () =>
      (other ?? page).evaluate(
        ({ key, value }) => localStorage.setItem(key, value),
        {
          key,
          value,
        },
      );
    if (arrival === "before") await saveReceipt();
    const title = "Saved while the review loads";
    const expectedReads = other ? 2 : 1;
    const release = await holdScriptReview(page);
    try {
      await navigate(page, "story");
      await expect(
        page.locator(".story-writing-tools .workspace-loading"),
      ).toHaveCount(1);
      const narration = page.getByTestId("beat-script-narration");
      if (arrival === "before") {
        await expect(narration).toBeDisabled();
      } else if (other) {
        await page.locator(".beat-fields input").first().fill(title);
        await page.route("**/api/stories/shared-story-id", async (route) => {
          // Another window writes a receipt after the first recovery
          // check. Allow the original request to reach the real service.
          if (route.request().method() === "PATCH") await saveReceipt();
          await route.continue();
        });
      } else {
        await expect(narration).toBeEnabled();
        await saveReceipt();
      }
      await navigate(page, "edit");
      if (other) {
        await expect.poll(() => reads.length).toBe(expectedReads);
        expect((await readEditor(request)).story.beats[0]?.title).toBe(title);
      }
      await expect(page.locator(".workspace-story")).toBeVisible();
      expect(reads).toHaveLength(expectedReads);
    } finally {
      release();
      await other?.close();
    }
    await expect(page.getByTestId("script-review-pending")).toBeAttached();
    await navigate(page, "edit");
    await expect(page.getByTestId("script-review-retry-accept")).toBeVisible();
    await expect(page.getByTestId("script-review-retry-accept")).toBeEnabled();
    await expect(page.locator(".workspace-story")).toBeVisible();
    expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBe(
      value,
    );
    expect(reads).toHaveLength(expectedReads);
    expect(pageErrors).toEqual([]);
  });
}

test("saving a Story title on the way back to Edit reads the fresh cut once", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Save on exit");
  await open(request, project.path);
  const reads = editorRequests(page);
  const writes: string[] = [];
  page.on("request", (entry) => {
    if (entry.method() === "PATCH" || entry.url().endsWith("/edit"))
      writes.push(new URL(entry.url()).pathname);
  });
  await page.goto("/");
  await libraryReady(page);
  await navigate(page, "edit");
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await page.locator("#clip-clip-1").click();
  await navigate(page, "story");
  await expect(page.locator(".story-script-review")).toBeAttached();
  const title = "A fresh title";
  await page.locator(".beat-fields input").first().fill(title);
  await navigate(page, "edit");
  await expect(page.locator(".workspace-edit")).toBeVisible();
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await expect(page.locator(".editor-beat-action strong")).toHaveText(title);
  await expect(page.locator("#clip-clip-1")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect((await readEditor(request)).story.beats[0]!.title).toBe(title);
  expect(reads).toHaveLength(2);
  expect(writes).toEqual(["/api/stories/shared-story-id"]);
});

async function changeDuringRefresh(
  page: Page,
  request: APIRequestContext,
  destination: "story" | "edit" | "library",
  failure?: number,
) {
  const project = await prepareProject(
    `Slow return to Edit ${failure ?? destination}`,
  );
  await open(request, project.path);
  const reads = editorRequests(page);
  await page.goto("/");
  await libraryReady(page);
  await navigate(page, "edit");
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await navigate(page, "library");
  await libraryReady(page);

  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    `**/api/compositions/${compositionId}/editor`,
    async (route) => {
      await gate;
      if (failure)
        return route.fulfill({
          status: failure,
          json: { error: "Refresh unavailable", code: "operation.failed" },
        });
      await route.continue();
    },
    { times: 1 },
  );
  const writes: string[] = [];
  page.on("request", (entry) => {
    if (entry.method() === "POST" && entry.url().endsWith("/edit"))
      writes.push(entry.url());
  });
  try {
    // A retained editor must already report Opening on its first active
    // update. Exposing the old Saved state could signal a premature return.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const status = document.querySelector(
          ".workspace-edit .editor-save-state",
        );
        if (!status) return;
        observer.disconnect();
        status.setAttribute(
          "data-first-status",
          status.textContent?.trim() ?? "",
        );
      });
      observer.observe(document.body, { attributes: true, subtree: true });
    });
    await navigate(page, "edit");
    await expect(page.getByTestId("editor-save-state")).toHaveText(
      "Opening cut…",
    );
    await expect(page.getByTestId("editor-save-state")).toHaveAttribute(
      "data-first-status",
      "Opening cut…",
    );
    await expect.poll(() => reads.length).toBe(2);
    await navigate(page, "library");
    if (destination !== "library") await navigate(page, destination);
    await expect(page.locator(".workspace-edit")).toBeVisible();
    await expect(page.locator(".feedback.error")).toHaveCount(0);
  } finally {
    release();
  }
  return { reads, writes };
}

test("a clean Edit refresh honors the latest workspace request without a save error", async ({
  page,
  request,
}) => {
  const { reads, writes } = await changeDuringRefresh(page, request, "story");
  await expect(page.locator(".workspace-story")).toBeVisible();
  await expect(page.locator(".feedback.error")).toHaveCount(0);
  expect(reads).toHaveLength(2);
  expect(writes).toEqual([]);
});

test("reselecting Edit during refresh cancels departure and the next change saves on exit", async ({
  page,
  request,
}) => {
  const { writes } = await changeDuringRefresh(page, request, "edit");
  await expect(page.getByTestId("editor-save-state")).toHaveText("Saved");
  await page.locator("#clip-clip-1").click();
  await page
    .getByRole("button", {
      name: "Set photo duration to 5 seconds",
      exact: true,
    })
    .click();
  await navigate(page, "library");
  await libraryReady(page);
  expect(writes).toHaveLength(1);
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[1]!
      .timelineDuration,
  ).toBe(5);
});

for (const [status, label] of [
  [503, "Save failed"],
  [409, "Save conflict"],
] as const) {
  test(`a failed Edit refresh (${status}) keeps the editor open`, async ({
    page,
    request,
  }) => {
    const { writes } = await changeDuringRefresh(
      page,
      request,
      "library",
      status,
    );
    await expect(page.getByTestId("editor-save-state")).toHaveText(label);
    await expect(page.locator(".workspace-edit")).toBeVisible();
    expect(writes).toEqual([]);
  });
}

test("a first Storyboard jump waits for the editor and selects the linked shot with a single read", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Storyboard jump", false, true);
  await open(request, project.path);
  const reads = editorRequests(page);
  await page.goto("/");
  await libraryReady(page);
  await navigate(page, "story");
  await page.locator("#story-tab-storyboard").click();
  const jump = page
    .getByTestId("storyboard-card-arrival")
    .locator(".timeline-link-btn");
  await expect(jump).toBeEnabled();
  expect(reads).toHaveLength(0);
  const contents = await readFile(join(project.path, "project.json"));
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/compositions/" + compositionId + "/editor",
    async (route) => {
      await gate;
      await route.continue();
    },
  );
  try {
    await jump.click();
    await expect.poll(() => reads.length, { timeout: 30000 }).toBe(1);
    await expect(page.locator("#clip-clip-1")).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  await expect(page.locator("#clip-clip-1")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("#clip-clip-0")).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  expect(reads).toHaveLength(1);
  expect(await readFile(join(project.path, "project.json"))).toEqual(contents);
});

test("opens Fit review from Library on the first lazy Edit mount", async ({
  page,
  request,
}) => {
  const project = await prepareProject("First fit review");
  await open(request, project.path);
  await page.goto("/");
  await libraryReady(page);
  await expect(page.locator(".timeline-editor")).toHaveCount(0);

  await page.getByRole("button", { name: "Quick actions" }).click();
  const commandSearch = page.getByRole("combobox", { name: "Search actions" });
  await commandSearch.fill("fit to target");
  await page.getByRole("option", { name: /fit to target/i }).click();

  await expect(page.locator(".workspace-edit")).toBeVisible();
  await expect(page.locator("#editor-fit-review")).toBeVisible();
});

test("a project switch does not transfer an activated editor to another project with the same composition ID", async ({
  page,
  request,
}) => {
  const first = await prepareProject("First project");
  const second = await prepareProject("Second project");
  await open(request, first.path);
  const reads = editorRequests(page);
  await page.goto("/");
  await libraryReady(page);
  const card = page.locator(".contact-sheet .asset-card").first();
  await card.evaluate((element) =>
    element.setAttribute("data-old-project", "first"),
  );
  await navigate(page, "edit");
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  const readsBeforeSwitch = reads.length;
  await page
    .getByRole("button", { name: "Switch project", exact: true })
    .click();
  // Another project's recovery bytes must not activate this project's editor,
  // even when imported projects happen to share composition and clip IDs.
  await page.evaluate(
    (key) => localStorage.setItem(key, "{unrelated recovery draft"),
    first.storageKey,
  );
  await openFilm(page, second.path);
  await libraryReady(page);
  await expect(card).not.toHaveAttribute("data-old-project", "first");
  await expect(card).toContainText("Second project");
  await expect(page.locator(".timeline-editor")).toHaveCount(0);
  expect(reads).toHaveLength(readsBeforeSwitch);
  await navigate(page, "edit");
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  await expect(page.locator("#clip-clip-0")).toContainText(
    "Second project-0.png",
  );
  expect(reads).toHaveLength(readsBeforeSwitch + 1);
});

test("eagerly recovers a pending local draft before allowing a Story navigation to flush it", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Recovery first");
  await open(request, project.path);
  const state = await readEditor(request);
  await page.addInitScript(
    ({ key, value }) => localStorage.setItem(key, value),
    {
      key: project.storageKey,
      value: JSON.stringify({
        state,
        pending: [{ type: "duration", clipId: "clip-0", duration: 5 }],
        batch: null,
      }),
    },
  );
  await page.route(`**/api/compositions/${compositionId}/edit`, (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "Save unavailable",
        code: "operation.failed",
      }),
    }),
  );
  await page.goto("/");
  await libraryReady(page);
  await expect(page.locator(".timeline-editor")).toHaveCount(1);
  await expect(page.locator(".editor-save-state")).toHaveText("Save failed");
  await navigate(page, "story");
  await expect(page.locator(".workspace-library")).toBeVisible();
  await expect(page.locator(".feedback.error")).toBeVisible();
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(4);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), project.storageKey),
  ).not.toBeNull();
  await page.unroute(`**/api/compositions/${compositionId}/edit`);
  await navigate(page, "story");
  await expect(page.locator(".workspace-story")).toBeVisible();
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(5);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), project.storageKey),
  ).toBeNull();
});

async function startEagerRecoveryRead(
  page: Page,
  request: APIRequestContext,
  name: string,
) {
  const project = await prepareProject(name);
  await open(request, project.path);
  const state = await readEditor(request);
  await page.addInitScript(
    ({ key, value }) => localStorage.setItem(key, value),
    {
      key: project.storageKey,
      value: JSON.stringify({
        state,
        pending: [{ type: "duration", clipId: "clip-0", duration: 5 }],
        batch: null,
      }),
    },
  );
  let releaseRead!: () => void;
  const readGate = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  let signalRead!: () => void;
  const readStarted = new Promise<void>((resolve) => {
    signalRead = resolve;
  });
  await page.route(
    `**/api/compositions/${compositionId}/editor`,
    async (route) => {
      signalRead();
      await readGate;
      await route.continue();
    },
    { times: 1 },
  );
  const writes: string[] = [];
  page.on("request", (entry) => {
    if (entry.method() === "POST") writes.push(new URL(entry.url()).pathname);
  });
  await page.goto("/");
  await readStarted;
  await libraryReady(page);
  await expect(page.locator(".editor-save-state")).toHaveText("Opening cut…");
  return { project, releaseRead, writes };
}

test("waits for eager recovery before exporting and saves the recovered edit", async ({
  page,
  request,
}) => {
  const { project, releaseRead, writes } = await startEagerRecoveryRead(
    page,
    request,
    "Delayed export recovery",
  );
  try {
    await navigate(page, "export");
    await expect(page.locator(".workspace-library")).toBeVisible();
    expect(writes).toEqual([]);
    expect(
      await page.evaluate(
        (key) => localStorage.getItem(key),
        project.storageKey,
      ),
    ).not.toBeNull();
  } finally {
    releaseRead();
  }
  await expect(page.locator(".workspace-export")).toBeVisible();
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(5);
  expect(writes).toEqual([`/api/compositions/${compositionId}/edit`]);
});

test("waits for eager recovery before switching projects", async ({
  page,
  request,
}) => {
  const { project, releaseRead, writes } = await startEagerRecoveryRead(
    page,
    request,
    "Delayed project-switch recovery",
  );
  let releaseClose!: () => void;
  const closeGate = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });
  let signalClose!: () => void;
  const closeStarted = new Promise<void>((resolve) => {
    signalClose = resolve;
  });
  await page.route("**/api/project/close", async (route) => {
    signalClose();
    await closeGate;
    await route.continue();
  });
  try {
    await page
      .getByRole("button", { name: "Switch project", exact: true })
      .click();
    await expect(page.locator(".workspace-library")).toBeVisible();
    expect(writes).toEqual([]);
    expect(
      await page.evaluate(
        (key) => localStorage.getItem(key),
        project.storageKey,
      ),
    ).not.toBeNull();
  } finally {
    releaseRead();
  }
  try {
    await closeStarted;
    expect(
      (await readEditor(request)).composition.tracks[0]!.clips[0]!
        .timelineDuration,
    ).toBe(5);
    expect(writes).toEqual([
      `/api/compositions/${compositionId}/edit`,
      "/api/project/close",
    ]);
  } finally {
    releaseClose();
  }
  await expect(page.getByRole("button", { name: "Create Film" })).toBeVisible();
  expect(
    await page.evaluate((key) => localStorage.getItem(key), project.storageKey),
  ).toBeNull();
});

test("switching compositions in Edit activates the new editor and preserves its recovery flush gate", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Two compositions", true);
  await open(request, project.path);
  const otherState = await readEditor(request, "other-cut");
  const otherStorageKey = `openfilm:editor:${project.id}:other-cut`;
  await page.addInitScript(
    ({ key, value }) => localStorage.setItem(key, value),
    {
      key: otherStorageKey,
      value: JSON.stringify({
        state: otherState,
        pending: [{ type: "duration", clipId: "other-clip-0", duration: 6 }],
        batch: null,
      }),
    },
  );
  await page.route("**/api/compositions/other-cut/edit", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: "Save unavailable",
        code: "operation.failed",
      }),
    }),
  );
  await page.goto("/");
  await libraryReady(page);
  await expect(page.locator(".timeline-editor")).toHaveCount(0);
  await navigate(page, "edit");
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  const selector = page.getByLabel("Active composition", { exact: true });
  await selector.selectOption("other-cut");
  await expect(page.locator("#clip-other-clip-0")).toBeVisible();
  await expect(page.locator(".editor-save-state")).toHaveText("Save failed");
  await selector.selectOption(compositionId);
  await expect(selector).toHaveValue("other-cut");
  await expect(page.locator("#clip-other-clip-0")).toBeVisible();
  expect(
    (await readEditor(request)).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(4);
  expect(
    (await readEditor(request, "other-cut")).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(4);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), otherStorageKey),
  ).not.toBeNull();
  await page.unroute("**/api/compositions/other-cut/edit");
  await selector.selectOption(compositionId);
  await expect(page.locator("#clip-clip-0")).toBeVisible();
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  expect(
    (await readEditor(request, "other-cut")).composition.tracks[0]!.clips[0]!
      .timelineDuration,
  ).toBe(6);
  expect(
    await page.evaluate((key) => localStorage.getItem(key), otherStorageKey),
  ).toBeNull();
  await selector.selectOption("other-cut");
  await expect(page.locator("#clip-other-clip-0")).toBeVisible();
  await expect(page.locator(".editor-save-state")).toHaveText("Saved");
  await expect(page.getByLabel("Photo duration", { exact: true })).toHaveValue(
    "6",
  );
});

for (const storage of ["malformed", "empty", "unavailable"] as const) {
  test(`keeps existing eager recovery when draft storage is ${storage}`, async ({
    page,
    request,
  }) => {
    const project = await prepareProject(`Storage ${storage}`);
    await open(request, project.path);
    await page.addInitScript(
      ({ key, mode }) => {
        if (mode === "unavailable") {
          const getItem = Storage.prototype.getItem;
          Storage.prototype.getItem = function (name) {
            if (name.startsWith("openfilm:editor:"))
              throw new DOMException("Blocked", "SecurityError");
            return getItem.call(this, name);
          };
        } else localStorage.setItem(key, mode === "empty" ? "" : "{bad JSON");
      },
      { key: project.storageKey, mode: storage },
    );
    const reads = editorRequests(page);
    await page.goto("/");
    await libraryReady(page);
    await expect(page.locator(".editor-save-state")).toHaveText("Saved");
    await expect(page.locator(".timeline-editor")).toHaveCount(1);
    expect(reads).toHaveLength(1);
  });
}

test("a late Transcript import preserves newer clip selection and releases the mode switch", async ({
  page,
  request,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const project = await prepareProject("Deferred transcript");
  await open(request, project.path);
  const panel = /\/components\/TranscriptEditor\.vue(?:\?t=\d+)?$/;
  let loads = 0;
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(panel, async (route) => {
    loads++;
    await hold;
    await route.continue();
  });
  const mode = (name: string) =>
    page
      .locator(".editor-mode-switch")
      .getByRole("button", { name, exact: true });
  const picker = page.getByTestId("transcript-source-picker");
  const first = page.locator("#clip-clip-0");
  const second = page.locator("#clip-clip-1");
  try {
    await page.goto("/");
    await libraryReady(page);
    await navigate(page, "edit");
    await expect(first).toHaveAttribute("aria-pressed", "true");
    expect(loads).toBe(0);
    await mode("Transcript").click();
    await expect.poll(() => loads).toBe(1);
    await expect(
      page.locator(".timeline-editor .workspace-loading"),
    ).toBeVisible();
    await mode("Story").click();
    await expect(mode("Story")).toHaveAttribute("aria-pressed", "true");
    await second.click();
    await expect(second).toHaveAttribute("aria-pressed", "true");
  } finally {
    release();
  }
  await mode("Transcript").click();
  await expect(picker).toHaveValue("clip-1");
  await picker.selectOption("clip-0");
  await expect(picker).toHaveValue("clip-0");
  await mode("Story").click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(picker).toHaveCount(0);
  expect(loads).toBe(1);
  expect(errors).toEqual([]);
});

test("keeps the editor fitted across compact layouts and pipeline drawer changes", async ({
  page,
  request,
}) => {
  const project = await prepareProject("Layout");
  await open(request, project.path);
  await page.goto("/");
  await libraryReady(page);
  await navigate(page, "edit");

  const workspace = page.locator(".editor-workspace");
  const bar = page.locator(".pipeline-status-bar");
  const expand = bar.locator(".bar-expand-btn");
  await expect(workspace).toBeVisible();
  await expect(expand).toBeVisible();

  // Keep the shortcut row above the bar, or above the viewport edge when
  // the drawer has removed the bar from the grid.
  async function expectFit() {
    await expect
      .poll(() =>
        page.evaluate(() => {
          const footer = document
            .querySelector(".editor-shortcuts")!
            .getBoundingClientRect();
          const dock = document
            .querySelector(".pipeline-status-bar")
            ?.getBoundingClientRect();
          return Math.abs(
            (dock?.top ?? window.innerHeight) - footer.bottom - 16,
          );
        }),
      )
      .toBeLessThanOrEqual(2);
    return workspace.evaluate((element) => element.clientHeight);
  }
  async function compact() {
    await page.setViewportSize({ width: 600, height: 600 });
    await expect
      .poll(() => workspace.evaluate((element) => element.clientHeight))
      .toBeGreaterThan(600);
  }
  const target = { width: 960, height: 750 };
  await page.setViewportSize({ width: 1100, height: 720 });
  await expectFit();
  await page.setViewportSize(target);
  const fromWide = await expectFit();
  await compact();
  await page.setViewportSize(target);
  expect(Math.abs((await expectFit()) - fromWide)).toBeLessThanOrEqual(1);

  await expand.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expectFit();
  await compact();
  await page.setViewportSize(target);
  await expectFit();
  await page.keyboard.press("Escape");
  await expect(expand).toBeFocused();
  expect(Math.abs((await expectFit()) - fromWide)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
