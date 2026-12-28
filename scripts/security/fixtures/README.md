# Observed scanner fixtures

`observed-0.22.2-actual-path-patched.stdout` and
`observed-0.22.2-registry-baseline.stdout` are unedited stdout bytes from actual
`cargo-audit 0.22.2` scans of the then-current main lock and its exact GLib path-patched
lock, using the same local RustSec database (1,422 advisories). Both use
`--no-fetch`, so database commit fields are null; the audit-capture receipt binds
the fresh clone commit separately. The path-patched scan exits 0 and omits GLib;
the registry baseline exits 1 with GLib `RUSTSEC-2024-0429`. Both retain the
unmaintained `proc-macro-error` notice.

`observed-0.22.2-historical.stdout` and
`observed-0.22.2-actual-before-tokio.stdout` are retained as negative parser cases
from the pre-Tokio patch state. They are not evidence for the current candidate.
These files are parser fixtures and never successful candidate evidence. Tests
derive synthetic fault/eligible inputs from the current same-DB observations.

## Historical comparison on 2026-12-26

`observed-0.22.2-historical-20261226.stdout` preserves the unedited historical
scan from [job 160643879800](https://github.com/bynanci/open-film/actions/runs/51957759420/job/160643879800)
with RustSec database `bc59f0e1a3b483937cc168f612e1fee83e0216ec`. The advisory
text is from the RustSec Advisory Database under CC0-1.0. This report covers
the immutable original registry lock and carries no release approval.

The historical control retains five vulnerability reports for cookie, serde_json
and url, two unsoundness reports for GLib and tao, four yanked packages and two
maintenance notices. Python verifies a digest over the complete records grouped
by category. Sorting the record digests preserves duplicates and makes results
independent of the scanner's output order. Any changed record requires review.

The policy at that revision required zero vulnerabilities and zero yanked
packages in both current graphs. The registry control detected the GLib advisory.
The patched tree had no unsoundness findings. The two graphs kept identical
dependencies and features with only GLib's source and checksum changed.

The raw historical stdout SHA-256 is
`61f30234436c0590eac9cd5eb5d01d009dcd052afad14f3c03f7882a1af317d0`.
The original lock is unchanged. The 2026-12-26 application lock updates
cookie, form_urlencoded, pin-project-lite, serde, serde_core, serde_derive,
serde_json, tao and url. All 431 package entries retain their dependency edges.

## Upstream GLib migration on 2026-12-27

Tauri 2.13.1 resolves GLib 0.22.11 from crates.io. The application lock
contains 391 entries. The pinned GLib archive checksum and complete lock
digest identify the dependency. The local 0.18.5 source remains an isolated
regression control. Each run scans three distinct locks on one fresh database.

- `actual` covers the candidate. Any vulnerability or warning blocks admission.
- `currentRegistry` retains the v2 role name. Its `registryControlScope` binds
  the 431-entry pre-upgrade stack at `586f6b4e3c511997a12f0679337dbc8877912524`.
  The controls compare every locked dependency and resolved feature against
  the patched stack at that revision. Only GLib's origin and checksum change.
  The expected findings are the GLib advisory and the two maintenance notices
  for chrono and proc-macro-error.
- `historical` still covers the immutable original registry lock with all
  findings listed above.

`observed-0.22.2-registry-20261226.stdout` preserves `audit/currentRegistry.stdout`
from candidate `13447ab254653cfc8782d99ebe2e24290a8e1fca` and RustSec snapshot
`bc59f0e1a3b483937cc168f612e1fee83e0216ec`. Its SHA-256 is
`eaaf00d02a3f15ad1148bc625bd44288a26a2866ebfb08f34668881b30912d8d`.
The RustSec text is licensed under CC0-1.0.

Replay requires the policy bytes from the matching candidate. New evidence
adds `audit/pre-upgrade-metadata.stdout` to bind the older control pair,
bringing the payload to 18 files plus the retained admission record. Previous
evidence retains its original role set and policy. The small lock patch in
`tests/fixtures` supports synthetic tests in shallow checkouts. Real captures
retrieve both prior files from the pinned Git revision and verify their digests.

## Registry withdrawal observed on 2026-12-28

[Run 52228477601](https://github.com/bynanci/open-film/actions/runs/52228477601)
at `357b7d83c80afeae367e824d2da096f93235dce4` correctly blocked the
application. The registry had withdrawn `field-offset 0.3.6`. Cargo audit
0.22.2 returned zero for that application scan, so the separate zero-warning
check is essential. The RustSec commit was
`a2b2d223778c83426a56eee2f20ae3eb3127c50e`. Registry withdrawals can
change independently of the advisory database.

The three `observed-0.22.2-*-20261228.stdout` files preserve the unedited
bytes from artifact 18023642624, SHA-256
`7a5e176821769c428ddbcb1bcff4a346b1a6a3c4bdf11a5b0f0a8ee76aeecca2`.
The RustSec text is licensed under CC0-1.0.

| Fixture     | Archive member                 | SHA-256                                                            |
| ----------- | ------------------------------ | ------------------------------------------------------------------ |
| application | `audit/actual.stdout`          | `e14e13f2e5876ae8cb7c3943e538e64652170dd69b1593c4945fad6dd84ce1ed` |
| registry    | `audit/currentRegistry.stdout` | `9704564d773619823d4999603ea6358a1278709c4051cbe10f9d3944e0fa9247` |
| historical  | `audit/historical.stdout`      | `bceaa654cc87cc453af738c621ead548232220faacdf9f86e118906471c194f9` |

The 391-entry application lock moves to `field-offset 0.3.8`, removing
its build dependency on `rustc_version`. The rest of the graph is unchanged.
The new crate matches the published registry checksum
`ad8997c5852f91b33ca373ba3682ce7bb3f17e42f92b801a138cd9ecec0b596c`,
retains MIT OR Apache-2.0 licensing and requires Rust 1.87. The application
must again produce zero vulnerabilities and zero warnings.

Both 431-entry negative controls keep their original bytes and now must
report exactly one additional withdrawal, including the original package
checksum and dependency list. All other findings match the December 26
records. The complete fingerprints cover every record and multiplicity.
An omitted, altered, additional or stale finding blocks admission. The
blocked application report is retained solely as a regression test.
