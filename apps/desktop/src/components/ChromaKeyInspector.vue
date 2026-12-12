<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, ref, useId } from "vue";
import { useI18n } from "vue-i18n";
import { validateChromaKey, type ChromaKeyV1, type Clip } from "@openfilm/core";
import type { DecodedFrameSample } from "../frame-scopes";
import ChromaKeySampler from "./ChromaKeySampler.vue";

const props = defineProps<{
  clip: Clip;
  disabled: boolean;
  locked: boolean;
  unavailable: boolean;
  recordActive: boolean;
  capture?: () => Promise<DecodedFrameSample | undefined>;
  canShowClip: boolean;
}>();
const emit = defineEmits<{
  preview: [key: ChromaKeyV1 | null, pending: boolean];
  command: [key: ChromaKeyV1 | null];
  showClip: [];
}>();
const { t } = useI18n();
const errorId = useId();
const presets = [
  { name: "green", color: "#00ff00" },
  { name: "blue", color: "#0000ff" },
] as const;
const fields = [
  { name: "similarity", min: 0.01 },
  { name: "blend", min: 0 },
] as const;
function initialValues() {
  const key = props.clip.chromaKey;
  return {
    color: key?.color.toLowerCase() ?? presets[0].color,
    similarity: String(key?.similarity ?? 0.25),
    blend: String(key?.blend ?? 0.08),
  };
}
// Keep partial number inputs (including an empty field) out of the timeline.
const draft = ref(initialValues());
const touched = ref(false);
const candidate = computed(() => {
  try {
    return validateChromaKey({
      version: 1,
      color: draft.value.color,
      similarity: Number.parseFloat(draft.value.similarity),
      blend: Number.parseFloat(draft.value.blend),
    });
  } catch {
    return null;
  }
});
const changed = computed(() => {
  const saved = props.clip.chromaKey;
  return (
    !saved ||
    !candidate.value ||
    candidate.value.color !== saved.color.toLowerCase() ||
    candidate.value.similarity !== saved.similarity ||
    candidate.value.blend !== saved.blend
  );
});
const pending = computed(() => touched.value && changed.value);
function update(field: keyof typeof draft.value, value: string) {
  if (props.disabled) return;
  draft.value[field] = value;
  touched.value = true;
  emit("preview", pending.value ? candidate.value : null, pending.value);
}
function cancel() {
  draft.value = initialValues();
  touched.value = false;
  emit("preview", null, false);
}
function apply() {
  if (props.disabled || !candidate.value || !changed.value) return;
  emit("command", candidate.value);
}
function remove() {
  if (props.disabled || !props.clip.chromaKey) return;
  emit("command", null);
}
</script>

