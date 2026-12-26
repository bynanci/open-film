// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { transformSync } from "esbuild";
import { afterEach, expect, it, vi } from "vitest";

const vue = createRequire(resolve("apps/desktop/package.json"))("vue");
const source = readFileSync("apps/desktop/src/App.vue", "utf8");
const reads = source.slice(
  source.indexOf("const storyAssetReads ="),
  source.indexOf("function hydrateBeat("),
);
const watchers = source.slice(
  source.indexOf("watch(\n", source.indexOf("function scriptReviewAccepted(")),
  source.indexOf("function chooseCandidate("),
);
const code = transformSync(reads + watchers, { loader: "ts" }).code;
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const stop of cleanup.splice(0)) stop();
});
type Asset = { id: string; rating?: number };
function fixture() {
  const project = vue.ref({ id: "project" }),
    projectGeneration = vue.ref(0);
  const assetCache = vue.ref(Object.create(null));
  const reads: {
    ids: string[];
    signal?: AbortSignal;
    resolve: (assets: Asset[]) => void;
    reject: (error: Error) => void;
  }[] = [];
  const activeStory = vue.ref({
    id: "story",
    beats: [{ selectedAssetIds: ["first"] }],
  });
  const activeBeat = vue.ref({ id: "first", candidateAssetIds: ["first"] });
  const tab = vue.ref("library"),
    storyPerspective = vue.ref("outline");
  const error = vue.ref();
  const scope = vue.effectScope();
  const deps = {
    project,
    projectGeneration,
    projectPath: vue.ref("film"),
    sourceVersion: vue.ref(0),
    assetCache,
    cacheAssets: (assets: Asset[]) => {
      for (const asset of assets) assetCache.value[asset.id] = asset;
    },
    candidateIds: vue.computed(() => activeBeat.value.candidateAssetIds),
    activeStory,
    activeBeat,
    tab,
    storyPerspective,
    error,
    beatDraft: vue.ref({ selectedAssetIds: [] }),
    candidateOffset: vue.ref(0),
    hydrateBeat: vi.fn(),
    computed: vue.computed,
    watch: vue.watch,
    onUnmounted: (f: () => void) => cleanup.push(f),
    api: {
      assets: (params: URLSearchParams, signal?: AbortSignal) =>
        new Promise((resolve, reject) => {
          reads.push({
            ids: params.get("ids")!.split(","),
            signal,
            resolve: (assets) => resolve({ assets }),
            reject,
          });
        }),
    },
  };
  cleanup.push(() => scope.stop());
  const methods = scope.run(() =>
    new Function(
      "deps",
      "const {" +
        Object.keys(deps).join(",") +
        "}=deps;" +
        code +
        ";return {loadAssetIds,loadCandidates}",
    )(deps),
  ) as {
    loadAssetIds: (ids: string[]) => Promise<void>;
    loadCandidates: () => Promise<void>;
  };
  return { ...deps, ...methods, reads };
}
async function turn() {
  await vue.nextTick();
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

it("shares overlapping reads and ignores unrelated results and older versions of a rated asset", async () => {
  const h = fixture();
  const a = h.loadAssetIds(["one", "two", "one"]),
    b = h.loadAssetIds(["two", "three"]);
  await turn();
  expect(h.reads.map((r) => r.ids)).toEqual([["one", "two"], ["three"]]);
  h.cacheAssets([{ id: "two", rating: 5 }]);
  h.reads[1]!.resolve([{ id: "three" }, { id: "unrelated" }]);
  h.reads[0]!.resolve([{ id: "one" }, { id: "two", rating: 1 }]);
  await Promise.all([a, b]);
  expect(Object.keys(h.assetCache.value).sort()).toEqual([
    "one",
    "three",
    "two",
  ]);
  expect(h.assetCache.value.two.rating).toBe(5);
});
it("loads candidates only for the open outline and suppresses superseded failures", async () => {
  const h = fixture();
  h.activeBeat.value = { id: "second", candidateAssetIds: ["second"] };
  await turn();
  expect(h.reads).toHaveLength(0);
  h.tab.value = "story";
  await turn();
  expect(h.reads[0]?.ids).toEqual(["second"]);
  h.activeBeat.value = { id: "third", candidateAssetIds: ["third"] };
  await turn();
  h.reads[0]!.reject(new Error("old beat"));
  h.reads[1]!.resolve([{ id: "third" }]);
  await turn();
  expect(h.error.value).toBeUndefined();
  h.storyPerspective.value = "storyboard";
  await turn();
  expect(h.reads[2]?.ids).toEqual(["first"]);
  h.storyPerspective.value = "graph";
  h.activeBeat.value = { id: "fourth", candidateAssetIds: ["fourth"] };
  await turn();
  h.reads[2]!.reject(new Error("old storyboard"));
  await turn();
  expect(h.error.value).toBeUndefined();
  expect(h.reads).toHaveLength(3);
});
it("aborts previous owner reads even on same-ID restore and permits a fresh retry after failure", async () => {
  const h = fixture();
  const first = h.loadAssetIds(["same"]);
  await turn();
  h.projectGeneration.value++;
  const second = h.loadAssetIds(["same"]);
  await turn();
  expect(h.reads[0]!.signal?.aborted).toBe(true);
  h.reads[0]!.resolve([{ id: "same", rating: 1 }]);
  await first;
  expect(h.assetCache.value.same).toBeUndefined();
  h.reads[1]!.reject(new Error("offline"));
  await expect(second).rejects.toThrow("offline");
  const retry = h.loadAssetIds(["same"]);
  await turn();
  h.reads[2]!.resolve([{ id: "same", rating: 4 }]);
  await retry;
  expect(h.assetCache.value.same.rating).toBe(4);
});
it("rechecks later batches before requesting more than 200 assets", async () => {
  const h = fixture();
  const many = Array.from({ length: 202 }, (_, i) => String(i));
  const pending = h.loadAssetIds(many);
  await turn();
  expect(h.reads[0]!.ids).toHaveLength(200);
  h.cacheAssets([{ id: "200" }]);
  h.reads[0]!.resolve(many.slice(0, 200).map((id) => ({ id })));
  await turn();
  expect(h.reads[1]!.ids).toEqual(["201"]);
  h.reads[1]!.resolve([{ id: "201" }]);
  await pending;
});

it("ignores a failed lookup when a newer mutation already supplied the full selection", async () => {
  const h = fixture();
  const load = h.loadAssetIds(["updated"]);
  await turn();
  h.cacheAssets([{ id: "updated", rating: 5 }]);
  h.reads[0]!.reject(new Error("superseded lookup"));
  await load;
  expect(h.assetCache.value.updated.rating).toBe(5);
});

it("continues with the next page after a mutation supersedes a failed batch", async () => {
  const h = fixture();
  const ids = Array.from({ length: 201 }, (_, i) => String(i));
  const load = h.loadAssetIds(ids);
  await turn();
  h.cacheAssets(ids.slice(0, 200).map((id) => ({ id })));
  h.reads[0]!.reject(new Error("stale batch"));
  await turn();
  expect(h.reads[1]?.ids).toEqual(["200"]);
  h.reads[1]!.resolve([{ id: "200" }]);
  await load;
  expect(h.assetCache.value["200"]).toBeDefined();
});

it("handles a shared failure only for callers still missing those IDs", async () => {
  const h = fixture();
  const first = h.loadAssetIds(["updated", "unresolved"]);
  const second = h.loadAssetIds(["updated", "pending"]);
  const stale = expect(first).rejects.toThrow("offline");
  const current = expect(second).resolves.toBeUndefined();
  await turn();
  h.cacheAssets([{ id: "updated", rating: 5 }]);
  h.reads[0]!.reject(new Error("offline"));
  await turn();
  h.reads[1]!.resolve([{ id: "pending" }]);
  await Promise.all([stale, current]);
  expect(h.assetCache.value.pending).toBeDefined();
});

it("stops an old Storyboard before starting another batch after switching perspectives", async () => {
  const h = fixture();
  const ids = Array.from({ length: 205 }, (_, i) => "shot-" + i);
  h.activeStory.value = { id: "story", beats: [{ selectedAssetIds: ids }] };
  h.storyPerspective.value = "storyboard";
  h.tab.value = "story";
  await turn();
  expect(h.reads[0]!.ids).toHaveLength(200);
  h.storyPerspective.value = "graph";
  await turn();
  h.reads[0]!.resolve(ids.slice(0, 200).map((id) => ({ id })));
  await turn();
  expect(h.reads).toHaveLength(1);
});
