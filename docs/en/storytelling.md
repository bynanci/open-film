# Check video coverage with Storytelling

Which story beats have a clear source shot in the saved cut? OpenFilm can export that information as a Storytelling N-10 document (`NarrativeVideoCoverageV1`). The check is optional and read-only. You can review and download the JSON without installing Storytelling.

## Review the saved cut

1. Save the cut. In **Story → Outline**, expand **Storytelling video coverage** to check the selected cut. You can also open **Export → Storytelling video coverage** and choose **Review video coverage**.
2. Check each beat in order. For a montage, use the timeline position and source range to choose one representative shot. Choose **Open beat** to return to its outline entry. Unresolved beats include a reason and can stay in the download.
3. Choose **Download coverage JSON** to save `storytelling-coverage.json`. The selection only applies to this review. Closing the panel, leaving the workspace or starting another review clears it. A changed edit requires a new review.

**Review the text before sharing.** Each row shows the title and any intent text that will appear in the JSON alongside timing information. The document uses aliases such as `unit-1` and `video-1` that apply only to this snapshot. It omits source URIs and media. People and places you mention in the text can still be identifiable.

### Check framing before choosing a shot

If “The train arrives” has two angles, select one and choose **Check shot**. Use **Start**, **Middle** and **End** to inspect frames around 10%, 50% and 90% of its source range. If your subject has left the frame by the end, select the other angle and check again.

OpenFilm loads one local preview at a time, paused and muted. The view omits timeline effects. Changing the selection or closing the panel releases the preview. If a frame is unavailable, check the media link and preview, then hide the shot and reopen it. This check leaves the cut unchanged and adds no images to the download.

### Check the running time and repeated shots

For a 15-second story, a saved cut of 13 seconds leaves 2 seconds to spare. The panel compares the full cut with the story target. Choosing a different representative shot leaves that duration unchanged.

If the last beat uses the same asset, revision and exact source in and out points as the opening beat, follow its link to the first use in story order. You can keep an intentional replay. It adds nothing to the pickup list. Both the timing difference and replay links stay in the panel.

### Take a shot list on location

Choose **Next unresolved beat** to move through missing shots, selections and clips that need adjustment. The list wraps to the first unresolved beat. Choosing a representative shot removes that beat from the checklist.

**Download shot checklist** saves `storytelling-checklist.txt`. For example, `[ ] unit-2  The train arrives` refers to `unit-2` in the same Storytelling review. Each unresolved beat has an ID, title and suggested action. Check names in the titles before sharing. If the edit changes, run another review and download a new copy.

## Understand a missing shot

Coverage checks all visible video tracks except overlays. OpenFilm automatically maps a beat with a single eligible clip explicitly linked by `beatId` and no other visible picture links. The clip must run at 1× speed and have valid timeline and source ranges with a known source duration. A one-second clip starting 0.5 seconds into a source maps to 0.5–1.5 seconds in that source, wherever it sits on the timeline.

When several shots are linked, the beat stays `unresolved` until you choose a valid one. The CLI leaves that choice open. A linked overlay blocks the whole beat. Stills, speed changes, inconsistent trims and clips with `coverage`, `layout` or `motion` cannot serve as the representative video. Check track visibility, links and trim points. A choice never changes the cut.

If preparation fails, check for 1–512 beats with unique IDs and nonempty titles. Keep titles and intent short and free of paths and links. The compact JSON is limited to 1 MiB.

## Check a quote before writing narration

If one place name in an interview sounds unclear, select that segment in **Transcript** and open **Suggestions**. With a configured provider, confirm the start time and choose **Review selected segment**. It sends the segment text and ID, language and glossary. A remote provider still needs consent.

Check the struck and underlined changes with **Listen to source**. To quote the line in your narration, edit the beat separately. Accepting a transcript correction leaves the Story unchanged. After changing narration, download a fresh script and cue sheet together.

## Rehearse a voice-over

Write narration in the beat editor and save the cut. In the coverage panel choose **Rehearse narration and get a cue sheet**. Only beats with saved narration appear. Choose **Start read**, read the line aloud and choose **Finish read**. The stopwatch shows how much picture time remains or how far you ran over. It uses no microphone. By default, moving to another line clears the result. After the read, choose **Edit this line in the outline** to focus the narration field of that beat. Save any changes and review the cut again.

**Picture and script numbers can differ.** If the second shot is a silent station clock, the next spoken line can be `unit-2` in the script and `unit-3` on the picture list. Rehearsal shows both identifiers when they differ. Use the picture number for pickups and the script number for its matching cue sheet. This comparison stays on screen.

