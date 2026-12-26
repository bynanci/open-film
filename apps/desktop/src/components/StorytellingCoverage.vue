<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import {
  defineAsyncComponent,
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
import { formatDuration } from "../i18n/format";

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
const emit = defineEmits<{
  openBeat: [beatId: string];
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
const loading = ref(false);
const error = ref<"failed" | "stale">();
let operation: AbortController | undefined;

function invalidate() {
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
  json: string,
  kind: "coverage" | "script" | "cues" = "coverage",
) {
  const url = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = `storytelling-${kind}.json`;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

function selectShot(row: StorytellingReviewRow, event: Event) {
  if (!review.value || props.busy || operation) return;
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

function choiceLabel(
  shot: StorytellingReviewRow["choices"][number],
  index: number,
) {
  return t("storytelling.shot", {
    index: index + 1,
    at: formatDuration(shot.timelineStart),
    from: formatDuration(shot.sourceIn),
    to: formatDuration(shot.sourceOut),
  });
}

async function run(
  save: boolean,
  file?: { kind: "script" | "cues"; json: string },
) {
  const previous = review.value;
  if (props.busy || operation || (save && !previous)) return;
  const request = new AbortController();
  operation = request;
  loading.value = true;
  error.value = undefined;
  if (!save) review.value = undefined;
  try {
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
      (save && previous?.snapshot.revision !== state.revision)
    ) {
      review.value = undefined;
      error.value = "stale";
      return;
    }
    const next = inspect(state, save ? previous?.choices : undefined);
    if (save && previous) {
      const json = JSON.stringify(next.coverage.document);
      if (
        json !== JSON.stringify(previous.coverage.document) ||
        (file &&
          (JSON.stringify(state.story) !==
            JSON.stringify(previous.snapshot.story) ||
            JSON.stringify(state.composition) !==
              JSON.stringify(previous.snapshot.composition)))
      ) {
        review.value = undefined;
        error.value = "stale";
        return;
      }
      if (file) download(file.json, file.kind);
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
      <ol
        data-testid="storytelling-shots"
        :aria-label="t('storytelling.title')"
      >
        <li
          v-for="row in review.coverage.rows"
          :key="row.beatId"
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
          <p v-else-if="row.choices[0]" class="range">
            {{ choiceLabel(row.choices[0], 0) }}
          </p>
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
      :composition="review.snapshot.composition"
      :busy="busy || loading"
      @download="run(true, $event)"
      @edit-narration="emit('editNarration', $event)"
    />
  </section>
</template>

<style scoped>
.coverage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--of-space-3);
  padding: var(--of-space-5);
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
.intent {
  white-space: pre-wrap;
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
li {
  padding-block: var(--of-space-2);
}
li + li {
  border-top: 1px solid var(--of-border-subtle);
}
</style>
