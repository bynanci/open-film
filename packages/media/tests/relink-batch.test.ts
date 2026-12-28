// SPDX-License-Identifier: Apache-2.0
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MediaAsset } from "@openfilm/core";
import { sourceStatusBatch } from "../src/relink.js";

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, lstat: vi.fn(fs.lstat), open: vi.fn(fs.open) };
});
let root: string;
beforeEach(async () => {
  root = await realpath(
    await mkdtemp(join(tmpdir(), "openfilm-source-batch-")),
  );
  vi.clearAllMocks();
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
function asset(id: string, path: string): MediaAsset {
  return {
    id,
    uri: pathToFileURL(path).href,
    name: id,
    mediaType: "image",
    tags: [],
    rating: 0,
    state: {},
    metadata: {},
  };
}
const reads = (path: string) =>
  vi.mocked(lstat).mock.calls.filter(([p]) => p === path).length;

it("shares concurrent directory reads and still inspects and opens each leaf separately", async () => {
  const dir = join(root, "camera");
  const path = join(dir, "one.png");
  await mkdir(dir);
  await writeFile(path, "one");
  const files = Array.from({ length: 16 }, (_, i) => asset("take-" + i, path));
  const actual = await sourceStatusBatch(files);
  expect(actual).toEqual(
    files.map(({ id }) => ({ assetId: id, status: "available" })),
  );
  expect(reads(root)).toBe(1);
  expect(reads(dir)).toBe(1);
  expect(reads(path)).toBe(16);
  expect(vi.mocked(open).mock.calls.filter(([p]) => p === path)).toHaveLength(
    16,
  );
});

it("preserves selection order and retries failed parents on a new scan", async () => {
  const dir = join(root, "card");
  const other = join(root, "card-2");
  const file = join(dir, "first.png");
  const sibling = join(other, "first.png");
  await mkdir(other);
  await writeFile(sibling, "other");
  const files = [
    asset("a", file),
    asset("b", sibling),
    asset("c", join(dir, "missing.png")),
  ];
  expect((await sourceStatusBatch(files)).map((row) => row.status)).toEqual([
    "missing",
    "available",
    "missing",
  ]);
  expect(reads(dir)).toBe(1);
  await mkdir(dir);
  await writeFile(file, "first");
  expect((await sourceStatusBatch(files)).map((row) => row.status)).toEqual([
    "available",
    "available",
    "missing",
  ]);
  expect(reads(dir)).toBe(2);
  expect(reads(other)).toBe(2);
});

it("rechecks a parent that becomes a link and refuses the new path before open", async () => {
  const dir = join(root, "original");
  const moved = join(root, "moved");
  const file = join(dir, "original.png");
  await mkdir(dir);
  await writeFile(file, "source");
  const files = [asset("photo", file), asset("clip", file)];
  await sourceStatusBatch(files);
  await rename(dir, moved);
  await symlink(moved, dir, process.platform === "win32" ? "junction" : "dir");
  vi.clearAllMocks();
  const result = await sourceStatusBatch(files);
  expect(result.map((row) => row.status)).toEqual([
    "inaccessible",
    "inaccessible",
  ]);
  expect(reads(dir)).toBe(1);
  expect(reads(file)).toBe(0);
  expect(open).not.toHaveBeenCalled();
});
