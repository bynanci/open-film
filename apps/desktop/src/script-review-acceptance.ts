// SPDX-License-Identifier: Apache-2.0
import type { ScriptReviewField } from "./api";

export const scriptAcceptanceKey = (projectId: string) =>
  `openfilm:script-review-accept:${projectId}`;
export type Acceptance = {
  storyId: string;
  beatId: string;
  field: ScriptReviewField;
  suggestionId: string;
  receipt: { baseRevision: string; requestId: string };
};

export function readScriptAcceptance(owner: {
  projectId: string;
  storyId: string;
  beatId: string;
}): Acceptance | undefined {
  try {
    const raw = localStorage.getItem(scriptAcceptanceKey(owner.projectId));
    const value = raw ? (JSON.parse(raw) as Acceptance) : undefined;
    if (
      value?.storyId === owner.storyId &&
      value.beatId === owner.beatId &&
      ["narration", "visualDirection"].includes(value.field) &&
      typeof value.suggestionId === "string" &&
      value.suggestionId.trim() &&
      typeof value.receipt?.baseRevision === "string" &&
      value.receipt.baseRevision.trim() &&
      typeof value.receipt.requestId === "string" &&
      value.receipt.requestId.trim()
    ) {
      return value;
    }
  } catch {
    /* Invalid recovery bytes never create a script change. */
  }
}
