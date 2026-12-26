// SPDX-License-Identifier: Apache-2.0
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import { OpenFilmApplication } from "@openfilm/application";
import { hashFile } from "@openfilm/media";

let root: string, project: string, cli: string, source: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "openfilm-storytelling-coverage-"));
  project = join(root, "film.openfilm");
  cli = join(root, "openfilm.mjs");
  await build({
    entryPoints: [resolve("apps/cli/src/index.ts")],
    outfile: cli,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node24",
    external: ["koffi"],
  });
  source = join(root, "private-source.mp4");
  await writeFile(source, "Synthetic source sentinel. No decoding required.");
  const app = await OpenFilmApplication.create(project, "Private film");
  try {
    app.catalog.upsertAsset({
      id: "private-source",
      name: "private-source.mp4",
      uri: pathToFileURL(source).href,
      contentHash: await hashFile(source),
      mediaType: "video",
      duration: 4,
      tags: [],
      state: {},
      metadata: {},
    });
    app.project.stories.push({
      id: "private-story",
      title: "Private story",
      beats: [
        { id: "arrival", title: "列車進站" },
        { id: "reply", title: "Awaiting a reply" },
      ],
    });
    for (const [id, sourceIn] of [
      ["first", 0.25],
      ["last", 1.5],
    ] as const)
      app.project.timelines.push({
        id,
        storyId: "private-story",
        duration: 1,
        tracks: [
          {
            id: "primary",
            type: "video",
            clips: [
              {
                id: "shot-" + id,
                assetId: "private-source",
                beatId: "arrival",
                sourceIn,
                sourceOut: sourceIn + 1,
                timelineStart: 0,
                timelineDuration: 1,
              },
            ],
          },
        ],
      });
    // A regular workspace open would recover this other process's job.
    app.catalog.saveJob({
      id: "other-render",
      type: "render",
      status: "running",
      progress: 0.35,
      createdAt: "2026-10-08T00:00:00.000Z",
      updatedAt: "2026-10-08T00:00:01.000Z",
    });
    await app.save();
  } finally {
    app.close();
  }
});
afterAll(() => rm(root, { recursive: true, force: true }));

function coverage(...args: string[]) {
  return spawnSync(
    process.execPath,
    [cli, "storytelling", "coverage", "--project", project, ...args],
    { cwd: root, encoding: "utf8", timeout: 30_000 },
  );
}

it("prints only compact N-10 JSON for the last or selected cut without changing source files", async () => {
  const snapshot = () =>
    Promise.all([
      hashFile(join(project, "project.json")),
      hashFile(join(project, "database.sqlite")),
      hashFile(source),
      readdir(join(project, "exports")),
    ]);
  const before = await snapshot();
  for (const [args, numerator, denominator] of [
    [[], "3", "2"],
    [["--composition", "first"], "1", "4"],
  ] as const) {
    const result = coverage(...args);
    expect(result.status, result.stderr).toBe(0);
    const document = JSON.parse(result.stdout);
    expect(result.stdout).toBe(JSON.stringify(document));
    expect(result.stdout).not.toMatch(/private|file:|\.openfilm/iu);
    expect(document).toMatchObject({
      schema_version: 1,
      narrative_document: {
        units: [{ text: "列車進站" }, { text: "Awaiting a reply" }],
      },
      mappings: [
        {
          status: "mapped",
          source_range: { start: { numerator, denominator } },
        },
        { status: "unresolved" },
      ],
    });
    expect(await snapshot()).toEqual(before);
  }
});

it("rejects incomplete pins, relative binary paths and mismatched hashes before printing coverage", async () => {
  const bin = "--storytelling-bin";
  const sha = "--storytelling-sha256";
  const digest = await hashFile(cli);
  for (const [args, diagnostic] of [
    [[bin, cli], /sha256/i],
    [[sha, digest], /bin/i],
    [[bin, "openfilm.mjs", sha, digest], /absolute/i],
    [[bin, cli, sha, "0".repeat(64)], /sha-?256 mismatch/i],
  ] as const) {
    const result = coverage(...args);
    expect(result.status, result.stderr).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(diagnostic);
  }
});
