import {
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { ProxyCacheStore } from "../src/proxy-cache-store.js";

// Let a competing creator win the race between the lookup and the real mkdir.
const beforeCreate = vi.hoisted(() => vi.fn<(path: string) => void>());
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return {
    ...fs,
    mkdirSync(path: string, options: Parameters<typeof fs.mkdirSync>[1]) {
      beforeCreate(path);
      return fs.mkdirSync(path, options);
    },
  };
});

const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "openfilm-proxy-tree-"));
  roots.push(root);
  return new ProxyCacheStore(root, "project");
}

afterEach(() => {
  beforeCreate.mockReset();
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it("rechecks an existing proxy tree and creates only missing directories", () => {
  const store = fixture();
  store.ensure();
  beforeCreate.mockClear();
  store.ensure();
  expect(beforeCreate).not.toHaveBeenCalled();
  rmSync(store.work, { recursive: true });
  store.ensure();
  expect(beforeCreate.mock.calls).toEqual([[store.work]]);
  expect(readdirSync(store.work)).toEqual([]);
});

it("validates a directory created concurrently after the lookup", async () => {
  const store = fixture();
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  beforeCreate.mockImplementationOnce((path) => {
    fs.mkdirSync(path);
  });
  store.ensure();
  expect(readdirSync(store.managed)).toEqual([]);
});

it.each(["file", "link", "replaced directory"])(
  "rejects a %s in the proxy tree even after another creator wins",
  (kind) => {
    const store = fixture();
    const destination = mkdtempSync(join(store.directory, "untouched-"));
    const link = (path: string) =>
      symlinkSync(
        destination,
        path,
        process.platform === "win32" ? "junction" : "dir",
      );
    if (kind === "replaced directory") {
      store.ensure();
      rmSync(store.operational, { recursive: true });
      link(store.operational);
    } else {
      beforeCreate.mockImplementationOnce((path) => {
        if (kind === "file") writeFileSync(path, "occupied");
        else link(path);
      });
    }
    expect(() => store.ensure()).toThrow(
      expect.objectContaining({
        code: "proxy.storageUnavailable",
        status: 409,
      }),
    );
    expect(readdirSync(destination)).toEqual([]);
  },
);

it("propagates creation errors other than EEXIST", () => {
  const store = fixture();
  const denied = Object.assign(new Error("Permission denied"), {
    code: "EACCES",
  });
  beforeCreate.mockImplementationOnce(() => {
    throw denied;
  });
  expect(() => store.ensure()).toThrow(denied);
});
