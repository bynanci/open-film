// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { join, posix } from "node:path";
import pins from "../../fixtures/render-qa/toolchain.json";

export const qaSha256 = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");

/** A dedicated tool bin must not put all of /usr/bin ahead of setup-node. */
export async function stageLinuxQaBin(
  source: string,
  output: string,
): Promise<void> {
  await mkdir(output);
  try {
    for (const name of ["ffmpeg", "ffprobe"]) {
      const from = join(source, name),
        to = join(output, name),
        info = await lstat(from);
      if (
        !info.isFile() ||
        info.isSymbolicLink() ||
        info.size < 1 ||
        info.size > 256 * 1024 ** 2
      )
        throw new Error("Invalid admitted Linux executable");
      const original = await readFile(from);
      await copyFile(from, to, constants.COPYFILE_EXCL);
      await chmod(to, 0o755);
      if (
        original.length !== info.size ||
        qaSha256(original) !== qaSha256(await readFile(to))
      )
        throw new Error("Linux tool bytes changed while staging");
    }
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}
const origins = new Set([
  "raw.githubusercontent.com",
  "github.com",
  "release-assets.githubusercontent.com",
  "archive.ubuntu.com",
]);
const windowsFfmpegAssetApiPath =
  "/repos/GyanD/codexffmpeg/releases/assets/574302090";
const transientDownloadStatuses = new Set([408, 425, 429, 500, 502, 503, 504]);
function trustedUrl(input: string): URL {
  const url = new URL(input);
  const reviewedGithubAssetApi =
    url.hostname === "api.github.com" &&
    url.pathname === windowsFfmpegAssetApiPath &&
    !url.search &&
    !url.hash;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    (!origins.has(url.hostname) && !reviewedGithubAssetApi)
  )
    throw new Error("Unreviewed render QA download origin");
  return url;
}
export function verifyPinnedBytes(
  bytes: Uint8Array,
  sha256: string,
  maxBytes: number,
): void {
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    bytes.length < 1 ||
    bytes.length > maxBytes
  )
    throw new Error("Render QA download exceeds its byte limit");
  if (!/^[a-f0-9]{64}$/u.test(sha256) || qaSha256(bytes) !== sha256)
    throw new Error("Render QA download hash mismatch");
}
const maxDownloadAttempts = 5;
const githubRawMediaType = "application/vnd.github.raw+json";

// Construct the alternate endpoint only from reviewed Noto pins. It is
// neither a caller-supplied URL nor an allowed redirect destination.
function notoContentsUrl(input: string, sha256: string, maxBytes: number) {
  const { sourceCommit, faces, license } = pins.fonts;
  const face = Object.values(faces).find((entry) => entry.sha256 === sha256);
  const path = face?.sourcePath ?? "LICENSE";
  if (
    (!face && (sha256 !== license.sha256 || input !== license.url)) ||
    maxBytes !== (face ? 32 * 1024 ** 2 : 64 * 1024) ||
    input !==
      `https://raw.githubusercontent.com/notofonts/noto-cjk/${sourceCommit}/${path}`
  )
    return;
  return new URL(
    `https://api.github.com/repos/notofonts/noto-cjk/contents/${path}?ref=${sourceCommit}`,
  );
}

