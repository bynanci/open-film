// SPDX-License-Identifier: Apache-2.0
import type {
  Clip,
  Composition,
  MediaAsset,
  Story,
  StoryBeat,
} from "@openfilm/core";
import { safeStorytellingText } from "./storytelling-text.js";

type VideoSource = Pick<MediaAsset, "id" | "mediaType" | "duration">;
type CoverageGap =
  "missing" | "layered" | "choose" | "media" | "speed" | "composite" | "range";

/** Local UI details only. These project identifiers must never enter N-10. */
export interface StorytellingReviewRow {
  beatId: string;
  title: string;
  intent?: string;
  reason?: CoverageGap;
  choices: {
    clipId: string;
    timelineStart: number;
    sourceIn: number;
    sourceOut: number;
  }[];
  selectedClipId?: string;
  /** Zero-based position in this review. Replays can be intentional. */
  replayOf?: number;
}

type Seconds = { numerator: string; denominator: string };
type UnitRef = { unit_id: string; revision: 1 };
type AssetRef = { asset_id: string; revision: 1 };
type Mapping =
  | { unit_ref: UnitRef; status: "unresolved"; reason: string }
  | {
      unit_ref: UnitRef;
      status: "mapped";
      asset_ref: AssetRef;
      source_range: { start: Seconds; end: Seconds };
    };

/** Closed N-10 input for storytelling render-video-coverage. All IDs are snapshot-local. */
export interface StorytellingCoverageDocument {
  schema_version: 1;
  coverage_id: string;
  narrative_document: {
    schema_version: 1;
    document_id: string;
    document_revision: 1;
    purpose: string;
    audience: string;
    units: {
      id: string;
      revision: 1;
      origin: "supplied_observation";
      text: string;
      based_on: [];
    }[];
    relations: [];
    variants: [
      {
        id: string;
        name: string;
        kind: "spoken_outline";
        beats: { id: string; unit_ref: UnitRef; text: string }[];
      },
    ];
  };
  variant_id: string;
  selected_unit_refs: UnitRef[];
  asset_catalog: {
    catalog_id: string;
    revision: 1;
    assets: (AssetRef & { duration: Seconds })[];
  };
  mappings: Mapping[];
}

const MAX_U64 = (1n << 64n) - 1n;
const MAX_BYTES = 1_048_576;
type Fraction = { n: bigint; d: bigint };

// Use the persisted decimal spelling, including scientific notation. Avoid
// accumulating binary rounding when an omitted out point is derived from length.
function seconds(value: number): Fraction | undefined {
  if (!Number.isFinite(value) || value < 0) return;
  const [coefficient, power = "0"] = String(value).split("e");
  const digits = coefficient!.split(".")[1]?.length ?? 0;
  const exponent = Number(power) - digits;
  return {
    n:
      BigInt(coefficient!.replace(".", "")) *
      10n ** BigInt(Math.max(0, exponent)),
    d: 10n ** BigInt(Math.max(0, -exponent)),
  };
}

function add(a: Fraction, b: Fraction): Fraction {
  return { n: a.n * b.d + b.n * a.d, d: a.d * b.d };
}

function rational({ n, d }: Fraction): Seconds | undefined {
  let a = n,
    b = d;
  while (b) [a, b] = [b, a % b];
  n /= a;
  d /= a;
  if (n > MAX_U64 || d > MAX_U64) return;
  return { numerator: String(n), denominator: String(d) };
}

// Keep saved decimal times exact. A rounded display must not turn an
// overrun into an apparent match, especially on short social cuts.
function displaySeconds(value: Fraction): string | undefined {
  const reduced = rational(value);
  if (!reduced) return;
  if ((value.n * 1000n) % value.d)
    return `${reduced.numerator}/${reduced.denominator}`;
  const ms = (value.n * 1000n) / value.d;
  const fraction = String(ms % 1000n)
    .padStart(3, "0")
    .replace(/0+$/u, "");
  return String(ms / 1000n) + (fraction ? "." + fraction : "");
}

function compareDuration(cut: Fraction | undefined, targetSeconds?: number) {
  const target =
    targetSeconds === undefined ? undefined : seconds(targetSeconds);
  if (!cut?.n || !target?.n) return;
  const delta = cut.n * target.d - target.n * cut.d;
  if (delta === 0n) return;
  const duration = displaySeconds(cut);
  const goal = displaySeconds(target);
  const difference = displaySeconds({
    n: delta < 0n ? -delta : delta,
    d: cut.d * target.d,
  });
  if (!duration || !goal || !difference) return;
  return {
    kind: delta < 0n ? "under" : "over",
    cut: duration,
    target: goal,
    difference,
  } as const;
}

