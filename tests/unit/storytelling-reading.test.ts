// SPDX-License-Identifier: Apache-2.0
import { buildStorytellingNarration } from "@openfilm/exporters";
import { recordingKit } from "../../apps/desktop/src/recording-kit";
import { afterEach, expect, it, vi } from "vitest";
import { formatDuration } from "../../apps/desktop/src/i18n/format";
import {
  flatten,
  loadComponent,
  mountComponent,
  vue,
} from "./helpers/vue-sfc-host";

const clear: (() => void)[] = [];
afterEach(() => {
  clear.splice(0).forEach((unmount) => unmount());
  vi.restoreAllMocks();
});
function fixture() {
  const data = {
    document: {
      units: [
        { id: "unit-1", text: "One" },
        { id: "unit-2", text: "Two" },
      ],
    },
    sheet: { cues: [1, 2] },
    rows: [
      {
        beatId: "first",
        title: "First",
        text: "One",
        startMs: 2000,
        endMs: 4000,
      },
      { beatId: "third", title: "Second", text: "Two" },
    ],
  };
  const build = vi.fn(async () => data);
  const download = vi.fn();
  const props = vue.reactive({
    story: { id: "first" },
    composition: { id: "cut" },
    busy: false,
    coverageUnits: new Map([
      ["first", "unit-1"],
      ["third", "unit-3"],
    ]),
    onDownload: download,
    onEditNarration: vi.fn(),
  });
  const view = mountComponent(
    loadComponent("apps/desktop/src/components/StorytellingReading.vue", {
      "@openfilm/exporters": { buildStorytellingNarration: build },
      "../i18n/format": { formatDuration },
      "vue-i18n": {
        useI18n: () => ({
          t: (key: string, args?: Record<string, string>) =>
            [key, ...Object.values(args ?? {})].join(" "),
        }),
      },
    }),
    props,
  );
  clear.push(view.unmount);
  const get = (name: string) =>
    flatten(view.root).find(
      (item) => item.props["data-testid"] === "reading-" + name,
    );
  const click = async (name: string) => {
    await (get(name)!.props.onClick as () => Promise<void> | void)();
    await vue.nextTick();
  };
  return {
    get,
    click,
    props,
    build,
    download,
    data,
    output: () =>
      flatten(view.root)
        .map((item) => item.text)
        .join(" "),
  };
}

it("matches narration to the shot list by beat even when a silent beat changes the numbers", async () => {
  const view = fixture();
  await view.click("toggle");
  expect(view.get("units")).toBeUndefined();
  await view.click("next");
  expect(view.get("units")?.text).toBe(
    "storytelling.voice.units unit-2 unit-3",
  );
  await view.click("script");
  expect(view.download.mock.calls[0]![0].json).not.toContain("unit-3");
  await view.click("prev");
  expect(view.get("units")).toBeUndefined();
});

it("times only explicit reads and leaves the exported pair unchanged", async () => {
  const view = fixture();
  expect(view.build).not.toHaveBeenCalled();
  await view.click("toggle");
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await view.click("time");
  expect(view.get("cues")!.props.disabled).toBe(true);
  expect(view.get("recording")!.props.disabled).toBe(true);
  now = 3450;
  await view.click("time");
  expect(view.output()).toContain("storytelling.voice.over 00:01.5");
  await view.click("time");
  now += 750;
  await view.click("time");
  expect(view.output()).toContain("storytelling.voice.left 00:01.3");
  await view.click("next");
  expect(view.output()).toContain("storytelling.voice.unknown");
  expect(view.output()).not.toContain("storytelling.voice.left");
  await view.click("time");
  now += 2000;
  await view.click("time");
  expect(view.output()).toContain("storytelling.voice.elapsed 00:02");
  expect(view.output()).not.toContain("storytelling.voice.over");
  await view.click("script");
  await view.click("cues");
  await view.click("recording");
  expect(view.download.mock.calls).toEqual([
    [{ kind: "script", json: JSON.stringify(view.data.document) }],
    [{ kind: "cues", json: JSON.stringify(view.data.sheet) }],
    [
      {
        kind: "recording",
        document: view.data.document,
        sheet: view.data.sheet,
      },
    ],
  ]);
  expect(view.build).toHaveBeenCalledTimes(1);
});

it("returns the selected spoken beat identity without interrupting a read or publishing changes", async () => {
  const view = fixture();
  await view.click("toggle");
  await view.click("next");
  await view.click("time");
  await view.click("edit");
  expect(view.props.onEditNarration).not.toHaveBeenCalled();
  await view.click("time");
  await view.click("edit");
  expect(view.props.onEditNarration.mock.calls).toEqual([["third"]]);
  view.props.busy = true;
  await vue.nextTick();
  await view.click("edit");
  expect(view.props.onEditNarration).toHaveBeenCalledTimes(1);
  expect(view.download).not.toHaveBeenCalled();
});

