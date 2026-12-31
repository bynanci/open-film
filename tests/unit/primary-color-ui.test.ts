// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import * as core from "@openfilm/core";
import { sourceColorStyle } from "../../apps/desktop/src/source-color";
import {
  flatten,
  loadComponent,
  mountComponent,
  vue,
} from "./helpers/vue-sfc-host";
afterEach(() => vi.unstubAllGlobals());
const i18n = { useI18n: () => ({ t: String }) };
it("accepts only locally generated filter IDs when constructing CSS", () => {
  expect(() =>
    sourceColorStyle(
      { ...core.PRIMARY_COLOR_IDENTITY, exposureEv: 0.1 },
      undefined,
      { primary: "id) url(https://invalid.test/filter)", look: "look" },
    ),
  ).toThrow(/filter/i);
  expect(
    sourceColorStyle(
      { ...core.PRIMARY_COLOR_IDENTITY, exposureEv: 0.1 },
      undefined,
      { primary: "primary-v-0-1", look: "look-v-0" },
    ),
  ).toEqual({ filter: "url(#primary-v-0-1)" });
});
it("keeps numeric edits local until explicit Apply and rejects invalid gain", async () => {
  vi.stubGlobal("Document", class {});
  vi.stubGlobal("ShadowRoot", class {});
  const commands: unknown[] = [];
  const component = loadComponent(
    "apps/desktop/src/components/PrimaryColorInspector.vue",
    {
      "@openfilm/core": core,
      "vue-i18n": i18n,
      "./PrimaryColorReviewPanel.vue": { render: () => null },
    },
  );
  const clip = { id: "c", assetId: "a", timelineStart: 0, timelineDuration: 1 };
  const mounted = mountComponent(component, {
    composition: {
      id: "f",
      storyId: "s",
      duration: 1,
      tracks: [{ id: "v", type: "video", clips: [clip] }],
    },
    clip,
    assetMap: new Map(),
    projectId: "p",
    revision: "r",
    clipEligible: true,
    clipProtected: false,
    disabled: false,
    onCommand: (v: unknown) => commands.push(v),
  });
  try {
    const input = () =>
      flatten(mounted.root).find(
        (n) => n.props["data-testid"] === "primary-exposure",
      )!;
    (input().props["onUpdate:modelValue"] as (v: number) => void)(2.1);
    await vue.nextTick();
    expect(
      flatten(mounted.root).find(
        (n) => n.props["data-testid"] === "primary-apply",
      )!.props.disabled,
    ).toBe(true);
    expect(commands).toEqual([]);
    (input().props["onUpdate:modelValue"] as (v: number) => void)(0.3);
    await vue.nextTick();
    (
      flatten(mounted.root).find((n) => n.tag === "form")!.props.onSubmit as (
        e: unknown,
      ) => void
    )({ preventDefault() {} });
    expect(commands).toEqual([
      {
        type: "primary-color",
        scope: "clip",
        clipId: "c",
        correction: {
          version: 1,
          temperature: 0,
          exposureEv: 0.3,
          contrast: 1,
        },
      },
    ]);
  } finally {
    mounted.unmount();
  }
});

function inspectorWithReview() {
  const panel = loadComponent(
    "apps/desktop/src/components/PrimaryColorReviewPanel.vue",
    {
      "@openfilm/core": core,
      "vue-i18n": i18n,
      "../api": {
        api: { discardPrimaryColorReview: async () => ({ ok: true }) },
        primaryColorReviewMediaUrl: () => "",
      },
    },
  );
  return loadComponent(
    "apps/desktop/src/components/PrimaryColorInspector.vue",
    {
      "@openfilm/core": core,
      "vue-i18n": i18n,
      "./PrimaryColorReviewPanel.vue": panel,
    },
  );
}

