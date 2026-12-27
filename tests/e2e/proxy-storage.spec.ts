import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import axe from "axe-core";
import { OpenFilmApplication } from "@openfilm/application";
import { hashFile, runProcess } from "@openfilm/media";
import type {
  Job,
  ProxyCacheHealth,
  ProjectContentLocale,
} from "@openfilm/core";
import { initialLocale, navigate, uiText } from "./ui-helpers.js";
const base = "http://127.0.0.1:4310/api";
const cleanup: Array<() => Promise<unknown>> = [];
test.afterEach(async ({ request }) => {
  await request.post(`${base}/proxy-cache/cancel`, {
    data: {
      projectId:
        (await (await request.get(`${base}/project`)).json()).project?.id ?? "",
    },
  });
  await expect
    .poll(async () =>
      (await request.post(`${base}/project/close`, { data: {} })).status(),
    )
    .toBe(200);
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function fixture(request: APIRequestContext, withTimeline = false) {
  expect((await request.post(`${base}/project/close`, { data: {} })).ok()).toBe(
    true,
  );
  const root = await mkdtemp(join(tmpdir(), "openfilm-proxy-browser-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "synthetic.mp4"),
    path = join(root, "Film.openfilm");
  await runProcess("ffmpeg", [
    "-v",
    "error",
    "-nostdin",
    "-f",
    "lavfi",
    "-i",
    "color=blue:s=320x180:r=12",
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
  const originalHash = await hashFile(source);
  const app = await OpenFilmApplication.create(
    path,
    "Synthetic preview storage",
  );
  const projectId = app.project.id;
  app.catalog.upsertAsset({
    id: "video",
    name: "合成影片・長い思い出の見出し・此素材僅供本機驗證・Synthetic.mp4",
    uri: pathToFileURL(source).href,
    mediaType: "video",
    codec: "h264",
    contentHash: originalHash,
    duration: 2,
    dimensions: { width: 320, height: 180 },
    tags: [],
    state: {},
    metadata: {},
  });
  if (withTimeline) {
    app.project.stories.push({
      id: "preview-story",
      title: "Preview",
      targetDuration: 2,
      maxDuration: 2,
      beats: [
        {
          id: "beat",
          title: "Opening",
          targetDuration: 2,
          candidateAssetIds: ["video"],
        },
      ],
    });
    app.project.timelines.push({
      id: "preview-cut",
      storyId: "preview-story",
      duration: 2,
      tracks: [
        {
          id: "visual",
          type: "video",
          clips: [
            {
              id: "video-clip",
              assetId: "video",
              beatId: "beat",
              timelineStart: 0,
              timelineDuration: 2,
            },
          ],
        },
      ],
    });
    await app.save();
  }
  app.close();
  expect(
    (await request.post(`${base}/project/open`, { data: { path } })).ok(),
  ).toBe(true);
  const health = async () => {
    const response = await request.get(
      `${base}/proxy-cache?projectId=${projectId}`,
    );
    const bodyText = await response.text();
    expect(
      response.status(),
      `GET /api/proxy-cache failed with status ${response.status()}: ${bodyText}`,
    ).toBe(200);
    return (JSON.parse(bodyText) as { health: ProxyCacheHealth }).health;
  };
  return { root, path, projectId, source, originalHash, health };
}
test("prepares real media, verifies corruption, rebuilds and accepts only reviewed cleanup", async ({
  page,
  request,
}) => {
  const f = await fixture(request);
  await initialLocale(page);
  await page.goto("/");
  await navigate(page, "library");
  const panel = page.locator(".proxy-storage");
  const summary = panel.locator(":scope > summary");
  await summary.focus();
  await page.keyboard.press("Enter");
  await expect(panel).toHaveAttribute("open", "");
  await panel
    .getByRole("button", {
      name: uiText("en-US", "proxyStorage.prepare"),
      exact: true,
    })
    .click();
  await expect
    .poll(async () => (await f.health()).entries[0]?.status)
    .toBe("ready");
  await expect(panel.locator(".proxy-storage-source-status")).toContainText(
    uiText("en-US", "proxyStorage.status.ready"),
  );
  const jobs = (await (await request.get(`${base}/jobs`)).json()).jobs as Job[];
  const job = jobs.find((item) => item.type === "proxy")!;
  const response = await request.get(`${base}/source/video`);
  expect(response.headers()["x-openfilm-preview"]).toBe("managed");
  expect(
    createHash("sha256")
      .update(await response.body())
      .digest("hex"),
  ).toBe(job.proxyCache!.output!.hash);
  const proxy = join(f.path, job.proxyCache!.output!.uri);
  const bytes = await readFile(proxy);
  await writeFile(proxy, Buffer.alloc(bytes.length));
  await panel
    .getByRole("button", {
      name: uiText("en-US", "proxyStorage.verify"),
      exact: true,
    })
    .click();
  await expect(panel.locator(".proxy-storage-source-status")).toContainText(
    uiText("en-US", "proxyStorage.status.stale"),
  );
  const original = await request.get(`${base}/source/video`);
  expect(original.headers()["x-openfilm-preview"]).toBe("original");
  expect(
    createHash("sha256")
      .update(await original.body())
      .digest("hex"),
  ).toBe(f.originalHash);
  await panel
    .getByRole("button", {
      name: uiText("en-US", "proxyStorage.prepare"),
      exact: true,
    })
    .click();
  await expect
    .poll(async () => (await f.health()).entries[0]?.status)
    .toBe("ready");
  await panel
    .getByRole("button", {
      name: uiText("en-US", "proxyStorage.previewCleanup"),
      exact: true,
    })
    .click();
  const remove = panel.getByRole("button", {
    name: uiText("en-US", "proxyStorage.acceptCleanup"),
    exact: true,
  });
  await expect(remove).toBeDisabled();
  await panel
    .getByRole("checkbox", {
      name: uiText("en-US", "proxyStorage.confirmCleanup"),
      exact: true,
    })
    .check();
  await expect(remove).toBeEnabled();
  await remove.click();
  await expect
    .poll(async () => (await f.health()).entries[0]?.status)
    .toBe("missing");
  expect(await hashFile(f.source)).toBe(f.originalHash);
});
for (const locale of [
  "en-US",
  "zh-TW",
  "ja-JP",
] as const satisfies readonly ProjectContentLocale[]) {
  test(`keeps preview controls accessible at compact and desktop widths in ${locale}`, async ({
    page,
    request,
  }) => {
    await fixture(request);
    await initialLocale(page, locale);
    await page.goto("/");
    await navigate(page, "library", locale);
    const panel = page.locator(".proxy-storage");
    await panel.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await panel.locator(".proxy-storage-settings > summary").focus();
    await page.keyboard.press("Enter");
    for (const width of [375, 720, 1280]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(
        panel.getByLabel(uiText(locale, "proxyStorage.quota"), { exact: true }),
      ).toBeVisible();
      expect(
        await panel.evaluate(
          (element) => element.scrollWidth <= element.clientWidth + 1,
        ),
      ).toBe(true);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth + 1,
        ),
      ).toBe(true);
    }
    await page.addScriptTag({ content: axe.source });
    const violations = await page.evaluate(
      async () =>
        (
          await (window as unknown as { axe: typeof axe }).axe.run(
            document.querySelector(".proxy-storage")!,
            {
              runOnly: {
                type: "tag",
                values: ["wcag2a", "wcag2aa", "wcag21aa"],
              },
            },
          )
        ).violations,
    );
    expect(violations).toEqual([]);
  });
}

for (const locale of ["en-US", "zh-TW", "ja-JP"] as const) {
  test(`prepares the selected video in Edit and reloads on request in ${locale}`, async ({
    page,
    request,
  }) => {
    const f = await fixture(request, true);
    const timelines = async () =>
      (await (await request.get(`${base}/project`)).json()).project.timelines;
    const original = await timelines();
    expect(original[0]?.id).toBe("preview-cut");
    await initialLocale(page, locale);
    const previews: string[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/api/source/video") {
        const kind = response.headers()["x-openfilm-preview"];
        if (kind) previews.push(kind);
      }
    });
    await page.goto("/");
    await navigate(page, "edit", locale);
    const selected = page.locator("#clip-video-clip");
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    const panel = page.locator(".clip-preview-control");
    const prepare = panel.getByRole("button", {
      name: uiText(locale, "proxyStorage.prepareClip"),
      exact: true,
    });
    await expect(prepare).toBeEnabled();
    await expect.poll(() => previews).toContain("original");
    if (locale === "zh-TW") {
      await prepare.focus();
      await page.keyboard.press("Enter");
    } else await prepare.click();
    const reload = panel.getByRole("button", {
      name: uiText(locale, "proxyStorage.reloadClip"),
      exact: true,
    });
    await expect(reload).toBeEnabled({ timeout: 15000 });
    expect((await f.health()).entries[0]?.status).toBe("ready");
    expect(previews).not.toContain("managed");
    if (locale === "zh-TW") {
      await reload.focus();
      await page.keyboard.press("Space");
    } else await reload.click();
    await expect.poll(() => previews).toContain("managed");
    await expect(reload).toBeFocused();
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    expect(await timelines()).toEqual(original);
    expect(await hashFile(f.source)).toBe(f.originalHash);
  });
}
test("retries a failed preview lookup without starting any jobs", async ({
  page,
  request,
}) => {
  const f = await fixture(request, true);
  await initialLocale(page);
  await page.route(
    "**/api/proxy-cache/source?*",
    (route) => route.abort("failed"),
    { times: 1 },
  );
  await page.goto("/");
  await navigate(page, "edit");
  const panel = page.locator(".clip-preview-control");
  await expect(panel.getByRole("alert")).toBeVisible();
  await panel
    .getByRole("button", {
      name: uiText("en-US", "proxyStorage.refresh"),
      exact: true,
    })
    .click();
  await expect(
    panel.getByRole("button", {
      name: uiText("en-US", "proxyStorage.prepareClip"),
      exact: true,
    }),
  ).toBeEnabled();
  expect((await f.health()).entries[0]?.jobId).toBeUndefined();
});

test("shows encoding and verification on the matching clip without reloading the player", async ({
  page,
  request,
}) => {
  const f = await fixture(request, true);
  await initialLocale(page, "zh-TW");
  // The real two-second fixture normally finishes between UI polls. Freeze
  // the job and source responses independently to exercise the overlap.
  let stage = "encoding";
  const job = {
    id: "encoding-video",
    assetId: "video",
    type: "proxy",
    status: "running",
    proxyCache: { projectId: f.projectId },
  };
  await page.route("**/api/jobs", (route) =>
    route.fulfill({
      json: {
        jobs: [{ ...job, stage, progress: stage === "encoding" ? 0.38 : 0.99 }],
        analysisRecovery: {},
      },
    }),
  );
  await page.route("**/api/proxy-cache/source?*", (route) =>
    route.fulfill({
      json: {
        source: { assetId: "video", status: "running", jobId: job.id },
      },
    }),
  );
  await page.goto("/");
  await navigate(page, "edit", "zh-TW");
  const panel = page.locator(".clip-preview-control");
  const video = page.locator(".timeline-editor video").first();
  await expect(video).toBeAttached();
  const original = await video.elementHandle();
  const meter = panel.getByRole("progressbar", {
    name: uiText("zh-TW", "proxyStorage.clipHeading"),
  });
  const activity = page
    .locator(".activity-strip")
    .getByRole("progressbar", {
      name: uiText("zh-TW", "proxyStorage.jobTitle"),
    });
  await expect(meter).toHaveAttribute("value", "0.38");
  await expect(activity).toHaveAttribute("value", "38");
  await expect(panel.getByRole("status")).toHaveText(
    uiText("zh-TW", "proxyStorage.status.encoding"),
  );
  stage = "checking";
  await expect(meter).toHaveAttribute("value", "0.99");
  await expect(activity).toHaveAttribute("value", "99");
  await expect(panel.getByRole("status")).toHaveText(
    uiText("zh-TW", "proxyStorage.status.checking"),
  );
  await expect(
    panel.getByRole("button", { name: uiText("zh-TW", "proxyStorage.cancel") }),
  ).toBeEnabled();
  expect(await video.evaluate((node, first) => node === first, original)).toBe(
    true,
  );
  expect(await hashFile(f.source)).toBe(f.originalHash);
});
