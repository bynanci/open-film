<script setup lang="ts">
import { ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { formatDuration } from "../i18n/format";

const props = defineProps<{ createdAt: string }>();
const { t } = useI18n();
// Some providers only report progress at segment boundaries. Show time since
// submission separately, without estimating completion or polling the server.
const elapsed = ref<number>();
watch(
  () => {
    const start = Date.parse(props.createdAt);
    if (Number.isFinite(start) && start <= Date.now()) return start;
  },
  (start, _, onCleanup) => {
    elapsed.value = undefined;
    if (start === undefined) return;
    const tick = () => {
      elapsed.value = Math.max(0, Math.floor((Date.now() - start) / 1000));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    onCleanup(() => window.clearInterval(timer));
  },
  { immediate: true },
);
</script>

<template>
  <time
    v-if="elapsed !== undefined"
    :datetime="`PT${elapsed}S`"
    aria-live="off"
    >{{
      t("precision.jobElapsed", {
        duration: formatDuration(elapsed, { fractional: false }),
      })
    }}</time
  >
</template>

<style scoped>
time {
  font-variant-numeric: tabular-nums;
}
</style>
