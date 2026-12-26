<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, onBeforeUnmount, ref, shallowRef } from "vue";
import { useI18n } from "vue-i18n";
import type {
  Clip,
  Composition,
  MediaAsset,
  ProjectTimebaseV1,
} from "@openfilm/core";
import {
  eligibleBackground,
  hasBackgroundLayer,
  type TimelineCommand,
} from "@openfilm/solver";
import { api, thumbnailUrl, type SourceStatus } from "../api";

const props = defineProps<{
  clip: Clip;
  composition: Composition;
  timebase: ProjectTimebaseV1;
  sourceStatuses?: Record<string, SourceStatus>;
  disabled: boolean;
}>();
const emit = defineEmits<{
  command: [command: TimelineCommand, assets: readonly MediaAsset[]];
}>();
const { t } = useI18n();
const available = computed(
  () =>
    props.composition.tracks.some(
      (track) =>
        track.visible !== false &&
        track.clips.some((clip) => clip.id === props.clip.id),
    ) && !hasBackgroundLayer(props.composition, props.clip, props.timebase),
);
const query = ref("");
const loading = ref(false);
const failed = ref(false);
const results = shallowRef<MediaAsset[]>();
const page = computed(() =>
  results.value?.filter((item) => {
    const status = props.sourceStatuses?.[item.id];
    return (
      (!status || status.status === "available") &&
      eligibleBackground(props.clip, item)
    );
  }),
);
const cursors: string[] = [];
const index = ref(0);
const next = ref<string | null>(null);
const selected = ref("");
const chosen = computed(() =>
  page.value?.find((item) => item.id === selected.value),
);
let generation = 0;
onBeforeUnmount(() => {
  generation++;
});
function reset() {
  generation++;
  loading.value = false;
  failed.value = false;
  results.value = undefined;
  selected.value = "";
  cursors.length = 0;
  index.value = 0;
  next.value = null;
}
async function browse(position = 0) {
  if (props.disabled || loading.value) return;
  const owner = ++generation;
  const params = new URLSearchParams({
    cursorMode: "keyset",
    limit: "24",
    search: query.value.trim(),
  });
  if (position > 0) {
    const cursor = cursors[position];
    if (!cursor) return;
    params.set("cursor", cursor);
  }
  loading.value = true;
  failed.value = false;
  selected.value = "";
  try {
    const result = await api.assets(params);
    if (owner !== generation) return;
    index.value = position;
    next.value = result.nextCursor ?? null;
    if (next.value) cursors[position + 1] = next.value;
    results.value = result.assets;
  } catch {
    if (owner === generation) failed.value = true;
  } finally {
    if (owner === generation) loading.value = false;
  }
}
function add() {
  if (
    !available.value ||
    props.disabled ||
    loading.value ||
    failed.value ||
    !chosen.value
  )
    return;
  emit(
    "command",
    {
      type: "chromaKey.background.add",
      foregroundClipId: props.clip.id,
      assetId: chosen.value.id,
      clipId: crypto.randomUUID(),
    },
    [chosen.value],
  );
}
</script>

<template>
  <fieldset
    v-if="available"
    class="editor-fields key-background"
    :disabled="disabled"
  >
    <legend>{{ t("editor.chromaBackground.title") }}</legend>
    <p class="editor-note">{{ t("editor.chromaBackground.hint") }}</p>
    <div class="editor-actions">
      <label class="editor-field">
        {{ t("editor.chromaBackground.search") }}
        <input
          v-model="query"
          type="search"
          maxlength="128"
          @input="reset"
          @keydown.enter.prevent="browse()"
        />
      </label>
      <button
        type="button"
        class="editor-button"
        data-testid="chroma-background-browse"
        :disabled="loading"
        @click="browse()"
      >
        {{ t("editor.chromaBackground.browse") }}
      </button>
    </div>
    <p v-if="loading || failed" class="editor-note" role="status">
      {{
        t(
          loading
            ? "editor.chromaBackground.loading"
            : "editor.chromaBackground.failed",
        )
      }}
    </p>
    <template v-else-if="page">
      <label v-if="page.length" class="editor-field">
        {{ t("editor.chromaBackground.asset") }}
        <select v-model="selected" data-testid="chroma-background-asset">
          <option value="" disabled>
            {{ t("editor.chromaBackground.choose") }}
          </option>
          <option v-for="item in page" :key="item.id" :value="item.id">
            {{ item.name }}
          </option>
        </select>
      </label>
      <p v-else class="editor-note" role="status">
        {{ t("editor.chromaBackground.empty") }}
      </p>
      <div v-if="index || next" class="editor-actions">
        <button
          type="button"
          class="editor-button"
          :disabled="!index"
          @click="browse(index - 1)"
        >
          {{ t("editor.chromaBackground.previous") }}
        </button>
        <button
          type="button"
          class="editor-button"
          :disabled="!next"
          @click="browse(index + 1)"
        >
          {{ t("editor.chromaBackground.next") }}
        </button>
      </div>
      <div v-if="chosen" class="editor-actions">
        <img :src="thumbnailUrl(chosen.id)" :alt="chosen.name" />
        <button
          type="button"
          data-testid="chroma-background-add"
          class="editor-button primary"
          @click="add"
        >
          {{ t("editor.chromaBackground.add") }}
        </button>
      </div>
    </template>
  </fieldset>
</template>

<style scoped>
.key-background {
  min-width: 0;
  gap: var(--of-space-2);
}
.editor-field {
  flex: 1 1 9rem;
  min-width: 0;
}
img {
  width: 5rem;
  aspect-ratio: 16 / 9;
  border-radius: 4px;
  object-fit: contain;
}
</style>
