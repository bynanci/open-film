// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { OpenFilmApplication } from "@openfilm/application";
import {
  buildStorytellingCoverage,
  type StorytellingCoverageDocument,
} from "@openfilm/exporters";

// The N-10 report is a projection of the selected snapshot. Bind every
// reference, interval and readiness flag before showing the validator result.
function matchesCoverage(result: unknown, input: StorytellingCoverageDocument) {
  const narrative = input.narrative_document;
  const diagnostics = input.mappings.flatMap((row, i) =>
    row.status === "unresolved"
      ? [
          {
            code: "video_coverage.unresolved_required",
            path: `$.mappings[${i}]`,
          },
        ]
      : [],
  );
  return isDeepStrictEqual(result, {
    schema_version: 1,
    profile: "storytelling.narrative-video-coverage.v1",
    coverage_id: input.coverage_id,
    narrative_ref: {
      document_id: narrative.document_id,
      document_revision: narrative.document_revision,
      variant_id: input.variant_id,
    },
    asset_catalog_ref: {
      catalog_id: input.asset_catalog.catalog_id,
      revision: input.asset_catalog.revision,
    },
    selected_unit_refs: input.selected_unit_refs,
    mappings: input.mappings,
    ready_for_planning: diagnostics.length === 0,
    diagnostics,
  });
}

export async function storytellingCoverage(
  app: OpenFilmApplication,
  compositionId?: string,
  binary?: string,
  sha256?: string,
): Promise<string> {
  const id = compositionId ?? app.project.timelines.at(-1)?.id;
  if (!id) throw new Error("Choose a composition for Storytelling.");
  const state = app.timelineEditor.get(id);
  const { document } = buildStorytellingCoverage(
    state.story,
    state.composition,
    state.assets,
  );
  const input = JSON.stringify(document);
  if (binary === undefined && sha256 === undefined) return input;
  if (
    !binary ||
    !isAbsolute(binary) ||
    !sha256 ||
    !/^[0-9a-f]{64}$/u.test(sha256)
  )
    throw new Error(
      "Supply an absolute --storytelling-bin and its --storytelling-sha256.",
    );
  const info = await lstat(binary);
  if (!info.isFile() || info.size > 64 * 1024 * 1024)
    throw new Error("Expected a regular Storytelling executable up to 64 MiB.");
  const bytes = await readFile(binary);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256)
    throw new Error("Storytelling binary SHA-256 mismatch.");

  // Run only the bytes the caller pinned. No project path, shell, credentials
  // or project-supplied program arguments are passed to the standalone CLI.
  const dir = await mkdtemp(join(tmpdir(), "openfilm-coverage-"));
  try {
    const executable = join(
      dir,
      process.platform === "win32" ? "storytelling.exe" : "storytelling",
    );
    await writeFile(executable, bytes, { flag: "wx", mode: 0o700 });
    const result = spawnSync(executable, ["render-video-coverage", "-"], {
      cwd: dir,
      input,
      env: { PATH: "" },
      timeout: 10_000,
      killSignal: "SIGKILL",
      maxBuffer: 2_097_152,
      encoding: "utf8",
      windowsHide: true,
    });
    if (result.error || result.status !== 0 || result.stderr)
      throw new Error(
        "Storytelling could not validate this coverage document.",
      );
    let report: unknown;
    try {
      report = JSON.parse(result.stdout);
    } catch {
      throw new Error("Invalid Storytelling coverage response.");
    }
    if (!matchesCoverage(report, document))
      throw new Error(
        "Storytelling report does not match the selected coverage.",
      );
    return JSON.stringify(report);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
