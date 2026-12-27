# Reviewable suggestions

Suggestions are evidence to inspect, not permission to rewrite a film. Open the
Suggestions panel in **Edit → Transcript**. Each item shows the original and
suggested text, why it was proposed, and Preview, Accept and Skip actions. Preview
seeks the original media so a correction can be checked against the recording.
Diff presentation includes labels and deletion/insertion styling as well as color.

Saved Story narration and visual direction have a separate
[scene-script review](scene-script-review.md) panel using the same provider and
generic evidence model. It targets a Story/scene/field rather than a transcript,
and uses project-file receipts to protect script acceptance. The transcript
commands and storage described below retain their existing behavior.

## Review one line while cutting

Select a transcript segment and open **Suggestions**. With a configured
language provider, check the displayed start time and choose **Review selected
segment**. OpenFilm saves your draft and requests just that segment. The
provider receives its text and identifier, the transcript language and the
bounded glossary. Other transcript segments stay out of this request. If a
save fails or the current selection changes during preparation, the request
stops. **Review entire transcript** remains available as a separate action.
Both actions require the usual consent for a remote provider.

Compare the two complete texts. A strike marks removed text and an underline
marks inserted text. Shorter provider suggestions display the net decrease
in characters, counting spaces and treating a combined emoji as one character.
A shorter sentence may lose context even when the spelling looks correct.
Use **Listen to source** and check the whole line before accepting it.
Very long or complex edits, or a WebView without grapheme segmentation,
display both texts without inline highlights. Review never truncates either
text or applies a proposal automatically.

## Offline and optional provider review

Glossary review is deterministic and local. It works when no LanguageProvider is
configured. Language review is optional and uses the existing generic
`LanguageProvider` through `ProviderRegistry`; no LLM runtime, cloud account,
Claude CLI or vendor endpoint is required by the basic editing workflow.

A trusted application/server runtime can inject a provider. The default service
has none and honestly reports unavailable language review. Local providers do not
need remote consent. Remote providers must declare both `text` and `transcripts`.
Before opt-in, the panel displays the registered provider name, destination
endpoint and every declared data kind. The consent request binds that disclosure
to the exact stable provider ID, destination and complete set; a changed
disclosure requires fresh consent.
Registry authorization is checked on every batch and revoked when the descriptor
changes. An unavailable or unconsented provider is never called.

The provider receives bounded JSON context containing segment IDs and text,
transcription language and effective terminology. It receives no media binary,
source path, GPS, faces, timeline or filesystem access. Consenting to the full
declared scope does not add those fields to this minimal review payload.
The application expects:

```json
{
  "suggestions": [
    {
      "segmentId": "segment-1",
      "after": "十和田湖",
      "reason": "Matches the project term"
    }
  ]
}
```

Output is validated for shape, known selected segments, changed text, valid
Unicode and size limits. Invalid output produces a structured error. Provider
confidence, if supplied, is evidence from that provider, not an objective
probability. The language model has no database or project mutation access.

## Durable review lifecycle

Every suggestion records before/after text, reason, kind, source/provider/model,
source transcript revision and creation time. States are `pending`, `accepted`,
`skipped` and `stale`. Completed suggestions survive restart. Re-running the same
review deduplicates equivalent evidence rather than resetting accepted/skipped
items.

Accept checks the current revision and original text, applies a normal transcript
command, and records acceptance and its resulting revision in the same catalog
transaction. It is undoable. Lost response retries use the same request ID without
applying twice. Desktop retains an uncertain-acceptance receipt and shows Retry
even if the accepted card has disappeared or the application has restarted.
Lifecycle writes compare the status observed before updating. A concurrent Skip
cannot overwrite acceptance committed by another process; it reports a stale
suggestion conflict and preserves accepted audit evidence and the applied revision.
Reconciliation preserves any pending manual draft as a conflict. If a retry
receives a definitive missing-suggestion response, such as after opening
a restored project copy, that receipt is cleared and navigation is released.
Network, server and missing-source failures retain uncertain receipts for Retry.
Responses from a disposed or changed project/asset cannot clear a newer receipt.
Review actions reserve ownership before waiting for transcript saves. Rapid
Accept clicks cannot replace a pending receipt, and project navigation waits for
preparation and transport together.
If the transcript
changed since generation, Accept reports
`review.suggestionStale`; regenerate suggestions against the current text. Even
Undo creates a new revision token, so it cannot accidentally revive old evidence.
Skip changes review status without changing text. Original suggestions remain
auditable.

Provider evidence preserves the registered provider's original opaque nonblank
ID, including long or escaped identifiers. The application captures that identity;
provider output cannot choose its own source. Rule, glossary and generated IDs
retain their stricter validation, and remote consent still uses the exact
registered provider identity.

Stale evidence may also be skipped to dismiss it. Accepted items stay accepted;
Undo changes transcript history rather than rewriting the review audit.

