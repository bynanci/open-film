// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import {
  assertChromaKeySources,
  createProject,
  migrateProject,
  promoteVisualProject,
  validateChromaKey,
  validateComposition,
  validateProject,
  type ChromaKeyV1,
  type OpenFilmProject,
} from "../src/index.js";

const key: ChromaKeyV1 = {
  version: 1,
  color: "#1aA2bB",
  similarity: 0.01,
  blend: 0,
};

function project(): OpenFilmProject {
  const project = createProject("Chroma key");
  project.schemaVersion = "1.5.0";
  project.stories.push({ id: "story", title: "Story", beats: [] });
  project.timelines.push({
    id: "cut",
    storyId: "story",
    duration: 2,
    tracks: [
      {
        id: "main",
        type: "video",
        clips: [
          {
            id: "clip",
            assetId: "source",
            timelineStart: 0,
            timelineDuration: 2,
            chromaKey: { ...key },
          },
        ],
      },
    ],
  });
  return project;
}

function compileSchema(version: string) {
  const requireTooling = createRequire(
    createRequire(import.meta.url).resolve("eslint"),
  );
  const Ajv = requireTooling("ajv");
  const schema = JSON.parse(
    readFileSync(
      new URL(
        `../../../schemas/openfilm-project-${version}.schema.json`,
        import.meta.url,
      ),
      "utf8",
    ),
  );
  // The project's local Ajv uses draft 7, which supports the clip constraints.
  delete schema.$schema;
  return new Ajv({ allErrors: true }).compile(schema);
}

describe("chroma key project contract", () => {
  it("accepts both endpoints, preserves mixed case and detaches the returned value", () => {
    for (const input of [key, { ...key, similarity: 1, blend: 1 }]) {
      const output = validateChromaKey(input);
      expect(output).toEqual(input);
      expect(output).not.toBe(input);
    }
  });

  it("rejects missing fields, unsupported properties and malformed or nonfinite values", () => {
    for (const value of [
      null,
      undefined,
      [],
      "green",
      { ...key, version: 2 },
      { ...key, extra: 1 },
      { version: 1, color: key.color, similarity: 1 },
      ...[
        "green",
        "#FFF",
        "00ff00",
        "#00ff00ff",
        "#00fg00",
        "#00ff00;",
        " #00ff00",
      ].map((color) => ({ ...key, color })),
      ...[0.0099, 1.0001, "0.1", NaN, Infinity].map((similarity) => ({
        ...key,
        similarity,
      })),
      ...[-0.1, 1.0001, "0", NaN, Infinity].map((blend) => ({ ...key, blend })),
      { ...key, [Symbol("extra")]: 1 },
      Object.create(key),
      Object.defineProperty({ ...key }, "extra", { value: 1 }),
    ])
      expect(() => validateChromaKey(value)).toThrow(/chromaKey/);
    const get = vi.fn(() => "#00ff00");
    const accessor = Object.defineProperty({ ...key }, "color", {
      get,
      enumerable: true,
    });
    expect(() => validateChromaKey(accessor)).toThrow(/own JSON/);
    expect(get).not.toHaveBeenCalled();
  });

  it("requires schema 1.5.0 and promotes only when a key is present, without downgrading later versions", () => {
    const plain = createProject("Default");
    expect(promoteVisualProject(plain)).toEqual(plain);
    expect(plain.schemaVersion).toBe("1.0.0");
    const input = project();
    expect(migrateProject(input)).toEqual(input);
    for (const schemaVersion of [
      "1.0.0",
      "1.1.0",
      "1.2.0",
      "1.3.0",
      "1.4.0",
    ] as const) {
      const older = { ...input, schemaVersion };
      expect(() => validateProject(older)).toThrow(
        /requires project schema 1\.5\.0/,
      );
      const promoted = promoteVisualProject(older);
      expect(promoted).toEqual(input);
      expect(promoted.timelines).not.toBe(older.timelines);
      expect(older.schemaVersion).toBe(schemaVersion);
    }
    const later = {
      ...input,
      schemaVersion: "1.6.0",
    } as unknown as OpenFilmProject;
    expect(promoteVisualProject(later).schemaVersion).toBe("1.6.0");
  });

  it("promotes mixed animation and keying together, and keeps that floor after key removal", () => {
    const input = project();
    input.schemaVersion = "1.0.0";
    input.timelines[0]!.tracks[0]!.clips[0]!.animation = {
      version: 1,
      visualTracks: [{ property: "x", keys: [{ frame: 0, value: 20 }] }],
    };
    const promoted = promoteVisualProject(input);
    expect(validateProject(promoted).schemaVersion).toBe("1.5.0");
    delete promoted.timelines[0]!.tracks[0]!.clips[0]!.chromaKey;
    expect(promoteVisualProject(promoted).schemaVersion).toBe("1.5.0");
    expect(input.timelines[0]!.tracks[0]!.clips[0]!.chromaKey).toEqual(key);
  });

  it("validates manifest structure and tracks in the published schema and runtime", () => {
    const valid = compileSchema("1.5.0");
    const input = project();
    const cut = input.timelines[0]!,
      track = cut.tracks[0]!;
    expect(compileSchema("1.4.0")(input)).toBe(false);
    for (const type of ["video", "overlay"] as const) {
      track.type = type;
      expect(valid(input)).toBe(true);
      expect(validateProject(input)).toEqual(input);
    }
    for (const type of ["audio", "music", "titles"] as const) {
      track.type = type;
      expect(valid(input)).toBe(false);
      expect(() => validateComposition(cut)).toThrow(/video or overlay track/);
      expect(() => assertChromaKeySources(cut)).toThrow(
        /video or overlay track/,
      );
    }
    track.type = "overlay";
    for (const value of [
      null,
      { ...key, version: 2 },
      { ...key, extra: true },
      { ...key, color: "#00" },
      { ...key, similarity: 0 },
      { ...key, blend: 1.1 },
    ]) {
      Object.assign(track.clips[0]!, { chromaKey: value });
      expect(valid(input)).toBe(false);
      expect(() => validateProject(input)).toThrow(/chromaKey/);
      expect(() => assertChromaKeySources(cut)).toThrow(/chromaKey/);
    }
  });

  it("verifies catalog media once per keyed source, without looking up other assets", () => {
    const cut = project().timelines[0]!,
      clips = cut.tracks[0]!.clips;
    clips.push(
      { ...clips[0]!, id: "second" },
      {
        id: "unkeyed",
        assetId: "photo",
        timelineStart: 0,
        timelineDuration: 1,
      },
    );
    const lookup = vi.fn(() => ({ mediaType: "video" as const }));
    assertChromaKeySources(cut, lookup);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("source");
    expect(() => assertChromaKeySources(cut, () => undefined)).toThrow(
      /flat video source/,
    );
    for (const mediaType of ["image", "360-video", "audio"] as const)
      expect(() => assertChromaKeySources(cut, () => ({ mediaType }))).toThrow(
        /flat video source/,
      );
  });
});
