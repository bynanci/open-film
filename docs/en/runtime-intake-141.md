# Runtime intake and target staging — issue 141

## npm registry evidence on 2026-12-28

The [registry snapshot](https://github.com/bynanci/open-film/blob/main/docs/evidence/runtime-intake-141/npm-registry-2026-12-28.json)
and [archive check](https://github.com/bynanci/open-film/blob/main/docs/evidence/runtime-intake-141/npm-signatures-2026-12-28.json)
cover the resvg-js wrapper, four resvg-js addons and four Koffi addons for
Windows and macOS. All nine tarballs matched the lock at
[2fb0d5ec](https://github.com/bynanci/open-film/blob/2fb0d5ec863543324f7829d1ebb89137c7c2a768/pnpm-lock.yaml).
All 13 signatures matched the registry's signed name, version and integrity
tuples using the public keys also listed in
[Corepack 0.31.0](https://github.com/nodejs/corepack/blob/v0.31.0/config.json).

**Five packages remain flagged.** The resvg-js key expired on 2025-01-29.
The date in registry metadata cannot establish a trusted signing time. Each
Koffi archive has two signatures from one key, so there is only one signer.
No package had a build attestation in its registry metadata. The observations
leave the wrapper build lock, licenses, SPDX and independent review open.

Run the offline check from the repository root with the historical lock.
It uses the exact layout of the retained pnpm 12 lock documents. It reads
the signed fields and reports `archivesChecked: false` unless you supply the
actual files. For a byte check append the directory containing the eight addon
tarballs and the directory containing the wrapper tarball. Use the original
filenames recorded in the snapshot. No code from the archives is loaded.

```sh
node scripts/native/check-addon-signatures.mjs docs/evidence/runtime-intake-141/npm-registry-2026-12-28.json pnpm-lock.yaml
```

This snapshot returns 1 because of the expired key. A mismatched or missing
required input returns 2. The output never grants distribution approval.

## Component checks on 2026-12-27

[Input digests and controls](https://github.com/bynanci/open-film/blob/main/docs/evidence/runtime-intake-141/2026-12-27.json)
record a Linux inspection of the Windows and macOS x64 and ARM64 archives
for Node 26.15.1 (module ABI 147), Koffi 3.5.1 and resvg 2.6.2. Each binary
passed its architecture check and failed the opposite one. The source
archive and the four Node packages have matching LICENSE contents after
normalizing Windows line endings. Node bundles third-party software whose
notices still require independent review.

For Windows x64 and macOS ARM64 the pinned FFmpeg, FFprobe and Noto Sans
CJK TC files also passed the eight-file intake check. Altering the Node
version or media executable hash failed as expected. The Windows package is
Gyan 9.0.2. The Apple Silicon package is the Homebrew 9.1_1 Tahoe bottle.
Both are CI inputs. Intel macOS and Windows ARM64 have only the three binary
checks. Windows ARM64 has no dispatch lane.

The manual workflows accept Windows Server 2022 and 2025 on x64, macOS
15 and 26 on Apple Silicon and both corresponding Intel labels. The installer
also accepts Ubuntu 24.04 x64. The dispatch check compares the runner label,
GitHub OS and architecture, Node platform and architecture before staging.
The [installer guide](native-installer.md) describes deployment and linkage.

The inventory contains no installer, signed-byte receipt, independent
review, target launch, redistribution approval or runtime SPDX. These
checks leave [#141](https://github.com/bynanci/open-film/issues/141) open.

### resvg-js 2.6.2 source comparison

The [source observations](https://github.com/bynanci/open-film/blob/main/docs/evidence/runtime-intake-141/resvg-2.6.2.json)
rule out the [renderer’s standalone Cargo.lock](https://github.com/zimond/resvg/blob/3495d8705b302d6d266748516973606ca9657906/Cargo.lock)
as the addon's build lock. The [npm wrapper](https://github.com/thx/resvg-js/tree/9ca058462ac529120c8cc84ddcd6fef644cc5406)
has no Cargo.lock. Its Cargo.toml requires exactly `png 0.17.5`. The standalone
lock lists 0.17.8 and lacks the wrapper package `resvg-js 1.0.0`.

All four npm addons have the wrapper's registry gitHead. Their embedded Rust
source paths identify 47 distinct crate name/version pairs on each Mac and 49
on each Windows target. Only Windows shows `anstyle-parse 0.2.3` and
`napi-sys 2.3.0`. Across the union of 49, the standalone lock matches 14
registry versions and checksums. Another 16 pairs have different versions
and 19 have no entry under that name. Each checksum was compared between
the crates.io version API and sparse index. Both mark `bytemuck 1.15.0` as
yanked. Registry metadata does not verify source archive contents or explain
the reason for a yank.

The [workflow](https://github.com/thx/resvg-js/blob/9ca058462ac529120c8cc84ddcd6fef644cc5406/.github/workflows/CI.yaml)
selects Rust nightly 2023-12-11. The official manifest's compiler commit
matches the Rust library path prefix in each addon. Each also references five
renderer modules under checkout prefix `3495d87`. The Windows static CRT
flags in `.cargo/config.toml` cover x64 and i686 only. The declared woff2
patch follows a moving branch whose observed tip postdates the npm releases.
The wrapper's woff2 import and decode call are gated by `wasm32`. Resolve the
historical build graph before attributing any native contribution.

Use Python 3.11 or newer with the four original npm archives named
`resvg-js-{darwin-arm64,darwin-x64,win32-arm64-msvc,win32-x64-msvc}-2.6.2.tgz`
in one directory. The offline check verifies the frozen archive and native
member digests before reading path markers. Exit 1 reports conflicts, including
the standalone lock above. Exit 2 indicates invalid inputs. Exit 0 means only
that the available observations did not contradict the supplied lock.

```sh
python3 -I -B scripts/native/compare-resvg-lock.py /path/to/archives /path/to/Cargo.lock
python3 -I -B scripts/native/test-compare-resvg-lock.py
```

A path can survive optimization or disappear from the binary. Obtain the actual
build lock, feature graph, native/static inputs including the allocator and
compiler runtime, build records and corresponding source for the shipped
artifacts. The core npm MPL-2.0 text matches the wrapper LICENSE. The four
addon archives omit a full license file. Each still needs reviewed
`dependencyLicenses`, artifact-bound source disclosure and complete license
receipts. This comparison cannot authorize staging or publication.

## Historical intake on 2026-11-11

Status on 2026-11-11: **partial delivery; runtime distribution remains blocked**.
The checked-in [upstream evidence](https://github.com/bynanci/open-film/blob/9f4abb8de6f8f20b080c59dd50f1cd64af9dc2d5/docs/evidence/runtime-intake-141/upstream-evidence.json)
records actual bytes fetched over HTTPS and inspected without executing payloads.
It is an intake inventory, not an SPDX distribution document, independent license
approval, or target execution receipt. No runtime artifact/run ID or independently
reviewed runtime-manifest digest exists from this work.

## Observed inputs

| Component                             | Actual evidence retained                                                                                                                                                                                  | Remaining review                                                                                                                                                                                             |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node 24.14.0, Windows x64             | Official ZIP and `node.exe`, full bundled LICENSE, SHA-256 matched to official SHASUMS                                                                                                                    | Release signature validation; Windows build/OS baseline and target execution                                                                                                                                 |
| Node 24.14.0, macOS arm64             | Official tar.xz and `bin/node`, LICENSE and `include/node/config.gypi`; official checksum matched; module ABI 137, N-API 10 observed                                                                      | Release signature validation; deployment baseline/linkage and target execution                                                                                                                               |
| Node source                           | Official source tar.xz checksum matched; tag resolves to `f657bb8ed86365ff3fdbe32e27563e778b41486a`                                                                                                       | Review complete bundled third-party notices and applicable source obligations                                                                                                                                |
| Koffi 3.3.3                           | Core and Windows x64/macOS arm64 addon tarballs match frozen lockfile SHA-512; actual `.node` SHA-256 and PE/Mach-O headers; core declares N-API 8; all three stage-pinned MIT notices retained           | Actual target loader/linkage and complete source/build provenance review                                                                                                                                     |
| resvg 2.6.2                           | Core and both target addon tarballs match frozen lockfile; actual addon hashes/headers; source archive at registry gitHead `9ca058462ac529120c8cc84ddcd6fef644cc5406`                                     | MPL-2.0 source disclosure and transitive compiled contribution/license closure; exact ABI/baseline                                                                                                           |
| Noto Sans CJK TC 2.004                | Unmodified OTF and full OFL text from commit `523d033d6cb47f4a80c58a35753646f5c3608a78`                                                                                                                   | Copyright/reserved-name and bundling review; actual CJK rasterization with selected resvg/fontkit                                                                                                            |
| FFmpeg/FFprobe 7.1.1 source candidate | Official ffmpeg.org tar/signature endpoints returned HTTP 503; source fetched from upstream GitHub commit `db69d06eeeab4f46da15030a80d539efb4503ca8`, including actual license texts and configure source | **No target executable selected.** Exact binary/configuration, libx264/AAC features, recursive imports, GPL/LGPL source/relink obligations, external codec licenses and source correspondence remain missing |

The font candidate is an OTF. Existing staging calls its destination `default.ttf`;
actual font decoding/rasterization, rather than the suffix, must establish support.
A source snapshot or package license field does not approve a binary's complete
redistribution obligations. FFmpeg 7.1.1 is a source candidate, not a promised
shipping version or security endorsement. No all-Cargo-lock attribution was used.

The November installer workflow selected `ubuntu-24.04`, `windows-2022` or
`macos-15-intel`; the runtime producer selected the latter two. The explicit Intel
label preserves the existing macOS x64 lane after GitHub retired macOS 14 on
2026-11-02. Both workflows check the selected lane against Node's host identity
and GitHub's runner OS/architecture before intake or build work. The producer
still requires the corresponding input artifact name and the later runtime
checks still require exact host/target equality. The collected macOS arm64 inputs
do not establish a macOS x64 runtime. See the
[source-readiness validation](validation/native-runner-compat-2026-11-17.md).

## Read-only intake preflight

Use the existing `RuntimeInputs` schema documented in
[native-installer.md](native-installer.md#build-an-audited-runtime):

```sh
pnpm exec tsx scripts/native/inspect-runtime-inputs.ts runtime-inputs.local.json
```

This can run on a different OS. It checks exact file/license hashes, regular
unlinked files, nonempty notices, supported Node pins, CPU and OS headers,
native-tool rather than script inputs, support paths/owners and optional receipt
pins. It reuses the current hashing, path and architecture helpers. It emits no
local input paths and always reports `executed: false`,
`distributionApproved: false`, `status: pins-verified-only`. It does not parse a
license receipt as approval, load addons, execute a tool, or claim font validity.
Target staging and the existing attribution/linkage verifiers remain mandatory.
A successful synthetic unit fixture is only evidence about this checker.

Direct `stageRuntime` calls with `distributionReview` run this same read-only
inspection immediately after the host/target guard, before loading the exclusive
directory renamer or creating destination parents, locks or staging directories.
Reviewed primary tools and notices therefore receive the same header, alias,
nonempty-file and hash checks as producer intake. Test-only staging without
`distributionReview` retains the FFmpeg fault-wrapper script used by native tests;
it is not a reviewed distribution path. Passing inspection still requires all
existing attribution, linkage and rights gates, plus actual target execution.

## Manual target producer

`.github/workflows/native-runtime-stage.yml` is a new manual producer; it has not
been dispatched. It consumes reviewed intake bytes, runs the existing build and
staging tools, and uploads a runtime **for independent manifest review**. It has
no installer build, release upload, signing setup or native post-build dependency.

Before dispatch, independently review the actual binary/source/license/obligation
closure and target runtime linkage. Assemble an `inputs.tar` with regular files
only and `runtime-inputs.local.json` at its root. All local `source`,
`licenseFile`, dependency-license, linkage and attribution receipt paths must
resolve from the repository root under `reviewed-inputs/`; use the same prefix
inside nested obligation/text receipts. Preserve executable modes in the TAR.
Include no credentials, private media, unrelated host files or generic placeholder
receipts. Paths are not rewritten after review. Receipt content remains governed
by the existing stage/attribution/linkage checks.

Retain the independently reviewed SHA-256 of both `inputs.tar` and its exact JSON
bytes. The source Actions artifact must be named
`reviewed-runtime-inputs-<platform>-<architecture>` (for example,
`reviewed-runtime-inputs-win32-x64`) and belong to a successful, completed run in
this repository at the same commit as the producer dispatch. Retain that run ID,
artifact ID and source workflow numeric ID. The dispatch inputs bind all three
IDs and both hashes. The source artifact must already exist through a separately
authorized reviewed-input upload; this work creates no such run or approval.

The producer queries the authenticated repository Actions API and checks run,
workflow, repository ID/name, originating repository, commit, artifact name and
expiry before accepting transport. A cross-repository or fork-origin run fails.
The archive hash is checked before the existing bounded, link-rejecting extractor
runs; the JSON digest is checked before any candidate execution. Failed extraction
or JSON validation removes only the newly created intake directory. Frozen install
and build use this checkout. `stage.ts` then checks actual target identity and
creates runtime attribution/SPDX using the existing complete runtime review gate.
Test-only output cannot be uploaded by this producer.

Successful staging returns artifact `runtime-review-<platform>-<architecture>-<sha>`
containing `runtime.tar`, the generated `runtime-manifest.sha256` and the read-only
intake report. That locally generated digest is **not independently reviewed**.
After independent manifest review, use the existing installer workflow with the
producer's actual run/artifact IDs and accepted manifest digest. Its `verify.ts`
checks source/build identity and owned launch/close on the target. A failed smoke
or incomplete license/linkage receipt remains a block. Actual native shell,
generated/static/sysroot and final-shell linkage evidence follows the fixed
runtime build under issue 140; none belongs inside the immutable runtime manifest.

The [retained provenance and obligations matrix](validation/runtime-provenance-141.md)
records the 50 input hashes, static ABI/build observations and embedded signature
consistency checks. Those offline observations do not supply target FFmpeg inputs,
complete rights/source closure, OS trust or distribution approval.

## Evidence still required to close issue 141

- Independently reviewed target FFmpeg/FFprobe binaries, build options, matching
  source/offer/relink evidence and complete notices for all shipped contributions.
- Approved license receipts for Node, font, runtime JS, addons and emitted JS;
  actual target runtime linkage policies/observations with reviewed baselines.
- Real Windows/macOS staging run and artifact IDs, runtime SPDX and independently
  accepted manifest digest for each advertised OS/architecture.
- Actual owned launch/close and source/binary identity checks on those targets.

The new preflight, transport checks, source collection and producer remove local
preparation gaps. They do not close these external review or OS execution gates.