function isTransientDownloadError(error: unknown): boolean {
  return (
    error instanceof TypeError ||
    (error instanceof DOMException &&
      (error.name === "AbortError" || error.name === "TimeoutError"))
  );
}
function downloadRetryDelayMs(attempt: number, retryAfter?: string | null) {
  if (retryAfter) {
    const numericSeconds = /^\d+(?:\.\d+)?$/u.test(retryAfter)
      ? Number(retryAfter)
      : Number.NaN;
    const dateDelay = Number.isNaN(numericSeconds)
      ? Date.parse(retryAfter) - Date.now()
      : numericSeconds * 1_000;
    if (Number.isFinite(dateDelay) && dateDelay >= 0)
      return Math.min(dateDelay, 10_000);
  }
  return Math.min(500 * 2 ** attempt, 8_000);
}
function waitForDownloadRetry(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}
async function readBoundedResponseBody(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Buffer> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes)
        throw new Error("Render QA download exceeds its byte limit");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(chunks);
}
export async function downloadPinnedBytes(
  input: string,
  sha256: string,
  maxBytes: number,
): Promise<Buffer> {
  let url = trustedUrl(input);
  const alternate = notoContentsUrl(input, sha256, maxBytes);
  for (let redirects = 0; redirects <= 3; redirects++) {
    let redirected = false;
    for (let attempt = 0; attempt < maxDownloadAttempts; attempt++) {
      // Only transient failures reach the last two attempts on this hop.
      // Keep the same five-request budget and all existing backoff delays.
      const contents =
        redirects === 0 && attempt >= maxDownloadAttempts - 2
          ? alternate
          : undefined;
      let response: Response;
      try {
        response = await fetch(contents ?? url, {
          headers: contents
            ? { accept: githubRawMediaType }
            : url.hostname === "api.github.com"
              ? { accept: "application/octet-stream" }
              : undefined,
          redirect: "manual",
          signal: AbortSignal.timeout(60_000),
        });
      } catch (error) {
        if (!isTransientDownloadError(error)) throw error;
        if (attempt === maxDownloadAttempts - 1)
          throw new Error("Render QA download request timed out or failed", {
            cause: error,
          });
        await waitForDownloadRetry(downloadRetryDelayMs(attempt));
        continue;
      }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (contents) throw new Error("Unexpected Noto contents redirect");
        if (!location)
          throw new Error("Render QA download redirect has no location");
        url = trustedUrl(new URL(location, url).href);
        redirected = true;
        break;
      }
      // A shared runner can be denied an unauthenticated API download even
      // while the same public release is available. Only the initial pinned
      // API endpoint can take this path, within the existing redirect budget.
      const windows = pins.tools["win32-x64"];
      if (
        redirects === 0 &&
        response.status === 403 &&
        url.href === windows.url
      ) {
        await response.body?.cancel().catch(() => undefined);
        url = trustedUrl(windows.releaseUrl);
        redirected = true;
        break;
      }
      if (!response.ok) {
        if (
          transientDownloadStatuses.has(response.status) &&
          attempt < maxDownloadAttempts - 1
        ) {
          await response.body?.cancel().catch(() => undefined);
          await waitForDownloadRetry(
            downloadRetryDelayMs(attempt, response.headers.get("retry-after")),
          );
          continue;
        }
        throw new Error(`Render QA download failed (HTTP ${response.status})`);
      }
      if (
        contents &&
        response.headers
          .get("content-type")
          ?.split(";")[0]
          ?.trim()
          .toLowerCase() !== githubRawMediaType
      ) {
        await response.body?.cancel();
        throw new Error("Unexpected Noto contents media type");
      }
      if (!response.body)
        throw new Error(
          `Render QA download failed (HTTP ${response.status} without a body)`,
        );
      const advertised = response.headers.get("content-length");
      if (
        advertised &&
        (!/^\d+$/u.test(advertised) || Number(advertised) > maxBytes)
      ) {
        await response.body.cancel();
        throw new Error("Render QA download exceeds its byte limit");
      }
      try {
        const bytes = await readBoundedResponseBody(response.body, maxBytes);
        verifyPinnedBytes(bytes, sha256, maxBytes);
        return bytes;
      } catch (error) {
        if (!isTransientDownloadError(error)) throw error;
        if (attempt === maxDownloadAttempts - 1)
          throw new Error("Render QA download body timed out or failed", {
            cause: error,
          });
        await waitForDownloadRetry(downloadRetryDelayMs(attempt));
      }
    }
    if (redirected) continue;
    throw new Error("Render QA download retry limit exceeded");
  }
  throw new Error("Render QA download redirect limit exceeded");
}
// FFmpeg publishes major.minor releases (9.1) as well as patch releases
// (9.0.2). Preserve the exact upstream identity throughout the receipt.
export function isRenderQaVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 32 &&
    /^\d+\.\d+(?:\.\d+)?$/u.test(value)
  );
}

export function parseRenderQaBanner(
  tool: "ffmpeg" | "ffprobe",
  stdout: string,
) {
  const first = stdout.split(/\r?\n/u, 1)[0] ?? "";
  const match = /^(ffmpeg|ffprobe) version ([^ +-]+)/u.exec(first);
  if (
    !match ||
    match[1] !== tool ||
    !isRenderQaVersion(match[2]) ||
    first.length > 250 ||
    [...first].some((character) => character.charCodeAt(0) < 32)
  )
    throw new Error("Render QA tool version mismatch");
  return { first, version: match[2] };
}

