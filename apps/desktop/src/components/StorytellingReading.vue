<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, onBeforeUnmount, ref, shallowRef, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { Composition, Story } from "@openfilm/core";
import {
  buildStorytellingNarration,
  type StorytellingNarration,
} from "@openfilm/exporters";
import type { NarrationDownload } from "../recording-kit";
import { formatDuration } from "../i18n/format";

const props = defineProps<{
  story: Story;
  composition: Composition;
  busy: boolean;
}>();
const emit = defineEmits<{
  editNarration: [beatId: string];
  download: [file: NarrationDownload];
}>();
const { t } = useI18n();
const reading = shallowRef<StorytellingNarration>();
const loading = ref(false);
const failed = ref(false);
const index = ref(0);
const line = computed(() => reading.value?.rows[index.value]);
const budget = computed(() => {
  const current = line.value;
  if (current?.startMs === undefined || current.endMs === undefined) return;
  return current.endMs - current.startMs;
});
const started = ref<number>();
const elapsed = ref<number>();
let version = 0;

function stop() {
  started.value = undefined;
  elapsed.value = undefined;
}
function reset() {
  version++;
  reading.value = undefined;
  failed.value = false;
  loading.value = false;
  index.value = 0;
  stop();
}
watch([() => props.story, () => props.composition], reset, { flush: "sync" });
watch(
  () => props.busy,
  (busy) => {
    if (busy && started.value !== undefined) stop();
  },
  { flush: "sync" },
);
onBeforeUnmount(reset);
async function toggle() {
  if (props.busy || loading.value) return;
  if (reading.value) {
    reset();
    return;
  }
  const owner = ++version;
  loading.value = true;
  failed.value = false;
  try {
    const result = await buildStorytellingNarration(
      props.story,
      props.composition,
    );
    if (owner === version) reading.value = result;
  } catch {
    if (owner === version) failed.value = true;
  } finally {
    if (owner === version) loading.value = false;
  }
}
function move(step: number) {
  const next = index.value + step;
  if (props.busy || !reading.value?.rows[next]) return;
  stop();
  index.value = next;
}
// The stopwatch reads the monotonic clock on two user actions. No audio
// permissions, animation loop, timer writes or project changes.
function timeRead() {
  if (!line.value || props.busy) return;
  if (started.value === undefined) {
    elapsed.value = undefined;
    started.value = performance.now();
  } else {
    elapsed.value = Math.round(performance.now() - started.value);
    started.value = undefined;
  }
}
function editLine() {
  if (!line.value || props.busy || started.value !== undefined) return;
  emit("editNarration", line.value.beatId);
}
function save(kind: NarrationDownload["kind"]) {
  if (!reading.value || props.busy || started.value !== undefined) return;
  if (kind === "recording") {
    const { document, sheet } = reading.value;
    emit("download", { kind, document, sheet });
    return;
  }
  emit("download", {
    kind,
    json: JSON.stringify(
      kind === "script" ? reading.value.document : reading.value.sheet,
    ),
  });
}
</script>

