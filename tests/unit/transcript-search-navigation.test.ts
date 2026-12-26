import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { transform } from "esbuild";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as core from "@openfilm/core";
import { OpenFilmApplication } from "@openfilm/application";
import { hashFile } from "@openfilm/media";
import {
  api as desktopApi,
  ApiError,
  type TranscriptEditorState,
  type TranscriptSearchState,
} from "../../apps/desktop/src/api";

const requireDesktop = createRequire(
  new URL("../../apps/desktop/package.json", import.meta.url),
);
const vue = requireDesktop("vue") as Record<string, unknown> & {
  nextTick: () => Promise<void>;
  reactive: <T extends object>(value: T) => T;
  effectScope: () => {
    run: <T>(callback: () => T) => T | undefined;
    stop: () => void;
  };
};
type Ref<T> = { value: T };
interface Editor {
  state: Ref<TranscriptEditorState | null>;
  query: Ref<string>;
  caseSensitive: Ref<boolean>;
  filter: Ref<boolean>;
  visible: Ref<core.TranscriptSegment[]>;
  search: Ref<TranscriptSearchState | undefined>;
  searchIsCurrent: Ref<boolean>;
  searchBusy: Ref<boolean>;
  matchIndex: Ref<number>;
  currentMatch: Ref<
    | (TranscriptSearchState["matches"][number] & {
        range: { start: number; end: number };
      })
    | undefined
  >;
  selectedId: Ref<string>;
  localError: Ref<unknown>;
  load: (offset?: number, recover?: boolean) => Promise<boolean>;
  loadPage: (offset: number) => Promise<boolean>;
  find: () => Promise<void>;
  searchInsertedText: (event: Partial<InputEvent>) => void;
  setSearchComposition: (active: boolean) => void;
  seekMatch: (direction: number) => Promise<void>;
  command: (value: core.TranscriptCommand) => boolean;
}
let queueFactory: (
  dependencies: Record<string, unknown>,
) => Record<string, unknown>;
let editorFactory: (dependencies: Record<string, unknown>) => Editor;
const cleanup: (() => void | Promise<unknown>)[] = [];
async function compile(source: string, result: string) {
  const code = (await transform(source, { loader: "ts", format: "esm" })).code
    .replace(/^import[\s\S]*?from\s+"[^"]+";\n/gm, "")
    .replace(/\nexport\s*\{[\s\S]*?\};\s*$/, "");
  return (dependencies: Record<string, unknown>) =>
    new Function(
      "dependencies",
      `const {${Object.keys(dependencies).join(",")}}=dependencies;\n${code}\n${result}`,
    )(dependencies);
}
beforeAll(async () => {
  queueFactory = await compile(
    await readFile(
      new URL(
        "../../apps/desktop/src/composables/useTranscriptEditor.ts",
        import.meta.url,
      ),
      "utf8",
    ),
    "return {useTranscriptEditor};",
  );
  const source = await readFile(
    new URL(
      "../../apps/desktop/src/components/TranscriptEditor.vue",
      import.meta.url,
    ),
    "utf8",
  );
  editorFactory = await compile(
    source.match(/<script setup[^>]*>([\s\S]*?)<\/script>/)![1]!,
    "return {state,query,caseSensitive,filter,visible,search,searchIsCurrent,searchBusy,matchIndex,currentMatch,selectedId,localError,load,loadPage,find,searchInsertedText,setSearchComposition,seekMatch,command};",
  );
});
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture(count = 101, textAt?: (index: number) => string) {
  vi.useFakeTimers();
  const directory = await mkdtemp(
    join(tmpdir(), "openfilm-search-navigation-"),
  );
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "identity.wav");
  await writeFile(
    source,
    "Identity-only search fixture, no speech quality claim.",
  );
  const sourceHash = await hashFile(source);
  const app = await OpenFilmApplication.create(
    join(directory, "film.openfilm"),
    "Paged transcript search",
    {},
    { userDataDirectory: join(directory, "user-data") },
  );
  cleanup.push(() => app.close());
  const asset = {
    id: "asset",
    uri: pathToFileURL(source).href,
    name: "identity.wav",
    mediaType: "audio" as const,
    duration: count,
    contentHash: sourceHash,
    tags: [],
    metadata: {},
    state: {},
  };
  app.catalog.upsertAsset(asset);
  app.catalog.intelligence.replaceTranscript({
    id: "search-fixture",
    assetId: asset.id,
    provenance: {
      providerId: "fixture-not-asr",
      version: "1",
      sourceHash,
      createdAt: "2026-10-06T00:00:00Z",
    },
    segments: Array.from({ length: count }, (_, index) => ({
      id: `segment-${index}`,
      start: index,
      end: index + 1,
      text: textAt
        ? textAt(index)
        : index === 0
          ? "alpha first alpha"
          : index === count - 1
            ? "alpha last alpha alpha"
            : `alpha memory ${index}`,
    })),
  });
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("window", {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  const api = {
    transcript: vi.fn((assetId: string, offset = 0, limit = 100) =>
      app.transcriptEditor.get(assetId, { offset, limit }),
    ),
    transcriptSearch: vi.fn(
      (
        assetId: string,
        query: string,
        caseSensitive = false,
        offset = 0,
        limit = 100,
        _signal?: AbortSignal,
      ) =>
        app.transcriptEditor.search(assetId, {
          query,
          caseSensitive,
          offset,
          limit,
        }),
    ),
    editTranscript: vi.fn(
      (
        assetId: string,
        input: Parameters<typeof app.transcriptEditor.edit>[1],
      ) => app.transcriptEditor.edit(assetId, input),
    ),
  };
  const unmountCallbacks: (() => void)[] = [];
  const unmount = () => {
    for (const callback of unmountCallbacks.splice(0).reverse()) callback();
  };
  const lifecycle = {
    onMounted: () => {},
    onBeforeUnmount: (callback: () => void) => unmountCallbacks.push(callback),
  };
  const dependencies = {
    ...vue,
    ...core,
    ...lifecycle,
    api,
    ApiError,
    defineEmits: () => vi.fn(),
    defineExpose: () => {},
    useI18n: () => ({ t: (key: string) => key }),
    post: vi.fn(),
    sourceUrl: () => "identity.wav",
    errorDetail: String,
    formatNumber: String,
    formatDate: String,
    localizeError: String,
    GlossaryPanel: {},
    ReviewPanel: {},
  };
  const scope = vue.effectScope();
  cleanup.push(() => scope.stop());
  cleanup.push(unmount);
  const queue = queueFactory(dependencies) as {
    useTranscriptEditor: (...args: unknown[]) => Record<string, unknown>;
  };
  const props = vue.reactive({
    projectId: app.project.id,
    asset,
    active: true,
    jobs: [],
    clips: [],
  });
  const editor = scope.run(() =>
    editorFactory({
      ...dependencies,
      useTranscriptEditor: queue.useTranscriptEditor,
      defineProps: () => props,
    }),
  )!;
  await editor.load();
  editor.query.value = "alpha";
  await vue.nextTick();
  await editor.find();
  await vue.nextTick();
  return { app, api, editor, props, unmount };
}
async function lastOccurrence(editor: Editor) {
  const count = editor.search.value!.totalMatches;
  for (let index = 1; index < count; index++) await editor.seekMatch(1);
}

describe("actual transcript component with SQLite search pages", () => {
  it("searches a complete insertion immediately and consumes the typing timer once", async () => {
    const { editor, api } = await fixture(2);
    api.transcriptSearch.mockClear();
    for (const [inputType, data] of [
      ["insertFromPaste", "first"],
      ["insertFromDrop", "second"],
      ["insertText", "alpha"],
    ] as const) {
      editor.query.value = data;
      editor.searchInsertedText({ inputType, data });
      await vi.advanceTimersByTimeAsync(0);
      expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
      expect(api.transcriptSearch.mock.calls[0]?.[1]).toBe(data);
      await api.transcriptSearch.mock.results[0]!.value;
      await vi.advanceTimersByTimeAsync(250);
      expect(editor.searchIsCurrent.value).toBe(true);
      expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
      api.transcriptSearch.mockClear();
    }
  });

  it("preserves the single-key and composition debounce, including Vue's composition-end input", async () => {
    const { editor, api } = await fixture(2);
    api.transcriptSearch.mockClear();
    editor.query.value = "🌏";
    editor.searchInsertedText({ inputType: "insertText", data: "🌏" });
    await vi.advanceTimersByTimeAsync(249);
    expect(api.transcriptSearch).not.toHaveBeenCalled();
    editor.setSearchComposition(true);
    editor.searchInsertedText({
      inputType: "insertText",
      data: "拼音",
      isComposing: true,
    });
    // Some keyboards omit isComposing during candidate selection.
    editor.searchInsertedText({ inputType: "insertText", data: "拼音" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.transcriptSearch).not.toHaveBeenCalled();
    editor.query.value = "🌏拼音";
    editor.searchInsertedText({});
    editor.setSearchComposition(false);
    await vi.advanceTimersByTimeAsync(249);
    expect(api.transcriptSearch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
    expect(api.transcriptSearch.mock.calls[0]?.[1]).toBe("🌏拼音");
    await api.transcriptSearch.mock.results[0]!.value;
  });

  it("resumes a paused query after cancelling composition or returning to the editor", async () => {
    const { editor, api, props } = await fixture(2);
    api.transcriptSearch.mockClear();
    editor.query.value = "first";
    editor.setSearchComposition(true);
    editor.setSearchComposition(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
    await api.transcriptSearch.mock.results[0]!.value;
    editor.query.value = "second";
    editor.setSearchComposition(true);
    props.active = false;
    await vi.advanceTimersByTimeAsync(500);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
    props.active = true;
    await vi.advanceTimersByTimeAsync(250);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(2);
    expect(api.transcriptSearch.mock.calls[1]?.[1]).toBe("second");
    await api.transcriptSearch.mock.results[1]!.value;
  });

  it("forwards the caller's signal to the search fetch", async () => {
    const read = vi.fn(async (_url: string, _options?: RequestInit) =>
      Response.json({}),
    );
    vi.stubGlobal("fetch", read);
    const controller = new AbortController();
    await desktopApi.transcriptSearch(
      "sample",
      "hello",
      true,
      100,
      50,
      controller.signal,
    );
    expect(read.mock.calls[0]?.[1]?.signal).toBe(controller.signal);
    expect(read.mock.calls[0]?.[0]).toContain("offset=100&limit=50");
  });

  it.each(["query", "hidden", "project", "asset", "unmount"] as const)(
    "cancels a pending search on %s and ignores its late rejection",
    async (change) => {
      const { api, editor, props, unmount } = await fixture(2);
      const started = deferred(),
        gate = deferred();
      api.transcriptSearch.mockClear();
      api.transcriptSearch.mockImplementationOnce(async () => {
        started.resolve();
        await gate.promise;
        throw new Error("discarded request");
      });
      editor.query.value = "first";
      const reading = editor.find();
      await started.promise;
      const signal = api.transcriptSearch.mock.calls[0]?.[5];
      if (change === "query") editor.query.value = "last";
      if (change === "hidden") props.active = false;
      if (change === "project") props.projectId = "another-project";
      if (change === "asset")
        props.asset = { ...props.asset, id: "another-source" };
      if (change === "unmount") unmount();
      gate.resolve();
      await reading;
      expect(signal?.aborted).toBe(true);
      expect(editor.localError.value).toBeNull();
      expect(editor.search.value).toBeUndefined();
      if (change === "unmount" || change === "project" || change === "asset") {
        await vi.advanceTimersByTimeAsync(500);
        expect(api.transcriptSearch).toHaveBeenCalledOnce();
        return;
      }
      if (change === "hidden") {
        editor.query.value = "last";
        await vi.advanceTimersByTimeAsync(500);
        expect(api.transcriptSearch).toHaveBeenCalledOnce();
        props.active = true;
      }
      await vi.advanceTimersByTimeAsync(250);
      await api.transcriptSearch.mock.results.at(-1)!.value;
      await vue.nextTick();
      expect(api.transcriptSearch).toHaveBeenCalledTimes(2);
      expect(editor.currentMatch.value?.segmentId).toBe("segment-1");
      expect(editor.searchBusy.value).toBe(false);
    },
  );

  it("preserves a settled occurrence across hide and return without reading it again", async () => {
    const { editor, api, props } = await fixture(2);
    await editor.seekMatch(1);
    const hit = editor.currentMatch.value;
    api.transcriptSearch.mockClear();
    props.active = false;
    await vue.nextTick();
    props.active = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(editor.currentMatch.value).toEqual(hit);
    expect(api.transcriptSearch).not.toHaveBeenCalled();
  });

  it("does not select a superseded occurrence after the save check yields", async () => {
    const { editor } = await fixture(2);
    await editor.seekMatch(1);
    expect(editor.selectedId.value).toBe("segment-0");
    const pending = editor.seekMatch(1);
    editor.query.value = "first";
    await pending;
    expect(editor.selectedId.value).toBe("segment-0");
  });

  it("releases the search indicator if saving a pending edit fails", async () => {
    const { editor, api } = await fixture(2);
    api.transcriptSearch.mockClear();
    api.editTranscript.mockRejectedValueOnce(new Error("save failed"));
    expect(
      editor.command({
        type: "replace-text",
        segmentId: "segment-0",
        text: "unsaved text",
      }),
    ).toBe(true);
    editor.query.value = "last";
    await editor.find();
    expect(editor.searchBusy.value).toBe(false);
    expect(editor.state.value?.document?.segments[0]?.text).toBe(
      "unsaved text",
    );
    expect(api.transcriptSearch).not.toHaveBeenCalled();
  });

  it("filtered transcript pages use their loaded text while retaining the global occurrence cursor", async () => {
    const { api, editor } = await fixture(200);
    editor.filter.value = true;
    expect(editor.visible.value).toHaveLength(100);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    const reads = api.transcriptSearch.mock.calls.length;
    await editor.loadPage(100);
    expect(editor.state.value?.offset).toBe(100);
    expect(editor.visible.value.map((segment) => segment.id)).toEqual(
      Array.from({ length: 100 }, (_, index) => `segment-${index + 100}`),
    );
    expect(editor.search.value?.offset).toBe(0);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    expect(api.transcriptSearch).toHaveBeenCalledTimes(reads);
    await editor.seekMatch(-1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-199");
    expect(editor.currentMatch.value?.range.start).toBe(17);
    await editor.loadPage(0);
    expect(editor.visible.value).toHaveLength(100);
    expect(editor.search.value?.offset).toBe(100);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-199");
    expect(editor.currentMatch.value?.range.start).toBe(17);
    await editor.seekMatch(1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    expect(editor.currentMatch.value?.range.start).toBe(0);
  });
  it("filtered rows follow literal queries, case and accepted revisions on a different transcript page", async () => {
    const { app, editor } = await fixture(200, (index) =>
      index === 100
        ? "ALPHA"
        : index === 101
          ? "回憶 [ONE].*"
          : `alpha ${index}`,
    );
    editor.filter.value = true;
    await editor.loadPage(100);
    expect(editor.visible.value).toHaveLength(99);
    editor.query.value = "ALPHA";
    editor.caseSensitive.value = true;
    expect(editor.visible.value).toEqual([]);
    await editor.find();
    expect(editor.visible.value.map((segment) => segment.id)).toEqual([
      "segment-100",
    ]);
    editor.query.value = "回憶 [ONE].*";
    expect(editor.visible.value).toEqual([]);
    await editor.find();
    expect(editor.visible.value.map((segment) => segment.id)).toEqual([
      "segment-101",
    ]);
    await app.transcriptEditor.edit("asset", {
      baseRevision: editor.state.value!.revision!,
      requestId: "filtered-revision",
      commands: [
        {
          type: "replace-text",
          segmentId: "segment-101",
          text: "a different line",
        },
      ],
    });
    await editor.load(100, false);
    expect(editor.visible.value).toEqual([]);
    expect(editor.currentMatch.value).toBeUndefined();
    await editor.find();
    expect(editor.search.value?.totalMatches).toBe(0);
    expect(editor.visible.value).toEqual([]);
  });
  it("loaded-page filtering agrees with SQLite Unicode matching and canonical legacy text", async () => {
    const special = new Map([
      [100, "ſ"],
      [101, "ς"],
      [102, "legacy \ud800 alpha"],
      [103, "literal \ufffd"],
      [104, "\u0000after"],
    ]);
    const { app, editor } = await fixture(
      200,
      (index) => special.get(index) ?? `alpha ${index}`,
    );
    editor.filter.value = true;
    await editor.loadPage(100);
    for (const [query, sensitive] of [
      ["s", false],
      ["s", true],
      ["σ", false],
      ["σ", true],
      ["\ufffd", false],
      ["after", true],
      ["alpha", false],
    ] as const) {
      editor.query.value = query;
      editor.caseSensitive.value = sensitive;
      await editor.find();
      const matches = [];
      for (const offset of [0, 100]) {
        const found = await app.transcriptEditor.search("asset", {
          query,
          caseSensitive: sensitive,
          offset,
          limit: 100,
        });
        matches.push(
          ...found.matches
            .filter((match) => match.position >= 100)
            .map((match) => match.segmentId),
        );
      }
      expect(
        editor.visible.value.map((segment) => segment.id),
        `${query}/${sensitive}`,
      ).toEqual(matches);
    }
    expect(
      editor.visible.value.some((segment) => segment.text.includes("\ud800")),
    ).toBe(true);
  });
  it("an empty query and disabled filter expose the loaded page without changing the occurrence cursor", async () => {
    const { api, editor } = await fixture(200);
    editor.filter.value = true;
    await editor.loadPage(100);
    const reads = api.transcriptSearch.mock.calls.length;
    editor.filter.value = false;
    expect(editor.visible.value).toHaveLength(100);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    editor.filter.value = true;
    editor.query.value = "";
    await editor.find();
    expect(editor.visible.value).toHaveLength(100);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(reads);
  });
  it.each(["query", "case", "revision"] as const)(
    "a delayed transcript page cannot restore filtered rows from an old %s context",
    async (change) => {
      const { app, api, editor } = await fixture(200);
      editor.filter.value = true;
      const gate = deferred();
      const arrived = deferred();
      const actualRead = api.transcript.getMockImplementation()!;
      api.transcript.mockImplementationOnce(async (...args) => {
        const result = await actualRead(...args);
        arrived.resolve();
        await gate.promise;
        return result;
      });
      const reading = editor.loadPage(100);
      try {
        await arrived.promise;
        if (change === "query") editor.query.value = "first";
        else if (change === "case") editor.caseSensitive.value = true;
        else {
          await app.transcriptEditor.edit("asset", {
            baseRevision: editor.state.value!.revision!,
            requestId: "new-page-revision",
            commands: [
              {
                type: "replace-text",
                segmentId: "segment-100",
                text: "changed line",
              },
            ],
          });
          await editor.load(100, false);
        }
        expect(editor.visible.value).toEqual([]);
      } finally {
        gate.resolve();
      }
      await reading;
      await editor.find();
      expect(editor.searchIsCurrent.value).toBe(true);
      expect(editor.state.value?.offset).toBe(100);
      expect(editor.visible.value).toHaveLength(
        change === "query" ? 0 : change === "revision" ? 99 : 100,
      );
      expect(editor.search.value?.revision).toBe(editor.state.value?.revision);
    },
  );
  it.each([101, 201])(
    "Next wraps from the final occurrence to the first page across %i matching segments",
    async (count) => {
      const { editor } = await fixture(count);
      await lastOccurrence(editor);
      expect(editor.currentMatch.value?.segmentId).toBe(`segment-${count - 1}`);
      expect(editor.currentMatch.value?.range.start).toBe(17);
      await editor.seekMatch(1);
      expect(editor.search.value?.offset).toBe(0);
      expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
      expect(editor.currentMatch.value?.range.start).toBe(0);
      expect(editor.selectedId.value).toBe("segment-0");
      expect(editor.state.value?.offset).toBe(0);
    },
  );
  it.each([101, 201])(
    "Previous wraps to the final page and final occurrence across %i matching segments",
    async (count) => {
      const { editor } = await fixture(count);
      await editor.seekMatch(-1);
      expect(editor.search.value?.offset).toBe(
        Math.floor((count - 1) / 100) * 100,
      );
      expect(editor.currentMatch.value?.segmentId).toBe(`segment-${count - 1}`);
      expect(editor.currentMatch.value?.range.start).toBe(17);
      expect(editor.selectedId.value).toBe(`segment-${count - 1}`);
    },
  );
  it("keeps each occurrence within a segment in navigation order", async () => {
    const { editor } = await fixture();
    await editor.seekMatch(1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    expect(editor.currentMatch.value?.range.start).toBe(12);
    await editor.seekMatch(1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-1");
    await editor.seekMatch(-1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    expect(editor.currentMatch.value?.range.start).toBe(12);
  });
  it("cycles a single search page without another search read", async () => {
    const { api, editor } = await fixture(2);
    api.transcriptSearch.mockClear();
    for (let index = 0; index < 5; index++) await editor.seekMatch(1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-0");
    expect(editor.currentMatch.value?.range.start).toBe(0);
    await editor.seekMatch(-1);
    expect(editor.currentMatch.value?.segmentId).toBe("segment-1");
    expect(editor.currentMatch.value?.range.start).toBe(17);
    expect(api.transcriptSearch).not.toHaveBeenCalled();
  });
  it("keeps the navigated occurrence after an explicit revision refresh consumes its scheduled search", async () => {
    const { app, api, editor } = await fixture();
    await app.transcriptEditor.edit("asset", {
      baseRevision: editor.state.value!.revision!,
      requestId: "revision-refresh",
      commands: [
        {
          type: "replace-text",
          segmentId: "segment-49",
          text: "alpha refreshed memory",
        },
      ],
    });
    await editor.load(0, false);
    await vue.nextTick();
    await editor.find();
    await editor.seekMatch(1);
    expect(editor.currentMatch.value?.range.start).toBe(12);
    const reads = api.transcriptSearch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(250);
    await api.transcriptSearch.mock.results.at(-1)!.value;
    await vue.nextTick();
    expect(editor.currentMatch.value?.range.start).toBe(12);
    expect(api.transcriptSearch).toHaveBeenCalledTimes(reads);
  });
  it.each(["query", "case"] as const)(
    "still debounces a later %s change after an explicit search",
    async (change) => {
      const { api, editor } = await fixture();
      const reads = api.transcriptSearch.mock.calls.length;
      if (change === "query") editor.query.value = "first";
      else editor.caseSensitive.value = true;
      expect(editor.search.value).toBeUndefined();
      await vi.advanceTimersByTimeAsync(249);
      expect(api.transcriptSearch).toHaveBeenCalledTimes(reads);
      await vi.advanceTimersByTimeAsync(1);
      await api.transcriptSearch.mock.results.at(-1)!.value;
      await vue.nextTick();
      expect(editor.searchIsCurrent.value).toBe(true);
      expect(api.transcriptSearch).toHaveBeenCalledTimes(reads + 1);
      expect(api.transcriptSearch.mock.calls.at(-1)?.slice(1, 3)).toEqual(
        change === "query" ? ["first", false] : ["alpha", true],
      );
    },
  );
  it.each(["query", "case", "revision"] as const)(
    "preserves a newer %s search scheduled while an explicit search awaits a real save",
    async (change) => {
      const { api, editor } = await fixture();
      const committed = deferred();
      const acknowledgment = deferred();
      const actualSave = api.editTranscript.getMockImplementation()!;
      api.editTranscript.mockImplementationOnce(async (...args) => {
        const result = await actualSave(...args);
        committed.resolve();
        await acknowledgment.promise;
        return result;
      });
      expect(
        editor.command({
          type: "replace-text",
          segmentId: "segment-49",
          text: "alpha pending manual save",
        }),
      ).toBe(true);
      api.transcriptSearch.mockClear();
      const finding = editor.find();
      try {
        await committed.promise;
        if (change === "query") editor.query.value = "first";
        else if (change === "case") editor.caseSensitive.value = true;
      } finally {
        acknowledgment.resolve();
      }
      await finding;
      expect(api.transcriptSearch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      await api.transcriptSearch.mock.results.at(-1)!.value;
      await vue.nextTick();
      expect(api.transcriptSearch).toHaveBeenCalledTimes(1);
      expect(api.transcriptSearch.mock.calls[0]?.slice(1, 3)).toEqual(
        change === "query" ? ["first", false] : ["alpha", change === "case"],
      );
      expect(editor.searchIsCurrent.value).toBe(true);
      expect(editor.search.value?.revision).toBe(editor.state.value?.revision);
    },
  );
  it.each(["query", "case", "revision"] as const)(
    "discards a delayed boundary page after its %s context changes",
    async (change) => {
      const { app, api, editor } = await fixture();
      await lastOccurrence(editor);
      const gate = deferred();
      const actualSearch = api.transcriptSearch.getMockImplementation()!;
      api.transcriptSearch.mockImplementationOnce(async (...args) => {
        const result = await actualSearch(...args);
        await gate.promise;
        return result;
      });
      const reading = editor.seekMatch(1);
      expect(api.transcriptSearch.mock.calls.at(-1)?.[3]).toBe(0);
      const signal = api.transcriptSearch.mock.calls.at(-1)?.[5];
      if (change === "query") editor.query.value = "first";
      else if (change === "case") editor.caseSensitive.value = true;
      else {
        const state = await app.transcriptEditor.get("asset");
        await app.transcriptEditor.edit("asset", {
          baseRevision: state.revision!,
          requestId: "external-edit",
          commands: [
            {
              type: "replace-text",
              segmentId: "segment-0",
              text: "alpha changed",
            },
          ],
        });
        await editor.load(0, false);
      }
      gate.resolve();
      await reading;
      expect(signal?.aborted).toBe(true);
      expect(editor.currentMatch.value).toBeUndefined();
      expect(editor.search.value).toBeUndefined();
      expect(editor.searchIsCurrent.value).toBe(false);
    },
  );
});
