# Reproducible render QA (D7A)

## 2026-12-27 — process ownership on all three hosts

The render matrix also runs the review and media analysis recovery suites
on Linux, Windows Server 2025 and macOS 26. Previously, the recovery tests
skipped the dead-child cases on macOS and the Windows workflow tested the
platform queries with mocks. Each suite now opens a disposable project while
a real worker holds it, terminates and reaps a separate test worker, and
checks recovery and preserved results. The occupied PID case changes the
reservation token on a live child. It does not force OS-level PID reuse.

The matrix invokes the actual Tauri Node runner in a temporary checkout path
with spaces, Chinese characters and URL delimiters. A recorder checks the
module URL and original arguments before Cargo. This covers the script
entry point on each host. A signed installer still needs its own lifecycle
checks on a clean account.

## 2026-12-27 — macOS 26 ARM64 render checks

The Sequoia leg passed on the final [PR #181 run](https://github.com/bynanci/open-film/actions/runs/52091121186)
after earlier capacity delays. The Darwin job now requests
[`macos-26`](https://github.com/actions/runner-images/blob/main/images/macos/macos-26-arm64-Readme.md).
At review, the published image was `20261215.0569.1` with macOS 26.7.3
and Homebrew 7.0.21. Setup checks the actual ARM64 host and macOS 26 release
family so GitHub can refresh the image. The label cannot guarantee queue time.

The [reviewed Homebrew formula](https://github.com/Homebrew/homebrew-core/blob/cd48aced257a14dcfba6edeace0dad33bd9c8773/Formula/f/ffmpeg-full.rb)
still pins `ffmpeg-full` 9.1_1. On Linux we verified the 25,959,125-byte
`arm64_tahoe` bottle against the formula and its OCI index and manifest.
All 102 runtime dependency names, versions, license conclusions and 47 direct
dependencies matched the [previous Sequoia review](https://github.com/bynanci/open-film/blob/806c8a35bcee727dd36a1496e5ce7395c49bccef/fixtures/render-qa/darwin-ffmpeg-full-review.json).
The bottle digests changed for 99 dependencies. The three inspected ARM64
Mach-O files target macOS 26.0 and retain GPL, version3 and libzimg support.
The filter library contains both `zscale` and `tonemap`.

Each candidate still requires hosted installation, dependency and linkage
checks, both live filter rows, decoded output tests and finishing checks.
This static review only covers the CI tool.

## 2026-12-27 — Noto download recovery

The Windows job `161064522501` for [PR #181](https://github.com/bynanci/open-film/pull/181)
exhausted five attempts with HTTP 503 while fetching Noto Serif CJK TC Regular.
After three transient failures at the original raw URL, the final two attempts
now use GitHub’s Contents API for the same Noto path and commit. This keeps one
set of pins and the existing backoff. The API request is anonymous, rejects
redirects and requires the raw GitHub media type. The original byte ceilings
and SHA-256 checks still apply to every file, including the OFL.

A Linux staging check simulated three HTTP 503 responses per raw URL and
retrieved all four fonts and the license from the live API. All five digests
matched. The [Windows rerun on Server 2022](https://github.com/bynanci/open-film/actions/runs/52091121186)
passed. The hosted job did not need to exercise every retry path.

## 2026-12-27 — Windows Server 2025 checks

Both the x64 render and media recovery checks now explicitly request the
[Windows Server 2025 image](https://github.com/actions/runner-images/blob/main/images/windows/Windows2025-VS2026-Readme.md).
Media recovery also inspects the pinned Koffi and resvg native addons with
the installed MSVC tools before testing media. A separate, manually selected
Windows Server 2022 lane remains available for runtime staging and packaging.
A hosted CI check does not establish clean-machine installation or trust.

## 2026-11-08 — back off repeated pinned-tool service failures

The post-merge Windows Recovery run for main
[`1522879`](https://github.com/bynanci/open-film/commit/1522879b538d7145b1972d721dde78155179592e),
[42476997280](https://github.com/bynanci/open-film/actions/runs/42476997280),
received HTTP 503 twice while staging the hash-pinned FFmpeg asset. Both
attempts stopped before tests. The PR #134 exact-head Windows Recovery passed,
and the post-merge three-platform Render QA run passed, so the evidence points
to an intermittent asset-service response rather than a render assertion.

The previous per-URL budget was two requests with a 250 ms initial delay. The
follow-up retains five bounded attempts and waits 500 ms, 1 s, 2 s, then 4 s
between requests by default. Numeric and date `Retry-After` values remain capped
at ten seconds. Exact URL/origin allowlists, redirect limits, byte ceilings,
SHA-256 admission, and immediate failure for permanent or integrity errors are
unchanged.

The regression was observed red against the prior implementation: three
consecutive HTTP 503 responses exhausted the old two-request budget before the
pinned bytes could be admitted. It passes with the bounded backoff; a persistent
503 still fails after exactly five requests. Focused local evidence is recorded
with [PR #136](https://github.com/bynanci/open-film/pull/136). Exact-head Verify,
Windows Recovery, three-platform Render QA, and DCO remain required before
merge. This change improves CI asset acquisition resilience; it is not installer
or workstation validation.

## 2026-11-08 — retrieve the pinned Windows FFmpeg asset through GitHub API

Windows media-recovery runs for PRs [#132](https://github.com/bynanci/open-film/pull/132)
and [#134](https://github.com/bynanci/open-film/pull/134) failed before running
tests: the GitHub browser-download URL returned HTTP 504. GitHub Release metadata
still reported the exact FFmpeg 9.0.2 asset as uploaded. The official API asset
route
[`GyanD/codexffmpeg` asset `574302090`](https://api.github.com/repos/GyanD/codexffmpeg/releases/assets/574302090)
redirected to the already trusted `release-assets.githubusercontent.com` host.
Streaming the complete asset through that route produced **114,768,076 bytes**
with SHA-256
`60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba`, matching
the existing pin exactly.

The downloader now admits only this exact GitHub API path, sends the required
`application/octet-stream` Accept header, and retains the existing redirect
allowlist, byte ceiling, retry bound and digest check. Tests reject other API
paths before any network request. Tool version, asset bytes, hash and licensing
terms are unchanged. This verifies the API route from this environment; a
successful exact-head Windows media-recovery run is still required and no
installer or workstation acceptance is claimed.

## 2026-11-05 — bounded retry for pinned asset downloads

The post-merge Render QA run for `af31f15b4462ef7224b290c545129c11e3b42361`
failed during pinned-font acquisition, before rendering: the first and third
attempts saw transient connection timeouts on macOS and Linux. The second
`--failed`-only attempt correctly failed closed because it did not contain the
full three-platform report set.

Pinned downloads now make at most two requests per URL hop when fetch or body
streaming reports a network/timeout error, or the server returns HTTP 408, 425,
429, 500, 502, 503 or 504. A numeric or date `Retry-After` is honored up to ten
seconds. Redirect allowlists, byte limits, pinned SHA-256 verification and the
three-hop redirect bound remain in force; partial response bodies are discarded
before retry, and permanent HTTP or integrity failures still stop immediately.

Local verification passed the seven acquisition and evidence suites (134 tests),
the contract suite (1,479 tests), formatting, ESLint and TypeScript/Vue checks.
The first local font-staging attempt could not reach `raw.githubusercontent.com`
without the configured proxy and exhausted the bounded retries. With
`NODE_USE_ENV_PROXY=1`, the same pinned bytes passed admission. The actual
synthetic render suite then passed **1/1** with its receipt under
`/tmp/openfilm-render-qa-download-retry-evidence/`; it records a local, dirty
checkout and `workstationVerified: false`. The exact-head three-platform
pull-request Render QA matrix remains required for merge.

Date: 2026-10-30. Base: `e1255b1a8a83260149211d909cca8c1a50948c6b`.
Branch: `codex/v1-d7a-render-qa`. Source implementation and focused local evidence
are recorded below; three-OS hosted admission, independent final review and
complete exact-head merge gates remain pending. Stable version remains 0.4.0.

## Implemented contract

One [text provenance manifest](https://github.com/bynanci/open-film/blob/main/fixtures/render-qa/toolchain.json)
owns the existing Windows FFmpeg9/Noto pins, immutable Noto source commit and
complete OFL hash, plus reviewed Ubuntu package and macOS bottle metadata.
`scripts/ci/setup-render-qa.ts` is the shared acquisition entry point. Windows
recovery reuses it; its complete existing regression/browser selection remains.
Downloaded bytes are bounded and checked before extraction/installation. ZIP
paths, special files, case collisions and duplicate entries are rejected.

`OPENFILM_TEST_FONT_ROOT` names an explicit canonical absolute directory containing
four exact CJK TC Sans/Serif Regular/Bold OTFs and the full OFL. The helper hashes
all five files, rejects aliases/symlinks/extra or substituted files and performs
no system-font fallback. D5B accepted the `readPinnedTestFonts()` interface.
The pinned fonts are local test inputs; no font or executable is committed or
uploaded. The existing first-party license/NOTICE and third-party terms remain.

`render-qa-policy.ts` preserves separate units and comparators: PhotoDepth mean
RGB error is **<12**, edge/alpha errors **<=8**, film-look decoded error **<=3**,
its stricter lossless/black samples **<=1**, cut-desk channel error **<=12**,
primary amplitude error **<0.006**, overlay **<0.004**, absent tone **<0.003**.
Precision0/1/3/6 matches the pinned Vitest5.0.3 matcher. Original legacy onset
multiplication and peak-offset arithmetic are retained while their limits come
from the policy. Impossible negative absolute errors and RGB errors above 255 are
invalid measurements, not successful negative controls. The high-detail glyph
rule **<=8/255** has its own ID and does not alter standard-quality assertions.

The dedicated focused suite owns explicit tool/font prerequisites and is outside
the root test include patterns. Existing full tests stay in their original lanes.
It generates a six-second rational-rate H.264/AAC composition, independent PTS/RGB/
tone expectations, a lossless PCM diagnostic, PhotoDepth source/mask/background
and four real title rasters. It observes **117 distinct required samples** and
**10 named deliberate failures**, binding **17 actual output hashes** to their
logical identities. It never compares encoded MP4 hashes between operating systems.
Every `source.<id>` measurement's actual and expected hashes must match that
source's inventory digest. Source/font substitution failures must match their
encoded output receipt, with the original output-inventory and expected-baseline
joins preserved. Decoded-lossless hashes remain in their separate decoded-byte
domain; they are never equated with encoded output hashes.

## Observed local evidence

The actual local host is Debian 13 x64, Node 24.19.0, pnpm 11.19.0 and system
FFmpeg/FFprobe 7.1.5-0+deb13u1, with GPL/shared configuration. These are local
observations, not the proposed hosted pins or a native distribution review.
The receipt records `scope: local-observation`, its actual candidate/dirty state,
tool/configuration hashes and `workstationVerified: false`; it cannot pass the
hosted admission validator.

- Offline frozen installation reused 201 packages and downloaded 0.
- The actual four immutable Noto font downloads and OFL passed admission.
  Local direct Node fetch was refused by the workspace network configuration;
  `NODE_USE_ENV_PROXY=1` admitted the same pinned bytes through the existing proxy.
- Before extraction, the six existing renderer files passed **39/39** in 55.91s.
  The same files after policy extraction plus policy boundary cases passed
  **68/68** in 44.87s. Existing fixtures, samples and thresholds were retained.
- The source/acquisition/font/ZIP/bin unit cases and later report/CI cases have
  separate RED→GREEN logs in the ignored execution ledger. No full Vitest suite,
  native benchmark or browser/server run was executed in this worktree.
- The first actual suite detected seven intended output failures, then failed
  because Serif Regular at 28px contained no opaque flat 2×2 sample. Diagnostics
  found flat samples for all four faces at 48px; that fixture size was selected
  before examining encoded errors. The unchanged high-detail limit then passed
  with observed maximum channel errors **0/2/4/0** for Sans Regular/Bold and
  Serif Regular/Bold respectively. No threshold or output-dependent sample
  selection was introduced.
- Final targeted verification passed **13 files / 127 tests** in 121.41s,
  followed by the actual-output suite **1/1** in 8.09s. Project lint,
  TypeScript/Vue and formatting passed. Documentation validation reported 10
  README locale sets and 125 English reference mirrors. Actual test discovery
  partitioned 335 root files into 49 contract + 286 media files with exact,
  disjoint coverage; the new dedicated render suite has its separate owner.
- The final review's evidence consistency mutations first reproduced 11 accepted
  contradictions, then failed closed after the joins were added. Final focused
  verification passed **7 files / 122 tests**, including all seven source
  identities, substitution/aggregate mutations and synthetic macOS dependency
  observations. TypeScript/Vue, changed-file ESLint and formatting also passed.
  macOS command fixtures are synthetic and do not represent a macOS execution.
- The complete actual suite passed, including a repeat through
  `pnpm test:render-qa` in 9.85s. It retains every failed measurement's actual value,
  unit and comparator, and verifies that a matching valid sample passed first.

Representative actual failed observations:

| Deliberate change                                     | Observed failed value                 | Preserved acceptance    |
| ----------------------------------------------------- | ------------------------------------- | ----------------------- |
| One frame of decoded audio delay                      | Old tone amplitude 0.012461           | <0.003                  |
| Re-encoded half primary gain                          | Absolute amplitude error 0.026121     | <0.006                  |
| Re-encoded half overlay gain                          | Absolute amplitude error 0.016588     | <0.004                  |
| Added previously absent tone                          | Amplitude0.124482                     | <0.003                  |
| Re-encoded black video                                | Channel error 255                     | <=12                    |
| Dropped decoded frame                                 | 179 frames                            | Exactly 180             |
| Re-encoded black PhotoDepth output                    | Mean RGB error 86.014132              | <12                     |
| Font substitution/source mutation/lossless PNG change | Different actual hashes/decoded bytes | Exact matching identity |

The negative timing/audio/pixel cases use genuinely decodeable changed output.
A failed decoder, missing data, invalid units or a perturbation that stayed within
the limit cannot be counted as an observed negative. Temporary media and font
copies are removed even on failure. Only bounded, path-free numerical JSON remains.

## Original hosted workflow and remaining gates

`Render QA` adds `ubuntu-24.04` x64, `windows-2022` x64 and `macos-15` ARM64,
with fail-fast disabled and no PR/push path bypass. Node 24.14.0, pnpm 11.11.0 and
frozen dependencies are selected. Linux receives an isolated FFmpeg/FFprobe bin
so its selected Node cannot be shadowed by prepending all of `/usr/bin`.
macOS 14 is being retired; the new job checks actual macOS 15 ARM64 identity.

The Ubuntu 6.1.1 package and Homebrew 9.0.2_1 ARM64 Sequoia bottle have fixed source
metadata/digests. **Their installation and execution on the selected hosted
images are not validated by local schema tests.** macOS must actually admit and
execute the pinned bottle on ARM64. Unavailable/changed packages or unsupported
Homebrew admission fail; there is no alternate-version or source-build fallback.
Shared library versions are recorded, not claimed to be a portable runtime closure.
The macOS setup now requires `brew info --json=v2` for FFmpeg and its declared
installed formula dependencies, plus `otool -L` for both selected executables.
It retains raw metadata/library observations and their hashes only in the local
setup root. Published receipts contain validated dependency names/versions,
observation digests and library counts, without local paths. Each command has a
30-second/256 KiB bound, with at most 64 dependencies and 4 MiB total observations.
Missing commands, malformed or changing inventories, and absent installed
metadata fail admission. Actual hosted macOS observation remains pending.

The always-evaluated `render-qa-complete` rejects missing, duplicated, stale,
failed, cancelled or skipped prerequisites/reports. It requires all three reports
from one candidate, run and attempt, current manifest/policy hashes, admitted versus
executed tool identity, every required sample/output/control and four exact fonts.
It recomputes positive and negative comparisons rather than trusting passed flags.
Artifacts contain only JSON, retained 7 days. To retry hosted admission, rerun the
whole workflow: mixing successful reports from earlier attempts is rejected.

The full Verify/browser/native workflow is unchanged; its merge gate remains
mandatory. This additional check is included in the coordinator's merge decision;
repository protection settings are not changed by this source PR. Existing hosted
Windows 121+13 and Linux 23 Rust+2 archive results are prior automated evidence, not a
completed D7A three-OS matrix run. Actual hosted run IDs and final review belong
to the candidate PR once available.

Physical Windows 10/popopc/macOS, Resolve/NLE finishing, private-film aesthetics,
real listening, 4K/GPU, display and long-session measurements remain open.
[Native installer requirements](native-installer.md) also remain separate:
audited runtime/sidecars, complete notice/SBOM closure, signing/notarization and
clean-machine install/upgrade/manual rollback/uninstall observations. The GLib
backport proposal is a separate D7B direction and has not changed dependencies,
advisory results or installer admission here.

## 2026-10-30 — complete finishing stack and separate three-OS selection

Merge `690997a` integrates reviewed C `dc3f7ae` and its fixed D8/A/B/latest
repaired documentation parents into reviewed D7A `6c4fac3`. The shared four-font
helper remains byte-identical to `11595f33`; the shared metric implementation
retains D7's reviewed diagnostic payload/domain checks. Rule definitions,
operators, limits, all 117 representative samples, 10 controls, 17 output IDs,
strict source/output/identity joins and current macOS dependency observations
are unchanged. The root Verify/browser/native gates and new contribution,
locale/governance and research files are preserved.

The coordinator approved a separate finishing selection after tool/font
admission: `photo-easing.test.ts`, `photo-ambient.test.ts`,
`bilingual-title-finishing.test.ts`, `primary-color.test.ts`, and
`photo-primary-local-look.test.ts` under `packages/render/tests/`. It supplements
the existing representatives and does not invent receipt metrics or widen limits.
The runner invokes installed Vitest with one worker, `--retry=0`,
`--allowOnly=false` and a raw JSON report. It rejects missing/duplicate/foreign
files, empty result lists, failed/pending/skipped/todo cases, contradictory
counters, failure details, stale timing and changed checkout/font/tool identity.
All five reviewed files execute actual media assertions without capability-return
bypasses. Raw reports/logs are bounded and retained locally; only a bounded
path-free summary is uploaded under a separate `finishing-qa` artifact name.
The existing aggregate retains its original three-report inventory and requires
full matrix success, including this additional step. No stdout count is a gate.

Source checkpoint `d336c78` passed the eight-file / 144-test focused QA batch,
including 22 finishing selection/workflow/report regressions. A permissive report
scaffold first failed 20 of those boundaries; the complete implementation passes
all cases. Current TypeScript/Vue, scoped ESLint, repository formatting and 134
English documentation mirrors pass. An initial caught-error lint requirement was
corrected by preserving the underlying cause; bounded raw output stays local.

Actual clean local execution at `d336c78` passed `pnpm test:render-qa` with the
unchanged 117 measurements / 10 observed negative controls / 17 encoded hashes,
plus the new finishing runner with exactly five files / 19 passed cases, zero
failed/pending/todo results and all four verified faces. Both reports record
`workingTreeDirty=false`, `scope=local-observation` and
`workstationVerified=false`. Local tools remain Node24.19.0/pnpm11.19.0 and
FFmpeg/FFprobe7.1.5 on Linux x64. The new raw report SHA-256 is
`21653014fbdc2eaada997c023b37b27cc5423140ed08b17af9f0d8172c1c9666`.
Evidence is isolated under `/tmp/openfilm-finishing-integration/` in
`D7-core-clean-d336/` and `D7-finishing-clean-d336/`; earlier receipts retain
their original candidate identities. Actual Ubuntu/Windows/macOS admission,
execution and aggregation remain unrun until the parent publishes real CI.
No complete suite, native benchmark, hardware/NLE or release claim follows.

## 2026-10-30 — avoid duplicate feature-branch render matrices

The finishing integration retains every pull-request, main-push and explicit
manual Render QA run. A source regression reproduced one failure because the
new matrix also ran on every feature-branch push, duplicating the same PR's
three-OS work. Its push trigger now matches Verify's main-only push policy; no
file-path exclusions or required matrix jobs were introduced or removed.
The intended RED was 1 failed / 16 passed. Both changed gate suites then passed
39 tests / two files; scoped formatting and ESLint pass. Earlier exact-clean
2528118 media receipts remain identified by that checkpoint; this trigger-only
follow-up changes no renderer, metric, tool/font pin or media assertion. Actual
current-candidate hosted runs remain required before merge.

## 2026-10-30 — first actual macOS tool-admission result

PR78 head `29ac4010b37a057f705bc7adc0dd181a8f002b7d` started the actual
three-OS workflow41085354644. macOS job124164958496 failed before rendering:
Homebrew parsed the verified cache archive path passed to `brew install` as a
formula name. No macOS render, finishing or workstation result was produced.
The required missing-artifact failures remain visible; they are not ignored.

The install now names the already admitted `ffmpeg` formula with
`--force-bottle`. Formula/version/bottle metadata admission still occurs both
before and after installation; the cached bottle SHA is also checked again
after installation, and actual executable/configuration/dependency observations
remain mandatory. Auto-update remains disabled by the workflow. No version,
bottle/font hash or metric limit changed. A focused command regression failed
1/22 before the fix; the tool/aggregate/finishing suites then passed61tests in
three files. Scoped ESLint and formatting pass. Linux-only source tests do not
validate Homebrew execution: the next exact-head hosted macOS run must pass.

## 2026-10-30 — macOS observation fixtures on Windows

The first real Windows matrix job124164958041 failed one of123 acquisition
controls before rendering: the macOS observation helper used the host-native
path join on its explicitly macOS `/opt/homebrew` input, producing backslashes
inside the Windows-run fixture. The helper now joins this macOS-only executable
path with POSIX semantics. The existing exact otool argument assertions remain
unchanged, as do Linux staging and actual Windows tool paths. Both local tool
suites pass23tests; scoped ESLint and formatting pass. These Linux results do
not replace a fresh Windows matrix run or claim real macOS linkage execution.

## 2026-10-30 — actual matrix failure diagnostics

At head `5b1abaa1daf9d7a029ae40dac1e059149c61d849`, RenderQA41095794739
passes the actual pinned Linux core117measurements/10negative-controls/17outputs
and separate5files19finishing cases. Windows passes acquisition, unit controls
and its core output/decoded-negative-control step, but the independent finishing
child exits nonzero. Its raw JSON/log remain runner-local; the old runner threw
before writing a public summary, so the failed subcase cannot yet be identified.
The macOS runner is queued at this observation. No Windows finishing pass or
causal repair is inferred from the Linux result.

The diagnostic-only correction preserves the nonzero child/gate result and
original successful-report validator. A failed child now emits a separate
`openfilm.render-qa-finishing-failure` summary with `complete:false`, candidate/run/
platform identity, bounded raw-report hash, known repository test paths, assertion
indices, known failure categories and numeric comparisons/source coordinates.
Arbitrary names, messages, stacks and absolute/private paths stay local. Missing
or malformed JSON yields unavailable diagnostics and still fails. No failed
summary is accepted as all-passed evidence; no retry, assertion or metric changes.

Two missing-function RED cases became GREEN; current pure selection/CI tests
pass42cases/2files, root TypeScript, changed ESLint/format/diff checks pass.
ANSI Windows stack/private-text controls verify only fixed fields escape. Fresh
scoped review and a new actual matrix remain required. This correction improves
diagnosability; it does not fix the unidentified Windows finishing failure.

### 2026-10-30 — bounded diagnostic review corrections

Fresh scoped review ofc4fdb0a found two diagnostic usability issues: actual
media-process failures use `ffmpeg exited N`, and one valid error larger than64KiB
erased all safe failure facts despite a4MiB raw-report cap. Both controls first
failed. The diagnostic extractor now recognizes the actual process prefix and
reads bounded prefix/suffix windows of large messages, marking truncation while
retaining safe file/index/category/coordinates and subsequent failures. No raw
message is published. A known length-assertion category records exact missing
sample counts. Current46pure tests/2files, rootTypeScript, changed ESLint and
format/diff pass. The original successful-report validator and nonzero outcome
remain unchanged. No actual-media pass is inferred from this reporting fix.

Actual new matrix41098660221 identifies Windows easing sample-count and
three combined-photo cases, plus macOS raw-ambient exactRGB, easing count and
two HDR renders. AllthreeOS core117/10/17steps andLinux separate19cases pass.
The newly retained failed summaries identify the concrete subcases; the full
Windows/macOS finishing/aggregate gates remain failed pending causal repairs.

## 2026-10-30 — finishing portability and HDR tool admission

Actual run `41098660221` at `c4fdb0a` retained complete core reports on all three
platforms: 117 measurements, 10 observed negative controls and 17 output hashes.
Linux also passed the separate five-file/19-case finishing selection. Windows
failed the easing sample count and three local-look fixtures; macOS failed the
easing count, exact ambient RGB witness and both HDR chart cases. Those original
receipts remain historical evidence for their own source and tool identities.

The corrections preserve the finishing selection, metrics, exact comparisons,
source hashes, endpoints, 257 easing samples and `5.1e-7` easing bound:

- Local-look fixtures now use decoded native paths through `localPath` for both
  pixel reads and source hashing. Generated Unicode/space/`#` filenames exposed
  all three old URL-pathname failures on Linux before the correction.
- Easing observations accept bare decimal print lines and FFmpeg 9's exact
  evaluator prefix. Input is trimmed before evaluation, repeated lines remain
  visible, and progress statistics are disabled. The old parser observed zero
  FFmpeg 9 samples; enabling repeated logs without the input trim exposed 258
  evaluations. The corrected private Linux FFmpeg 9 probe produced exactly 257
  samples for each of six curves, with maximum error below `5.0e-7`.
- The ambient fixture explicitly starts in RGB. Its new input witness first
  failed with `[47,80,144]` instead of declared `#305090` / `[48,80,144]` through
  the old implicit YUV conversion. The original dim oracle `[26,44,79]` is
  unchanged. This changes synthetic fixture bytes; old source/output hashes are
  not relabeled as results for the new fixture.

The admitted macOS `ffmpeg` 9.0.2_1 bottle lacks `zscale`. The replacement is the
official `ffmpeg-full` 9.0.2_1 ARM64 Sequoia bottle, with the same FFmpeg source
version and a distinct package identity. Its curated formula commit is
`ecffce861d0041acf03d80c0544c4acead05b052`; formula SHA-256 is
`2cc3ffea0ad8bc1c135e3506717207d82f07fe242672dd4403ce41081ba55a8a`, bottle SHA-256 is
`ace8d43d3be69e4a2b1203ad584970f63a39eb38e4f842b224991a27f126573c`, and the exact OCI
manifest SHA-256 is `889312d5673d64fd1e560c221cc98566aaed92f786c14d022c60632c32cdecf2`.

`fixtures/render-qa/darwin-ffmpeg-full-review.json` retains the static review:
official source/formula/manifest/bottle and included license hashes, ARM64/macOS
15.0 headers, build flags including `libzimg`, filter names, relocation metadata,
and all 102 build dependency versions, bottle digests and upstream SBOM license
conclusions (47 direct dependencies). The reviewed recipe and manifest-source
recipe match the bottle's embedded recipe after generated bottle blocks are
removed. This is static inspection on Linux, with no macOS execution or runtime
redistribution approval inferred.

Hosted admission now requires actual `zscale` and `tonemap` video-filter rows,
retains the bounded raw listing locally and publishes its hash plus the observed
required rows. macOS observations follow the bounded recursive Homebrew graph
and retain actual installed versions, metadata/license hashes and executable
linkage. Missing filters or dependency/license observations fail admission;
there is no fallback or HDR skip. Host, architecture, source, version, formula,
package-hash and installed-bottle checks remain in place.

Local Linux verification passes seven acquisition/unit files (129 tests), the
unchanged five finishing files (19 tests), and the two easing tests with a private
Linux FFmpeg 9 build. Root TypeScript, scoped lint and changed-file formatting
are checked separately. Fresh hosted Windows/macOS finishing and actual macOS
`ffmpeg-full` installation, filter admission and relocation remain required.

## Verified feature integration — 2026-10-30

PR76 head285f9f6 merged asd36e365; PR77 head1dbef72 merged as32fd485;
PR78 headfff6270 merged as6cdaa4f. Complete required exact-head checks passed:
D8 Verify41101731351/Windows41101730365; D5C Verify41107934835/Windows41107934842;
D7A Verify41108548204/Windows41108548389/RenderQA41108548084/security41108548133.
Allfour browser shards passed on each corresponding candidate. D7A threeactual
OS targets and aggregate passed117measurements/10decodedcontrols/17outputs plus
19finishingcases perOS. Actual merge trees were checked against their reviewed
head trees before each merge; local user work was preserved.

Post-merge main6cdaa4f gates are separate and running. No formal stable release,
installer/source-admission, physical workstation, hardware/Resolve/4K or listening
verification is implied. Historical failure/diagnostic records above remain
intact; the old Windows font observation is not called a causal fix.

## macOS CI tool admission refresh — 2026-11-17

PR #168 head `ef46b08086fb080a1b8f11ca4a52d302a297aefe`, Render QA run
`44073895574`, stopped at macOS tool admission before any output or finishing
checks ran. The retained `ffmpeg-full` pin was `9.0.2_1`, while the official
public Homebrew metadata had advanced to `9.0.2_3`. The exact identity check
refused the runner input. Its raw metadata was not retained, so the particular
rejected field is unknown. Missing-artifact upload errors were secondary; this
run provides no macOS rendering result.

The CI-only refresh retains FFmpeg **9.0.2**, its source URL and SHA-256, the
ARM64 Sequoia platform, exact admission, maximum download size, license checks
and required `zscale` / `tonemap` filters. Homebrew revisions 2 and 3 rebuild
against JPEG XL 0.13.0 and ggml 1.0.0. The reviewed formula differs from revision 1
only in the revision and bottle digests, plus `deny_network_access!`; its FFmpeg
configure flags remain unchanged.

The new official formula commit is
`129d0424414469583477054264c980ed7131c9e7`, with SHA-256
`8d8bf3817e76df43e02c1028666c87bf71220edc19357e88645fab47fab52894`.
The downloaded ARM64 Sequoia bottle is 24,272,752 bytes and hashes to
`64d139fb62d60e85fd92874bbc63a147db212c9db4658e08ca8ec538ef8059f5`.
Its exact OCI manifest is 111,868 bytes, SHA-256
`9e342a981161284a92efd02c4d7dc7bfa9947091718bbc1a13e157032bfe0b86`.

Static inspection on Linux independently hashed the complete bottle and selected
Mach-O files. Both the reviewed formula and manifest build recipe match the
embedded recipe after removing generated bottle blocks. Selected binaries remain
ARM64 with macOS 15.0 minimum and SDK 15.4; `libavfilter` contains the exact
`zscale` and `tonemap` names. All five retained license-text hashes are unchanged,
including GPL v3; all 102 build dependencies (47 direct) retain their exact
versions, bottle digests and upstream SBOM license conclusions in
`fixtures/render-qa/darwin-ffmpeg-full-review.json`. The replaced revision and
original replacement are recorded as historical identities rather than relabeled
as new observations.

A focused regression rejects the complete historical revision-1 identity, and a
static consistency check binds the active pin to the reviewed formula, bottle,
manifest and dependency inventory. The new tests failed before the pin refresh.
Actual macOS execution, dependency relocation, filter admission, decoded output
and finishing remain required on the new exact candidate SHA. No macOS binary
was executed during the Linux inspection; this review provides no runtime
redistribution, workstation, Resolve, signing or release approval. Future live
Homebrew drift must continue to fail admission until separately reviewed.

### Job-private Homebrew metadata cache and bounded diagnostics

The next candidate, `4ce58612bb9a568a3311d66da4faa0132eeb4719`, failed the first
formula admission again in run `44075686105`, before bottle fetch, installation
or rendering. A fresh independent public API read still matched the reviewed
`9.0.2_3` revision, formula and bottle hashes. Neither failed runner retained its
`brew info` JSON, so no specific observed stale revision is claimed.

[Homebrew 7.0.13's `fetch_api_files!`](https://github.com/Homebrew/brew/blob/7.0.13/Library/Homebrew/api.rb#L232)
sets the metadata
staleness interval to `nil` when `HOMEBREW_NO_AUTO_UPDATE` is enabled;
`skip_download?` reuses an existing nonempty cache when that interval is `nil`.
An inherited runner-image API cache is therefore a strong explanation to test,
not an established observation of this runner's rejected fields.

The Render QA admission step now sets `HOMEBREW_CACHE` to a job-private directory
named `openfilm-render-qa-homebrew` under the runner's temporary directory
(`runner.temp`). Missing metadata is acquired there, with `HOMEBREW_NO_AUTO_UPDATE`
and every exact version, formula, bottle,
license, installed-identity and filter check preserved. No global cache is
deleted, no `brew update` runs, and no alternate-version fallback is allowed.
Admission failures identify rejected field names and only bounded, canonical
expected/observed stable version, revision and bottle digest. Malformed values
become `invalid`; raw JSON, local paths, oversized strings and control sequences
never enter the diagnostic. The `runner.temp` expression is scoped to that step's
environment, where GitHub permits the runner context; it is not in job-level
`env`. A regression rejects that invalid job-level placement.

Focused regressions first failed with the old workflow and diagnostic. They
cover the isolated cache setting, changed revision diagnostics, null/malformed
metadata and 50,000-character values containing ANSI, newline and log-command
payloads. Actual acquisition and rendering on the new exact hosted macOS head
remain the acceptance gate; the cache hypothesis must be revised if its bounded
observations show another cause. Linux inspection is not macOS or Resolve
execution.

The final local acquisition/accounting/limiter control selection passed **9 files
/ 175 tests**. Workflow syntax and context validation also passed with the
official actionlint 1.7.7 Linux artifact, checked against its published checksum
`023070a287cd8cccd71515fedc843f1985bf96c436b7effaecce67290e7e0757`; this
was a local workflow check, not a hosted macOS execution.

### Observed coinstalled dependencies and active-keg identity

The second diagnostic attempt at `08aa5bb9` reached a real macOS runner and
reported `p11-kit`: installed `0.26.5` and `0.26.6`, linked keg `0.26.6`,
observation SHA-256
`ae3f277eaad4a2614a7810049247f54e18fe2c620fea300e31400e14f46f2718`
(5,064 bytes). PR head `8398f301` independently reported `harfbuzz`: installed
`15.0.0_1` and `15.1.0`, linked `15.1.0`, observation SHA-256
`b5d3148d66fd5c30791e3b2f6d7735eaf7fd63ba77f023d29a72c38327d08c30`
(15,989 bytes). Both failed only the former singleton-dependency assumption.
Older kegs were retained under the existing no-cleanup policy.

Dependency observation now allows 1–16 canonical, unique installed versions.
A singleton retains its existing behavior. Multiple versions require
`brew --cellar <name>` and `brew --prefix --installed <name>`, followed by real
filesystem resolution. The selected opt target must be exactly one immediate
version child of that canonical formula Cellar. List order does not select the
version. A non-null linked keg must agree; missing or malformed linked metadata
is rejected. An explicit null for a keg-only formula still needs the same opt
proof. The root `ffmpeg-full` remains the exact reviewed singleton.

Wrong formula roots, escaping or noncanonical paths, unavailable opt links,
unknown or duplicate versions and linked-keg disagreement fail admission.
Raw selection paths remain only in the private local observations. Published
receipts retain the selected version and a bounded selection hash/count entry;
all entries stay within the existing 300-character limit. Metadata/license,
recursive inventory bounds, tool/font hashes, HDR filters and output checks
remain required. This observes the active Homebrew keg, not a complete dyld
loaded-library closure or runtime redistribution approval.

New positive cases first failed against the singleton rule, then passed after
the filesystem proof was implemented. Local acquisition/accounting/limiter
controls passed 9 files / 201 tests, including both observed version orderings,
revision suffixes, keg-only and malformed/path/error cases. A separate Linux
real-symlink probe exercised the default resolver and rejected an escaping or
missing opt target; it records `macOSExecuted: false`. TypeScript/Vue, scoped
ESLint and formatting passed. The new exact PR head must still execute the
complete macOS admission and render suites before integration.

## macOS render QA tool review — 2026-12-26

The [macOS run for PR 177](https://github.com/bynanci/open-film/actions/runs/51949984645/job/160619512717)
observed a new ARM64 bottle with revision 1 and SHA-256 starting
`48297ed1575a`. The 9.0.2_3 pin correctly stopped installation. The diagnostic
also dropped the upstream two-component version. All three stages now read
`9.1` as published, including the hosted evidence validator. An admission
for `9.1` rejects `9.10`, `9.1.0` and a different package revision.

The [static review](https://github.com/bynanci/open-film/blob/806c8a35bcee727dd36a1496e5ce7395c49bccef/fixtures/render-qa/darwin-ffmpeg-full-review.json)
records Homebrew `ffmpeg-full` 9.1_1 for macOS 15 ARM64. On Linux we matched
the formula checksum to Homebrew metadata, the registry index to the formula,
the Sequoia manifest to the index and the 26,216,794-byte bottle to both the
manifest and formula. The build and review recipes matched the embedded one
after removing the generated bottle blocks. The manifest SBOM supplied 102
runtime dependency identities, including 47 direct dependencies. Each matched
the build inventory by package name and version. The review records the new
upstream LICENSE.md hash and the unchanged GPL and LGPL texts.

The unrelocated ffmpeg, ffprobe and libavfilter binaries target macOS 15 and
retain GPL, version3 and libzimg support. The filter library contains both
zscale and tonemap. This static inventory concerns the CI test tool only.
Hosted macOS still has to measure actual installed dependencies, linkage,
executable identities and decoded output on each candidate. Installer
redistribution remains subject to the separate release review.

### Windows release asset availability — 2026-12-26

[Windows recovery](https://github.com/bynanci/open-film/actions/runs/51949984600/job/160619512177)
received HTTP 403 during FFmpeg acquisition while the parallel Windows render
job passed. The public release link for GitHub asset 574302090 returned
114,768,076 bytes matching the existing SHA-256. An initial 403 at that exact
API URL now permits one switch to its official download link within the original
redirect limit. No credential is needed. Other denials and all hash, size and
origin failures remain terminal.
