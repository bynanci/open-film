# Glossary

A glossary remembers preferred names and terms without changing text silently.
Open the Glossary panel in **Edit → Transcript**, add the recognized term and
replacement, and choose **Find matches**. Review each correction before accepting
it. Basic glossary editing and suggestions work offline without a language model.

## Scope and matching

Project terms travel with the `.openfilm` catalog. Global terms live in OpenFilm's
user data and are shared across projects. A project definition takes precedence
over a global definition for the same source. Disabled project terms can shadow
their global counterpart. Changing the interface or film language does not modify
glossary content.

Matching is exact, with an optional case-insensitive flag. There is no fuzzy
homophone guessing. English brand capitalization can use a case-insensitive
source while the replacement remains exactly as entered. CJK terms match literal
text. Matching runs on the original text once: one replacement does not trigger
another replacement cascade. Overlapping terms prefer the longer match and
project scope. Creating the same source twice in a scope updates its definition;
conflicting ID/source updates are rejected.

Case-insensitive matching uses the same Unicode simple-case equivalence as
transcript search/replace. For example, long-s and Greek final-sigma variants match
their corresponding letters. It does not normalize accents, apply locale-specific
Turkish rules or expand `ß` into `ss`. Match ranges retain original UTF-16 offsets,
including when emoji precede a term; UI language does not affect matching.

Editing and saving an existing term preserves its enabled/disabled state.
Enable or disable it explicitly with the checkbox; saving its preferred spelling
does not silently opt it back into reviews or transcription hints.

An empty replacement explicitly suggests removing the matched term. Desktop,
API and CLI preserve that literal empty value; saving it never changes a
transcript automatically. Accepting a resulting deletion remains undoable.

Remembering an inline correction belongs to its selected segment and current
text. Undo, revision restore, deletion, structural edits or selecting another
segment clear or invalidate the offer. Ordinary typing and autosave preserve the
current correction; a reverted correction cannot silently become a glossary rule.

Each scope is bounded to 1,000 entries. Source terms have at most 512 UTF-16 units;
replacements have at most 4,096. Desktop uses multiline fields with these same
shared limits, including for Remember's correction text. Valid line feeds,
carriage returns and tabs remain content; native textarea input behavior applies.
Matching compiles term tries and processes
transcripts in bounded batches. These limits keep behavior predictable; they are
not a claim of unlimited archive-scale search performance.

## User-data storage

Global data is a versioned `global-glossary.json`, validated before use and written
with an atomic replacement and a validated backup. Corrupt primary data can be
recovered from the backup; unsupported future versions and invalid backups are
reported rather than overwritten. Opening a project does not create global files.

Writes and backup repair use an exclusive same-host process lock around the
complete read–modify–write operation. A competing Desktop, server or CLI process
receives `glossary.storageBusy` (HTTP 409); retry after the other write finishes.
Successful writes therefore do not silently discard another process's terms.
Verified dead owners can be recovered, while live, malformed or unverified lock
owners are retained and reported as busy. The lock requires filesystem hard-link
support and is not a distributed storage protocol.

The trusted runtime path comes from an explicit application/server option, then
`OPENFILM_USER_DATA_DIR`, then the platform user-data location:

| OS      | Default                                                |
| ------- | ------------------------------------------------------ |
| Windows | `%APPDATA%/OpenFilm`                                   |
| macOS   | `~/Library/Application Support/OpenFilm`               |
| Linux   | `$XDG_DATA_HOME/openfilm` or `~/.local/share/openfilm` |

HTTP requests cannot change this path. A project's portable files do not contain
global terms, remote credentials or provider consent. Exporting global definitions
into a project is not automatic.

CLI examples:

```bash
pnpm cli glossary list --project /path/film.openfilm --scope effective
pnpm cli glossary add --project /path/film.openfilm --scope project --source "十河田" --replacement "十和田"
pnpm cli glossary update --project /path/film.openfilm --scope project --id term-id --disable
pnpm cli glossary delete --project /path/film.openfilm --scope project --id term-id
```

Use `--scope global` for user-owned terms and `--user-data-dir` for a trusted
headless runtime location. Omit case flags to preserve an existing term or use
the case-sensitive default for a new term. `--case-sensitive` and
`--case-insensitive` explicitly change either mode and are mutually exclusive.
API clients use `GET /api/glossary?scope=...`,
`POST /api/glossary` for add/update and `DELETE /api/glossary/:id?scope=...`.

## Before transcription

Enabled effective terms may be supplied as optional `promptHints` through the
existing `TranscriptionProvider` port. A provider advertises
`supportsPromptHints`; unsupported providers receive no hints and do not read
optional glossary storage for transcription. Corrupt or future-version global
terminology therefore cannot block a provider that ignores hints. Supporting
providers report glossary validation or storage failures when hints are enabled.

In the precision or transcript editor, select **Skip glossary hints this time**
when the saved terms are unrelated to the recording. Unrelated hints can
increase errors or slow recognition. The checkbox is available for providers
that support hints and clears after the job is accepted. It leaves the glossary
and review suggestions intact. During a locally controlled transcription the
activity strip shows the stage and time since submission, including queuing.
Progress changes only when the job reports it. The clock sits beside Cancel
so it stays visible when the editor panel scrolls.

The optional boolean `useGlossary` on
`POST /api/assets/:id/intelligence` is valid only for `transcribe`. It defaults
to true. False bypasses both project and global glossary reads for that request.
This route accepts no raw prompt text. Explicit hints from application callers
still follow the provider capability and consent checks.

OpenFilm considers longer source terms first. For sources of equal length,
project terms come before global terms. Within each group, the exact source
spelling in UTF-16 order breaks ties. Recreating a glossary with different
entry IDs or changing the interface language leaves the same prompt order.
This ordering applies only to transcription hints.

OpenFilm includes up to 50 unique nonblank preferred terms, each at most 200
UTF-16 units and 2,000 units total. A term that does not fit leaves room for
shorter terms later in the list. Longer replacements remain valid for suggestions
but are omitted from this compact hint list. OpenFilm skips hints containing
control characters, tabs or Unicode line and paragraph breaks. Their saved
text and review suggestions remain unchanged.

Whisper adapts these hints to its initial prompt. Hints are assistance, not a
recognition guarantee or post-processing replacement. Original recognition remains
available as a provider revision. The interface, film and transcription languages
remain three independent settings.

For remote transcription, nonempty hints also require disclosure and consent for
`text`. Consent to send audio/metadata alone cannot expose private project/global
terminology. The registry blocks the call before any hint text leaves the app.
