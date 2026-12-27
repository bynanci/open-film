import { describe, expect, it } from "vitest";
import type { MediaAsset } from "@openfilm/core";
import {
  compactPath,
  sourcePresentation,
  sourcePreview,
} from "../../apps/desktop/src/sourcePresentation";
import enUS from "../../apps/desktop/src/i18n/modules/media/en-US";
import zhTW from "../../apps/desktop/src/i18n/modules/media/zh-TW";
import jaJP from "../../apps/desktop/src/i18n/modules/media/ja-JP";
import {
  flattenMessages,
  translationProblems,
} from "../../apps/desktop/src/i18n/coverage";
import { localizedDate } from "../../apps/desktop/src/i18n/format";

const asset: MediaAsset = {
  id: "memory",
  uri: "file:///Media/日本%20%20旅行/%23%20%26/photo.dng",
  name: "日本  旅行 # &.dng",
  mediaType: "image",
  tags: [],
  state: { favorite: true },
  capturedAt: "2026-01-02T12:00:00Z",
  capturedAtSource: "exif",
  timezone: "+09:00",
  dimensions: { width: 3000, height: 2000 },
  source: { manufacturer: "Google", device: "Pixel 9" },
  codec: "hevc",
  hdr: true,
  metadata: {
    "openfilm.pixel": {
      recognized: true,
      device: "Pixel 9",
      motionPhoto: {
        detected: true,
        kind: "sidecar",
        sidecarUri: "file:///Media/日本  旅行/# &/motion.mp4",
        offsetBytes: 1024,
      },
    },
    "openfilm.preview": {
      supported: false,
      reason: "Decoder technical detail",
      warnings: ["Internal codec diagnostic"],
    },
    "openfilm.color": { bitDepth: 10, transfer: "arib-std-b67", hdr: true },
    "openfilm.insta360": {
      original360Sources: ["file:///Media/日本  旅行/# &/original.insv"],
    },
  },
};

function translator(catalog: typeof enUS) {
  const flat = flattenMessages(catalog);
  return (key: string, params: Record<string, string | number> = {}) => {
    const value = flat[key];
    if (value === undefined) throw new Error(`Untranslated ${key}`);
    return value.replace(/\{(\w+)\}/g, (_, name: string) =>
      String(params[name] ?? ""),
    );
  };
}

describe("contact sheet preview metadata", () => {
  it.each<[Partial<MediaAsset>, boolean, boolean]>([
    [{ metadata: {} }, true, false],
    [{ mediaType: "360-video" }, false, true],
    [{ uri: "file:///memory%2Einsv?a=1" }, false, true],
    [{ name: "camera.insp", uri: "file:///memory" }, false, true],
    [{ metadata: { "openfilm.insta360": { level: 2 } } }, false, true],
    [
      { metadata: { "openfilm.insta360": { requiresReframedExport: true } } },
      false,
      true,
    ],
    [{ metadata: { "openfilm.preview": { supported: false } } }, false, false],
    [{ metadata: { "openfilm.insta360": { level: 1 } } }, true, false],
  ])(
    "keeps the inspector's preview decision for %o",
    (changes, previewSupported, requiresReframedExport) => {
      const source = { ...asset, ...changes };
      const expected = { previewSupported, requiresReframedExport };
      expect(sourcePreview(source)).toMatchObject(expected);
      expect(sourcePresentation(source)).toMatchObject(expected);
    },
  );

  it("does not inspect EXIF or probe streams while deciding the thumbnail kind", () => {
    const source = {
      ...asset,
      metadata: {
        get "openfilm.exif"() {
          throw new Error("read unrelated EXIF");
        },
        get "openfilm.ffprobe"() {
          throw new Error("read unrelated probe");
        },
      },
    };
    expect(sourcePreview(source).previewSupported).toBe(true);
  });
});