<template>
  <fieldset
    data-testid="chroma-key-inspector"
    class="editor-fields chroma-key"
    :disabled="disabled"
  >
    <legend>{{ t("editor.chromaKey.title") }}</legend>
    <p class="editor-note">{{ t("editor.chromaKey.setup") }}</p>
    <p v-if="locked || unavailable" class="editor-note" role="status">
      {{
        t(locked ? "editor.chromaKey.locked" : "editor.chromaKey.unavailable")
      }}
    </p>
    <p v-else-if="!recordActive" class="editor-note">
      {{ t("editor.chromaKey.recordHint") }}
    </p>
    <button
      v-else-if="canShowClip"
      type="button"
      class="editor-button"
      data-testid="chroma-key-show"
      @click="emit('showClip')"
    >
      {{ t("editor.chromaKey.showClip") }}
    </button>
    <div class="editor-field-pair">
      <button
        v-for="preset in presets"
        :key="preset.name"
        type="button"
        class="editor-button"
        :class="{ selected: draft.color === preset.color }"
        :aria-pressed="draft.color === preset.color"
        :data-testid="`chroma-key-${preset.name}`"
        @click="update('color', preset.color)"
      >
        <span
          class="swatch"
          :style="{ backgroundColor: preset.color }"
          aria-hidden="true"
        ></span>
        {{ t(`editor.chromaKey.${preset.name}`) }}
      </button>
    </div>
    <label class="editor-field key-color">
      {{ t("editor.chromaKey.color") }}
      <input
        type="color"
        data-testid="chroma-key-color"
        :aria-label="t('editor.chromaKey.color')"
        :value="draft.color"
        @input="update('color', ($event.target as HTMLInputElement).value)"
      />
      <code aria-hidden="true">{{ draft.color.toUpperCase() }}</code>
    </label>
    <ChromaKeySampler
      v-if="capture"
      :capture="capture"
      :disabled="disabled"
      @pick="update('color', $event)"
    />
    <div
      v-for="field in fields"
      :key="field.name"
      class="editor-field key-value"
    >
      <label :for="`${errorId}-${field.name}`">
        {{ t(`editor.chromaKey.${field.name}`) }}
      </label>
      <input
        :id="`${errorId}-${field.name}`"
        :data-testid="`chroma-key-${field.name}`"
        type="number"
        :min="field.min"
        max="1"
        step="0.01"
        :aria-describedby="candidate ? undefined : errorId"
        :value="draft[field.name]"
        @input="update(field.name, ($event.target as HTMLInputElement).value)"
      />
      <input
        type="range"
        :min="field.min"
        max="1"
        step="0.01"
        :aria-label="t(`editor.chromaKey.${field.name}`)"
        :value="draft[field.name]"
        @input="update(field.name, ($event.target as HTMLInputElement).value)"
      />
    </div>
    <p
      v-if="!candidate"
      :id="errorId"
      class="editor-note key-error"
      role="alert"
      data-testid="chroma-key-invalid"
    >
      {{ t("editor.chromaKey.invalid") }}
    </p>
    <p
      v-else-if="pending"
      class="editor-note key-preview"
      role="status"
      data-testid="chroma-key-preview"
    >
      {{ t(capture ? "editor.chromaKey.preview" : "editor.chromaKey.draft") }}
    </p>
    <p v-else class="editor-note">{{ t("editor.chromaKey.tuning") }}</p>
    <p v-if="!clip.chromaKey" class="editor-note">
      {{ t("editor.chromaKey.compatibility") }}
    </p>
    <div class="editor-actions">
      <button
        type="button"
        class="editor-button primary"
        data-testid="chroma-key-apply"
        :disabled="disabled || !candidate || !changed"
        @click="apply"
      >
        {{ t("editor.chromaKey.apply") }}
      </button>
      <button
        type="button"
        class="editor-button"
        data-testid="chroma-key-cancel"
        :disabled="disabled || !pending"
        @click="cancel"
      >
        {{ t("editor.chromaKey.cancel") }}
      </button>
      <button
        type="button"
        class="editor-button"
        data-testid="chroma-key-remove"
        :disabled="disabled || !clip.chromaKey"
        @click="remove"
      >
        {{ t("editor.chromaKey.remove") }}
      </button>
    </div>
  </fieldset>
</template>

<style scoped>
.chroma-key {
  gap: var(--of-space-2);
  padding-block: var(--of-space-2) var(--of-space-4);
  margin-block: var(--of-space-4);
  border-bottom: 1px solid var(--of-border-subtle);
}
legend {
  padding: 0;
  font-size: var(--of-font-small);
  font-weight: 600;
}
.editor-note {
  margin: 0;
}
.swatch {
  flex: 0 0 0.85rem;
  height: 0.85rem;
  border-radius: 50%;
  border: 1px solid var(--of-border-subtle);
}
.key-color,
.key-value {
  display: grid;
  align-items: center;
  grid-template-columns: minmax(0, 1fr) minmax(5rem, 33%);
  overflow-wrap: anywhere;
}
.key-color {
  grid-template-columns: minmax(0, 1fr) 3.5rem auto;
}
.key-color code {
  color: var(--of-text-primary);
  font-size: var(--of-font-caption);
}
.key-value input[type="range"] {
  grid-column: 1 / -1;
  width: 100%;
  min-width: 0;
  margin: 0;
}
.key-error {
  color: var(--editor-danger);
}
.key-preview {
  color: var(--of-accent);
}
</style>