function sourceWindow(clip: Clip, asset: VideoSource, total: Fraction) {
  if (asset.duration === undefined) return;
  const available = seconds(asset.duration);
  const at = seconds(clip.timelineStart);
  const span = seconds(clip.timelineDuration);
  const from = seconds(clip.sourceIn === undefined ? 0 : clip.sourceIn);
  if (!available || !at || !span?.n || !from) return;
  const stop = add(at, span);
  if (stop.n * total.d > total.n * stop.d) {
    // updateDuration stores the final edge as a JS sum (e.g. 0.7 + 0.1).
    // Accept only that exact edge, never a shorter cut or a collapsed span.
    const end = clip.timelineStart + clip.timelineDuration;
    const saved = seconds(end);
    if (
      !saved ||
      end <= clip.timelineStart ||
      saved.n * total.d !== total.n * saved.d
    )
      return;
  }
  let to = add(from, span);
  if (clip.sourceOut !== undefined) {
    const out = seconds(clip.sourceOut);
    if (!out || out.n * from.d <= from.n * out.d) return;
    // Editor trims store (sourceOut - sourceIn) / speed as a JS number.
    // At 1×, accept that exact calculation in addition to exact decimal
    // equality. Never pad the declared media bounds with an epsilon.
    if (
      out.n * to.d !== to.n * out.d &&
      clip.sourceOut - (clip.sourceIn ?? 0) !== clip.timelineDuration
    )
      return;
    to = out;
  }
  if (to.n * available.d > available.n * to.d) return;
  const start = rational(from),
    end = rational(to),
    duration = rational(available);
  if (start && end && duration) return { start, end, duration };
}

function beatText(beat: StoryBeat): string {
  const { title, intent } = beat;
  if (
    typeof title !== "string" ||
    !title.trim() ||
    (intent !== undefined && typeof intent !== "string")
  )
    throw new Error("Storytelling coverage requires valid beat text.");
  const text = intent?.trim() ? [title, intent].join("\n") : title;
  if (!safeStorytellingText(text))
    throw new Error(
      "Storytelling beat text exceeds its limit or contains unsafe content.",
    );
  return text;
}

/**
 * Declare one unit per authored beat in story order. A valid declaration can
 * contain unresolved rows. Only the receiving validator reports readiness.
 */
export function buildStorytellingCoverage(
  story: Story,
  composition: Composition,
  assets: readonly MediaAsset[],
): {
  document: StorytellingCoverageDocument;
  mapped: number;
  unresolved: number;
} {
  const { document, mapped, unresolved } = reviewStorytellingCoverage(
    story,
    composition,
    assets,
  );
  return { document, mapped, unresolved };
}

/** A montage has no implicit primary shot. A user may select one eligible
 * source for this declaration without changing the saved timeline. */
