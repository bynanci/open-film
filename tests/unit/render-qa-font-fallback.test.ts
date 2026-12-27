// SPDX-License-Identifier: Apache-2.0
import { afterEach, expect, it, vi } from "vitest";
import pins from "../../fixtures/render-qa/toolchain.json";
import { downloadPinnedBytes } from "../../scripts/ci/render-qa-tools.js";

// Exercise the real reviewed path with a small generated body, offline.
vi.mock(import("../../fixtures/render-qa/toolchain.json"), async (original) => {
  const fixture = structuredClone((await original()).default);
  fixture.fonts.faces.serifRegular.sha256 =
    "19990662eaa64506bafd9c2340c9bff16ce06b46526225a17d247e9a36aec495";
  return { default: fixture };
});
const bytes = Buffer.from("local Noto retry fixture");
const {
  sourceCommit,
  faces: { serifRegular: face },
} = pins.fonts;
const raw = `https://raw.githubusercontent.com/notofonts/noto-cjk/${sourceCommit}/${face.sourcePath}`;
const api = `https://api.github.com/repos/notofonts/noto-cjk/contents/${face.sourcePath}?ref=${sourceCommit}`;
const mime = "application/vnd.github.raw+json";
const limit = 32 * 1024 ** 2;
const unavailable = () => new Response(null, { status: 503 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stage(responses: Response[]) {
  vi.useFakeTimers();
  const fetch = vi.fn<typeof globalThis.fetch>(
    async () => responses.shift() ?? unavailable(),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

it("recovers the same Noto object anonymously within five attempts", async () => {
  const fetch = stage([
    unavailable(),
    unavailable(),
    unavailable(),
    unavailable(),
    new Response(bytes, {
      headers: { "content-type": mime + "; charset=utf-8" },
    }),
  ]);
  const pending = expect(
    downloadPinnedBytes(raw, face.sha256, limit),
  ).resolves.toEqual(bytes);
  await Promise.all([pending, vi.runAllTimersAsync()]);
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
    raw,
    raw,
    raw,
    api,
    api,
  ]);
  for (const [, options] of fetch.mock.calls.slice(3)) {
    expect(options?.redirect).toBe("manual");
    expect(Object.fromEntries(new Headers(options?.headers))).toEqual({
      accept: mime,
    });
  }
});

it.each([
  [
    "redirect",
    new Response(null, {
      status: 302,
      headers: { location: "https://github.com/other" },
    }),
    /redirect/u,
  ],
  [
    "metadata",
    new Response(bytes, { headers: { "content-type": "application/json" } }),
    /media type/u,
  ],
  [
    "oversize",
    new Response(bytes, {
      headers: { "content-type": mime, "content-length": String(limit + 1) },
    }),
    /byte limit/u,
  ],
  [
    "wrong digest",
    new Response("other", { headers: { "content-type": mime } }),
    /hash mismatch/u,
  ],
] as const)(
  "rejects a fallback %s without retrying",
  async (_, response, error) => {
    const fetch = stage([
      unavailable(),
      unavailable(),
      unavailable(),
      response,
    ]);
    const pending = expect(
      downloadPinnedBytes(raw, face.sha256, limit),
    ).rejects.toThrow(error);
    await Promise.all([pending, vi.runAllTimersAsync()]);
    expect(fetch).toHaveBeenCalledTimes(4);
  },
);

it("stops on a permanent Noto error even after transient failures", async () => {
  const fetch = stage([
    unavailable(),
    unavailable(),
    new Response(null, { status: 404 }),
  ]);
  const pending = expect(
    downloadPinnedBytes(raw, face.sha256, limit),
  ).rejects.toThrow(/HTTP 404/u);
  await Promise.all([pending, vi.runAllTimersAsync()]);
  expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([raw, raw, raw]);
});

it("does not expose the contents API to callers or unpinned requests", async () => {
  const fetch = stage([]);
  await expect(downloadPinnedBytes(api, face.sha256, limit)).rejects.toThrow(
    /origin/u,
  );
  expect(fetch).not.toHaveBeenCalled();
  for (const [url, hash] of [
    [raw + "?other=1", face.sha256],
    [raw, "0".repeat(64)],
  ] as const) {
    const pending = expect(
      downloadPinnedBytes(url, hash, limit),
    ).rejects.toThrow(/HTTP 503/u);
    await Promise.all([pending, vi.runAllTimersAsync()]);
  }
  expect(fetch).toHaveBeenCalledTimes(10);
  expect(
    fetch.mock.calls.every(
      ([url]) => new URL(String(url)).hostname === "raw.githubusercontent.com",
    ),
  ).toBe(true);
});