Review jobs use the shared Activity/cancellation model. Batches default to 50
segments, with configurable bounds of 1–100. Language review permits at most
20,000 text characters per segment and 60,000 UTF-8 prompt bytes, including
instructions, serialized IDs/text and terminology context. Grouping accounts for
CJK and JSON escaping. Oversized source text stays intact in a failed durable
batch; it is not truncated or sent to the provider. Other valid batches can finish.
Completed batches become visible while later batches run. One failed batch can be retried
or skipped while other completed evidence is retained. Cancellation preserves
partial results and marks unfinished work for explicit retry; restart does not
pretend an interrupted provider call completed.

Both failed and cancelled batches expose Retry and Skip. Glossary retry remains
offline and uses the current term definitions against the job's bound transcript
revision; it requires no LanguageProvider. A failed batch is terminalized even
when a valid glossary replacement exceeds the suggestion-size limit. Retry never
rebases evidence onto a newer transcript revision.

Opening a project recovers an unfinished review only when its execution owner is
proven dead. The job becomes failed and its unfinished batches become cancelled;
completed suggestions remain available. Linux verifies the same kernel boot and
PID namespace before probing the owner process. Windows uses a hashed machine/OS
boot scope and a non-destructive PID probe; occupied PIDs stay protected. Live
owners and unverified, foreign or legacy ownership are preserved. Unknown-owner
jobs may need manual recovery. macOS automatic proof remains unimplemented;
Windows/macOS workstation evidence remains a separate
[manual gate](workstation-qa.md#gate-cross-process-review-recovery).

Batch Retry first saves any manual draft. If that changes the revision, the old
batch is rejected before provider invocation; create a new review for the edited
text. Retrying an uncertain Accept instead confirms its original request before
flushing a possibly conflicting draft.

Retry reserves the exact batch attempt and its job owner together before any
asynchronous preparation. A competing retry or skip cannot take that attempt.
If source, revision or provider checks fail before provider invocation, the exact
previous batch and job are restored together only while that reservation still
belongs to the retry. Later work cannot overwrite a newer owner's checkpoint or
publish suggestions from an obsolete attempt.

The API acknowledges a retry only after that preparation succeeds. A failed
check returns its structured error to the current request, so the panel can
explain the rejection without replacing the previous job's recovery state.
A successful retry returns its actual running Job while provider work continues
in the background. Starting a new review still returns its queued reservation
immediately.

Starting a newer review does not hide an older review's Retry/Skip actions.
Unfinished reviews are paged independently of suggestion cards, with at most five
jobs' batches read in a refresh. Each action remains bound to its original job.

Paged review navigation retains the requested page while background activity
refreshes. Paging controls wait for that page's acknowledgement, so polling cannot
replace a pending Next request with the previous page.

Suggestion paging reads the source-verified current revision with a bounded
transcript read; polling does not materialize the full document. Real text review
and acceptance still validate the content needed for their commands.

No Accept All AI shortcut is required. A person's manually edited text always wins:
glossary and language review only propose changes. Story, composition, media and
clip locks are outside this text-review command boundary.

CLI exposes `review run`, `list`, `accept`, `skip`, `batches`, `retry-batch` and
`skip-batch`. `review run source-id --source glossary --project /path/film.openfilm`
requires no provider. Accept requires the current `--base-revision` and a unique
`--request-id`. Provider review requires trusted runtime configuration; the CLI
does not load arbitrary network endpoints from project data.

The local API starts review with `POST /api/assets/:id/review` and returns a
shared Job. Paged suggestions use GET suffix `/review/suggestions`. Accept/Skip
use `/api/review/suggestions/:id/accept|skip`; batch status/retry/skip use
`/api/review/jobs/:jobId/batches`. Invalid retry requests leave completed jobs
unchanged. Project switching waits for active jobs and in-flight text mutations.

## Interrupted review ownership and recovery

Review jobs persist an execution owner so reopening a project cannot assume every
queued/running job belongs to a crashed process. Automatic recovery remains
conservative: Linux can mark an owner dead only when boot/PID-namespace scope
matches and the PID probe proves ESRCH. Live, foreign, legacy and unverifiable
owners are preserved.

For an unknown owner, Desktop/API/CLI now provide an explicit recovery path. The
user must confirm that the previous OpenFilm process has stopped. Recovery is
bound to the exact observed owner token and `updatedAt` checkpoint; if another
process or retry changes the job first, the request fails instead of cancelling
new work. The catalog CAS then terminalizes only unfinished batches while keeping
completed suggestions and evidence.

CLI example:

```sh
openfilm review recover <job-id> --project <film.openfilm> --confirm-stopped
```

This manual escape hatch does **not** itself prove an owner dead or complete
Windows/macOS workstation verification. It prevents an unverifiable stale job
from becoming permanently unrecoverable without weakening the automatic safety
rule.
