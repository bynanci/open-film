// SPDX-License-Identifier: Apache-2.0
import type { Composition, Story } from "@openfilm/core";
import type { StorytellingCoverageDocument } from "./storytelling.js";

/** Local review only. Never serialize the parent object as a handoff file. */
export interface StorytellingNarrationRow {
  beatId: string;
  title: string;
  text: string;
  startMs?: number;
  endMs?: number;
}

/** N-09 narration subset. No audio assets or claims about recorded duration. */
export interface StorytellingCueSheet {
  schema_version: 1;
  cue_sheet_id: string;
  cue_sheet_revision: 1;
  document_id: string;
  document_revision: 1;
  variant_id: string;
  time_unit: "milliseconds";
  tracks: [{ id: "voice"; channel: "voice"; policy: "exclusive" }];
  assets: [];
  cues: {
    id: string;
    order: number;
    kind: "narration";
    role: string;
    track_id: "voice";
    instruction: string;
    source: {
      kind: "narrative_beat";
      variant_id: string;
      beat_id: string;
      unit_id: string;
      revision: 1;
    };
    timing:
      | { kind: "unknown"; reason: string }
      | {
          kind: "absolute";
          start_ms: number;
          end_ms: number;
          status: "estimated";
        };
  }[];
}

export interface StorytellingNarration {
  document: StorytellingCoverageDocument["narrative_document"];
  sheet: StorytellingCueSheet;
  rows: StorytellingNarrationRow[];
}

const encoder = new TextEncoder();
const MAX_BYTES = 1_048_576;
const tooLarge = () =>
  new Error("Storytelling narration exceeds the 1 MiB input limit.");

function narrationRows(story: Story): StorytellingNarrationRow[] {
  const rows: StorytellingNarrationRow[] = [];
  const ids = new Set<string>();
  let textBytes = 0;
  for (const beat of story.beats) {
    if (!beat.id?.trim() || ids.has(beat.id))
      throw new Error(
        "Storytelling narration requires unique nonempty beat IDs.",
      );
    ids.add(beat.id);
    const text = beat.script?.narration;
    if (text === undefined || (typeof text === "string" && !text.trim()))
      continue;
    if (
      typeof text !== "string" ||
      text.length > 16384 ||
      [...text].length > 8192 ||
      /[\uD800-\uDFFF]|\\|\/\S|\b(?:file|https?|data|mailto):/iu.test(text) ||
      /\p{Cc}/u.test(text.replace(/[\r\n\t]/gu, ""))
    )
      throw new Error(
        "Storytelling narration exceeds its text limit or contains unsafe content.",
      );
    // Unit and spoken beat both carry the original text, including whitespace.
    textBytes += 2 * encoder.encode(JSON.stringify(text)).length;
    if (textBytes > MAX_BYTES) throw tooLarge();
    rows.push({ beatId: beat.id, title: beat.title, text });
    if (rows.length > 512)
      throw new Error("Storytelling supports up to 512 narration cues.");
  }
  if (!rows.length)
    throw new Error("Storytelling requires authored narration.");
  return rows;
}

type PictureEdit = { id: string | undefined; start: number; end: number };

// Compare before rounding to milliseconds. Allow only floating point noise
// from a timeline addition such as 0.1 + 0.2 at a shared edit boundary,
// and only when both endpoints actually serialize to the same millisecond.
function earlier(a: number, b: number) {
  return (
    b - a > Number.EPSILON * Math.max(Math.abs(a), Math.abs(b)) ||
    Math.round(a * 1000) < Math.round(b * 1000)
  );
}

