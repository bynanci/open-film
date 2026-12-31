<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { sourceUrl } from "../api";
import { shotTime } from "../i18n/format";

const props = defineProps<{
  projectId: string;
  revision: string;
  assetId: string;
  sourceIn: number;
  sourceOut: number;
  title: string;
  busy: boolean;
  hasChoices: boolean;
}>();
const emit = defineEmits<{ openInEdit: [sourceTime: number] }>();
const { t } = useI18n();
const video = ref<HTMLVideoElement>();
const positions = [
  { key: "first", fraction: 0.1 },
  { key: "middle", fraction: 0.5 },
  { key: "last", fraction: 0.9 },
] as const;
const selected = ref<(typeof positions)[number]>(positions[1]);
const target = computed(
  () =>
    props.sourceIn +
    (props.sourceOut - props.sourceIn) * selected.value.fraction,
);
const status = ref<"loading" | "ready" | "failed">("loading");
let timer: ReturnType<typeof setTimeout> | undefined;

function fail() {
  clearTimeout(timer);
  if (status.value === "failed") return;
  status.value = "failed";
  release();
}
function waitForFrame() {
  clearTimeout(timer);
  status.value = "loading";
  timer = setTimeout(fail, 15_000);
}
function seek() {
  const player = video.value;
  if (!player || status.value === "failed" || player.readyState < 1) return;
  const time = target.value;
  if (
    !Number.isFinite(time) ||
    time < props.sourceIn ||
    time >= props.sourceOut ||
    time >= player.duration
  )
    return fail();
  waitForFrame();
  try {
    player.currentTime = time;
  } catch {
    fail();
  }
}
function present() {
  const player = video.value;
  if (
    !player ||
    status.value !== "loading" ||
    player.seeking ||
    player.readyState < 2
  )
    return;
  // Metadata and a previous seek can arrive after a newer request.
  if (
    !Number.isFinite(player.currentTime) ||
    player.currentTime < props.sourceIn ||
    player.currentTime >= props.sourceOut ||
    Math.abs(player.currentTime - target.value) > 0.005
  )
    return;
  clearTimeout(timer);
  status.value = "ready";
}
function choose(position: (typeof positions)[number]) {
  if (position.key === selected.value.key) return;
  selected.value = position;
  seek();
}
function openInEdit() {
  if (
    props.busy ||
    status.value !== "ready" ||
    !video.value ||
    video.value.seeking
  )
    return;
  emit("openInEdit", target.value);
}
onMounted(waitForFrame);
function release() {
  clearTimeout(timer);
  const player = video.value;
  if (!player) return;
  player.pause();
  player.removeAttribute("src");
  player.load();
}
onBeforeUnmount(release);
</script>

<template>
  <div
    data-testid="storytelling-shot-reader"
    class="shot-reader"
    role="group"
    :aria-label="t('storytelling.frame.label', { title })"
  >
    <div
      v-if="status !== 'failed'"
      class="picture"
      :aria-busy="status === 'loading'"
    >
      <video
        ref="video"
        :class="{ ready: status === 'ready' }"
        crossorigin="anonymous"
        :src="sourceUrl(assetId, revision, projectId)"
        muted
        playsinline
        disablepictureinpicture
        preload="metadata"
        :aria-label="t('storytelling.frame.label', { title })"
        @loadedmetadata="seek"
        @loadeddata="present"
        @seeked="present"
        @canplay="present"
        @error="fail"
      />
      <span v-if="status === 'loading'" role="status">{{
        t("storytelling.frame.loading")
      }}</span>
    </div>
    <p v-if="status === 'failed'" role="alert">
      {{ t("storytelling.frame.failed") }}
    </p>
    <template v-else>
      <div class="positions">
        <button
          v-for="position in positions"
          :key="position.key"
          type="button"
          :aria-pressed="position.key === selected.key"
          @click="choose(position)"
        >
          {{ t(`storytelling.frame.${position.key}`) }}
        </button>
      </div>
      <p aria-live="polite">
        {{ t("storytelling.frame.note", { time: shotTime(target) }) }}
      </p>
      <p v-if="hasChoices">{{ t("storytelling.frame.leaving") }}</p>
      <button
        type="button"
        data-testid="storytelling-open-shot"
        :disabled="busy || status !== 'ready'"
        @click="openInEdit"
      >
        {{ t("storytelling.frame.openInEdit") }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.shot-reader {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--of-space-2);
  padding-block: var(--of-space-2);
}
.picture {
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  background: var(--of-surface-3);
  align-items: center;
  justify-items: center;
  aspect-ratio: 16/9;
  width: min(100%, 28rem);
  overflow: hidden;
  border-radius: var(--of-radius-md);
}
.picture video,
.picture span {
  grid-area: 1/1;
}
.picture video {
  min-width: 0;
  min-height: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  visibility: hidden;
  pointer-events: none;
}
.picture .ready {
  visibility: visible;
}
.positions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--of-space-1);
}
button {
  border: 1px solid var(--of-border-subtle);
  border-radius: var(--of-radius-md);
  min-height: 44px;
  padding: var(--of-space-1) clamp(var(--of-space-1), 2cqi, var(--of-space-3));
  min-width: 44px;
  background: var(--of-surface-2);
  color: var(--of-text-primary);
  font: inherit;
}
button:not(:disabled) {
  cursor: pointer;
}
button:disabled {
  opacity: 0.65;
}
button[aria-pressed="true"] {
  color: var(--of-accent-ink);
  background: var(--of-accent);
}
button:focus-visible {
  outline: 2px solid var(--of-focus);
  outline-offset: 3px;
}
[role="alert"] {
  color: var(--of-danger);
}
p {
  margin: 0;
  color: var(--of-text-secondary);
  font-size: var(--of-font-caption);
}
</style>