describe("localized source presentation", () => {
  it.each(["Orientation", "EXIF:Orientation"])(
    "preserves generic-camera %s without Pixel or video metadata",
    (key) => {
      const generic: MediaAsset = {
        id: "generic-photo",
        uri: "file:///Memories/photo.jpg",
        name: "photo.jpg",
        mediaType: "image",
        tags: [],
        state: {},
        metadata: { "openfilm.exif": { [key]: 6 } },
      };
      const presented = sourcePresentation(generic);
      expect(presented.adapter).toBe("generic");
      expect(
        presented.details.find((item) => item.key === "orientation")?.value,
      ).toBe("6");
      expect(generic.metadata).toEqual({ "openfilm.exif": { [key]: 6 } });
    },
  );
  it.each([
    ["en-US", enUS],
    ["zh-TW", zhTW],
    ["ja-JP", jaJP],
  ] as const)("retains capture time to the second in %s", (locale, catalog) => {
    const capturedAt = "2026-04-03T17:42:09Z";
    const timedAsset = { ...asset, capturedAt };
    const presented = sourcePresentation(timedAsset, {
      translate: translator(catalog),
      formatDate: (value, options) =>
        localizedDate(value, locale, { ...options, timeZone: "UTC" }) ?? "",
    });
    const captureTime = presented.details.find(
      (item) => item.key === "captureTime",
    );
    const expected = new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      second: "2-digit",
      timeZone: "UTC",
    }).format(new Date(capturedAt));
    expect(captureTime?.label).toBe(catalog.media.source.fields.captureTime);
    expect(captureTime?.value).toBe(expected.replace(/\s+/g, " "));
    expect(captureTime?.value).toContain(":42:09");
    expect(timedAsset.capturedAt).toBe(capturedAt);
    expect(
      sourcePresentation(timedAsset).details.find(
        (item) => item.key === "captureTime",
      )?.value,
    ).toBe(capturedAt);
  });
  it.each([
    ["en-US", enUS],
    ["zh-TW", zhTW],
    ["ja-JP", jaJP],
  ] as const)(
    "covers source/recovery messages and placeholders for %s",
    (_, catalog) => {
      expect(translationProblems(enUS, catalog)).toEqual([]);
      const before = structuredClone(asset);
      const presented = sourcePresentation(asset, {
        translate: translator(catalog),
      });
      expect(presented.kindLabel).toBe(catalog.media.source.kindDng);
      expect(
        presented.details.find((item) => item.key === "camera")?.label,
      ).toBe(catalog.media.source.fields.camera);
      expect(presented.previewReason).toBe(catalog.media.source.dngHelp);
      expect(presented.previewWarnings).not.toContain(
        "Internal codec diagnostic",
      );
      expect(presented.technicalWarnings).toEqual([
        "Internal codec diagnostic",
        "Decoder technical detail",
      ]);
      expect(asset).toEqual(before);
    },
  );
  it("preserves stable detail keys and actual CJK paths across language changes", () => {
    const english = sourcePresentation(asset);
    const japanese = sourcePresentation(asset, { translate: translator(jaJP) });
    expect(japanese.details.map((item) => item.key)).toEqual(
      english.details.map((item) => item.key),
    );
    expect(japanese.original360Sources).toEqual([
      "file:///Media/日本  旅行/# &/original.insv",
    ]);
    expect(
      japanese.evidence.find((item) => item.key === "motionSidecar")?.value,
    ).toBe("file:///Media/日本  旅行/# &/motion.mp4");
    expect(compactPath(asset.uri)).toBe("…/日本  旅行/# &/photo.dng");
    expect(compactPath("D:\\Proposal\\日本  旅行\\# &\\photo.jpg")).toBe(
      "…/日本  旅行/# &/photo.jpg",
    );
  });
  it("uses caller date and number formatters without translating protocol values", () => {
    const presented = sourcePresentation(asset, {
      translate: translator(zhTW),
      formatDate: () => "2026年1月2日",
      formatNumber: (value) => new Intl.NumberFormat("zh-TW").format(value),
    });
    expect(
      presented.details.find((item) => item.key === "captureTime")?.value,
    ).toBe("2026年1月2日");
    expect(presented.details.find((item) => item.key === "codec")?.value).toBe(
      "hevc",
    );
    expect(
      presented.evidence.find((item) => item.key === "embeddedOffset")?.value,
    ).toBe("1,024 位元組");
  });
});
