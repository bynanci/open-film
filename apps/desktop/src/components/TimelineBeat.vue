<script setup lang="ts">
import type { Clip, MediaAsset } from "@openfilm/core";
import { useId } from "vue";
import { useI18n } from "vue-i18n";
import { thumbnailUrl, type SourceStatus } from "../api";
import { formatDuration as duration, formatNumber } from "../i18n";
import TimelineClip from "./TimelineClip.vue";

// Keep a beat's whole lane stable when the inspector or another beat updates.
// The heading can be selected independently of the clip in the player.
defineProps<{
  group: {
    id: string;
    title: string;
    intent?: string;
    clips: Clip[];
    duration: number;
  };
  index: number;
  selected: boolean;
  selectedClipId?: string;
  assetMap: ReadonlyMap<string, MediaAsset>;
  sourceStatuses?: Record<string, SourceStatus>;
}>();
const emit = defineEmits<{
  chooseBeat: [id: string];
  select: [clip: Clip];
  dragStart: [clipId: string];
  dragEnd: [];
  drop: [clip: Clip];
}>();
const { t } = useI18n();
const detailsId = useId();
</script>

<template>
  <section
    class="editor-beat"
    :class="{
      selected,
      'editor-beat-empty': !group.clips.length,
    }"
    :aria-label="t('editor.beats.beatLabel', { title: group.title })"
  >
    <div class="editor-beat-heading">
      <span class="editor-beat-number">{{
        formatNumber(index + 1, { minimumIntegerDigits: 2 })
      }}</span>
      <span class="editor-beat-copy">
        <button
          type="button"
          class="editor-beat-action"
          :title="group.title"
          :aria-label="t('editor.beats.editLabel', { title: group.title })"
          :aria-describedby="`${detailsId}-intent ${detailsId}-time`"
          @click="emit('chooseBeat', group.id)"
        >
          <strong>{{ group.title }}</strong>
        </button>
        <small :id="`${detailsId}-intent`" :title="group.intent">{{
          group.intent || t("editor.beats.intentHint")
        }}</small>
      </span>
      <span :id="`${detailsId}-time`" class="editor-beat-time">
        {{ duration(group.duration) }}
        <small>{{
          t(
            "editor.beats.clipCount",
            { count: formatNumber(group.clips.length) },
            group.clips.length,
          )
        }}</small>
      </span>
    </div>
    <div
      class="editor-clip-lane"
      role="group"
      :aria-label="t('editor.beats.clipsLabel', { title: group.title })"
    >
      <!-- Clip and asset snapshots are immutable. Reuse unchanged VNodes
           in both affected lanes while keeping live source status reactive. -->
      <TimelineClip
        v-for="clip in group.clips"
        :key="clip.id"
        v-memo="[
          clip,
          selectedClipId === clip.id,
          assetMap.get(clip.assetId),
          sourceStatuses?.[clip.assetId]?.status,
        ]"
        :clip="clip"
        :selected="selectedClipId === clip.id"
        :asset-name="assetMap.get(clip.assetId)?.name"
        :thumbnail-src="
          assetMap.get(clip.assetId)?.thumbnailUri
            ? thumbnailUrl(clip.assetId)
            : undefined
        "
        :media-type="assetMap.get(clip.assetId)?.mediaType"
        :source-status="sourceStatuses?.[clip.assetId]?.status"
        @select="emit('select', $event)"
        @drag-start="emit('dragStart', $event)"
        @drag-end="emit('dragEnd')"
        @drop="emit('drop', $event)"
      />
      <p v-if="!group.clips.length" class="editor-note">
        {{ t("editor.beats.empty") }}
      </p>
    </div>
  </section>
</template>
