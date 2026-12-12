// SPDX-License-Identifier: Apache-2.0
import { expect, it } from "vitest";
import type { ChromaKeyV1, Composition, MediaAsset } from "@openfilm/core";
import {
  createHandoffPlan,
  exportTimeline,
  otioCompatibilityReport,
  resolveCompatibility,
} from "../src/index.js";

const asset: MediaAsset = {
  id: "source",
  name: "source.mp4",
  uri: "file:///source.mp4",
  mediaType: "video",
  duration: 3,
  state: {},
  tags: [],
  metadata: {},
};
const key: ChromaKeyV1 = {
  version: 1,
  color: "#03Ff28",
  similarity: 0.25,
  blend: 0.08,
};

function keyedFilm(): Composition {
  return {
    id: "film",
    storyId: "story",
    duration: 3,
    tracks: [
      {
        id: "picture",
        type: "video",
        clips: [
          {
            id: "cut",
            assetId: asset.id,
            timelineStart: 0,
            timelineDuration: 1,
          },
          {
            id: "subject",
            assetId: asset.id,
            timelineStart: 1,
            timelineDuration: 2,
            chromaKey: { ...key },
          },
        ],
      },
    ],
  };
}

it("preserves the exact key recipe in JSON and OTIO, with no native keyer claim", () => {
  const film = keyedFilm();
  const json = JSON.parse(exportTimeline("json", film, [asset]).content);
  expect(json.composition).toEqual(film);
  const exported = exportTimeline("otio", film, [asset]);
  const otio = JSON.parse(exported.content);
  const native = otio.tracks.children[0].children[1];
  expect(native.effects).toEqual([]);
  expect(native.metadata.openfilm.clip.chromaKey).toEqual(key);
  expect(otio.metadata.openfilm.composition).toEqual(film);
  expect(otio.metadata.openfilm.compatibility.metadataOnlyEdits).toEqual([
    { clipId: "subject", features: ["chroma key"] },
  ]);
  expect(exported.warnings?.join(" ")).toMatch(
    /subject.*chroma key.*METADATA ONLY.*manually/u,
  );
  expect(
    resolveCompatibility.features.find(({ id }) => id === "chromaKey"),
  ).toMatchObject({
    implementation: "metadata-only",
    manualRecreation: true,
    parserValidated: false,
    realNleVerified: false,
  });
  expect(film).toEqual(keyedFilm());
});

it.each(["fcpxml", "edl"] as const)(
  "rejects %s instead of silently losing the key",
  (format) => {
    expect(() => exportTimeline(format, keyedFilm(), [asset])).toThrow(
      /cannot represent chroma key on clip subject.*JSON or OTIO/u,
    );
  },
);

it("limits the opaque precomp to the keyed interval and retains the native cut outside it", () => {
  const film = keyedFilm();
  const editable = createHandoffPlan(film, 24);
  expect(editable.visualRanges).toEqual([]);
  expect(editable.items).toContainEqual(
    expect.objectContaining({
      ownerId: "subject",
      feature: "chromaKey",
      disposition: "metadata-only",
      startFrame: 24,
      endFrame: 72,
    }),
  );
  const baked = createHandoffPlan(film, 24, {
    mode: "preserve-visual-fidelity",
  });
  expect(baked.visualRanges).toEqual([{ startFrame: 24, endFrame: 72 }]);
  expect(baked.items).toContainEqual(
    expect.objectContaining({
      ownerId: "subject",
      feature: "chromaKey",
      disposition: "baked",
    }),
  );
  expect(baked.items).toContainEqual(
    expect.objectContaining({
      ownerId: "cut",
      feature: "cut",
      disposition: "native-editable",
    }),
  );
  expect(baked.transparentOverlay.supported).toBe(false);
});

it("reports the key on an overlay separately from the layer semantics", () => {
  const film = keyedFilm();
  film.tracks[0]!.type = "overlay";
  expect(otioCompatibilityReport(film).metadataOnlyEdits).toEqual([
    { clipId: "cut", features: ["overlay"] },
    { clipId: "subject", features: ["chroma key", "overlay"] },
  ]);
});

it("rejects an invalid key or track before planning, reporting or serializing", () => {
  for (const invalid of ["key", "track"]) {
    const film = keyedFilm();
    if (invalid === "key") film.tracks[0]!.clips[1]!.chromaKey!.blend = 1.1;
    else film.tracks[0]!.type = "titles";
    expect(() => createHandoffPlan(film, 24)).toThrow(/chromaKey/u);
    expect(() => otioCompatibilityReport(film)).toThrow(/chromaKey/u);
    expect(() => exportTimeline("json", film, [asset])).toThrow(/chromaKey/u);
  }
});

it.each(["image", "360-video", "audio"] as const)(
  "rejects a keyed %s source when resolving media",
  (mediaType) => {
    const invalidSource = { ...asset, mediaType };
    for (const format of ["otio", "json"] as const)
      expect(() =>
        exportTimeline(format, keyedFilm(), [invalidSource]),
      ).toThrow(/chromaKey/u);
  },
);
