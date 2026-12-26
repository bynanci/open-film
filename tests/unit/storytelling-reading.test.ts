// SPDX-License-Identifier: Apache-2.0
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
    document: { words: ["One", "Two"] },
    sheet: { cues: [1, 2] },
    rows: [
      { title: "First", text: "One", startMs: 2000, endMs: 4000 },
      { title: "Second", text: "Two" },
    ],
  };
  const build = vi.fn(async () => data);
  const download = vi.fn();
  const props = vue.reactive({
    story: { id: "first" },
    composition: { id: "cut" },
    busy: false,
    onDownload: download,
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

it("times only explicit reads and leaves the exported pair unchanged", async () => {
  const view = fixture();
  expect(view.build).not.toHaveBeenCalled();
  await view.click("toggle");
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  await view.click("time");
  expect(view.get("cues")!.props.disabled).toBe(true);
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
  expect(view.download.mock.calls).toEqual([
    [{ kind: "script", json: JSON.stringify(view.data.document) }],
    [{ kind: "cues", json: JSON.stringify(view.data.sheet) }],
  ]);
  expect(view.build).toHaveBeenCalledTimes(1);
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
