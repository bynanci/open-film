// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";
import { sourcePreview } from "../../apps/desktop/src/sourcePresentation";
import { whenThumbnailNear } from "../../apps/desktop/src/thumbnail-viewport";
import type { MediaAsset } from "@openfilm/core";
import {
  flatten,
  loadComponent,
  mountComponent,
  type HostNode,
  vue,
} from "./helpers/vue-sfc-host";

const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup()),
);

function asset(dimensions?: MediaAsset["dimensions"]): MediaAsset {
  return {
    id: "memory",
    uri: "/memories/photo.jpg",
    mediaType: "image",
    name: "photo.jpg",
    dimensions,
    tags: [],
    state: {},
    metadata: {},
    thumbnailUri: "/cache/photo.jpg",
  };
}

const icon = loadComponent("apps/desktop/src/components/Icon.vue", {});
function assetCard(observe = whenThumbnailNear, t = (key: string) => key) {
  return loadComponent("apps/desktop/src/components/AssetCard.vue", {
    "../thumbnail-viewport": { whenThumbnailNear: observe },
    "vue-i18n": { useI18n: () => ({ t }) },
    "../api": { thumbnailUrl: () => "/thumbnail" },
    "../i18n": { formatDuration: () => "00:00" },
    "../sourcePresentation": { sourcePreview },
    "./Icon.vue": icon,
  });
}

function mount(
  dimensions?: MediaAsset["dimensions"],
  choice = false,
  observe = whenThumbnailNear,
) {
  const component = assetCard(observe);
  const view = mountComponent(component, { asset: asset(dimensions), choice });
  cleanups.push(view.unmount);
  return flatten(view.root).find(
    (node: HostNode) => node.props.class === "asset-image-button",
  )!;
}

describe("memory thumbnails preserve source composition", () => {
  it("keeps controls available before creating a nearby thumbnail", async () => {
    let show!: () => void;
    const button = mount(undefined, false, (_element, load) => {
      show = load;
      return undefined;
    });
    const image = () => button.children.find((node) => node.tag === "img");
    expect(button.props["aria-label"]).toBe("media.card.inspect");
    expect(image()).toBeUndefined();
    show();
    await vue.nextTick();
    expect(image()?.props).toMatchObject({
      src: "/thumbnail",
      alt: "photo.jpg",
    });
  });

  it("reuses labels during selection and saves while tracking metadata, choices and locale", async () => {
    const locale = vue.ref("en");
    const t = vi.fn((key: string, params?: { name: string }) =>
      [locale.value, key, params?.name].join(" "),
    );
    const card = assetCard(whenThumbnailNear, t);
    const props = vue.reactive({
      asset: asset(),
      selected: false,
      mutationDisabled: false,
      choice: false,
      chosen: false,
    });
    const view = mountComponent(() => vue.h(card, { ...props }), {});
    cleanups.push(view.unmount);
    await vue.nextTick();
    const buttons = () =>
      flatten(view.root).filter((node) => node.tag === "button");
    const labels = () => buttons().map((node) => node.props["aria-label"]);
    expect(labels()).toContain("en media.card.inspect photo.jpg");
    t.mockClear();
    props.selected = true;
    props.mutationDisabled = true;
    await vue.nextTick();
    expect(buttons()[0]!.props["aria-pressed"]).toBe(true);
    expect(
      buttons()
        .slice(1)
        .map((button) => button.props.disabled),
    ).toEqual([true, true, true]);
    props.mutationDisabled = false;
    await vue.nextTick();
    expect(
      buttons()
        .slice(1)
        .every((button) => !button.props.disabled),
    ).toBe(true);
    expect(t).not.toHaveBeenCalled();

    props.asset.name = "new.jpg";
    props.asset.state.favorite = true;
    await vue.nextTick();
    expect(labels()).toContain("en media.card.unfavorite new.jpg");
    locale.value = "ja";
    await vue.nextTick();
    expect(labels()).toContain("ja media.card.unfavorite new.jpg");
    props.choice = true;
    await vue.nextTick();
    expect(labels()).toEqual(["ja media.card.select new.jpg"]);
    props.chosen = true;
    await vue.nextTick();
    expect(labels()).toEqual(["ja media.card.remove new.jpg"]);
  });

  it("retries a failed thumbnail when the same Library card is reactivated", async () => {
    const visible = vue.ref(true);
    const card = assetCard();
    const source = asset();
    const view = mountComponent(
      () =>
        vue.h(vue.KeepAlive, null, {
          default: () =>
            visible.value ? vue.h(card, { asset: source }) : null,
        }),
      {},
    );
    cleanups.push(view.unmount);
    const find = (tag: string) =>
      flatten(view.root).find((node) => node.tag === tag);
    await vue.nextTick();
    const article = find("article");
    const initial = find("img")!;
    expect(initial.props.src).toBe("/thumbnail");
    (initial.props.onError as () => void)();
    await vue.nextTick();
    expect(find("img")).toBeUndefined();
    visible.value = false;
    await vue.nextTick();
    expect(find("article")).toBeUndefined();
    visible.value = true;
    await vue.nextTick();
    expect(find("article")).toBe(article);
    expect(find("img")?.props.src).toBe("/thumbnail");
  });

  it.each([true, false])(
    "routes only Story choices through the visible-card queue (choice %s)",
    (choice) => {
      const observe = vi.fn(whenThumbnailNear);
      mount(undefined, choice, observe);
      expect(observe).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Function),
        choice,
      );
    },
  );
  it.each([
    {
      name: "portrait",
      dimensions: { width: 900, height: 1600 },
      ratio: "0.68",
      fit: "contain",
    },
    {
      name: "landscape",
      dimensions: { width: 1600, height: 900 },
      ratio: "1.6",
      fit: "contain",
    },
    {
      name: "square",
      dimensions: { width: 1200, height: 1200 },
      ratio: "1",
      fit: "cover",
    },
    {
      name: "missing metadata",
      dimensions: undefined,
      ratio: "1",
      fit: "cover",
    },
  ])(
    "keeps $name media in a bounded, composition-aware tile",
    ({ dimensions, ratio, fit }) => {
      const button = mount(dimensions);
      expect(button.props.style).toMatchObject({
        "--asset-aspect-ratio": ratio,
        "--asset-object-fit": fit,
      });
    },
  );
});