After stopping the timer, choose **Compare this line with its shot** to see the words with the corresponding beat, even when the shot is missing. **Back to the read-through** returns to the same line and keeps the measured time. Changing lines, starting another read or closing rehearsal clears the comparison.

For several lines, select **Keep times for each line until I close rehearsal**. Only the last completed read for each line counts. Choose **Next line over time** to revisit a line that ran long. Lines without a picture estimate never count as overruns. Clearing the checkbox, closing rehearsal or changing the saved cut clears all read times.

For example, a three-second read against a two-second shot runs one second over. Shorten the line or adjust the edit yourself. Rehearsal estimates picture windows from contiguous clips on the primary video track only. If that track is hidden, the window stays unknown even if another track provides a representative shot. A missing, disjoint or overlapping window stays unknown. You can still time the line.

Choose **Download recording kit (ZIP)** for a matching pair of Storytelling JSON files and a printable `storytelling-reading.txt`. Extract the kit. The narrator can read the text file and tick off each take. A line without a clear picture window keeps its words and has no guessed time. The individual JSON downloads remain available.

The saved narration can contain names. Review it before sharing. The cue sheet references the script and carries the estimated windows. The kit omits footage, visual directions and rehearsal results. The video coverage JSON continues to omit narration.

With the optional Storytelling CLI installed as described below, run these commands from the extracted directory. The second command rejects a mismatched pair. If the words or picture windows changed, download both files again.

```sh
storytelling render-narrative storytelling-script.json
storytelling render-cue-sheet storytelling-script.json storytelling-cues.json
```

## Run a local check

From the OpenFilm repository root, substitute your project path. The CLI uses the last timeline in the project list by default. To select a particular cut, add `--composition id` and replace `id` with its saved timeline ID. Standard output contains only the compact JSON document.

```sh
pnpm --silent cli storytelling coverage --project film.openfilm > storytelling-coverage.json
```

For a report, build the optional [Storytelling CLI at the pinned revision](https://github.com/bynanci/storytelling/tree/a88f5ad90095132bcbc2a97512a7ca4282227ad2) (MIT). Run this in that checkout with Rust 1.89.0 installed.

```sh
cargo +1.89.0 build --release --locked -p storytelling-cli
```

Add the directory containing the trusted `target/release/storytelling` executable to your `PATH`. Return to the OpenFilm repository root. Pass the downloaded or CLI-generated document on standard input, adjusting its path as needed.

```sh
storytelling render-video-coverage - < storytelling-coverage.json
```

To get a report directly from OpenFilm, provide both the absolute executable path and its expected SHA-256. Set `STORYTELLING_SHA256` to the 64 lowercase hexadecimal digits from a trusted build. Use a regular executable file up to 64 MiB. OpenFilm verifies its digest, runs a temporary copy locally and checks that the report matches this snapshot. A matching digest identifies the program you chose. Only run software you trust.

```sh
pnpm --silent cli storytelling coverage --project film.openfilm \
  --storytelling-bin /absolute/path/to/storytelling \
  --storytelling-sha256 "$STORYTELLING_SHA256"
```

To brief another editor, build the [read-only handoff example](https://github.com/bynanci/storytelling/tree/a88f5ad90095132bcbc2a97512a7ca4282227ad2/examples/consumer-sdk-v1) from the same Storytelling checkout. Put the coverage file and extracted script together. Run the following command to see missing shots and spoken units. The two sections are checked independently and use separate numbering. A silent beat, for instance, can still have a picture.

Build the example at the root of the Storytelling repository, add `examples/consumer-sdk-v1/target/release` to `PATH`, then switch to the folder with the two JSON files.

```sh
cargo +1.89.0 build --release --locked --manifest-path examples/consumer-sdk-v1/Cargo.toml --bin storytelling-handoff
```

```sh
storytelling-handoff --coverage storytelling-coverage.json --narrative storytelling-script.json
```

## Read the report

Put `--share` before `--coverage` to omit handwritten notes. Check asset IDs and revision names before forwarding the report. If a beat lacks footage, check the shot selection in the saved cut before scheduling a pickup.

**Read `ready_for_planning` and `diagnostics` even on exit 0.** A valid document can return `false` with `video_coverage.unresolved_required`. Review the corresponding beats and export again after edits. A `true` result covers the declared mappings only. Storytelling never opens the footage to check its contents, edits the timeline or renders a film.
