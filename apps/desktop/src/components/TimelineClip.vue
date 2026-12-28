<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref } from "vue";
import { observeTimelineThumbnail } from "../thumbnail-viewport";
import type { Clip, MediaAsset } from "@openfilm/core";
import type { SourceStatus } from "../api";
import { useI18n } from "vue-i18n";
import { formatDuration as duration, formatNumber } from "../i18n";
import Icon from "./Icon.vue";

const props = defineProps<{
  clip: Clip;
  selected: boolean;
  assetName?: string;
  thumbnailSrc?: string;
  mediaType?: MediaAsset["mediaType"];
  sourceStatus?: SourceStatus["status"];
}>();
const emit = defineEmits<{
  select: [clip: Clip];
  dragStart: [clipId: string];
  dragEnd: [];
  drop: [targetClip: Clip];
}>();
const { t } = useI18n();
// Observe the persistent keyboard target. Its thumbnail can arrive later,
// including after relinking, and should always use the current asset.
const button = ref<HTMLButtonElement>();
const canObserve = typeof IntersectionObserver === "function";
const nearby = ref(!canObserve);
let stopWaiting: (() => void) | undefined;
onMounted(() => {
  if (canObserve && button.value)
    stopWaiting = observeTimelineThumbnail(button.value, (visible) => {
      nearby.value = visible;
    });
});
onBeforeUnmount(() => stopWaiting?.());
// A viewport change should update only the image. Tracking nearby in the
// button render repeats all clip metadata work during cross-beat selection.
const ClipThumbnail = () =>
  nearby.value || props.selected
    ? h("img", {
        crossorigin: "anonymous",
        src: props.thumbnailSrc,
        decoding: "async",
        alt: "",
        loading: canObserve ? "eager" : "lazy",
        draggable: "false",
      })
    : null;

const name = computed(
  () => props.assetName ?? props.clip.title ?? t("editor.media"),
);
const sourceNotice = computed(() =>
  props.sourceStatus && props.sourceStatus !== "available"
    ? t(
        props.sourceStatus === "missing"
          ? "editor.source.missingShort"
          : "editor.source.inaccessibleShort",
      )
    : "",
);
const timing = computed(() => {
  const speed = props.clip.transform?.speed;
  return (
    duration(props.clip.timelineDuration) +
    (speed && speed !== 1 ? ` · ${formatNumber(speed)}×` : "") +
    (props.clip.transition ? ` · ${t("editor.clip.fade")}` : "")
  );
});
</script>

<template>
  <button
    :id="`clip-${clip.id}`"
    ref="button"
    class="editor-clip"
    :class="{ selected, locked: clip.locked }"
    :style="{
      width: `${Math.min(240, Math.max(120, clip.timelineDuration * 24))}px`,
    }"
    :aria-label="
      t(clip.locked ? 'editor.clip.selectLocked' : 'editor.clip.select', {
        name: [sourceNotice, name, timing].filter(Boolean).join(' '),
      }) +
      (clip.userOverrides?.isUserPinned ? ` · ${t('editor.pins.pinned')}` : '')
    "
    :aria-pressed="selected"
    :draggable="!clip.locked"
    @click="emit('select', clip)"
    @dragstart="emit('dragStart', clip.id)"
    @dragend="emit('dragEnd')"
    @dragover.prevent
    @drop.prevent="emit('drop', clip)"
  >
    <ClipThumbnail v-if="thumbnailSrc" />
    <span v-else class="editor-source-empty"
      ><Icon :name="mediaType === 'audio' ? 'volume' : 'film'"
    /></span>
    <span v-if="sourceNotice" class="editor-clip-source-status">{{
      `${sourceNotice} `
    }}</span>
    <span
      v-if="clip.userOverrides?.isUserPinned || clip.locked"
      class="editor-clip-badge"
    >
      <span
        v-if="clip.userOverrides?.isUserPinned"
        data-testid="user-pin-marker"
        :title="t('editor.pins.hint')"
        ><Icon name="pin" :size="12" /><span class="sr-only">{{
          t("editor.pins.pinned")
        }}</span></span
      >
      <span v-if="clip.locked" :title="t('editor.clip.locked')"
        ><Icon name="lock" :size="12" /><span class="sr-only">{{
          t("editor.clip.locked")
        }}</span></span
      ></span
    ><span class="editor-clip-meta"
      ><strong>{{ name }}</strong>
      <small>{{ ` ${timing}` }}</small>
    </span>
  </button>
</template>
