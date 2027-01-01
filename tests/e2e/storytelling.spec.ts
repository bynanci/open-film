// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";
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
          targetDuration: 1.5,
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
        const gap = page.getByTestId("storytelling-next-gap");
        const rows = page.getByTestId("storytelling-shots").locator("li");
        await gap.click();
        await expect(rows.nth(0)).toBeFocused();
        await gap.press("Enter");
        await expect(rows.nth(1)).toBeFocused();
        await gap.click();
        await expect(rows.nth(0)).toBeFocused();
        const range = page.getByTestId("storytelling-selected-range");
        await expect(range).toHaveCount(0);
        await chooser.selectOption("shot");
        await expect(range).toHaveText(
          uiText(locale, "storytelling.selectedRange", {
            from: "00:00.5",
            to: "00:01.5",
            duration: "00:01",
          }),
        );
        await expect(summary).toHaveText(
          uiText(locale, "storytelling.summary", { mapped: 1, unresolved: 1 }),
        );
        await chooser.selectOption("");
        await expect(range).toHaveCount(0);
        await expect(summary).toHaveText(
          uiText(locale, "storytelling.summary", { mapped: 0, unresolved: 2 }),
        );
        await chooser.selectOption("late-shot");
        await expect(chooser).toHaveValue("late-shot");
        await expect(range).toHaveText(
          uiText(locale, "storytelling.selectedRange", {
            from: "00:01.5",
            to: "00:02.5",
            duration: "00:01",
          }),
        );
        expect(
          await range.evaluate(
            (node) =>
              node.clientWidth > 0 && node.scrollWidth <= node.clientWidth + 1,
          ),
        ).toBe(true);
      } else await prepare.click();
      const state = await (await snapshot).json();
      expect(state.assets).toEqual([
        { id: sourceId, mediaType: "video", duration: 3 },
      ]);
      expect(JSON.stringify(state)).not.toContain(fixture.root);
      expect(reads).toEqual(["/api/compositions/cut/editor?view=storytelling"]);
      await expect(page.getByTestId("storytelling-duration-gap")).toHaveText(
        uiText(
          locale,
          montage
            ? "storytelling.duration.over"
            : "storytelling.duration.under",
          {
            cut: montage ? "2" : "1",
            target: "1.5",
            difference: "0.5",
          },
        ),
      );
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
      const nextGap = page.getByTestId("storytelling-next-gap");
      const checklist = page.getByTestId("storytelling-checklist");
      if (missing) {
        await nextGap.click();
        await expect(unresolved).toBeFocused();
        // Jumping between items is local. A download must revalidate the saved edit.
        expect(reads).toHaveLength(2);
        const pending = page.waitForEvent("download");
        await checklist.press("Enter");
        const list = await pending;
        expect(list.suggestedFilename()).toBe("storytelling-checklist.txt");
        const textPath = test.info().outputPath("storytelling-checklist.txt");
        await list.saveAs(textPath);
        expect(await readFile(textPath, "utf8")).toBe(
          uiText(locale, "storytelling.listTitle") +
            "\n\n[ ] unit-2  The missing reply\n    " +
            uiText(locale, "storytelling.gap.missing") +
            "\n",
        );
        expect(reads).toEqual(
          Array(3).fill("/api/compositions/cut/editor?view=storytelling"),
        );
      } else {
        await expect(nextGap).toHaveCount(0);
        await expect(checklist).toHaveCount(0);
      }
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
      // Compare the same shot without leaving the review or starting audio.
      const inspect = page.getByTestId("storytelling-inspect-shot");
      const reader = page.getByTestId("storytelling-shot-reader");
      const picture = reader.locator("video");
      const pictures: string[] = [];
      page.on("request", (req) => {
        if (new URL(req.url()).pathname === `/api/source/${sourceId}`)
          pictures.push(req.url());
      });
      await expect(inspect).toHaveCount(1);
      await expect(reader).toHaveCount(0);
      const beforeInspect = reads.length;
      await inspect.press("Enter");
      await expect(reader).toHaveCount(1);
      const checkFrame = async (target: number) => {
        await expect(picture).toBeVisible();
        await expect
          .poll(() =>
            picture.evaluate(
              (v: HTMLVideoElement, time) =>
                v.paused &&
                v.muted &&
                v.readyState >= 2 &&
                !v.seeking &&
                v.videoWidth > 0 &&
                Math.abs(v.currentTime - time) < 0.005,
              target,
            ),
          )
          .toBe(true);
      };
      const start = montage ? 1.5 : 0.5;
      await checkFrame(start + 0.5);
      await expect(inspect).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(
        reader.getByRole("button", {
          name: uiText(locale, "storytelling.frame.first"),
        }),
      ).toBeFocused();
      await reader
        .getByRole("button", {
          name: uiText(locale, "storytelling.frame.first"),
        })
        .press("Enter");
      await checkFrame(start + 0.1);
      await reader
        .getByRole("button", {
          name: uiText(locale, "storytelling.frame.last"),
        })
        .click();
      await checkFrame(start + 0.9);
      expect(reads).toHaveLength(beforeInspect + 1);
      expect(pictures.length).toBeGreaterThan(0);
      expect(
        pictures.every(
          (url) =>
            new URL(url).searchParams.get("projectId") === state.projectId,
        ),
      ).toBe(true);
      if (montage) {
        const choose = page.getByRole("combobox", {
          name: uiText(locale, "storytelling.pick", { title }),
        });
        await choose.selectOption("shot");
        await expect(reader).toHaveCount(0);
        await inspect.click();
        await checkFrame(1);
        await choose.selectOption("late-shot");
      } else {
        await inspect.click();
      }
      await expect(reader).toHaveCount(0);
      await expect(inspect).toHaveAttribute("aria-expanded", "false");
      if (locale === "zh-TW") {
        const source = (url: URL) => url.pathname === `/api/source/${sourceId}`;
        await page.route(source, (route) => route.fulfill({ status: 422 }));
        await inspect.click();
        await expect(reader.getByRole("alert")).toHaveText(
          uiText(locale, "storytelling.frame.failed"),
        );
        await expect(picture).toHaveCount(0);
        await expect(save).toBeEnabled();
        await page.unroute(source);
        await inspect.click();
        await expect(reader).toHaveCount(0);
        await inspect.click();
        await checkFrame(start + 0.5);
        await inspect.click();
        await expect(reader).toHaveCount(0);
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
      await (montage ? checklist : save).click();
      await expect(page.getByTestId("storytelling-error")).toHaveText(
        uiText(locale, "storytelling.stale"),
      );
      await expect(save).toHaveCount(0);
      if (!montage) {
        await page.unroute(endpoint);
        await prepare.click();
        await expect(inspect).toBeVisible();
        const mediaReads = pictures.length;
        await page.route(endpoint, async (route) => {
          const response = await route.fetch();
          const current = await response.json();
          await route.fulfill({
            response,
            json: { ...current, revision: "outdated" },
          });
        });
        await inspect.click();
        await expect(page.getByTestId("storytelling-error")).toHaveText(
          uiText(locale, "storytelling.stale"),
        );
        await expect(reader).toHaveCount(0);
        expect(pictures).toHaveLength(mediaReads);
      }
      // Reopen the review and follow the exact inspected picture into Edit.
      // A stale editor response must leave the default position untouched.
      await page.unroute(endpoint);
      const expert = locale === "en-US";
      const stale = locale === "zh-TW";
      if (expert)
        await page
          .getByRole("combobox", { name: "Workspace mode", exact: true })
          .selectOption("expert");
      await prepare.click();
      if (montage)
        await page
          .getByRole("combobox", {
            name: uiText(locale, "storytelling.pick", { title }),
          })
          .selectOption("late-shot");
      await inspect.click();
      await checkFrame(start + 0.5);
      await reader
        .getByRole("button", {
          name: uiText(locale, "storytelling.frame.last"),
        })
        .click();
      await checkFrame(start + 0.9);
      await expect(
        reader.getByText(uiText(locale, "storytelling.frame.leaving")),
      ).toHaveCount(montage ? 1 : 0);
      const editorPath = /\/api\/compositions\/cut\/editor$/u;
      if (stale)
        await page.route(editorPath, async (route) => {
          const response = await route.fetch();
          await route.fulfill({
            response,
            json: { ...(await response.json()), revision: "f".repeat(64) },
          });
        });
      const editorReads: string[] = [];
      page.on("request", (req) => {
        if (editorPath.test(req.url()) || endpoint.test(req.url()))
          editorReads.push(req.url());
      });
      await reader
        .getByRole("button", {
          name: uiText(locale, "storytelling.frame.openInEdit"),
        })
        .press("Enter");
      await expect(reader).toHaveCount(0);
      await expect(
        page.locator(montage ? "#clip-late-shot" : "#clip-shot"),
      ).toHaveAttribute("aria-pressed", "true");
      if (stale)
        await expect(
          page
            .getByText(uiText(locale, "storytelling.frame.changed"), {
              exact: true,
            })
            .first(),
        ).toBeVisible();
      if (expert) {
        await expect(page.locator(".record-monitor")).toHaveAttribute(
          "data-frame",
          "27",
        );
      } else {
        const preview = page.locator(".editor-composition-frame video");
        await expect
          .poll(() =>
            preview.evaluate((player: HTMLVideoElement) =>
              player.paused && !player.seeking && player.readyState >= 2
                ? player.currentTime
                : -1,
            ),
          )
          .toBeCloseTo(stale ? start : start + 0.9, 2);
      }
      expect(editorReads).toHaveLength(1);
      expect(editorReads[0]).toMatch(editorPath);
      expect(downloads).toEqual([
        "storytelling-coverage.json",
        ...(missing ? ["storytelling-checklist.txt"] : []),
      ]);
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

test("rehearses saved lines privately and downloads a matching Storytelling script and cue sheet", async ({
  page,
  request,
}) => {
  const fixture = await createDesktopFixture(0);
  const locale = "zh-TW";
  const lines = ["車門打開時，月台上只剩兩個人。", "第二班車明天才會到。"];
  const hidden = "Private shot note";
  try {
    const app = await OpenFilmApplication.create(fixture.project, "Rehearsal");
    try {
      await app.importFiles([join(fixture.media, "04-motion.mp4")]);
      const [video] = app.catalog.listAssets({ limit: 1 });
      if (!video) throw new Error("Expected a generated video.");
      app.project.stories.push({
        id: "voice-story",
        title: "Rehearsal",
        beats: [
          {
            id: "arrival",
            title: "月台",
            script: { narration: lines[0]!, visualDirection: hidden },
          },
          { id: "pause", title: "靜默" },
          {
            id: "last",
            title: "尾聲",
            script: { narration: lines[1]!, visualDirection: hidden },
          },
        ],
      });
      app.project.timelines.push({
        id: "voice-cut",
        storyId: "voice-story",
        duration: 4,
        tracks: [
          {
            id: "main",
            type: "video",
            clips: [
              {
                id: "shot",
                beatId: "arrival",
                assetId: video.id,
                sourceIn: 0,
                sourceOut: 2,
                timelineStart: 0,
                timelineDuration: 2,
              },
              {
                id: "intentional-replay",
                beatId: "pause",
                assetId: video.id,
                sourceIn: 0,
                sourceOut: 2,
                timelineStart: 2,
                timelineDuration: 2,
              },
            ],
          },
        ],
      });
      await app.save();
    } finally {
      app.close();
    }
    const opened = await request.post(api + "/project/open", {
      data: { path: fixture.project },
    });
    expect(opened.ok(), await opened.text()).toBe(true);
    const before = await readFile(join(fixture.project, "project.json"));
    await initialLocale(page, locale);
    await page.goto("/");
    await navigate(page, "export", locale);
    await page.getByTestId("storytelling-prepare").click();
    const reading = (name: string) => page.getByTestId("reading-" + name);
    await expect(reading("text")).toHaveCount(0);
    const shots = page.getByTestId("storytelling-shots").locator("li");
    await expect(page.getByTestId("storytelling-duration-gap")).toHaveCount(0);
    await expect(page.getByTestId("storytelling-unresolved")).toHaveCount(1);
    await expect(shots.nth(1).getByTestId("storytelling-replay")).toContainText(
      "月台",
    );
    await shots.nth(1).getByTestId("storytelling-replay").press("Enter");
    await expect(shots.first()).toBeFocused();
    await page.getByTestId("storytelling-next-gap").click();
    await expect(shots.last()).toBeFocused();
    await reading("toggle").click();
    await expect(reading("text")).toHaveText(lines[0]!);
    await expect(reading("budget")).toHaveText(
      uiText(locale, "storytelling.voice.estimate", {
        at: "00:00",
        duration: "00:02",
      }),
    );
    const comparison = page.getByTestId("storytelling-line");
    await reading("picture").click();
    await expect(shots.first()).toBeFocused();
    await expect(comparison).toHaveText(lines[0]!);
    await reading("time").click();
    await expect(comparison).toHaveCount(0);
    await expect(reading("script")).toBeDisabled();
    await expect(reading("recording")).toBeDisabled();
    await expect(reading("edit")).toBeDisabled();
    await expect(reading("picture")).toBeDisabled();
    await reading("time").click();
    await expect(reading("result")).toContainText("試讀用時");
    await reading("next").click();
    await expect(reading("text")).toHaveText(lines[1]!);
    await expect(reading("units")).toHaveText(
      uiText(locale, "storytelling.voice.units", {
        voice: "unit-2",
        picture: "unit-3",
      }),
    );
    await expect(reading("budget")).toHaveText(
      uiText(locale, "storytelling.voice.unknown"),
    );
    await expect(reading("result")).toHaveText(
      uiText(locale, "storytelling.voice.local"),
    );
    await expect(reading("next")).toBeDisabled();
    await expect(reading("remember")).not.toBeChecked();
    await reading("remember").check();
    await reading("time").click();
    await expect(reading("remember")).toBeDisabled();
    await reading("time").click();
    const measured = await reading("result").innerText();
    await reading("picture").press("Enter");
    await expect(shots.last()).toBeFocused();
    await expect(shots.last().getByTestId("storytelling-line")).toHaveText(
      lines[1]!,
    );
    await expect(shots.nth(1).getByTestId("storytelling-line")).toHaveCount(0);
    await shots
      .last()
      .getByTestId("storytelling-back-to-reading")
      .press("Enter");
    await expect(reading("picture")).toBeFocused();
    await expect(page.getByTestId("storytelling-line")).toHaveCount(0);
    await expect(reading("result")).toHaveText(measured);
    await expect(reading("progress")).toHaveText(
      uiText(locale, "storytelling.voice.progress", {
        done: 1,
        total: 2,
        over: 0,
      }),
    );
    await reading("picture").click();
    await expect(comparison).toHaveText(lines[1]!);
    await reading("prev").click();
    await expect(comparison).toHaveCount(0);
    await expect(reading("result")).toHaveText(
      uiText(locale, "storytelling.voice.untimed"),
    );
    await reading("next").click();
    await expect(reading("result")).toHaveText(measured);
    const downloads: string[] = [];
    page.on("download", (d) => downloads.push(d.suggestedFilename()));
    async function receive(kind: "script" | "cues" | "coverage") {
      const next = page.waitForEvent("download", { timeout: 15000 });
      await (
        kind === "coverage"
          ? page.getByTestId("storytelling-download")
          : reading(kind)
      ).click();
      const d = await next;
      expect(d.suggestedFilename()).toBe("storytelling-" + kind + ".json");
      const path = test.info().outputPath(d.suggestedFilename());
      await d.saveAs(path);
      const raw = await readFile(path, "utf8");
      for (const value of [
        fixture.root,
        "04-motion.mp4",
        hidden,
        "voice-story",
        "voice-cut",
      ])
        expect(raw).not.toContain(value);
      if (kind !== "script")
        for (const text of lines) expect(raw).not.toContain(text);
      return JSON.parse(raw);
    }
    await receive("coverage");
    const script = await receive("script"),
      sheet = await receive("cues");
    expect(script.units.map((unit: { text: string }) => unit.text)).toEqual(
      lines,
    );
    expect(sheet.document_id).toBe(script.document_id);
    expect(sheet.document_revision).toBe(script.document_revision);
    expect(sheet.assets).toEqual([]);
    expect(sheet.cues).toHaveLength(2);
    expect(sheet.cues[0].timing).toEqual({
      kind: "absolute",
      start_ms: 0,
      end_ms: 2000,
      status: "estimated",
    });
    expect(sheet.cues[1].timing.kind).toBe("unknown");
    const kit = page.waitForEvent("download");
    await reading("recording").click();
    const archive = await kit;
    expect(archive.url()).toMatch(/^blob:/u);
    expect(archive.suggestedFilename()).toBe("storytelling-recording.zip");
    const file = test.info().outputPath(archive.suggestedFilename());
    await archive.saveAs(file);
    const desktop = createRequire(
      new URL("../../apps/desktop/package.json", import.meta.url),
    );
    const { unzipSync } = desktop("fflate") as {
      unzipSync: (bytes: Uint8Array) => Record<string, Uint8Array>;
    };
    const entries = unzipSync(await readFile(file));
    expect(Object.keys(entries).sort()).toEqual([
      "storytelling-cues.json",
      "storytelling-reading.txt",
      "storytelling-script.json",
    ]);
    for (const kind of ["script", "cues"]) {
      const name = "storytelling-" + kind + ".json";
      expect(Buffer.from(entries[name]!)).toEqual(
        await readFile(test.info().outputPath(name)),
      );
    }
    const pageText = new TextDecoder("utf-8", { fatal: true }).decode(
      entries["storytelling-reading.txt"],
    );
    expect(pageText).toBe(
      [
        "Storytelling · 錄音稿",
        "[ ] 1  預估 00:00 – 00:02",
        lines[0],
        "",
        "[ ] 2  這段畫面的可用時間待確認",
        lines[1],
        "",
      ].join("\n"),
    );
    // The middle beat is silent. The second narration belongs to beat three.
    await reading("edit").click();
    await expect(page.locator(".beat-list button.active")).toContainText(
      "尾聲",
    );
    const narration = page.getByTestId("beat-script-narration");
    await expect(narration).toHaveValue(lines[1]!);
    await expect(narration).toBeFocused();
    await navigate(page, "export", locale);
    await page.getByTestId("storytelling-prepare").click();
    await reading("toggle").click();
    await expect(reading("text")).toHaveText(lines[0]!);
    await expect(reading("remember")).not.toBeChecked();
    await expect(reading("progress")).toHaveCount(0);
    for (const action of ["recording", "cues"]) {
      if (action === "cues") {
        await page.getByTestId("storytelling-prepare").click();
        await reading("toggle").click();
        await expect(reading("text")).toHaveText(lines[0]!);
      }
      await reading("picture").click();
      await expect(comparison).toHaveText(lines[0]!);
      await page.route(
        /\/api\/compositions\/voice-cut\/editor\?view=storytelling$/u,
        async (route) => {
          const response = await route.fetch();
          const json = await response.json();
          json.story.beats[0].script.narration = "unreviewed words";
          await route.fulfill({ response, json });
        },
        { times: 1 },
      );
      await reading(action).click();
      await expect(page.getByTestId("storytelling-error")).toHaveText(
        uiText(locale, "storytelling.stale"),
      );
      await expect(reading("cues")).toHaveCount(0);
      await expect(comparison).toHaveCount(0);
    }
    expect(downloads).toHaveLength(4);
    expect(await readFile(join(fixture.project, "project.json"))).toEqual(
      before,
    );
    expect(await fixture.assertOriginalsUnchanged()).toBe(true);
  } finally {
    await page.close();
    await request.post(api + "/project/close", { data: {} });
    await fixture.cleanup();
  }
});