it("checks only the first eligible color reference until review opens", async () => {
  const clips: core.Clip[] = Array.from({ length: 500 }, (_, i) => ({
    id: `clip-${i}`,
    assetId: `source-${i}`,
    timelineStart: i,
    timelineDuration: 1,
  }));
  clips[4]!.layout = {
    version: 1,
    preset: "diptych",
    secondary: { assetId: "source-5" },
  };
  const assetMap = new Map(
    clips.map(({ assetId }) => [
      assetId,
      { id: assetId, name: assetId, mediaType: "image", state: {} },
    ]),
  );
  const lookup = vi.spyOn(assetMap, "get");
  const props = vue.shallowReactive({
    composition: {
      id: "f",
      storyId: "s",
      duration: 500,
      tracks: [
        {
          id: "sound",
          type: "audio",
          clips: [{ ...clips[2], id: "narration" }],
        },
        { id: "v", type: "video", clips: clips.slice(0, 499) },
        { id: "o", type: "overlay", clips: [clips[499]] },
      ],
    },
    clip: clips[0],
    assetMap,
    projectId: "p",
    revision: "r",
    clipEligible: true,
  });
  const component = inspectorWithReview();
  const { root, unmount } = mountComponent(component, props);
  const review = () =>
    flatten(root).find(
      (n) => n.tag === "button" && n.props["aria-expanded"] !== undefined,
    )!;
  try {
    expect(lookup.mock.calls).toEqual([["source-1"]]);
    lookup.mockClear();
    props.clip = clips[1];
    await vue.nextTick();
    expect(lookup.mock.calls).toEqual([["source-0"]]);
    (review().props.onClick as () => void)();
    await vue.nextTick();
    const choices = flatten(root)
      .filter((n) => n.tag === "option" && n.text.startsWith("source-"))
      .map((n) => [n.props.value, n.text]);
    expect(choices).toEqual(
      clips
        .filter((clip) => clip !== clips[1] && clip !== clips[4])
        .map((clip) => [clip.id, clip.assetId]),
    );
    props.clip = clips[0];
    props.assetMap = new Map([
      ["source-0", assetMap.get("source-0")!],
      ["source-2", { ...assetMap.get("source-2")!, state: { rejected: true } }],
      ["source-3", { ...assetMap.get("source-3")!, mediaType: "audio" }],
      ["source-4", assetMap.get("source-4")!],
    ]);
    await vue.nextTick();
    expect(review().props["aria-expanded"]).toBe(false);
    expect(review().props.disabled).toBe(true);
  } finally {
    lookup.mockRestore();
    unmount();
  }
});

it("aborts and discards late measured evidence after revision changes", async () => {
  let finish!: (v: unknown) => void, signal!: AbortSignal;
  const component = loadComponent(
    "apps/desktop/src/components/PrimaryColorReviewPanel.vue",
    {
      "@openfilm/core": core,
      "vue-i18n": i18n,
      "../api": {
        api: {
          primaryColorReview: (
            _id: string,
            _input: unknown,
            s: AbortSignal,
          ) => {
            signal = s;
            return new Promise((resolve) => {
              finish = resolve;
            });
          },
          discardPrimaryColorReview: async () => ({ ok: true }),
        },
        primaryColorReviewMediaUrl: () => "/sample",
      },
    },
  );
  const props = vue.reactive({
    projectId: "p",
    compositionId: "f",
    revision: "one",
    clipId: "target",
    references: [{ id: "reference", name: "Reference" }],
    disabled: false,
  });
  const mounted = mountComponent(component, props);
  try {
    const pending = (
      flatten(mounted.root).find(
        (n) => n.props["data-testid"] === "primary-measure",
      )!.props.onClick as () => Promise<void>
    )();
    await vue.nextTick();
    props.revision = "two";
    await vue.nextTick();
    expect(signal.aborted).toBe(true);
    finish({ id: "late", samples: [], warnings: [] });
    await pending;
    await vue.nextTick();
    expect(flatten(mounted.root).some((n) => n.tag === "img")).toBe(false);
  } finally {
    mounted.unmount();
  }
});

