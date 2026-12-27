<script setup lang="ts">
import type { TranscriptSegment } from "@openfilm/core";
import { computed } from "vue";
import PrecisionTranscriptSegment from "./PrecisionTranscriptSegment.vue";

const props = defineProps<{
  segments: readonly TranscriptSegment[];
  playhead: number;
  formatTime: (value: number) => string;
}>();
defineEmits<{ seek: [time: number] }>();

// Provider words may overlap or extend beyond their segment. Bound each
// row by all of its visible evidence, then keep inactive row props stable.
const rows = computed(() =>
  props.segments.map((segment) => {
    let { start, end } = segment;
    if (segment.alignmentState !== "text-edited") {
      for (const word of segment.words ?? []) {
        start = Math.min(start, word.start);
        end = Math.max(end, word.end);
      }
    }
    return { segment, start, end };
  }),
);
</script>

<template>
  <PrecisionTranscriptSegment
    v-for="{ segment, start, end } in rows"
    :key="segment.id"
    :segment="segment"
    :playhead="playhead >= start && playhead < end ? playhead : undefined"
    :format-time="formatTime"
    @seek="$emit('seek', $event)"
  />
</template>
