<script setup lang="ts">
import {
  computed,
  onActivated,
  onBeforeUnmount,
  onMounted,
  ref,
  useId,
  watch,
} from "vue";
import { whenThumbnailNear } from "../thumbnail-viewport";
import { useI18n } from "vue-i18n";
import type { MediaAsset } from "@openfilm/core";
import { thumbnailUrl, type SourceStatus } from "../api";
import { formatDuration } from "../i18n";
import Icon from "./Icon.vue";
import { sourcePreview } from "../sourcePresentation";
const { t } = useI18n();
const props = defineProps<{
  asset: MediaAsset;
  selected?: boolean;
  choice?: boolean;
  chosen?: boolean;
  sourceStatus?: SourceStatus;
  mutationDisabled?: boolean;
}>();
defineEmits<{
  select: [asset: MediaAsset];
  toggle: [asset: MediaAsset, key: "favorite" | "rejected" | "locked"];
}>();
const failed = ref(false);
const descriptionId = useId();
const imageButton = ref<HTMLButtonElement>();
const nearby = ref(false);
let stopWaiting: (() => void) | undefined;
onMounted(() => {
  if (imageButton.value)
    stopWaiting = whenThumbnailNear(
      imageButton.value,
      () => {
        nearby.value = true;
      },
      props.choice,
    );
});
onBeforeUnmount(() => stopWaiting?.());
// A return to the Library used to remount each card, which also retried
// transient thumbnail errors. Keep that retry on reactivation.
onActivated(() => {
  failed.value = false;
});
const previewAspect = computed(() => {
  const dimensions = props.asset.dimensions;
  if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) return 1;
  return Math.min(1.6, Math.max(0.68, dimensions.width / dimensions.height));
});
const previewFit = computed(() => {
  const dimensions = props.asset.dimensions;
  if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0)
    return "cover";
  const ratio = dimensions.width / dimensions.height;
  return ratio < 0.68 || ratio > 1.6 ? "contain" : "cover";
});
const previewStyle = computed(() => ({
  "--asset-aspect-ratio": String(previewAspect.value),
  "--asset-object-fit": previewFit.value,
}));
const sourceInfo = computed(() => sourcePreview(props.asset));
const kind = computed(() =>
  sourceInfo.value.requiresReframedExport
    ? "kind360"
    : props.asset.mediaType === "image"
      ? "kindPhoto"
      : props.asset.mediaType === "audio"
        ? "kindAudio"
        : "kindVideo",
);
// Reimport can rebuild the same cache URI. A fresh catalog object means retry
// a thumbnail that failed earlier, without requiring the Library to remount.
watch(
  () => props.asset,
  () => {
    failed.value = false;
  },
);
</script>

<template>
  <article
    class="asset-card"
    :class="{
      'is-selected': selected,
      'is-rejected': asset.state.rejected,
      'is-chosen': chosen,
      'is-locked': asset.state.locked,
      'is-missing': sourceStatus && sourceStatus.status !== 'available',
    }"
  >
    <div class="asset-thumbnail">
      <button
        ref="imageButton"
        :aria-describedby="descriptionId"
        :title="
          sourceStatus && sourceStatus.status !== 'available'
            ? t('media.card.offlineHelp')
            : undefined
        "
        class="asset-image-button"
        :style="previewStyle"
        :aria-label="
          t(
            `media.card.${choice ? (chosen ? 'remove' : 'select') : 'inspect'}`,
            {
              name: asset.name,
            },
          )
        "
        :aria-pressed="choice ? !!chosen : !!selected"
        :disabled="choice && mutationDisabled"
        @click="$emit('select', asset)"
      >
        <img
          v-if="asset.thumbnailUri && !failed"
          crossorigin="anonymous"
          :src="nearby ? thumbnailUrl(asset.id) : undefined"
          :alt="nearby ? asset.name : ''"
          decoding="async"
          loading="lazy"
          @error="failed = true"
        />
      </button>
      <div :id="descriptionId" class="asset-thumbnail-details">
        <div v-if="!asset.thumbnailUri || failed" class="thumbnail-empty">
          <Icon
            :name="asset.mediaType === 'audio' ? 'volume' : 'film'"
            :size="30"
          />
          <span>{{
            sourceInfo.requiresReframedExport
              ? t("media.source.kind360")
              : !sourceInfo.previewSupported
                ? t("media.source.previewUnavailable")
                : asset.mediaType === "audio"
                  ? t("media.card.audioRecording")
                  : t("media.card.noPreview")
          }}</span>
        </div>
        <span class="asset-type"
          ><Icon
            :name="
              asset.mediaType === 'video'
                ? 'play'
                : asset.mediaType === 'audio'
                  ? 'volume'
                  : 'image'
            "
            :size="12"
          />{{ t(`media.source.${kind}`) }}</span
        >
        <span v-if="asset.duration !== undefined" class="asset-duration">{{
          formatDuration(asset.duration)
        }}</span>
        <span
          v-if="sourceStatus && sourceStatus.status !== 'available'"
          class="asset-source-status"
          >{{
            t(
              `media.card.${sourceStatus.status === "missing" ? "offline" : "inaccessible"}`,
            )
          }}</span
        >
        <span
          v-if="asset.state.locked"
          class="asset-lock-mark"
          role="img"
          :aria-label="t('media.card.lockedState')"
          :title="t('media.card.lockedState')"
          ><Icon name="lock" :size="14"
        /></span>
        <span
          v-if="asset.state.favorite"
          class="asset-favorite-mark"
          role="img"
          :aria-label="t('media.card.favoriteState')"
          :title="t('media.card.favoriteState')"
          ><Icon name="heart" :size="14"
        /></span>
        <span v-if="choice" class="choice-mark" aria-hidden="true"
          ><Icon v-if="chosen" name="check" :size="14" /><span v-else
            >+</span
          ></span
        >
      </div>
    </div>
    <div class="asset-caption">
      <span class="asset-name" :title="asset.name">{{ asset.name }}</span>
      <span v-if="asset.state.rejected" class="asset-rejected-mark">
        {{ t("media.card.rejectedState") }}
      </span>
    </div>
    <div v-if="!choice" class="asset-actions">
      <button
        :class="{ active: asset.state.favorite }"
        :aria-label="
          t(`media.card.${asset.state.favorite ? 'unfavorite' : 'favorite'}`, {
            name: asset.name,
          })
        "
        :aria-pressed="!!asset.state.favorite"
        :disabled="mutationDisabled"
        @click="$emit('toggle', asset, 'favorite')"
      >
        <Icon name="heart" :size="21" />
      </button>
      <button
        :class="{ active: asset.state.locked }"
        :aria-label="
          t(`media.card.${asset.state.locked ? 'unlock' : 'lock'}`, {
            name: asset.name,
          })
        "
        :aria-pressed="!!asset.state.locked"
        :disabled="mutationDisabled"
        @click="$emit('toggle', asset, 'locked')"
      >
        <Icon name="lock" :size="21" />
      </button>
      <button
        :class="{ active: asset.state.rejected }"
        :aria-label="
          t(`media.card.${asset.state.rejected ? 'restore' : 'reject'}`, {
            name: asset.name,
          })
        "
        :aria-pressed="!!asset.state.rejected"
        :disabled="mutationDisabled"
        @click="$emit('toggle', asset, 'rejected')"
      >
        <Icon name="reject" :size="21" />
      </button>
      <span v-if="asset.rating" class="asset-rating"
        ><Icon name="star" :size="11" /> {{ asset.rating }}</span
      >
    </div>
  </article>
</template>
