<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { Composition } from "@openfilm/core";
import { buildStorytellingCoverage } from "@openfilm/exporters";
import { api } from "../api";

const props = defineProps<{
  projectId: string;
  composition: Composition;
  busy: boolean;
}>();
const { t } = useI18n();
const review = shallowRef<{
  revision: string;
  coverage: ReturnType<typeof buildStorytellingCoverage>;
  titles: string[];
}>();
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
watch(
  [() => props.projectId, () => JSON.stringify(props.composition)],
  invalidate,
  { flush: "sync" },
);
onBeforeUnmount(invalidate);

function download(json: string) {
  const url = URL.createObjectURL(
    new Blob([json], { type: "application/json" }),
  );
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = "storytelling-coverage.json";
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

async function run(save: boolean) {
  if (props.busy || operation || (save && !review.value)) return;
  const request = new AbortController();
  operation = request;
  loading.value = true;
  error.value = undefined;
  if (!save) review.value = undefined;
  try {
    const state = await api.editor(props.composition.id, request.signal);
    if (operation !== request) return;
    // The editor response includes a revision but no project identifier.
    const { project } = await api.project();
    if (operation !== request) return;
    const savedCut = project?.timelines.find(
      (cut) => cut.id === props.composition.id,
    );
    const savedStory = project?.stories.find(
      (story) => story.id === props.composition.storyId,
    );
    const cut = JSON.stringify(state.composition);
    if (
      props.busy ||
      project?.id !== props.projectId ||
      !state.revision ||
      JSON.stringify(savedStory) !== JSON.stringify(state.story) ||
      JSON.stringify(savedCut) !== cut ||
      cut !== JSON.stringify(props.composition) ||
      (save && review.value?.revision !== state.revision)
    ) {
      review.value = undefined;
      error.value = "stale";
      return;
    }
    if (save && review.value) {
      download(JSON.stringify(review.value.coverage.document));
      return;
    }
    const coverage = buildStorytellingCoverage(
      state.story,
      state.composition,
      state.assets,
    );
    const titles = state.story.beats.flatMap((beat, index) =>
      coverage.document.mappings[index]?.status === "unresolved"
        ? [beat.title]
        : [],
    );
    review.value = { revision: state.revision, coverage, titles };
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
    <h3>{{ t("storytelling.title") }}</h3>
    <p>{{ t("storytelling.help") }}</p>
    <p class="privacy">{{ t("storytelling.privacy") }}</p>
    <div class="actions">
      <button
        type="button"
        data-testid="storytelling-prepare"
        :disabled="busy || loading"
        @click="run(false)"
      >
        {{ t("storytelling.prepare") }}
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
      <template v-if="review.titles.length">
        <p>{{ t("storytelling.unresolved") }}</p>
        <ul data-testid="storytelling-unresolved">
          <li v-for="(title, index) in review.titles" :key="index">
            {{ title }}
          </li>
        </ul>
      </template>
    </template>
  </section>
</template>

<style scoped>
.coverage {
  display: grid;
  gap: var(--of-space-3);
  padding: var(--of-space-5);
  margin-block: var(--of-space-5);
  background: var(--of-surface-1);
  border-radius: var(--of-radius-lg);
  box-shadow: var(--of-shadow-soft);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
h3,
p,
ul {
  margin: 0;
}
.privacy {
  color: var(--of-text-secondary);
  font-size: var(--of-font-caption);
}
.actions {
  display: flex;
  gap: var(--of-space-2);
  flex-wrap: wrap;
}
button {
  border: 0;
  border-radius: var(--of-radius-md);
  padding: var(--of-space-2) var(--of-space-4);
  min-height: 44px;
  color: var(--of-text-primary);
  background: var(--of-surface-2);
}
button:focus-visible {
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
[role="alert"] {
  color: var(--of-danger);
}
ul {
  max-height: 12rem;
  overflow: auto;
  padding-inline-start: 1.5rem;
}
</style>
