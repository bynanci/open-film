<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import type { Job } from "@openfilm/core";
import type { AnalysisJobRecoveryState } from "../api";
import { formatNumber } from "../i18n";
import { formatDuration } from "../i18n/format";

const props = defineProps<{
  job: Job;
  recovery?: AnalysisJobRecoveryState;
}>();
const { t, te } = useI18n();
const label = computed(() => {
  const { stage, status } = props.job;
  if (
    (status === "queued" || status === "running") &&
    stage &&
    te(`precision.jobStage.${stage}`)
  )
    return t(`precision.jobStage.${stage}`);
  return t(`precision.jobStatus.${status}`);
});

// Some providers only report progress at segment boundaries. Show time since
// submission separately, without estimating completion or polling the server.
const elapsed = ref<number>();
watch(
  () => {
    const { job, recovery } = props;
    if (
      job.type !== "transcribe" ||
      job.status !== "running" ||
      !job.createdAt ||
      recovery?.jobId !== job.id ||
      !recovery.canCancel
    )
      return;
    const start = Date.parse(job.createdAt);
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
  <span role="status">{{ label }}</span>
  <progress :value="job.progress" max="1" :aria-label="label" />
  <span v-if="job.progress !== undefined">{{
    formatNumber(job.progress, {
      style: "percent",
      maximumFractionDigits: 0,
    })
  }}</span>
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
