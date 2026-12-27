// SPDX-License-Identifier: Apache-2.0
import { zipSync } from "fflate";
import type { StorytellingNarration } from "@openfilm/exporters";
import { shotTime } from "./i18n/format";

type Recording = Pick<StorytellingNarration, "document" | "sheet">;

export type NarrationDownload =
  | { kind: "script" | "cues"; json: string }
  | ({ kind: "recording" } & Recording);

// Use the public N-09 pair only. In particular, the reading copy must never
// pick up an internal beat ID, shot note, rehearsal time or local file name.
export function recordingKit(
  { document, sheet }: Recording,
  t: (key: string, values?: Record<string, string>) => string,
) {
  if (
    document.document_id !== sheet.document_id ||
    document.document_revision !== sheet.document_revision ||
    document.units.length !== sheet.cues.length
  )
    throw new Error("Mismatched Storytelling narration.");
  const text = [t("storytelling.voice.readingTitle")];
  for (const [index, cue] of sheet.cues.entries()) {
    const unit = document.units[index];
    if (
      !unit ||
      unit.id !== cue.source.unit_id ||
      unit.revision !== cue.source.revision
    )
      throw new Error("Mismatched Storytelling cue.");
    const timing = cue.timing;
    const range =
      timing.kind === "absolute"
        ? t("storytelling.voice.readingRange", {
            from: shotTime(timing.start_ms / 1000),
            to: shotTime(timing.end_ms / 1000),
          })
        : t("storytelling.voice.unknown");
    text.push("[ ] " + cue.order + "  " + range, unit.text, "");
  }
  const utf8 = new TextEncoder();
  // Both JSON documents already have a 1 MiB limit. Store without compression
  // and use a fixed local ZIP date so a download carries no wall clock time.
  const bytes = zipSync(
    {
      "storytelling-script.json": utf8.encode(JSON.stringify(document)),
      "storytelling-cues.json": utf8.encode(JSON.stringify(sheet)),
      "storytelling-reading.txt": utf8.encode(text.join("\n")),
    },
    { level: 0, mtime: new Date(2000, 0, 1) },
  );
  return new Blob([Uint8Array.from(bytes)], { type: "application/zip" });
}