export function admitToolVersion(
  tool: "ffmpeg" | "ffprobe",
  stdout: string,
  expected: string,
): string {
  const { first, version } = parseRenderQaBanner(tool, stdout);
  if (version !== expected) throw new Error("Render QA tool version mismatch");
  return first;
}
export function admitBrewFormula(input: unknown, installed: boolean): void {
  const p = pins.tools["darwin-arm64"];
  const data = input as {
    formulae?: Array<{
      name?: string;
      tap?: string;
      versions?: { stable?: string };
      revision?: number;
      license?: string;
      bottle?: { stable?: { files?: Record<string, { sha256?: string }> } };
      installed?: Array<{ version?: string; poured_from_bottle?: boolean }>;
    }>;
  };
  const f = data?.formulae?.[0];
  const rejected = [
    ["formulae.length", data?.formulae?.length !== 1],
    ["formula", !f],
    ["name", f?.name !== p.formula],
    ["tap", f?.tap !== "homebrew/core"],
    ["stable", f?.versions?.stable !== p.version],
    ["revision", f?.revision !== p.revision],
    ["license", f?.license !== "GPL-3.0-or-later"],
    ["bottle", f?.bottle?.stable?.files?.[p.bottleTag]?.sha256 !== p.sha256],
    ["installed.length", installed && f?.installed?.length !== 1],
    [
      "installed.version",
      installed && f?.installed?.[0]?.version !== p.packageVersion,
    ],
    [
      "installed.poured_from_bottle",
      installed && f?.installed?.[0]?.poured_from_bottle !== true,
    ],
  ] as const;
  const fields = rejected.filter(([, failed]) => failed).map(([name]) => name);
  if (fields.length) {
    // Never serialize raw formula JSON: it can contain local paths or unbounded
    // values. Only small canonical version/digest identities may enter CI logs.
    const stable = f?.versions?.stable;
    const revision = f?.revision;
    const bottle = f?.bottle?.stable?.files?.[p.bottleTag]?.sha256;
    const diagnostic = {
      rejected: fields,
      expected: { stable: p.version, revision: p.revision, bottle: p.sha256 },
      observed: {
        stable: isRenderQaVersion(stable) ? stable : "invalid",
        revision:
          typeof revision === "number" &&
          Number.isSafeInteger(revision) &&
          revision >= 0 &&
          revision <= 1_000_000
            ? revision
            : "invalid",
        bottle:
          typeof bottle === "string" && /^[a-f0-9]{64}$/u.test(bottle)
            ? bottle
            : "invalid",
      },
    };
    throw new Error(
      "Homebrew formula, bottle or installed identity is unreviewed; " +
        JSON.stringify(diagnostic),
    );
  }
}

export function admitRequiredQaFilters(stdout: string) {
  const filters = new Map(
    [
      ...stdout.matchAll(
        /^\s*([T.][S.][C.]?)\s+([a-z0-9_]+)\s+V->V(?:\s|$)/gmu,
      ),
    ].map(
      (match) =>
        [
          match[2]!,
          { flags: match[1]!, name: match[2]!, signature: "V->V" },
        ] as const,
    ),
  );
  const required = ["zscale", "tonemap"];
  if (required.some((name) => !filters.has(name)))
    throw new Error("Render QA tool lacks required HDR filters.");
  return required.map((name) => filters.get(name)!);
}

