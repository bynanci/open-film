<script setup lang="ts">
// Modified by OpenFilm contributors on 2026-10-18. Preexisting portions retain
// Apache-2.0 grants; current OpenFilm first-party code is Apache-2.0. See LICENSE/NOTICE.

import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { resolveCompatibility } from "@openfilm/exporters";
import { classifyExportWarning } from "../export-warning.js";
import { formatNumber } from "../i18n";
const { t } = useI18n();
const props = defineProps<{
  report?: {
    format: string;
    warnings: string[];
    audioTail?: {
      code: "qa.frameAlignedAudioTail";
      severity: "manual-review-required";
      measurement: "render-frame-policy";
      compositionDurationSeconds: number;
      exportFrameRate: number;
      frameAlignedDurationSeconds: number;
      fullMixSampleCount: number;
      frameAlignedSampleCount: number;
      lostTailSamples: number;
      lostTailMilliseconds: number;
    };
    realNleVerified?: false;
    advancedEdits?: "metadata-only";
    metadataOnlyEdits?: { clipId: string; features: string[] }[];
  };
  format: string;
}>();
const isOtio = computed(
  () =>
    props.format.toLowerCase() === "otio" ||
    props.report?.format.toLowerCase() === "otio",
);
const metadataOnly = computed(
  () =>
    props.report?.advancedEdits === "metadata-only" &&
    (props.report.metadataOnlyEdits === undefined ||
      props.report.metadataOnlyEdits.length > 0),
);
const warnings = computed(() => props.report?.warnings ?? []);
function warningSummary(warning: string): string | undefined {
  const key = classifyExportWarning(warning);
  return key ? t(`media.report.${key}`) : undefined;
}
const warningItems = computed(() =>
  warnings.value.map((warning) => {
    if (warning === "qa.frameAlignedAudioTail")
      return {
        summary: t("exportProfiles.audioTailManualReview"),
        technical: warning,
      };
    if (warning === "collect.offline-quality")
      return { summary: t("collectDelivery.offlineOutput") };
    const summary = warningSummary(warning);
    return summary ? { summary, technical: warning } : { summary: warning };
  }),
);
const manualFeatures = computed(() => {
  const edits = props.report?.metadataOnlyEdits;
  if (edits === undefined)
    return resolveCompatibility.features.filter(
      (feature) => feature.manualRecreation,
    );
  const mapping: Record<string, string> = {
    speed: "speed",
    volume: "volumeMute",
    scale: "transform",
    rotation: "transform",
    x: "transform",
    y: "transform",
    crossfade: "crossfade",
    title: "titles",
    overlay: "titles",
    "clip lock": "clipLocks",
    "user pin": "userPins",
    "photo layout": "photoLayout",
    "photo motion": "photoMotion",
    "title style": "titleStyle",
    "audio automation": "audioAutomation",
    "overlay timing": "overlayTiming",
    "chroma key": "chromaKey",
    look: "look",
  };
  const required = new Set(
    edits.flatMap((edit) =>
      edit.features.map((feature) => mapping[feature]).filter(Boolean),
    ),
  );
  return resolveCompatibility.features.filter((feature) =>
    required.has(feature.id),
  );
});
const requiresVerification = resolveCompatibility.features.some(
  (feature) => feature.implementation === "native" && !feature.realNleVerified,
);
</script>

<template>
  <section
    v-if="isOtio || metadataOnly || warnings.length || props.report?.audioTail"
    class="export-report"
    :aria-label="t('media.report.region')"
  >
    <header class="export-report-heading">
      <h3>{{ t("media.report.heading") }}</h3>
      <span v-if="isOtio">OpenTimelineIO</span>
    </header>
    <div
      v-if="isOtio && requiresVerification"
      class="export-report-verification"
    >
      <p class="export-report-status">{{ t("media.report.unverified") }}</p>
      <p>{{ t("media.report.checkHelp") }}</p>
    </div>
    <div
      v-if="props.report?.audioTail"
      class="export-report-audio-tail"
      data-testid="export-report-audio-tail"
      role="note"
    >
      <strong>{{ t("exportProfiles.audioTailHeading") }}</strong>
      <p>
        {{
          t("exportProfiles.audioTailReport", {
            compositionDuration: formatNumber(
              props.report.audioTail.compositionDurationSeconds,
              { maximumFractionDigits: 3 },
            ),
            frameAlignedDuration: formatNumber(
              props.report.audioTail.frameAlignedDurationSeconds,
              { maximumFractionDigits: 3 },
            ),
            fullMixSampleCount: formatNumber(
              props.report.audioTail.fullMixSampleCount,
            ),
            lostTailSamples: formatNumber(
              props.report.audioTail.lostTailSamples,
            ),
            lostTailMilliseconds: formatNumber(
              props.report.audioTail.lostTailMilliseconds,
            ),
          })
        }}
      </p>
      <p>{{ t("exportProfiles.audioTailManualReview") }}</p>
    </div>
    <div v-if="metadataOnly" class="export-report-advanced">
      <h4>{{ t("media.report.manualTitle") }}</h4>
      <p>{{ t("media.report.manualHelp") }}</p>
      <ul>
        <li v-for="feature in manualFeatures" :key="feature.id">
          {{ t(`media.compatibility.feature.${feature.id}`) }}
        </li>
      </ul>
    </div>
    <details v-if="warnings.length" class="export-report-details">
      <summary>
        {{
          t(
            "media.report.warningSummary",
            { count: formatNumber(warnings.length) },
            warnings.length,
          )
        }}
        {{ t("media.report.technical") }}
      </summary>
      <ul
        class="export-report-warnings"
        :aria-label="t('media.report.warnings')"
      >
        <li v-for="(warning, index) in warningItems" :key="index">
          <p class="export-report-warning-summary">{{ warning.summary }}</p>
          <details
            v-if="warning.technical"
            class="export-report-warning-details"
          >
            <summary>{{ t("media.report.technicalDetails") }}</summary>
            <p class="export-report-warning-technical">
              {{ warning.technical }}
            </p>
          </details>
        </li>
      </ul>
    </details>
  </section>
</template>
