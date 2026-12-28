<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import type { Job } from "@openfilm/core";
import { formatNumber } from "../i18n";

const props = defineProps<{
  job: Job;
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
</template>