/** Raw paths stay in the local setup root; only validated identities/hashes travel. */
export async function observeMacQaDependencies(
  installedFormula: unknown,
  bin: string,
  run: (command: string, args: string[]) => Promise<string>,
  resolvePath: (path: string) => Promise<string> = realpath,
) {
  admitBrewFormula(installedFormula, true);
  const dependencies = (
    installedFormula as { formulae: Array<{ dependencies?: unknown }> }
  ).formulae[0]!.dependencies;
  if (
    !Array.isArray(dependencies) ||
    dependencies.length < 1 ||
    dependencies.length > 64 ||
    dependencies.some(
      (name) =>
        typeof name !== "string" ||
        !/^[a-z0-9][a-z0-9+@._-]{0,99}$/u.test(name) ||
        name === pins.tools["darwin-arm64"].formula,
    ) ||
    new Set(dependencies).size !== dependencies.length
  )
    throw new Error("Missing or invalid Homebrew dependency inventory");
  const local = {
    metadata: [] as Array<{ name: string; stdout: string; sha256: string }>,
    libraries: [] as Array<{ name: string; stdout: string; sha256: string }>,
    activeKegs: [] as Array<{
      name: string;
      version: string;
      installedCount: number;
      cellar: { stdout: string; sha256: string };
      prefix: { stdout: string; sha256: string };
      resolvedCellar: string;
      resolvedPrefix: string;
    }>,
  };
  const summary: string[] = [];
  let totalBytes = 0;
  async function observation(command: string, args: string[]) {
    let stdout: string;
    try {
      stdout = await run(command, args);
    } catch (error) {
      throw new Error(`Required macOS ${command} observation failed`, {
        cause: error,
      });
    }
    const bytes = Buffer.byteLength(stdout, "utf8");
    totalBytes += bytes;
    if (!bytes || bytes > 256 * 1024 || totalBytes > 4 * 1024 ** 2)
      throw new Error("Invalid bounded macOS dependency observation");
    return { stdout, sha256: qaSha256(stdout) };
  }
  const pending = [pins.tools["darwin-arm64"].formula, ...dependencies];
  const seen = new Set<string>();
  for (let index = 0; index < pending.length; index++) {
    const name = pending[index]!;
    if (seen.has(name)) continue;
    seen.add(name);
    if (seen.size > 128)
      throw new Error("Homebrew dependency closure exceeds its bound");
    const observed = await observation("brew", ["info", "--json=v2", name]);
    let data: {
      formulae?: Array<{
        name?: string;
        tap?: string;
        installed?: Array<{ version?: string }>;
        linked_keg?: unknown;
        dependencies?: unknown;
        license?: unknown;
      }>;
      casks?: unknown[];
    };
    try {
      data = JSON.parse(observed.stdout);
    } catch (error) {
      throw new Error("Invalid Homebrew dependency JSON", { cause: error });
    }
    const formula = data?.formulae?.[0];
    let version = formula?.installed?.[0]?.version;
    const installedVersions =
      Array.isArray(formula?.installed) && formula.installed.length <= 16
        ? formula.installed.map((item) => item?.version)
        : [];
    const validVersion = (value: unknown): value is string =>
      typeof value === "string" &&
      value.length <= 100 &&
      /^[A-Za-z0-9][A-Za-z0-9.+_:-]{0,99}$/u.test(value);
    const rejected = [
      ["formulae.length", data?.formulae?.length !== 1],
      [
        "casks",
        data?.casks !== undefined &&
          (!Array.isArray(data.casks) || data.casks.length !== 0),
      ],
      ["formula", !formula],
      ["name", formula?.name !== name],
      ["tap", formula?.tap !== "homebrew/core"],
      [
        "installed.length",
        !Array.isArray(formula?.installed) ||
          formula.installed.length < 1 ||
          formula.installed.length > 16 ||
          (name === pins.tools["darwin-arm64"].formula &&
            formula.installed.length !== 1),
      ],
      ["version", !installedVersions.every(validVersion)],
      [
        "installed.unique",
        new Set(installedVersions).size !== installedVersions.length,
      ],
    ] as const;
    const fields: string[] = rejected
      .filter(([, failed]) => failed)
      .map(([field]) => field);
    function rejectIdentity(): never {
      const safeCount = (count: unknown) =>
        typeof count === "number" &&
        Number.isSafeInteger(count) &&
        count >= 0 &&
        count <= 1_000_000
          ? count
          : "invalid";
      const safeVersion = (value: unknown) =>
        typeof value === "string" &&
        value.length <= 100 &&
        /^[A-Za-z0-9][A-Za-z0-9.+_:-]{0,99}$/u.test(value)
          ? value
          : "invalid";
      const canonicalName = formula?.name;
      const installed = formula?.installed;
      const diagnostic = {
        requested: name,
        rejected: fields,
        canonicalName:
          typeof canonicalName === "string" &&
          canonicalName.length <= 100 &&
          /^[a-z0-9][a-z0-9+@._-]{0,99}$/u.test(canonicalName)
            ? canonicalName
            : "invalid",
        formulaCount: safeCount(data?.formulae?.length),
        installedCount: safeCount(installed?.length),
        versions: Array.isArray(installed)
          ? installed.slice(0, 4).map((item) => safeVersion(item?.version))
          : [],
        versionsTruncated: Array.isArray(installed) && installed.length > 4,
        linkedKeg:
          formula?.linked_keg === undefined || formula.linked_keg === null
            ? null
            : safeVersion(formula.linked_keg),
        observationSha256: observed.sha256,
        observationBytes: Buffer.byteLength(observed.stdout, "utf8"),
      };
      throw new Error(
        "Missing or invalid installed Homebrew dependency identity; " +
          JSON.stringify(diagnostic),
      );
    }
    if (!formula || fields.length) rejectIdentity();
    if (
      !Array.isArray(formula.dependencies) ||
      formula.dependencies.length > 64 ||
      formula.dependencies.some(
        (dependency) =>
          typeof dependency !== "string" ||
          !/^[a-z0-9][a-z0-9+@._-]{0,99}$/u.test(dependency) ||
          dependency === pins.tools["darwin-arm64"].formula,
      ) ||
      new Set(formula.dependencies).size !== formula.dependencies.length ||
      typeof formula.license !== "string" ||
      !formula.license.length ||
      formula.license.length > 4096 ||
      [...formula.license].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || (code >= 127 && code <= 159);
      })
    )
      throw new Error(
        "Missing or invalid Homebrew dependency/license metadata",
      );
    if (name === pins.tools["darwin-arm64"].formula) {
      admitBrewFormula(data, true);
      if (
        !Array.isArray(formula.dependencies) ||
        JSON.stringify([...formula.dependencies].sort()) !==
          JSON.stringify([...dependencies].sort())
      )
        throw new Error(
          "Homebrew dependency inventory changed during observation",
        );
    }
    if (installedVersions.length > 1) {
      try {
        const canonicalPath = (path: string) => {
          if (
            typeof path !== "string" ||
            path.length > 4_096 ||
            !posix.isAbsolute(path) ||
            path === "/" ||
            posix.normalize(path) !== path ||
            path.includes("\\") ||
            [...path].some((character) => {
              const code = character.charCodeAt(0);
              return code < 32 || (code >= 127 && code <= 159);
            })
          )
            throw new Error("Invalid canonical Homebrew path");
          return path;
        };
        const cellar = await observation("brew", ["--cellar", name]);
        const prefix = await observation("brew", [
          "--prefix",
          "--installed",
          name,
        ]);
        const cellarPath = canonicalPath(cellar.stdout);
        const prefixPath = canonicalPath(prefix.stdout);
        if (
          posix.basename(cellarPath) !== name ||
          posix.basename(prefixPath) !== name
        )
          throw new Error("Invalid Homebrew formula path");
        const resolvedCellar = canonicalPath(await resolvePath(cellarPath));
        const resolvedPrefix = canonicalPath(await resolvePath(prefixPath));
        if (posix.basename(resolvedCellar) !== name)
          throw new Error("Invalid resolved Homebrew formula");
        const selected = installedVersions.find(
          (candidate) =>
            typeof candidate === "string" &&
            resolvedPrefix === posix.join(resolvedCellar, candidate),
        );
        if (
          !selected ||
          (formula.linked_keg !== null &&
            (!validVersion(formula.linked_keg) ||
              formula.linked_keg !== selected))
        )
          throw new Error("Unproven active Homebrew keg");
        version = selected;
        const selection = {
          name,
          version: selected,
          installedCount: installedVersions.length,
          cellar,
          prefix,
          resolvedCellar,
          resolvedPrefix,
        };
        local.activeKegs.push(selection);
        summary.push(
          `brew-active:${name}:count=${installedVersions.length}:sha256=${qaSha256(JSON.stringify(selection))}`,
        );
      } catch {
        // Filesystem/command errors can include private paths; expose only the
        // bounded identity diagnostic, without the raw error or its cause.
        fields.push("activeKeg");
        rejectIdentity();
      }
    }
    pending.push(...formula.dependencies);
    local.metadata.push({ name, ...observed });
    summary.push(
      `brew:${name}=${version}`,
      `brew-info:${name}:sha256=${observed.sha256}`,
      `brew-license:${name}:sha256=${qaSha256(formula.license)}`,
    );
  }
  for (const name of ["ffmpeg", "ffprobe"]) {
    // This evidence describes a macOS executable even when its fault-control
    // fixture is evaluated on a Windows host.
    const path = posix.join(bin, name);
    const observed = await observation("otool", ["-L", path]);
    const [header, ...libraries] = observed.stdout.split(/\r?\n/u);
    if (
      header !== `${path}:` ||
      libraries.length < 1 ||
      libraries.length > 256 ||
      libraries.some(
        (line) =>
          !/^\s+(?:\/|@(?:rpath|loader_path|executable_path)\/)[^\r\n]+ \(compatibility version \d+(?:\.\d+){0,2}, current version \d+(?:\.\d+){0,2}\)$/u.test(
            line,
          ),
      )
    )
      throw new Error("Missing or invalid otool library observation");
    local.libraries.push({ name, ...observed });
    summary.push(
      `otool:${name}:sha256=${observed.sha256}:libraries=${libraries.length}`,
    );
  }
  return { local, summary };
}
