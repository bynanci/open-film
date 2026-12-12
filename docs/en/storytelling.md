# Check video coverage with Storytelling

Which story beats have a clear source shot in the saved cut? OpenFilm can export that information as a Storytelling N-10 document (`NarrativeVideoCoverageV1`). The check is optional and read-only. You can review and download the JSON without installing Storytelling.

## Review the saved cut

1. Save the timeline and open **Export → Storytelling video coverage**.
2. Choose **Review video coverage**. Check the mapped and unresolved counts and the list of unresolved titles.
3. Choose **Download coverage JSON** to save `storytelling-coverage.json`, even if some beats are unresolved. If the project or saved edit has changed, review it again before downloading.

**Review the text before sharing.** Beat titles and any intent text leave the project in the JSON alongside timing information. The document uses aliases such as `unit-1` and `video-1` that apply only to this snapshot. It omits source URIs and media. People and places you mention in the text can still be identifiable.

## Understand a missing shot

Each beat appears in story order. A `mapped` beat has exactly one visible primary video clip explicitly linked by `beatId`, at 1× speed, with valid timeline and source ranges. The source duration must be known. A one-second clip starting 0.5 seconds into a source maps to 0.5–1.5 seconds in that source, wherever it sits on the timeline.

A beat stays `unresolved` if it has two visible shots, only a still, a linked overlay, a speed change or inconsistent trim points. Clips with `coverage`, `layout` or `motion` settings also stay unresolved. OpenFilm never guesses from the filename or position. Check the link, track visibility and trim. A deliberate montage can remain unresolved.

If preparation fails, check for 1–512 beats with unique IDs and nonempty titles. Keep titles and intent short and free of paths and links. The compact JSON is limited to 1 MiB.

## Run a local check

From the OpenFilm repository root, substitute your project path. The CLI uses the last timeline in the project list by default. To select a particular cut, add `--composition id` and replace `id` with its saved timeline ID. Standard output contains only the compact JSON document.

```sh
pnpm --silent cli storytelling coverage --project film.openfilm > storytelling-coverage.json
```

For a report, build the optional [Storytelling CLI at the pinned revision](https://github.com/bynanci/storytelling/tree/31e8b3777c540f241b845e711815d3847c04ca2e) (MIT). Run this in that checkout with Rust 1.89.0 installed.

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

## Read the report

**Read `ready_for_planning` and `diagnostics` even on exit 0.** A valid document can return `false` with `video_coverage.unresolved_required`. Review the corresponding beats and export again after edits. A `true` result covers the declared mappings only. Storytelling never opens the footage to check its contents, edits the timeline or renders a film.
