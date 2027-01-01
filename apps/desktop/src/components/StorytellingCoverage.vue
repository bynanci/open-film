<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  toRaw,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import type { Composition, Story } from "@openfilm/core";
import {
  reviewStorytellingCoverage,
  type StorytellingReviewRow,
} from "@openfilm/exporters";
import WorkspaceLoading from "./WorkspaceLoading.vue";
import { api } from "../api";
import type { NarrationDownload } from "../recording-kit";
import { shotTime } from "../i18n/format";

const StorytellingFrame = defineAsyncComponent({
  loader: () => import("./StorytellingFrame.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});

// The narration tools are only needed after a review with spoken lines.
const StorytellingReading = defineAsyncComponent({
  loader: () => import("./StorytellingReading.vue"),
  loadingComponent: WorkspaceLoading,
  delay: 150,
});
const props = defineProps<{
  projectId: string;
  composition: Composition;
  story: Story;
  busy: boolean;
  autoReview?: boolean;
}>();
export type StorytellingShotTarget = {
  clipId: string;
  time: number;
  revision: string;
};
const emit = defineEmits<{
  openBeat: [beatId: string];
  openShot: [target: StorytellingShotTarget];
  editNarration: [beatId: string];
}>();
const { t } = useI18n();
type Snapshot = Awaited<ReturnType<typeof api.storytellingSnapshot>>;
function inspect(snapshot: Snapshot, choices = new Map<string, string>()) {
  const coverage = reviewStorytellingCoverage(
    snapshot.story,
    snapshot.composition,
    snapshot.assets,
    choices,
  );
  return { snapshot, choices, coverage };
}
const review = shallowRef<ReturnType<typeof inspect>>();
// Coverage includes silent beats. Its public aliases belong to this review
// only and must never be joined to a narration by ordinal.
const coverageUnits = computed(() => {
  const coverage = review.value?.coverage;
  return new Map(
    coverage?.rows.map(
      ({ beatId }, index) =>
        [beatId, coverage.document.mappings[index]!.unit_ref.unit_id] as const,
    ),
  );
});
const shotList = ref<HTMLOListElement>();
type ReadingPicture = {
  beatId: string;
  text: string;
  trigger: HTMLButtonElement;
};
const readingPicture = shallowRef<ReadingPicture>();
async function compareLine(target: ReadingPicture) {
  const current = review.value;
  if (!current || props.busy || operation) return;
  const index = current.coverage.rows.findIndex(
    (row) => row.beatId === target.beatId,
  );
  if (index < 0) return;
  readingPicture.value = target;
  await nextTick();
  if (readingPicture.value === target) focusRow(index);
}
async function backToReading() {
  const target = readingPicture.value;
  if (!target || props.busy || operation) return;
  readingPicture.value = undefined;
  await nextTick();
  if (target.trigger.isConnected) target.trigger.focus();
}
type Inspection = { kind: "frames"; beatId: string; clipId: string };
const frame = shallowRef<{
  beatId: string;
  clipId: string;
  timelineStart: number;
  assetId: string;
  sourceIn: number;
  sourceOut: number;
}>();
function toggleFrame(row: StorytellingReviewRow) {
  if (props.busy || loading.value || !row.selectedClipId) return;
  const close = frame.value?.beatId === row.beatId;
  frame.value = undefined;
  if (!close)
    void run(true, {
      kind: "frames",
      beatId: row.beatId,
      clipId: row.selectedClipId,
    });
}
function inspectFrame(next: ReturnType<typeof inspect>, target: Inspection) {
  const row = next.coverage.rows.find((item) => item.beatId === target.beatId);
  const shot = row?.choices.find((item) => item.clipId === target.clipId);
  if (!shot || row?.selectedClipId !== target.clipId) return false;
  for (const track of next.snapshot.composition.tracks) {
    if (
      track.type !== "video" ||
      track.visible === false ||
      track.timing === "overlay"
    )
      continue;
    const clip = track.clips.find(
      (item) => item.beatId === target.beatId && item.id === target.clipId,
    );
    if (!clip) continue;
    frame.value = {
      beatId: target.beatId,
      clipId: shot.clipId,
      timelineStart: shot.timelineStart,
      assetId: clip.assetId,
      sourceIn: shot.sourceIn,
      sourceOut: shot.sourceOut,
    };
    return true;
  }
  return false;
}
function openShot(sourceTime: number) {
  const shot = frame.value;
  const saved = review.value?.snapshot;
  if (
    !shot ||
    !saved ||
    props.busy ||
    operation ||
    !Number.isFinite(sourceTime) ||
    sourceTime < shot.sourceIn ||
    sourceTime >= shot.sourceOut
  )
    return;
  // Coverage admits only normal-speed shots. Carry the exact occurrence
  // through the editor's own saved-cut check, even for a reused source.
  emit("openShot", {
    clipId: shot.clipId,
    time: shot.timelineStart + (sourceTime - shot.sourceIn),
    revision: saved.revision,
  });
}
watch(
  () => props.busy,
  (busy) => {
    if (busy) {
      frame.value = undefined;
      readingPicture.value = undefined;
    }
  },
  { flush: "sync" },
);
let lastGap = -1;
const loading = ref(false);
const error = ref<"failed" | "stale">();
let operation: AbortController | undefined;

// Keep the outline order, even when a shot is chosen between two jumps.
function nextGap() {
  const rows = review.value?.coverage.rows;
  if (!rows || !shotList.value) return;
  const gap = rows.findIndex((row, i) => i > lastGap && row.reason);
  lastGap = gap < 0 ? rows.findIndex((row) => row.reason) : gap;
  if (lastGap >= 0) focusRow(lastGap);
}
function focusRow(index: number) {
  const item = shotList.value?.children.item(index);
  if (item instanceof HTMLElement) {
    item.focus({ preventScroll: true });
    item.scrollIntoView({ block: "nearest" });
  }
}

// Only include text already previewed in this panel and the public N-10
// unit reference. Never serialize local shot choices, paths or voice lines.
function checklist({ rows, document }: ReturnType<typeof inspect>["coverage"]) {
  const items = rows.flatMap((row, index) => {
    if (!row.reason) return [];
    const id = document.mappings[index]!.unit_ref.unit_id;
    const title = row.title.replace(/\s+/gu, " ").trim();
    return [
      "[ ] " +
        id +
        "  " +
        title +
        "\n    " +
        t(`storytelling.gap.${row.reason}`),
    ];
  });
  return [t("storytelling.listTitle"), ...items].join("\n\n") + "\n";
}

function invalidate() {
  readingPicture.value = undefined;
  frame.value = undefined;
  operation?.abort();
  operation = undefined;
  loading.value = false;
  review.value = undefined;
  error.value = undefined;
}
// Snapshot owners replace saved documents. Avoid a synchronous deep traversal
// of every clip on mount. Check the actual contents again at each user action.
watch(
  [() => props.projectId, () => props.composition, () => props.story],
  invalidate,
  { flush: "sync" },
);
onBeforeUnmount(invalidate);
onMounted(() => {
  if (props.autoReview && !props.busy) void run(false);
});

function download(
  content: string | Blob,
  kind: "coverage" | NarrationDownload["kind"] | "checklist" = "coverage",
) {
  const url = URL.createObjectURL(
    typeof content === "string"
      ? new Blob([content], {
          type:
            kind === "checklist"
              ? "text/plain;charset=utf-8"
              : "application/json",
        })
      : content,
  );
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download =
      kind === "recording"
        ? "storytelling-recording.zip"
        : kind === "checklist"
          ? "storytelling-checklist.txt"
          : `storytelling-${kind}.json`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function selectShot(row: StorytellingReviewRow, event: Event) {
  if (!review.value || props.busy || operation) return;
  frame.value = undefined;
  const selected = (event.target as HTMLSelectElement).value;
  const choices = new Map(review.value.choices);
  if (selected) choices.set(row.beatId, selected);
  else choices.delete(row.beatId);
  try {
    review.value = inspect(review.value.snapshot, choices);
  } catch {
    invalidate();
    error.value = "stale";
  }
}

function selectedRange(row: StorytellingReviewRow) {
  const selected = row.choices.find(
    (shot) => shot.clipId === row.selectedClipId,
  );
  if (!selected) return "";
  return t("storytelling.selectedRange", {
    from: shotTime(selected.sourceIn),
    to: shotTime(selected.sourceOut),
    duration: shotTime(selected.sourceOut - selected.sourceIn),
  });
}

function choiceLabel(
  shot: StorytellingReviewRow["choices"][number],
  index: number,
) {
  return t("storytelling.shot", {
    index: index + 1,
    at: shotTime(shot.timelineStart),
    from: shotTime(shot.sourceIn),
    to: shotTime(shot.sourceOut),
  });
}

async function run(
  recheck: boolean,
  action?: NarrationDownload | { kind: "checklist" } | Inspection,
) {
  const previous = review.value;
  if (props.busy || operation || (recheck && !previous)) return;
  const request = new AbortController();
  operation = request;
  loading.value = true;
  error.value = undefined;
  if (!recheck) {
    readingPicture.value = undefined;
    frame.value = undefined;
    review.value = undefined;
    lastGap = -1;
  }
  try {
    // Load optional ZIP support before the final saved-cut check. There must
    // be no asynchronous work between the check and the actual download.
    const pack =
      action?.kind === "recording"
        ? (await import("../recording-kit")).recordingKit
        : undefined;
    if (operation !== request) return;
    const state = await api.storytellingSnapshot(
      props.composition.id,
      request.signal,
    );
    if (operation !== request) return;
    if (
      props.busy ||
      state.projectId !== props.projectId ||
      !state.revision ||
      JSON.stringify(state.story) !== JSON.stringify(toRaw(props.story)) ||
      JSON.stringify(state.composition) !==
        JSON.stringify(toRaw(props.composition)) ||
      (recheck && previous?.snapshot.revision !== state.revision)
    ) {
      review.value = undefined;
      error.value = "stale";
      return;
    }
    const next = inspect(state, recheck ? previous?.choices : undefined);
    if (recheck && previous) {
      const json = JSON.stringify(next.coverage.document);
      if (
        json !== JSON.stringify(previous.coverage.document) ||
        (action?.kind === "checklist" &&
          (!next.coverage.unresolved ||
            checklist(next.coverage) !== checklist(previous.coverage))) ||
        (action &&
          (JSON.stringify(state.story) !==
            JSON.stringify(previous.snapshot.story) ||
            JSON.stringify(state.composition) !==
              JSON.stringify(previous.snapshot.composition)))
      ) {
        review.value = undefined;
        error.value = "stale";
        return;
      }
      if (action?.kind === "frames") {
        if (!inspectFrame(next, action)) {
          review.value = undefined;
          error.value = "stale";
        }
      } else if (action?.kind === "checklist")
        download(checklist(next.coverage), "checklist");
      else if (action?.kind === "recording") {
        if (pack) download(pack(action, t), "recording");
      } else if (action) download(action.json, action.kind);
      else download(json);
    } else review.value = next;
  } catch {
    if (operation === request) {
      review.value = undefined;
      error.value = "failed";
    }
  } finally {
    if (operation === request) {
      operation = undefined;
      loading.value = false;
    }
  }
}
</script>

<template>
  <section
    class="coverage"
    :class="{ inspecting: frame }"
    data-testid="storytelling-coverage"
    :aria-label="t('storytelling.title')"
  >
    <h3 v-if="!autoReview">{{ t("storytelling.title") }}</h3>
    <p>{{ t("storytelling.help") }}</p>
    <p v-if="busy && autoReview" role="status">
      {{ t("storytelling.saveFirst") }}
    </p>
    <p v-if="loading" role="status">{{ t("storytelling.loading") }}</p>
    <p v-if="error" data-testid="storytelling-error" role="alert">
      {{ t(`storytelling.${error}`) }}
    </p>
    <template v-if="review">
      <strong data-testid="storytelling-summary" role="status">
        {{
          t("storytelling.summary", {
            mapped: review.coverage.mapped,
            unresolved: review.coverage.unresolved,
          })
        }}
      </strong>
      <p
        v-if="review.coverage.durationGap"
        data-testid="storytelling-duration-gap"
      >
        {{
          t(
            `storytelling.duration.${review.coverage.durationGap.kind}`,
            review.coverage.durationGap,
          )
        }}
      </p>
      <div v-if="review.coverage.unresolved" class="actions">
        <button
          type="button"
          data-testid="storytelling-next-gap"
          :disabled="busy || loading"
          @click="nextGap"
        >
          {{ t("storytelling.nextGap") }}
        </button>
        <button
          type="button"
          data-testid="storytelling-checklist"
          :disabled="busy || loading"
          @click="run(true, { kind: 'checklist' })"
        >
          {{ t("storytelling.listDownload") }}
        </button>
        <p class="privacy">{{ t("storytelling.listPrivacy") }}</p>
      </div>
      <ol
        ref="shotList"
        data-testid="storytelling-shots"
        :aria-label="t('storytelling.title')"
      >
        <li
          v-for="row in review.coverage.rows"
          :key="row.beatId"
          tabindex="-1"
          :data-testid="row.reason ? 'storytelling-unresolved' : undefined"
        >
          <div class="beat">
            <strong dir="auto">{{ row.title }}</strong>
            <button
              type="button"
              class="go"
              :disabled="busy || loading"
              :aria-label="
                t('storytelling.openBeatLabel', { title: row.title })
              "
              @click="emit('openBeat', row.beatId)"
            >
              {{ t("storytelling.openBeat") }}
            </button>
          </div>
          <p v-if="row.intent" class="intent" dir="auto">{{ row.intent }}</p>
          <div v-if="readingPicture?.beatId === row.beatId" class="comparison">
            <p data-testid="storytelling-line" class="words" dir="auto">
              {{ readingPicture.text }}
            </p>
            <button
              type="button"
              class="go"
              data-testid="storytelling-back-to-reading"
              :disabled="busy || loading"
              @click="backToReading"
            >
              {{ t("storytelling.voice.back") }}
            </button>
          </div>
          <p v-if="row.reason">{{ t(`storytelling.gap.${row.reason}`) }}</p>
          <select
            v-if="row.reason === 'choose' || review.choices.has(row.beatId)"
            :aria-label="t('storytelling.pick', { title: row.title })"
            :value="row.selectedClipId ?? ''"
            :disabled="busy || loading"
            @change="selectShot(row, $event)"
          >
            <option value="">{{ t("storytelling.leaveOpen") }}</option>
            <option
              v-for="(shot, index) in row.choices"
              :key="shot.clipId"
              :value="shot.clipId"
            >
              {{ choiceLabel(shot, index) }}
            </option>
          </select>
          <p
            v-if="review.choices.has(row.beatId) && row.selectedClipId"
            class="range"
            data-testid="storytelling-selected-range"
            role="status"
          >
            {{ selectedRange(row) }}
          </p>
          <p v-else-if="row.selectedClipId && row.choices[0]" class="range">
            {{ choiceLabel(row.choices[0], 0) }}
          </p>
          <button
            v-if="row.replayOf !== undefined"
            type="button"
            class="go replay"
            data-testid="storytelling-replay"
            :disabled="busy || loading"
            @click="focusRow(row.replayOf)"
          >
            {{
              t("storytelling.replay", {
                index: row.replayOf + 1,
                title: review.coverage.rows[row.replayOf]!.title,
              })
            }}
          </button>
          <button
            v-if="row.selectedClipId"
            type="button"
            class="frame-toggle"
            data-testid="storytelling-inspect-shot"
            :aria-expanded="frame?.beatId === row.beatId"
            :aria-label="
              t(
                frame?.beatId === row.beatId
                  ? 'storytelling.frame.hideLabel'
                  : 'storytelling.frame.showLabel',
                { title: row.title },
              )
            "
            :disabled="busy"
            :aria-disabled="busy || loading"
            @click="toggleFrame(row)"
          >
            {{
              t(
                frame?.beatId === row.beatId
                  ? "storytelling.frame.hide"
                  : "storytelling.frame.show",
              )
            }}
          </button>
          <StorytellingFrame
            v-if="frame && frame.beatId === row.beatId"
            :project-id="projectId"
            :revision="review.snapshot.revision"
            :asset-id="frame.assetId"
            :source-in="frame.sourceIn"
            :source-out="frame.sourceOut"
            :title="row.title"
            :busy="busy || loading"
            :has-choices="review.choices.size > 0"
            @open-in-edit="openShot"
          />
        </li>
      </ol>
      <p class="privacy">{{ t("storytelling.privacy") }}</p>
    </template>
    <div class="actions">
      <button
        type="button"
        data-testid="storytelling-prepare"
        :disabled="busy || loading"
        @click="run(false)"
      >
        {{ t(review ? "storytelling.recheck" : "storytelling.prepare") }}
      </button>
      <button
        v-if="review"
        type="button"
        class="download"
        data-testid="storytelling-download"
        :disabled="busy || loading"
        @click="run(true)"
      >
        {{ t("storytelling.download") }}
      </button>
    </div>
    <StorytellingReading
      v-if="
        review &&
        review.snapshot.story.beats.some((beat) =>
          beat.script?.narration?.trim(),
        )
      "
      :story="review.snapshot.story"
      :coverage-units="coverageUnits"
      :composition="review.snapshot.composition"
      :busy="busy || loading"
      @download="run(true, $event)"
      @compare-line="compareLine"
      @leave-picture="readingPicture = undefined"
      @edit-narration="emit('editNarration', $event)"
    />
  </section>
</template>

<style scoped>
.coverage {
  container-type: inline-size;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--of-space-3);
  padding: clamp(var(--of-space-2), 3%, var(--of-space-5));
  margin-block: var(--of-space-3);
  background: var(--of-surface-1);
  border-radius: var(--of-radius-lg);
  box-shadow: var(--of-shadow-soft);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
h3,
p,
ol {
  margin: 0;
}
.privacy,
.range {
  color: var(--of-text-secondary);
  font-size: var(--of-font-caption);
}
.actions,
.beat {
  display: flex;
  gap: var(--of-space-2);
  flex-wrap: wrap;
  align-items: center;
}
.beat {
  justify-content: space-between;
}
.beat strong,
.words,
.intent {
  white-space: pre-wrap;
}
.comparison {
  border-inline-start: 3px solid var(--of-accent);
  padding-inline-start: var(--of-space-3);
  margin-block: var(--of-space-2);
}
.replay {
  display: block;
  max-width: 100%;
  text-align: start;
}
button,
select {
  border: 0;
  border-radius: var(--of-radius-md);
  padding: var(--of-space-2) var(--of-space-4);
  min-height: 44px;
  color: var(--of-text-primary);
  background: var(--of-surface-2);
  font: inherit;
}
select {
  box-sizing: border-box;
  max-width: 100%;
  margin-block-start: var(--of-space-1);
}
button:focus-visible,
select:focus-visible {
  outline: 2px solid var(--of-focus);
  outline-offset: 3px;
}
button:hover:not(:disabled) {
  box-shadow: var(--of-shadow-soft);
}
.download {
  background: var(--of-accent);
  color: var(--of-accent-ink);
}
.frame-toggle {
  margin-block-start: var(--of-space-1);
  max-width: 100%;
}
.go {
  color: var(--of-accent);
  background: transparent;
  padding-inline: var(--of-space-2);
  font-size: var(--of-font-small);
}
[role="alert"] {
  color: var(--of-danger);
}
ol {
  max-height: min(42vh, 24rem);
  overflow: auto;
  padding: var(--of-space-2) var(--of-space-3) var(--of-space-2) 2rem;
  font-variant-numeric: tabular-nums;
}
.inspecting ol {
  max-height: min(72vh, 42rem);
}
@container (max-width: 18rem) {
  ol {
    padding-inline: 1.4rem var(--of-space-1);
  }
  button,
  select {
    padding-inline: var(--of-space-2);
    max-width: 100%;
  }
}
li {
  padding-block: var(--of-space-2);
}
li:focus {
  outline: 2px solid var(--of-focus);
  outline-offset: 2px;
}
li + li {
  border-top: 1px solid var(--of-border-subtle);
}
</style>