export function reviewStorytellingCoverage(
  story: Story,
  composition: Composition,
  assets: readonly VideoSource[],
  selections: ReadonlyMap<string, string> = new Map(),
) {
  if (!story.id?.trim() || story.id !== composition.storyId)
    throw new Error("Storytelling coverage requires the timeline's own story.");
  if (story.beats.length < 1 || story.beats.length > 512)
    throw new Error("Storytelling coverage requires 1 to 512 beats.");

  const beatIds = new Set(story.beats.map((beat) => beat.id));
  if (
    beatIds.size !== story.beats.length ||
    story.beats.some((beat) => !beat.id?.trim())
  )
    throw new Error("Storytelling coverage requires unique nonempty beat IDs.");

  const invalidChoice = () =>
    new Error("Storytelling shot choice is stale or ambiguous.");
  for (const beatId of selections.keys())
    if (!beatIds.has(beatId)) throw invalidChoice();

  const rows: StorytellingReviewRow[] = [];
  const candidates = new Map<string, Clip[]>();
  const layered = new Set<string>();
  const wanted = new Set<string>();
  for (const track of composition.tracks) {
    if (
      track.visible === false ||
      (track.type !== "video" && track.type !== "overlay")
    )
      continue;
    for (const clip of track.clips) {
      const id = clip.beatId;
      if (!id || !beatIds.has(id)) continue;
      if (track.type !== "video" || track.timing === "overlay") {
        layered.add(id);
        continue;
      }
      const list = candidates.get(id);
      if (list) list.push(clip);
      else candidates.set(id, [clip]);
      if (clip.assetId?.trim()) wanted.add(clip.assetId);
    }
  }
  const byId = new Map<string, VideoSource | undefined>();
  for (const asset of assets)
    if (wanted.has(asset.id))
      byId.set(asset.id, byId.has(asset.id) ? undefined : asset);

  const variantId = "openfilm-outline";
  const document: StorytellingCoverageDocument = {
    schema_version: 1,
    coverage_id: "openfilm-coverage",
    narrative_document: {
      schema_version: 1,
      document_id: "openfilm-story",
      document_revision: 1,
      purpose: "Review video source coverage for each story beat.",
      audience: "Story editors",
      units: [],
      relations: [],
      variants: [
        {
          id: variantId,
          name: "Story beats",
          kind: "spoken_outline",
          beats: [],
        },
      ],
    },
    variant_id: variantId,
    selected_unit_refs: [],
    asset_catalog: { catalog_id: "openfilm-catalog", revision: 1, assets: [] },
    mappings: [],
  };
  const aliases = new Map<string, AssetRef>();
  const firstUse = new Map<string, number>();
  const total = seconds(composition.duration);
  const encoder = new TextEncoder();
  const tooLarge = () =>
    new Error("Storytelling coverage exceeds the 1 MiB input limit.");
  let textBytes = 0;
  let mapped = 0;
  for (const [index, beat] of story.beats.entries()) {
    const text = beatText(beat);
    // The unit and its spoken beat both carry the text. Bound their size
    // before materializing a potentially much larger JSON string.
    textBytes += 2 * encoder.encode(JSON.stringify(text)).length;
    if (textBytes > MAX_BYTES) throw tooLarge();
    const unit_ref: UnitRef = { unit_id: "unit-" + (index + 1), revision: 1 };
    document.narrative_document.units.push({
      id: unit_ref.unit_id,
      revision: 1,
      origin: "supplied_observation",
      text,
      based_on: [],
    });
    document.narrative_document.variants[0].beats.push({
      id: "beat-" + (index + 1),
      unit_ref,
      text,
    });
    document.selected_unit_refs.push(unit_ref);

    const clips = candidates.get(beat.id) ?? [];
    const row: StorytellingReviewRow = {
      beatId: beat.id,
      title: beat.title,
      ...(beat.intent?.trim() ? { intent: beat.intent } : {}),
      choices: [],
    };
    rows.push(row);
    const requested = selections.get(beat.id);
    const seen = new Set<string>();
    let reason: CoverageGap = "missing";
    let asset: VideoSource | undefined;
    let range: ReturnType<typeof sourceWindow>;
    if (layered.has(beat.id)) reason = "layered";
    else {
      for (const clip of clips) {
        if (!clip.id?.trim() || seen.has(clip.id)) throw invalidChoice();
        seen.add(clip.id);
        const source = byId.get(clip.assetId);
        if (!source || source.mediaType !== "video") {
          reason = "media";
          continue;
        }
        if (clip.layout || clip.coverage || clip.motion) {
          reason = "composite";
          continue;
        }
        if (clip.transform?.speed !== undefined && clip.transform.speed !== 1) {
          reason = "speed";
          continue;
        }
        const window = total && sourceWindow(clip, source, total);
        if (!window) {
          reason = "range";
          continue;
        }
        const sourceIn = clip.sourceIn ?? 0;
        row.choices.push({
          clipId: clip.id,
          timelineStart: clip.timelineStart,
          sourceIn,
          sourceOut: clip.sourceOut ?? sourceIn + clip.timelineDuration,
        });
        if (
          requested === clip.id ||
          (requested === undefined && clips.length === 1)
        ) {
          asset = source;
          range = window;
          row.selectedClipId = clip.id;
        }
      }
      if (clips.length > 1 && row.choices.length) {
        reason = "choose";
        row.choices.sort((a, b) => a.timelineStart - b.timelineStart);
      }
    }
    if (requested !== undefined && row.selectedClipId !== requested)
      throw invalidChoice();
    if (!asset || !range) {
      row.reason = reason;
      document.mappings.push({
        unit_ref,
        status: "unresolved",
        reason:
          "This beat has no single verifiable primary video source range.",
      });
      continue;
    }
    let asset_ref = aliases.get(asset.id);
    if (!asset_ref) {
      asset_ref = { asset_id: "video-" + (aliases.size + 1), revision: 1 };
      aliases.set(asset.id, asset_ref);
      document.asset_catalog.assets.push({
        ...asset_ref,
        duration: range.duration,
      });
    }
    // Match only a chosen shot in this document, using its local alias,
    // revision and both reduced endpoints. Keep the first narrative use.
    const key = JSON.stringify([asset_ref, range.start, range.end]);
    const earlier = firstUse.get(key);
    if (earlier === undefined) firstUse.set(key, index);
    else row.replayOf = earlier;
    document.mappings.push({
      unit_ref,
      status: "mapped",
      asset_ref,
      source_range: { start: range.start, end: range.end },
    });
    mapped++;
  }
  if (encoder.encode(JSON.stringify(document)).length > MAX_BYTES)
    throw tooLarge();
  return {
    document,
    mapped,
    unresolved: story.beats.length - mapped,
    rows,
    durationGap: compareDuration(total, story.targetDuration),
  };
}
