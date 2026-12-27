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

function assetCard(observe = whenThumbnailNear) {
  return loadComponent("apps/desktop/src/components/AssetCard.vue", {
    "../thumbnail-viewport": { whenThumbnailNear: observe },
    "vue-i18n": { useI18n: () => ({ t: (key: string) => key }) },
    "../api": { thumbnailUrl: () => "/thumbnail" },
    "../i18n": { formatDuration: () => "00:00" },
    "../sourcePresentation": { sourcePreview },
    "./Icon.vue": { render: () => null },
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
