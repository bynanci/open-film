// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { OpenFilmApplication } from "@openfilm/application";
import { createDesktopFixture } from "./helpers.js";
import { initialLocale, navigate, uiText } from "./ui-helpers.js";

const api = "http://127.0.0.1:4310/api";

for (const { locale, title, missing } of [
  { locale: "en-US", title: "The train arrives", missing: true },
  { locale: "zh-TW", title: "列車進站", missing: false },
  { locale: "ja-JP", title: "列車の到着", missing: true },
] as const)
  test(`downloads ${missing ? "unresolved" : "complete"} Storytelling coverage in ${locale} and rejects a stale review`, async ({
    page,
    request,
  }) => {
    const montage = locale === "ja-JP";
    const fixture = await createDesktopFixture(0);
    try {
      let sourceId: string;
      const app = await OpenFilmApplication.create(
        fixture.project,
        "Synthetic film",
      );
      try {
        await app.importFiles([join(fixture.media, "04-motion.mp4")]);
        const [video] = app.catalog.listAssets({ limit: 1 });
        if (!video) throw new Error("Expected a generated video.");
        sourceId = video.id;
        app.project.stories.push({
          id: "story",
          title: "The journey",
          beats: [
            { id: "arrival", title },
            ...(missing ? [{ id: "reply", title: "The missing reply" }] : []),
          ],
        });
        app.project.timelines.push({
          id: "cut",
          storyId: "story",
          duration: montage ? 2 : 1,
          tracks: [
            {
              id: "main",
              type: "video",
              clips: [
                {
                  id: "shot",
                  beatId: "arrival",
                  assetId: video.id,
                  sourceIn: 0.5,
                  sourceOut: 1.5,
                  timelineStart: 0,
                  timelineDuration: 1,
                },
                ...(montage
                  ? [
                      {
                        id: "late-shot",
                        beatId: "arrival",
                        assetId: video.id,
                        sourceIn: 1.5,
                        sourceOut: 2.5,
                        timelineStart: 1,
                        timelineDuration: 1,
                      },
                    ]
                  : []),
              ],
            },
          ],
        });
        await app.save();
      } finally {
        app.close();
      }
      const opened = await request.post(`${api}/project/open`, {
        data: { path: fixture.project },
      });
      expect(opened.ok(), await opened.text()).toBe(true);
      const before = await readFile(join(fixture.project, "project.json"));
      await initialLocale(page, locale);
      await page.goto("/");
      await navigate(page, montage ? "story" : "export", locale);
      const prepare = page.getByTestId("storytelling-prepare");
      const save = page.getByTestId("storytelling-download");
      const downloads: string[] = [];
      page.on("download", (download) =>
        downloads.push(download.suggestedFilename()),
      );
      await expect(save).toHaveCount(0);
      const endpoint = /\/api\/compositions\/cut\/editor\?view=storytelling$/u;
      const reads: string[] = [];
      page.on("request", (req) => {
        const { pathname, search } = new URL(req.url());
        if (endpoint.test(req.url()) || pathname === "/api/project")
          reads.push(pathname + search);
      });
      const snapshot = page.waitForResponse(endpoint);
      if (montage) {
        await page
          .getByTestId("storytelling-disclosure")
          .locator("summary")
          .click();
        const chooser = page.getByRole("combobox", {
          name: uiText(locale, "storytelling.pick", { title }),
        });
        const summary = page.getByTestId("storytelling-summary");
        await expect(summary).toHaveText(
          uiText(locale, "storytelling.summary", { mapped: 0, unresolved: 2 }),
        );
        await expect(chooser.locator("option")).toHaveCount(3);
        await chooser.selectOption("shot");
        await expect(summary).toHaveText(
          uiText(locale, "storytelling.summary", { mapped: 1, unresolved: 1 }),
        );
        await chooser.selectOption("");
        await expect(summary).toHaveText(
          uiText(locale, "storytelling.summary", { mapped: 0, unresolved: 2 }),
        );
        await chooser.selectOption("late-shot");
        await expect(chooser).toHaveValue("late-shot");
      } else await prepare.click();
      const state = await (await snapshot).json();
      expect(state.assets).toEqual([
        { id: sourceId, mediaType: "video", duration: 3 },
      ]);
      expect(JSON.stringify(state)).not.toContain(fixture.root);
      expect(reads).toEqual(["/api/compositions/cut/editor?view=storytelling"]);
      await expect(page.getByTestId("storytelling-summary")).toHaveText(
        uiText(locale, "storytelling.summary", {
          mapped: 1,
          unresolved: missing ? 1 : 0,
        }),
      );
      const unresolved = page.getByTestId("storytelling-unresolved");
      if (missing) await expect(unresolved).toContainText("The missing reply");
      else await expect(unresolved).toHaveCount(0);
      expect(downloads).toEqual([]);
      const received = page.waitForEvent("download", { timeout: 15_000 });
      await save.press("Enter");
      const download = await received;
      expect(download.url()).toMatch(/^blob:/);
      expect(download.suggestedFilename()).toBe("storytelling-coverage.json");
      const path = test.info().outputPath("storytelling-coverage.json");
      await download.saveAs(path);
      const raw = await readFile(path, "utf8");
      expect(raw).not.toContain(fixture.root);
      expect(raw).not.toContain(sourceId);
      expect(raw).not.toMatch(
        /04-motion\.mp4|file:\/\/|\.openfilm|openfilm\.ffprobe/iu,
      );
      const coverage = JSON.parse(raw);
      expect(coverage.schema_version).toBe(1);
      const narrative = coverage.narrative_document;
      expect(narrative.schema_version).toBe(1);
      const titles = missing ? [title, "The missing reply"] : [title];
      expect(narrative.units).toHaveLength(titles.length);
      const selected = titles.map((text, index) => {
        const unit = narrative.units[index];
        expect(unit.text).toBe(text);
        return { unit_id: unit.id, revision: unit.revision };
      });
      expect(coverage.selected_unit_refs).toEqual(selected);
      expect(narrative.variants[0].id).toBe(coverage.variant_id);
      expect(coverage.asset_catalog.assets).toHaveLength(1);
      const [asset] = coverage.asset_catalog.assets;
      expect(asset.duration).toEqual({ numerator: "3", denominator: "1" });
      expect(coverage.mappings).toEqual([
        {
          unit_ref: selected[0],
          status: "mapped",
          asset_ref: { asset_id: asset.asset_id, revision: asset.revision },
          source_range: {
            start: { numerator: montage ? "3" : "1", denominator: "2" },
            end: { numerator: montage ? "5" : "3", denominator: "2" },
          },
        },
        ...(missing
          ? [
              {
                unit_ref: selected[1],
                status: "unresolved",
                reason: expect.stringMatching(/\S/),
              },
            ]
          : []),
      ]);

      expect(reads).toEqual(
        Array(2).fill("/api/compositions/cut/editor?view=storytelling"),
      );
      if (montage) {
        expect(raw).not.toContain("late-shot");
        await page
          .getByRole("button", {
            name: uiText(locale, "storytelling.openBeatLabel", {
              title: "The missing reply",
            }),
          })
          .click();
        const active = page.locator(".beat-list button.active");
        await expect(active).toContainText("The missing reply");
        await expect(active).toBeFocused();
        await expect(
          page.getByRole("combobox", {
            name: uiText(locale, "storytelling.pick", { title }),
          }),
        ).toHaveValue("late-shot");
      }
      // Simulate a changed revision or unreviewed story text.
      // Neither response should let the old review download again.
      await page.route(endpoint, async (route) => {
        const response = await route.fetch();
        const editor = await response.json();
        if (missing) editor.revision = "f".repeat(64);
        else editor.story.beats[0].title = "An unreviewed change";
        await route.fulfill({ response, json: editor });
      });
      await expect(save).toBeEnabled();
      await save.click();
      await expect(page.getByTestId("storytelling-error")).toHaveText(
        uiText(locale, "storytelling.stale"),
      );
      await expect(save).toHaveCount(0);
      expect(downloads).toEqual(["storytelling-coverage.json"]);
      expect(await readFile(join(fixture.project, "project.json"))).toEqual(
        before,
      );
      expect(await fixture.assertOriginalsUnchanged()).toBe(true);
    } finally {
      await page.close();
      await request.post(`${api}/project/close`, { data: {} });
      await fixture.cleanup();
    }
  });
