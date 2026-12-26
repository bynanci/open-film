import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { transformSync } from "esbuild";
import { describe, expect, it, vi } from "vitest";
import type { MediaAsset } from "@openfilm/core";

const vue = createRequire(resolve("apps/desktop/package.json"))("vue");
const source = readFileSync("apps/desktop/src/App.vue", "utf8");
const declarations = source.slice(
  source.indexOf("const assetCache ="),
  source.indexOf("const mediaStatus ="),
);
const updates = source.slice(
  source.indexOf("function cacheAssets("),
  source.indexOf("async function checkMediaStatus("),
);
const code = transformSync(declarations + updates, { loader: "ts" }).code;

function host() {
  return new Function(
    "vue",
    `
    const { computed, ref } = vue;
    const assetMutations = new Map();
    ${code}
    return { assetCache, cacheAssets, cacheFetchedAssets, assetMutations, list: () => cachedAssets.value };
  `,
  )(vue) as {
    assetCache: { value: Record<string, MediaAsset> };
    cacheAssets: (incoming: MediaAsset[], mutated?: boolean) => void;
    cacheFetchedAssets: (
      incoming: MediaAsset[],
      before: Map<string, number>,
    ) => MediaAsset[];
    assetMutations: Map<string, number>;
    list: () => MediaAsset[];
  };
}

function asset(id: string, rating = 1): MediaAsset {
  return {
    id,
    name: id,
    uri: "file:///synthetic/" + id,
    mediaType: "video",
    tags: [],
    metadata: {},
    state: {},
    rating,
  };
}

describe("Library and Story asset cache", () => {
  it("updates a rating or a small page without reading unrelated entries", () => {
    const app = host();
    const readUnrelated = vi.fn(() => asset("unrelated"));
    Object.defineProperty(app.assetCache.value, "unrelated", {
      enumerable: true,
      get: readUnrelated,
    });
    app.cacheAssets([asset("selected")]);
    app.cacheAssets([asset("selected", 4)], true);
    app.cacheFetchedAssets([asset("other")], new Map());
    expect(readUnrelated).not.toHaveBeenCalled();
    expect(app.assetCache.value.selected?.rating).toBe(4);
    expect(app.assetMutations.get("selected")).toBe(1);
  });

  it("keeps the list stable for unrelated renders and keeps a newer rating over an older fetch", () => {
    const app = host();
    const original = asset("selected");
    app.cacheAssets([original, asset("other")]);
    const list = app.list();
    const before = new Map(app.assetMutations);
    app.cacheAssets([]);
    app.cacheAssets([original]);
    expect(app.list()).toBe(list);
    app.cacheAssets([asset("selected", 5)], true);
    const changed = app.list();
    expect(changed).not.toBe(list);
    expect(changed[0]?.rating).toBe(5);
    expect(changed[1]).toBe(list[1]);
    const late = app.cacheFetchedAssets([original], before);
    expect(late[0]?.rating).toBe(5);
    expect(app.list()).toBe(changed);
    app.assetCache.value = Object.create(null);
    expect(app.list()).toEqual([]);
  });

  it("treats inherited object property names as opaque asset IDs", () => {
    const app = host();
    expect(app.assetCache.value["constructor"]).toBeUndefined();
    app.cacheAssets([asset("constructor"), asset("__proto__")]);
    expect(app.list().map((entry) => entry.id)).toEqual([
      "constructor",
      "__proto__",
    ]);
    expect(Object.getPrototypeOf(app.assetCache.value)).toBeNull();
  });
});
