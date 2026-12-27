import { expect, it } from "vitest";
import {
  compareReviewText,
  type ReviewSpan,
} from "../../apps/desktop/src/reviewTextDiff";
import { reviewTextDiffPanel } from "./helpers/review-text-diff";
import { flatten, mountComponent } from "./helpers/vue-sfc-host";

function text(spans: ReviewSpan[], changed?: boolean) {
  return spans
    .filter((span) => changed === undefined || span.changed === changed)
    .map((span) => span.text)
    .join("");
}

it.each([
  [
    "雨が降っているので、傘を持て行きます。",
    "雨が降っているので、傘を持ちます。",
    "て行き",
    "ち",
    2,
  ],
  ["開場在山上，結尾在海邊。", "開場在湖上，結尾在河邊。", "山海", "湖河", 0],
  ["Record the intro today", "intro", "Record the  today", "", 17],
  ["  草稿\r\n留白  ", "  草稿\r\n留白  完", "", "完", 0],
  ["導演 👩🏽‍🎬 到場", "導演 🎥 到場", "👩🏽‍🎬", "🎥", 0],
  ["A e\u0301 B", "A é B", "e\u0301", "é", 0],
  ["空白\r\n", "空白", "\r\n", "", 1],
  ["👨‍👩‍👧‍👦", "", "👨‍👩‍👧‍👦", "", 1],
  ["", "<b>原文</b>", "", "<b>原文</b>", 0],
] as const)(
  "keeps both exact texts and highlights complete graphemes in %s",
  (a, b, left, right, shorterBy) => {
    const diff = compareReviewText(a, b);
    expect(diff.highlighted).toBe(true);
    expect(text(diff.before)).toBe(a);
    expect(text(diff.after)).toBe(b);
    expect(text(diff.before, false)).toBe(text(diff.after, false));
    expect(text(diff.before, true)).toBe(left);
    expect(text(diff.after, true)).toBe(right);
    expect(diff.shorterBy).toBe(shorterBy);
  },
);

it("bounds the comparison and DOM size without dropping any input", () => {
  for (const [a, b] of [
    ["x".repeat(4097), "x"],
    ["甲".repeat(200), "乙".repeat(200)],
    ["ab".repeat(50), "ac".repeat(50)],
    ["同樣的文字", "同樣的文字"],
  ] as const) {
    const result = compareReviewText(a, b);
    expect(result.highlighted).toBe(false);
    expect(result.before).toEqual([{ text: a, changed: false }]);
    expect(result.after).toEqual([{ text: b, changed: false }]);
  }
  const long = "字".repeat(4095);
  expect(text(compareReviewText(long, long + "！").after, true)).toBe("！");
});

it("renders provider text as inert text and describes the full replacement", () => {
  const component = reviewTextDiffPanel((key: string) => key);
  const before = "A longer narration with the date and location.";
  const after = '<img src="x">';
  const setup = mountComponent(component, {
    before,
    after,
    variant: "script",
    descriptionId: "note",
  });
  try {
    const nodes = flatten(setup.root);
    expect(nodes.some((n) => n.tag === "img")).toBe(false);
    expect(nodes.some((n) => n.props.id === "note")).toBe(true);
    expect(nodes.some((n) => n.props["data-testid"] === "review-shorter")).toBe(
      true,
    );
    for (const [side, value] of [
      ["before", before],
      ["after", after],
    ]) {
      const line = nodes.find(
        (n) => n.props["data-testid"] === "script-review-" + side,
      )!;
      expect(
        flatten(line)
          .map((n) => n.text)
          .join(""),
      ).toBe(value);
    }
  } finally {
    setup.unmount();
  }
});

it("preserves both texts and finds a longest common subsequence with repeated characters", () => {
  const samples = [
    "",
    "a",
    "b",
    "aa",
    "bb",
    "ab",
    "ba",
    "aab",
    "bib",
    "aba",
    "bba",
    "aaab",
    "bbaa",
    "abbab",
  ];
  function longest(a: string, b: string): number {
    if (!a || !b) return 0;
    return a[0] === b[0]
      ? 1 + longest(a.slice(1), b.slice(1))
      : Math.max(longest(a, b.slice(1)), longest(a.slice(1), b));
  }
  for (const a of samples)
    for (const b of samples) {
      const diff = compareReviewText(a, b);
      expect(text(diff.before)).toBe(a);
      expect(text(diff.after)).toBe(b);
      expect(text(diff.before, false)).toBe(text(diff.after, false));
      expect(text(diff.after, false)).toHaveLength(longest(a, b));
    }
});
