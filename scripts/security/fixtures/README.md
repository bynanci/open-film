# Observed scanner fixtures

`observed-0.22.2-actual-path-patched.stdout` and
`observed-0.22.2-registry-baseline.stdout` are unedited stdout bytes from actual
`cargo-audit 0.22.2` scans of the current main lock and its exact GLib path-patched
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

Both current graphs must have zero vulnerabilities and zero yanked packages.
The current registry control must still detect the original GLib advisory.
The actual tree must have no unsoundness findings. The two graphs keep identical
dependencies and features with only GLib's source and checksum changed.

The raw historical stdout SHA-256 is
`61f30234436c0590eac9cd5eb5d01d009dcd052afad14f3c03f7882a1af317d0`.
The original lock is unchanged. The 2026-12-26 application lock updates
cookie, form_urlencoded, pin-project-lite, serde, serde_core, serde_derive,
serde_json, tao and url. All 431 package entries retain their dependency edges.