<template>
  <div class="reading">
    <button
      type="button"
      data-testid="reading-toggle"
      :aria-expanded="!!reading"
      :disabled="loading || busy"
      @click="toggle"
    >
      {{ t(reading ? "storytelling.voice.hide" : "storytelling.voice.show") }}
    </button>
    <span v-if="loading" role="status">{{
      t("storytelling.voice.loading")
    }}</span>
    <p v-if="failed" role="alert">{{ t("storytelling.voice.failed") }}</p>
    <template v-if="reading && line">
      <div class="line" aria-live="polite" aria-atomic="true">
        <div class="meta">
          {{
            t("storytelling.voice.position", {
              current: index + 1,
              total: reading.rows.length,
            })
          }}
        </div>
        <strong>{{ line.title }}</strong>
        <p class="words" dir="auto" data-testid="reading-text">
          {{ line.text }}
        </p>
        <p class="meta" data-testid="reading-budget">
          {{
            budget === undefined
              ? t("storytelling.voice.unknown")
              : t("storytelling.voice.estimate", {
                  at: formatDuration(line.startMs! / 1000),
                  duration: formatDuration(budget / 1000),
                })
          }}
        </p>
      </div>
      <div class="controls">
        <button
          type="button"
          data-testid="reading-prev"
          :disabled="busy || index === 0"
          @click="move(-1)"
        >
          {{ t("storytelling.voice.prev") }}
        </button>
        <button
          type="button"
          class="start"
          data-testid="reading-time"
          :disabled="busy"
          :aria-pressed="started !== undefined"
          @click="timeRead"
        >
          {{
            t(
              started === undefined
                ? "storytelling.voice.start"
                : "storytelling.voice.stop",
            )
          }}
        </button>
        <button
          type="button"
          data-testid="reading-next"
          :disabled="busy || index + 1 === reading.rows.length"
          @click="move(1)"
        >
          {{ t("storytelling.voice.next") }}
        </button>
      </div>
      <p data-testid="reading-result" role="status">
        {{
          started !== undefined
            ? t("storytelling.voice.running")
            : elapsed === undefined
              ? t("storytelling.voice.local")
              : t("storytelling.voice.elapsed", {
                  duration: formatDuration(elapsed / 1000),
                })
        }}
        <span v-if="budget !== undefined && elapsed !== undefined">{{
          t(
            elapsed > budget
              ? "storytelling.voice.over"
              : "storytelling.voice.left",
            { duration: formatDuration(Math.abs(elapsed - budget) / 1000) },
          )
        }}</span>
      </p>
      <button
        type="button"
        data-testid="reading-edit"
        :disabled="busy || started !== undefined"
        @click="editLine"
      >
        {{ t("storytelling.voice.edit") }}
      </button>
      <p class="meta">{{ t("storytelling.voice.privacy") }}</p>
      <div class="controls">
        <button
          type="button"
          data-testid="reading-recording"
          :disabled="busy || started !== undefined"
          @click="save('recording')"
        >
          {{ t("storytelling.voice.recording") }}
        </button>
        <button
          type="button"
          data-testid="reading-script"
          :disabled="busy || started !== undefined"
          @click="save('script')"
        >
          {{ t("storytelling.voice.script") }}
        </button>
        <button
          type="button"
          data-testid="reading-cues"
          :disabled="busy || started !== undefined"
          @click="save('cues')"
        >
          {{ t("storytelling.voice.cues") }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.reading {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--of-space-3);
  border-block-start: 1px solid var(--of-border-subtle);
  padding-block-start: var(--of-space-3);
}
p {
  margin: 0;
}
.line {
  border-inline-start: 3px solid var(--of-accent);
  padding-inline-start: var(--of-space-4);
}
.words {
  white-space: pre-wrap;
  font-size: 1.125rem;
  line-height: 1.7;
  max-block-size: 32vh;
  overflow: auto;
  margin-block: var(--of-space-2);
  user-select: text;
}
.meta {
  font-size: var(--of-font-caption);
  color: var(--of-text-secondary);
  font-variant-numeric: tabular-nums;
}
.controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--of-space-2);
}
button {
  min-height: 44px;
  border: 0;
  border-radius: var(--of-radius-md);
  padding: var(--of-space-2) var(--of-space-4);
  color: var(--of-text-primary);
  background: var(--of-surface-2);
  font: inherit;
  justify-self: start;
}
button:focus-visible {
  outline: 2px solid var(--of-focus);
  outline-offset: 3px;
}
button:hover:not(:disabled) {
  box-shadow: var(--of-shadow-soft);
}
.start {
  color: var(--of-accent-ink);
  background: var(--of-accent);
}
[role="alert"] {
  color: var(--of-danger);
}
</style>