function estimatePictureWindows(
  rows: StorytellingNarrationRow[],
  composition: Composition,
) {
  // Match core/sequence's primary edit track, without overlay or transition tails.
  const primary = composition.tracks.find(
    (track) => track.type === "video" && track.timing !== "overlay",
  );
  if (
    !primary ||
    primary.visible === false ||
    !Number.isFinite(composition.duration) ||
    composition.duration <= 0
  )
    return;
  const wanted = new Set(rows.map((row) => row.beatId));
  const ambiguous = new Set<string>();
  const edits: PictureEdit[] = [];
  for (const clip of primary.clips) {
    if (clip.coverage?.role === "b-roll-overlay") continue;
    // Silent and unlinked pictures still occupy the primary edit. Only
    // authored beats need a range after all picture conflicts are checked.
    const id = clip.beatId && wanted.has(clip.beatId) ? clip.beatId : undefined;
    const start = clip.timelineStart;
    const end = start + clip.timelineDuration;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      if (id) ambiguous.add(id);
      continue;
    }
    if (
      id &&
      (!clip.assetId?.trim() || start < 0 || earlier(composition.duration, end))
    )
      ambiguous.add(id);
    edits.push({ id, start, end });
  }

  // The furthest end catches nested conflicts even after an earlier row has
  // become unresolved. Adjacent edits for the same beat form a single window.
  const ranges = new Map<string, PictureEdit>();
  let furthest: PictureEdit | undefined;
  for (const edit of edits.sort((a, b) => a.start - b.start)) {
    if (furthest && earlier(edit.start, furthest.end)) {
      if (furthest.id) ambiguous.add(furthest.id);
      if (edit.id) ambiguous.add(edit.id);
    }
    if (!furthest || edit.end > furthest.end) furthest = edit;
    if (!edit.id) continue;
    const range = ranges.get(edit.id);
    if (!range) ranges.set(edit.id, { ...edit });
    else if (earlier(range.end, edit.start)) ambiguous.add(edit.id);
    else range.end = edit.end;
  }
  for (const row of rows) {
    const range = ranges.get(row.beatId);
    if (!range || ambiguous.has(row.beatId)) continue;
    const start = Math.round(range.start * 1000);
    const end = Math.round(range.end * 1000);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end <= start ||
      end - start > 3_600_000
    )
      continue;
    row.startMs = start;
    row.endMs = end;
  }
}

/** Export only the two compact JSON records. No project or media writes. */
export async function buildStorytellingNarration(
  story: Story,
  composition: Composition,
): Promise<StorytellingNarration> {
  if (!story.id?.trim() || story.id !== composition.storyId)
    throw new Error(
      "Storytelling narration requires the timeline's own story.",
    );
  const rows = narrationRows(story);
  estimatePictureWindows(rows, composition);
  const variantId = "spoken";
  const document: StorytellingNarration["document"] = {
    schema_version: 1,
    document_id: "",
    document_revision: 1,
    purpose: "Review narration.",
    audience: "Narrator",
    units: [],
    relations: [],
    variants: [
      { id: variantId, name: "Narration", kind: "spoken_outline", beats: [] },
    ],
  };
  const sheet: StorytellingCueSheet = {
    schema_version: 1,
    cue_sheet_id: "",
    cue_sheet_revision: 1,
    document_id: "",
    document_revision: document.document_revision,
    variant_id: variantId,
    time_unit: "milliseconds",
    tracks: [{ id: "voice", channel: "voice", policy: "exclusive" }],
    assets: [],
    cues: [],
  };

  for (const [index, { text, startMs, endMs }] of rows.entries()) {
    const order = index + 1;
    const unit_ref = { unit_id: "unit-" + order, revision: 1 as const };
    const beatId = "beat-" + order;
    document.units.push({
      id: unit_ref.unit_id,
      revision: 1,
      origin: "supplied_observation",
      text,
      based_on: [],
    });
    document.variants[0].beats.push({ id: beatId, unit_ref, text });
    sheet.cues.push({
      id: "cue-" + order,
      order,
      kind: "narration",
      role: "Narrator",
      track_id: "voice",
      instruction: "Read the linked text.",
      source: {
        kind: "narrative_beat",
        variant_id: variantId,
        beat_id: beatId,
        ...unit_ref,
      },
      timing:
        startMs === undefined || endMs === undefined
          ? { kind: "unknown", reason: "No unambiguous picture interval." }
          : {
              kind: "absolute",
              start_ms: startMs,
              end_ms: endMs,
              status: "estimated",
            },
    });
  }
  // Hash the public pair with the ID fields empty. Changing either the words
  // or their picture windows invalidates a stale companion file.
  const bytes = encoder.encode(JSON.stringify([document, sheet]));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const snapshot = Array.from(new Uint8Array(hash), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  document.document_id = "openfilm-narration-" + snapshot;
  sheet.document_id = document.document_id;
  sheet.cue_sheet_id = "openfilm-cues-" + snapshot;
  for (const file of [document, sheet]) {
    if (encoder.encode(JSON.stringify(file)).length > MAX_BYTES)
      throw tooLarge();
  }
  return { document, sheet, rows };
}
