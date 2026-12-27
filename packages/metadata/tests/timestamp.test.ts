import { describe, expect, it } from "vitest";
import { resolveTimestamp } from "../src/index.js";

describe("capture timestamp resolution", () => {
  it("uses EXIF precedence and its offset while retaining provenance", () => {
    const resolved = resolveTimestamp({
      DateTimeOriginal: "2020:06:02 13:40:05",
      OffsetTimeOriginal: "+08:00",
      creation_time: "2021-01-01T00:00:00Z",
    });
    expect(resolved).toMatchObject({
      timestamp: "2020-06-02T05:40:05.000Z",
      source: "exif:DateTimeOriginal",
      confidence: 0.98,
      timezone: "+08:00",
      timezoneUncertain: false,
      originalValue: "2020:06:02 13:40:05",
    });
  });
  it("reports unzoned metadata as uncertain, independently of machine timezone", () => {
    expect(
      resolveTimestamp({ DateTimeOriginal: "2020:06:02 13:40:05" }),
    ).toMatchObject({
      timestamp: "2020-06-02T13:40:05.000Z",
      timezoneUncertain: true,
      confidence: 0.83,
    });
  });
  it("skips invalid calendar dates and picks the next valid source", () => {
    expect(
      resolveTimestamp({
        DateTimeOriginal: "2021:02:29 12:00:00",
        quicktime: { creation_time: "2020-01-01T00:00:00-05:00" },
      }),
    ).toMatchObject({
      timestamp: "2020-01-01T05:00:00.000Z",
      source: "quicktime:creation_time",
    });
  });
  it("does not guess timestamps from arbitrary text", () => {
    expect(
      resolveTimestamp(
        { DateTimeOriginal: "yesterday" },
        "2024-01-01T00:00:00Z",
      ),
    ).toMatchObject({ source: "filesystem:mtime", confidence: 0.25 });
    expect(resolveTimestamp({})).toEqual({ source: "unknown", confidence: 0 });
  });
  it("resolves nested camera and sidecar values without overriding stronger sources", () => {
    expect(
      resolveTimestamp({
        camera: { capturedAt: "2020-01-01T12:00:00", offset: "+03:00" },
        sidecar: { capturedAt: "2022-01-01T00:00:00Z" },
      }).timestamp,
    ).toBe("2020-01-01T09:00:00.000Z");
    expect(
      resolveTimestamp({
        DateTimeOriginal: "2020-01-01T12:00:00+99:00",
        sidecar: { timestamp: "2020-01-01T00:00:00Z" },
      }).source,
    ).toBe("sidecar");
  });
});

describe("EXIF subsecond capture times", () => {
  const wall = "2024:03:01 00:15:02";
  const tags = { DateTimeOriginal: wall, OffsetTimeOriginal: "+08:00" };
  const second = "2024-02-29T16:15:02";
  it.each([
    ["7", "700"],
    ["07", "070"],
    ["007", "007"],
    ["000", "000"],
    ["123987654", "123"],
  ])("preserves the width of %s and the original wall time", (digits, ms) => {
    expect(
      resolveTimestamp({ exif: { ...tags, SubSecTimeOriginal: digits } }),
    ).toEqual({
      timestamp: second + "." + ms + "Z",
      originalValue: wall,
      source: "exif:DateTimeOriginal",
      confidence: 0.98,
      timezone: "+08:00",
      timezoneUncertain: false,
    });
  });
  it.each([
    ["7", "700"],
    ["07", "070"],
    ["007", "007"],
    ["0007", "000"],
  ])("uses only corroborated numeric digits for .%s", (digits, ms) => {
    const result = resolveTimestamp({
      ...tags,
      SubSecTimeOriginal: 7,
      SubSecDateTimeOriginal: wall + "." + digits + "+0800",
    });
    expect(result.timestamp).toBe(second + "." + ms + "Z");
    expect(result.timezone).toBe(tags.OffsetTimeOriginal);
    expect(result.originalValue).toBe(wall);
  });
  it.each([
    undefined,
    wall + ".009+08:00",
    wall + ".007+09:00",
    "2024:03:01 00:15:03.007+08:00",
    wall + ".007garbage",
    wall + ".0000000007+08:00",
  ])("refuses to infer a width from a mismatched composite %s", (composite) => {
    expect(
      resolveTimestamp({
        ...tags,
        SubSecTimeOriginal: 7,
        SubSecDateTimeOriginal: composite,
      }).timestamp,
    ).toBe(second + ".000Z");
  });
  it.each([null, true, -1, 0.12, "a", ".23", "", "1234567890"])(
    "ignores malformed digits %j without dropping a valid EXIF date",
    (value) => {
      expect(
        resolveTimestamp({
          ...tags,
          SubSecTimeOriginal: value,
          creation_time: "2019-10-01T10:00:00Z",
        }).timestamp,
      ).toBe(second + ".000Z");
    },
  );
  it("preserves the original embedded fraction and explicit zone over supplemental fields", () => {
    const original = wall + ".042Z";
    expect(
      resolveTimestamp({
        ...tags,
        DateTimeOriginal: original,
        SubSecTimeOriginal: "876",
      }),
    ).toMatchObject({
      timestamp: "2024-03-01T00:15:02.042Z",
      timezone: "Z",
      originalValue: original,
    });
  });
  it("keeps unzoned dates uncertain and ignores digits from unrelated records", () => {
    expect(
      resolveTimestamp({
        "EXIF:DateTimeOriginal": wall,
        "EXIF:SubSecTimeOriginal": "003",
      }),
    ).toMatchObject({
      timestamp: "2024-03-01T00:15:02.003Z",
      timezoneUncertain: true,
      confidence: 0.83,
    });
    expect(
      resolveTimestamp({ exif: tags, SubSecTimeOriginal: "876" }).timestamp,
    ).toBe(second + ".000Z");
    expect(
      resolveTimestamp({ exif: { SubSecTimeOriginal: "876" }, ...tags })
        .timestamp,
    ).toBe(second + ".000Z");
    expect(
      resolveTimestamp({
        DateTimeOriginal: "invalid",
        SubSecTimeOriginal: "876",
        creation_time: second + "Z",
      }),
    ).toMatchObject({
      timestamp: second + ".000Z",
      source: "quicktime:creation_time",
    });
  });
});
