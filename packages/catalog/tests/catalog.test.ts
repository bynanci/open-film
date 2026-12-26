import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { MediaAsset } from "@openfilm/core";
import { ProjectCatalog } from "../src/index";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

function asset(id: string, time?: string): MediaAsset {
  return {
    id,
    uri: pathToFileURL(`/tmp/${id}.png`).href,
    name: `${id}.png`,
    mediaType: "image",
    ...(time ? { capturedAt: time } : {}),
    tags: [],
    state: {},
    metadata: { "example.data": { nested: true } },
  };
}

describe("real SQLite catalog", () => {
  it("resolves large editor ID sets and locked or audio extras without a page limit", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-editor-assets-"));
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    const selected = asset("selected-'quote,🎬");
    const locked = { ...asset("lock"), state: { locked: true } };
    const audio = { ...asset("audio"), mediaType: "audio" as const };
    const outside = asset("outside");
    try {
      for (const row of [selected, locked, audio, outside])
        catalog.upsertAsset(row);
      const ids = new Set(
        Array.from({ length: 33_000 }, (_, i) => `absent-${i}`),
      );
      ids.add(selected.id);
      expect(catalog.getAssetsByIds(ids)).toEqual(
        new Map([[selected.id, selected]]),
      );
      expect(catalog.getAssetsByIds(new Set())).toEqual(new Map());
      expect(() => catalog.getAssetsByIds(new Set(["bad\nkey"]))).toThrow(/ID/);
      ids.add(locked.id);
      const expected = new Map(
        [selected, locked, audio].map((row) => [row.id, row]),
      );
      expect(catalog.getEditorAssets(ids, false)).toEqual(expected);
      expect(catalog.getEditorAssets(new Set(), false)).toEqual(
        new Map<string, MediaAsset>([
          [locked.id, locked],
          [audio.id, audio],
        ]),
      );
      expect(catalog.getEditorAssets(new Set(), true)).toEqual(
        expected.set(outside.id, outside),
      );
      expect(() =>
        catalog.getEditorAssets(new Set(["bad\nkey"]), true),
      ).toThrow(/ID/);
    } finally {
      catalog.close();
    }
  });

  it("persists edits and jobs while paging/filtering in SQL", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-catalog-"));
    directories.push(directory);
    let catalog = new ProjectCatalog(directory);
    const original = asset("b", "2024-02-01T00:00:00Z");
    catalog.upsertAsset(original);
    catalog.upsertAsset(asset("a", "2024-01-01T00:00:00Z"));
    const patch = {
      rating: 5,
      state: { favorite: true, locked: true },
      tags: ["holiday"],
    };
    catalog.updateAsset("b", patch);
    patch.tags.push("later");
    expect(original.state).toEqual({});
    expect(catalog.listAssets({ limit: 1 }).map((item) => item.id)).toEqual([
      "a",
    ]);
    expect(
      catalog.listAssets({ offset: 1, limit: 1 }).map((item) => item.id),
    ).toEqual(["b"]);
    expect(
      catalog
        .listAssets({
          state: { favorite: true },
          search: "holiday",
          ids: ["a", "b"],
        })
        .map((item) => item.id),
    ).toEqual(["b"]);
    expect(catalog.countAssets({ favorite: true, search: "holiday" })).toBe(1);
    expect(catalog.listAssets({ query: "' OR 1=1 --" })).toEqual([]);
    expect(() => catalog.listAssets({ order: "unsafe" as "name" })).toThrow(
      "Unsupported",
    );
    expect(() =>
      catalog.updateAsset("b", { uri: "file:///overwrite" } as never),
    ).toThrow("Only");
    expect(() => catalog.updateAsset("b", { rating: 6 })).toThrow(/rating/i);
    catalog.saveJob({
      id: "job-1",
      type: "import",
      status: "cancelled",
      progress: 0.4,
    });
    catalog.close();
    catalog = new ProjectCatalog(directory);
    expect(catalog.countAssets()).toBe(2);
    expect(catalog.getAsset("b")?.tags).toEqual(["holiday"]);
    expect(catalog.listJobs()[0]?.status).toBe("cancelled");
    expect([...catalog.iterateAssetSummaries()][0]?.metadata).toEqual({});
    catalog.close();
  });

  it("pages chronological assets with stable cursors across equal and missing dates", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-catalog-cursor-"));
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    for (const item of [
      asset("asset-a", "2024-01-01T00:00:00.000Z"),
      asset("asset-b", "2024-02-01T00:00:00.000Z"),
      asset("asset-c", "2024-02-01T00:00:00.000Z"),
      asset("asset-d"),
    ])
      catalog.upsertAsset(item);

    const first = catalog.listAssetPage({ limit: 2 });
    expect(first.assets.map(({ id }) => id)).toEqual(["asset-a", "asset-b"]);
    expect(first.nextCursor).toBeTruthy();
    const second = catalog.listAssetPage({
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.assets.map(({ id }) => id)).toEqual(["asset-c", "asset-d"]);
    expect(second.nextCursor).toBeNull();
    expect(
      catalog.listAssetPage({ limit: 2, cursor: first.nextCursor! }).assets,
    ).toEqual(second.assets);

    catalog.close();
  });

  it("rejects malformed asset page cursors and validates cursor page limits", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "openfilm-catalog-cursor-invalid-"),
    );
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    expect(() => catalog.listAssetPage({ cursor: "not-a-cursor" })).toThrow(
      /cursor/i,
    );
    expect(() => catalog.listAssetPage({ limit: 0 })).toThrow(/limit/i);
    catalog.close();
  });

  it("rejects offset-form timestamps that can replay a dated page", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "openfilm-catalog-cursor-offset-"),
    );
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    try {
      catalog.upsertAsset(asset("asset-a", "2024-01-01T00:00:00Z"));
      catalog.upsertAsset(asset("asset-b", "2024-01-01T01:00:00Z"));
      const cursor = Buffer.from(
        JSON.stringify({
          version: 1,
          capturedAt: "2024-01-01T00:00:00+00:00",
          id: "asset-a",
        }),
        "utf8",
      ).toString("base64url");

      expect(() => catalog.listAssetPage({ limit: 1, cursor })).toThrow(
        /cursor/i,
      );
    } finally {
      catalog.close();
    }
  });

  it("excludes derived search cache rows from logical revisions", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "openfilm-catalog-search-revision-"),
    );
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    try {
      const original = asset("revision", "2024-01-01T00:00:00Z");
      original.tags = ["festival"];
      catalog.upsertAsset(original);
      const revision = catalog.logicalRevision();
      const database = new DatabaseSync(join(directory, "database.sqlite"));
      try {
        database.exec(
          "UPDATE assets SET search_tags='changed cache' WHERE id='revision'",
        );
        database.exec(
          "INSERT INTO asset_search(asset_search) VALUES('rebuild')",
        );
      } finally {
        database.close();
      }
      expect(catalog.logicalRevision()).toBe(revision);
    } finally {
      catalog.close();
    }
  });

  it("migrates a v6 catalog into an indexed literal-search schema", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "openfilm-catalog-search-migration-"),
    );
    directories.push(directory);
    let catalog = new ProjectCatalog(directory);
    const legacy = asset("legacy", "2024-01-01T00:00:00Z");
    legacy.name = "Camera 100%_take\\final.mov";
    legacy.tags = ["archive"];
    catalog.upsertAsset(legacy);
    catalog.close();

    const schemaBeforeMigration = new DatabaseSync(
      join(directory, "database.sqlite"),
    );
    schemaBeforeMigration.exec(`
      DROP TRIGGER asset_search_insert;
      DROP TRIGGER asset_search_delete;
      DROP TRIGGER asset_search_update;
      DROP TABLE asset_search;
      ALTER TABLE assets DROP COLUMN search_tags;
      PRAGMA user_version=6;
    `);
    expect(
      schemaBeforeMigration.prepare("PRAGMA user_version").get()?.user_version,
    ).toBe(6);
    schemaBeforeMigration.close();

    catalog = new ProjectCatalog(directory);
    try {
      const database = new DatabaseSync(join(directory, "database.sqlite"), {
        readOnly: true,
      });
      try {
        expect(
          Number(database.prepare("PRAGMA user_version").get()?.user_version),
        ).toBe(7);
        expect(
          database
            .prepare("PRAGMA table_info(asset_search)")
            .all()
            .map(({ name }) => String(name)),
        ).toEqual(["name", "search_tags"]);
        const plan = database
          .prepare(
            "EXPLAIN QUERY PLAN SELECT rowid FROM asset_search WHERE name LIKE ?",
          )
          .all("%camera%")
          .map(({ detail }) => String(detail))
          .join(" ");
        expect(plan).toContain("VIRTUAL TABLE INDEX");
      } finally {
        database.close();
      }
      expect(
        catalog.listAssets({ query: "camera" }).map(({ id }) => id),
      ).toEqual(["legacy"]);
      expect(catalog.listAssets({ query: "arch" }).map(({ id }) => id)).toEqual(
        ["legacy"],
      );
      catalog.updateAsset("legacy", { tags: ["festival-night"] });
      expect(catalog.listAssets({ query: "arch" })).toEqual([]);
      expect(
        catalog.listAssets({ query: "festival" }).map(({ id }) => id),
      ).toEqual(["legacy"]);
      catalog.upsertAsset({
        ...catalog.getAsset("legacy")!,
        name: "Renamed take.mov",
      });
      expect(catalog.listAssets({ query: "camera" })).toEqual([]);
      expect(
        catalog.listAssets({ query: "renamed" }).map(({ id }) => id),
      ).toEqual(["legacy"]);
    } finally {
      catalog.close();
    }
  });

  it("preserves literal searches for metacharacters, short CJK, and tag boundaries", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "openfilm-catalog-search-semantics-"),
    );
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    const special = asset("special", "2024-01-01T00:00:00Z");
    special.name = "Camera 100%_take\\final.mov";
    special.tags = ["travel-tag"];
    const cjk = asset("cjk", "2024-01-02T00:00:00Z");
    cjk.name = "旅行 clip.mov";
    cjk.tags = ["東京", "旅行"];
    const splitTags = asset("split-tags", "2024-01-03T00:00:00Z");
    splitTags.name = "unrelated.mov";
    splitTags.tags = ["part", "night"];
    for (const item of [special, cjk, splitTags]) catalog.upsertAsset(item);
    const ids = (query: string) =>
      catalog
        .listAssets({ query })
        .map(({ id }) => id)
        .sort();

    expect(ids("camera")).toEqual(["special"]);
    expect(ids("travel")).toEqual(["special"]);
    expect(ids("100%_")).toEqual(["special"]);
    expect(ids("\\final")).toEqual(["special"]);
    expect(ids("旅行")).toEqual(["cjk"]);
    expect(ids("t\u001fn")).toEqual([]);
    catalog.close();
  });

  it("rejects future catalog schemas without resetting their version", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-future-"));
    directories.push(directory);
    const database = new DatabaseSync(join(directory, "database.sqlite"));
    database.exec("PRAGMA user_version=99");
    database.close();
    expect(() => new ProjectCatalog(directory)).toThrow("future");
    const reopened = new DatabaseSync(join(directory, "database.sqlite"));
    expect(reopened.prepare("PRAGMA user_version").get()?.user_version).toBe(
      99,
    );
    reopened.close();
  });

  it("optionally pages portable references without materializing other metadata", async () => {
    const directory = await mkdtemp(join(tmpdir(), "openfilm-summary-"));
    directories.push(directory);
    const catalog = new ProjectCatalog(directory);
    const reference = {
      mediaLibraryId: "library",
      rootUri: "file:///current/mount",
      originalUri: "file:///original/mount/source.jpg",
    };
    for (let index = 0; index < 501; index++) {
      const item = asset(
        `asset-${String(index).padStart(4, "0")}`,
        "2024-01-01T00:00:00Z",
      );
      item.metadata = {
        "openfilm.exif": { opaque: "x".repeat(1024) },
        ...(index === 1
          ? {}
          : { "openfilm.reference": index === 2 ? "legacy value" : reference }),
      };
      catalog.upsertAsset(item);
    }
    expect(
      [...catalog.iterateAssetSummaries()].every(
        (item) => Object.keys(item.metadata).length === 0,
      ),
    ).toBe(true);
    const summaries = [
      ...catalog.iterateAssetSummaries({ includeReference: true }),
    ];
    expect(summaries).toHaveLength(501);
    expect(summaries[0]!.metadata).toEqual({ "openfilm.reference": reference });
    expect(summaries[1]!.metadata).toEqual({});
    expect(summaries[2]!.metadata).toEqual({
      "openfilm.reference": "legacy value",
    });
    expect(summaries[500]!.metadata).toEqual({
      "openfilm.reference": reference,
    });
    expect(summaries.every((item) => !("openfilm.exif" in item.metadata))).toBe(
      true,
    );
    catalog.close();
  });
});