it("drops stale preparation and clears a running timer at a save boundary", async () => {
  const view = fixture();
  let finish!: () => void;
  view.build.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(view.data);
      }),
  );
  const pending = view.click("toggle");
  view.props.story = { id: "next" };
  await vue.nextTick();
  finish();
  await pending;
  expect(view.get("text")).toBeUndefined();
  await view.click("toggle");
  await view.click("time");
  view.props.busy = true;
  await vue.nextTick();
  expect(view.get("time")!.props["aria-pressed"]).toBe(false);
  await view.click("script");
  expect(view.download).not.toHaveBeenCalled();
  view.props.busy = false;
  await vue.nextTick();
  await view.click("toggle");
  expect(view.get("text")).toBeUndefined();
});

it("keeps unsafe text out of diagnostics and can retry", async () => {
  const view = fixture();
  view.build.mockRejectedValueOnce(new Error("private words"));
  await view.click("toggle");
  expect(view.output()).toContain("storytelling.voice.failed");
  expect(view.output()).not.toContain("private words");
  expect(view.get("cues")).toBeUndefined();
  await view.click("toggle");
  expect(view.get("text")!.text).toBe("One");
});

it("keeps the printable copy private, deterministic and paired with the exact timeline windows", async () => {
  const story = {
    id: "private-story",
    title: "Private heading",
    beats: [
      {
        id: "private-beat",
        title: "Private title",
        script: {
          narration: "  車門打開。\n誰在月台？  ",
          visualDirection: "Private shot",
        },
      },
    ],
  };
  const build = (start: number) =>
    buildStorytellingNarration(story, {
      id: "private-cut",
      storyId: story.id,
      duration: 5,
      tracks: [
        {
          id: "private-track",
          type: "video",
          clips: [
            {
              id: "private-clip",
              assetId: "private-camera",
              beatId: "private-beat",
              timelineStart: start,
              timelineDuration: 1.125,
            },
          ],
        },
      ],
    });
  const first = await build(0.001);
  const later = await build(0.002);
  const text = (name: string, args?: Record<string, string>) =>
    args ? args.from + " – " + args.to : name;
  const zip = recordingKit(first, text);
  expect(zip.type).toBe("application/zip");
  expect(await zip.arrayBuffer()).toEqual(
    await recordingKit(first, text).arrayBuffer(),
  );
  const stored = await zip.text();
  expect(stored).toContain("00:00.001 – 00:01.126");
  expect(stored).toContain("  車門打開。\n誰在月台？  ");
  expect(stored).not.toMatch(/private/iu);
  expect(() =>
    recordingKit({ document: first.document, sheet: later.sheet }, text),
  ).toThrow(/Mismatched Storytelling narration/u);
  first.sheet.cues[0]!.source.unit_id = "unit-2";
  expect(() => recordingKit(first, text)).toThrow(
    /Mismatched Storytelling cue/u,
  );
});

it("keeps only the last completed read per line on request and revisits overruns", async () => {
  const view = fixture();
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await view.click("toggle");
  const remember = async (checked: boolean) => {
    const box = view.get("remember")!;
    (box.props.onChange as (event: unknown) => void)({ target: { checked } });
    await vue.nextTick();
  };
  expect(view.get("remember")?.props.checked).toBe(false);
  await view.click("time");
  now += 3000;
  await view.click("time");
  await remember(true);
  expect(view.output()).toContain("storytelling.voice.progress 1 2 1");
  await view.click("next");
  expect(view.output()).not.toContain("storytelling.voice.elapsed");
  await view.click("time");
  expect(view.get("remember")?.props.disabled).toBe(true);
  expect(view.get("revisit")?.props.disabled).toBe(true);
  now += 20000;
  await view.click("time");
  expect(view.output()).toContain("storytelling.voice.progress 2 2 1");
  await view.click("revisit");
  expect(view.get("text")!.text).toBe("One");
  expect(view.output()).toContain("storytelling.voice.over 00:01");
  await view.click("time");
  now += 700;
  await view.click("next");
  await view.click("prev");
  expect(view.output()).toContain("storytelling.voice.over 00:01");
  await view.click("time");
  now += 2000;
  await view.click("time");
  expect(view.output()).toContain("storytelling.voice.progress 2 2 0");
  expect(view.get("revisit")).toBeUndefined();
  await remember(false);
  await view.click("next");
  await view.click("prev");
  expect(view.output()).not.toContain("storytelling.voice.elapsed");
  await remember(true);
  expect(view.output()).toContain("storytelling.voice.progress 0 2 0");
  expect(view.download).not.toHaveBeenCalled();
});

it("clears opt-in rehearsal history when closing or replacing the saved cut", async () => {
  const view = fixture();
  await view.click("toggle");
  for (const action of ["close", "replace"]) {
    expect(view.get("remember")?.props.checked).toBe(false);
    (view.get("remember")!.props.onChange as (event: unknown) => void)({
      target: { checked: true },
    });
    await view.click("time");
    await view.click("time");
    expect(view.output()).toContain("storytelling.voice.progress 1 2");
    if (action === "close") await view.click("toggle");
    else view.props.composition = { id: "other" };
    await vue.nextTick();
    await view.click("toggle");
    expect(view.get("remember")?.props.checked).toBe(false);
    expect(view.output()).not.toContain("storytelling.voice.elapsed");
  }
});