it("retains the review panel when optimistic Apply replaces the same clip and Composition", async () => {
  const component = inspectorWithReview();
  const clip = { id: "c", assetId: "a", timelineStart: 0, timelineDuration: 1 };
  const props = vue.reactive({
    composition: {
      id: "f",
      storyId: "s",
      duration: 2,
      tracks: [
        {
          id: "v",
          type: "video",
          clips: [
            clip,
            {
              id: "reference",
              assetId: "b",
              timelineStart: 1,
              timelineDuration: 1,
            },
          ],
        },
      ],
    },
    clip,
    assetMap: new Map([
      ["a", { id: "a", name: "A", mediaType: "image", state: {} }],
      ["b", { id: "b", name: "B", mediaType: "image", state: {} }],
    ]),
    projectId: "p",
    revision: "r",
    clipEligible: true,
    disabled: false,
  });
  const mounted = mountComponent(component, props);
  try {
    (
      flatten(mounted.root).find(
        (n) => n.tag === "button" && n.props["aria-expanded"] !== undefined,
      )!.props.onClick as () => void
    )();
    await vue.nextTick();
    expect(
      flatten(mounted.root).some(
        (n) => n.props["data-testid"] === "primary-measure",
      ),
    ).toBe(true);
    props.composition = { ...props.composition };
    props.clip = { ...props.clip };
    await vue.nextTick();
    expect(
      flatten(mounted.root).some(
        (n) => n.props["data-testid"] === "primary-measure",
      ),
    ).toBe(true);
  } finally {
    mounted.unmount();
  }
});

it("emits an owned cloneable measured correction from the reactive review", async () => {
  const correction = {
    version: 1,
    temperature: 0,
    exposureEv: 0.3,
    contrast: 1,
  };
  const stats = { p50Y: 0.4, clippedFraction: 0 };
  const commands: unknown[] = [];
  const component = loadComponent(
    "apps/desktop/src/components/PrimaryColorReviewPanel.vue",
    {
      "@openfilm/core": core,
      "vue-i18n": i18n,
      "../api": {
        api: {
          primaryColorReview: async () => ({
            id: "measured-review",
            projectId: "p",
            baseRevision: "r",
            canApply: true,
            suggestedCorrection: correction,
            currentCorrection: { ...core.PRIMARY_COLOR_IDENTITY },
            before: stats,
            after: stats,
            reference: stats,
            warnings: [],
            samples: ["reference", "before", "after"].map((variant) => ({
              variant,
              index: 0,
            })),
          }),
          discardPrimaryColorReview: async () => ({ ok: true }),
        },
        primaryColorReviewMediaUrl: (_id: string, variant: string) =>
          `/sample/${variant}`,
      },
    },
  );
  const mounted = mountComponent(component, {
    projectId: "p",
    compositionId: "f",
    revision: "r",
    clipId: "target",
    references: [{ id: "reference", name: "Reference" }],
    disabled: false,
    onApply: (command: unknown) => commands.push(command),
  });
  try {
    const find = (id: string) =>
      flatten(mounted.root).find((node) => node.props["data-testid"] === id)!;
    await (find("primary-measure").props.onClick as () => Promise<void>)();
    await vue.nextTick();
    for (const image of flatten(mounted.root).filter(
      (node) => node.tag === "img",
    ))
      (image.props.onLoad as () => void)();
    const checkbox = flatten(mounted.root).find(
      (node) => node.props.type === "checkbox",
    )!;
    (checkbox.props["onUpdate:modelValue"] as (value: boolean) => void)(true);
    await vue.nextTick();
    expect(find("primary-match-apply").props.disabled).toBe(false);
    (find("primary-match-apply").props.onClick as () => void)();
    const expected = {
      type: "primary-color",
      scope: "clip",
      clipId: "target",
      correction: { ...correction },
      primaryColorReviewId: "measured-review",
    };
    expect(structuredClone(commands[0])).toEqual(expected);
    correction.exposureEv = 1;
    expect(commands[0]).toEqual(expected);
  } finally {
    mounted.unmount();
  }
});
