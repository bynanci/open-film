<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  useId,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import {
  FRAME_SCOPE_MAX_DIMENSION,
  type DecodedFrameSample,
} from "../frame-scopes";

const props = defineProps<{
  capture: () => Promise<DecodedFrameSample | undefined>;
  disabled: boolean;
}>();
const emit = defineEmits<{ pick: [color: string] }>();
const { t } = useI18n();
const helpId = useId();
const trigger = ref<HTMLButtonElement>();
const canvas = ref<HTMLCanvasElement>();
const sample = shallowRef<DecodedFrameSample>();
const busy = ref(false);
const failed = ref(false);
const x = ref(0);
const y = ref(0);
let generation = 0;

const color = computed(() => {
  const frame = sample.value;
  if (!frame) return;
  const start = (y.value * frame.width + x.value) * 4;
  if (!frame.pixels[start + 3]) return;
  return (
    "#" +
    Array.from(frame.pixels.subarray(start, start + 3), (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("")
  );
});

function reset() {
  generation++;
  sample.value = undefined;
  failed.value = false;
  busy.value = false;
}
onBeforeUnmount(reset);
watch(() => props.disabled, reset, { flush: "sync" });

async function open() {
  if (props.disabled || busy.value) return;
  const owner = ++generation;
  busy.value = true;
  failed.value = false;
  try {
    const frame = await props.capture();
    if (owner !== generation) return;
    if (
      !frame ||
      ![frame.width, frame.height].every(
        (n) => Number.isInteger(n) && n > 0 && n <= FRAME_SCOPE_MAX_DIMENSION,
      ) ||
      frame.pixels.length !== frame.width * frame.height * 4
    ) {
      failed.value = true;
      return;
    }
    // This snapshot is the ungraded source, even when Record is already keyed.
    x.value = Math.floor(frame.width / 2);
    y.value = Math.floor(frame.height / 2);
    sample.value = frame;
    await nextTick();
    if (owner !== generation) return;
    const context = canvas.value?.getContext("2d");
    if (!context) {
      sample.value = undefined;
      failed.value = true;
      return;
    }
    const image = context.createImageData(frame.width, frame.height);
    image.data.set(frame.pixels);
    context.putImageData(image, 0, 0);
    canvas.value?.parentElement?.focus();
  } catch {
    if (owner === generation) {
      sample.value = undefined;
      failed.value = true;
    }
  } finally {
    if (owner === generation) busy.value = false;
  }
}

function close() {
  reset();
  void nextTick(() => trigger.value?.focus());
}
function move(dx: number, dy: number) {
  if (!sample.value) return;
  x.value = Math.min(sample.value.width - 1, Math.max(0, x.value + dx));
  y.value = Math.min(sample.value.height - 1, Math.max(0, y.value + dy));
}
function point(event: MouseEvent) {
  const rect = canvas.value?.getBoundingClientRect();
  const frame = sample.value;
  if (!frame || !rect || !rect.width || !rect.height) return;
  const px = Math.floor(
    ((event.clientX - rect.left) * frame.width) / rect.width,
  );
  const py = Math.floor(
    ((event.clientY - rect.top) * frame.height) / rect.height,
  );
  move(px - x.value, py - y.value);
}
function pick(event: MouseEvent) {
  if (props.disabled || !sample.value) return;
  // Keyboard-generated clicks have no pointer coordinates.
  if (event.detail) point(event);
  if (!color.value) return;
  emit("pick", color.value);
  close();
}
</script>

<template>
  <div class="sampler" @keydown.esc.stop.prevent="close">
    <button
      v-if="!sample"
      ref="trigger"
      type="button"
      class="editor-button"
      data-testid="chroma-key-sample"
      :disabled="disabled || busy"
      @click="open"
    >
      {{ t("editor.chromaSampler.open") }}
    </button>
    <p v-if="failed" class="editor-note" role="alert">
      {{ t("editor.chromaSampler.failed") }}
    </p>
    <template v-if="sample">
      <p :id="helpId" class="editor-note">
        {{ t("editor.chromaSampler.help") }}
      </p>
      <button
        type="button"
        class="frame"
        data-testid="chroma-key-sample-frame"
        :aria-label="t('editor.chromaSampler.pick')"
        :aria-describedby="helpId"
        :disabled="disabled"
        @pointermove="point"
        @click="pick"
        @keydown.left.stop.prevent="move(-1, 0)"
        @keydown.right.stop.prevent="move(1, 0)"
        @keydown.up.stop.prevent="move(0, -1)"
        @keydown.down.stop.prevent="move(0, 1)"
      >
        <canvas
          ref="canvas"
          :width="sample.width"
          :height="sample.height"
          aria-hidden="true"
        />
        <span
          class="target"
          aria-hidden="true"
          :style="{
            left: ((x + 0.5) / sample.width) * 100 + '%',
            top: ((y + 0.5) / sample.height) * 100 + '%',
          }"
        />
      </button>
      <div class="editor-actions">
        <output>{{
          color?.toUpperCase() ?? t("editor.chromaSampler.transparent")
        }}</output>
        <button type="button" class="editor-button" @click="close">
          {{ t("editor.chromaKey.cancel") }}
        </button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.sampler {
  display: grid;
  gap: var(--of-space-2);
  min-width: 0;
}
.frame {
  position: relative;
  justify-self: center;
  max-width: 100%;
  min-width: 0;
  padding: 0;
  border: 0;
  line-height: 0;
  background: var(--of-player);
  cursor: crosshair;
}
.frame:focus-visible {
  outline: 2px solid var(--of-focus);
  outline-offset: 3px;
}
canvas {
  display: block;
  max-width: 100%;
  max-height: 15rem;
}
.target {
  position: absolute;
  width: 10px;
  height: 10px;
  border: 2px solid white;
  border-radius: 50%;
  box-shadow:
    0 0 0 1px black,
    inset 0 0 0 1px black;
  transform: translate(-50%, -50%);
  pointer-events: none;
}
output {
  font-family: var(--of-font-mono);
}
</style>
