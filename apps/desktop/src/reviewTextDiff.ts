export interface ReviewSpan {
  text: string;
  changed: boolean;
}

interface ReviewComparison {
  before: ReviewSpan[];
  after: ReviewSpan[];
  shorterBy: number;
  highlighted: boolean;
}

// A review page can contain many suggestions. Bound segmentation, alignment
// and DOM size per card. If a comparison exceeds the budget, keep both texts
// intact and omit highlighting rather than guessing which words were removed.
const maxUnits = 4096;
const maxCells = 32768;
const maxSpans = 64;
const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

function append(spans: ReviewSpan[], text: string, changed: boolean) {
  if (!text) return;
  const last = spans.at(-1);
  if (last && last.changed === changed) last.text += text;
  else spans.push({ text, changed });
}

/** Display only. Accept still uses the server's complete, revision-bound text. */
export function compareReviewText(
  before: string,
  after: string,
): ReviewComparison {
  const plain = (shorterBy = 0): ReviewComparison => ({
    before: [{ text: before, changed: false }],
    after: [{ text: after, changed: false }],
    shorterBy,
    highlighted: false,
  });
  if (
    before === after ||
    !segmenter ||
    Math.max(before.length, after.length) > maxUnits
  )
    return plain();
  const a = Array.from(segmenter.segment(before), (part) => part.segment);
  const b = Array.from(segmenter.segment(after), (part) => part.segment);
  const shorterBy = Math.max(0, a.length - b.length);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  // Align the changed middle by longest common subsequence. An insertion at
  // the end of a long narration only needs a single column or row.
  const rows = endA - start,
    cols = endB - start;
  const stride = cols + 1;
  if ((rows + 1) * stride > maxCells) return plain(shorterBy);
  const lengths = new Uint16Array((rows + 1) * stride);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      const k = i * stride + j;
      lengths[k] =
        a[start + i] === b[start + j]
          ? 1 + lengths[k + stride + 1]!
          : Math.max(lengths[k + stride]!, lengths[k + 1]!);
    }
  }

  const left: ReviewSpan[] = [],
    right: ReviewSpan[] = [];
  const common = (text: string) => {
    append(left, text, false);
    append(right, text, false);
  };
  common(a.slice(0, start).join(""));
  let i = 0,
    j = 0;
  while (i < rows || j < cols) {
    const k = i * stride + j;
    if (i < rows && j < cols && a[start + i] === b[start + j]) {
      common(a[start + i]!);
      i++;
      j++;
    } else if (
      j === cols ||
      (i < rows && lengths[k + stride]! >= lengths[k + 1]!)
    ) {
      append(left, a[start + i]!, true);
      i++;
    } else {
      append(right, b[start + j]!, true);
      j++;
    }
    if (left.length + right.length > maxSpans) return plain(shorterBy);
  }
  common(a.slice(endA).join(""));
  if (left.length + right.length > maxSpans) return plain(shorterBy);
  return { before: left, after: right, shorterBy, highlighted: true };
}
