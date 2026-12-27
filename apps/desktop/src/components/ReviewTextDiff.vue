<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { compareReviewText } from "../reviewTextDiff";

const props = defineProps<{
  before: string;
  after: string;
  variant: "script" | "transcript";
  descriptionId?: string;
}>();
const { t } = useI18n();
const comparison = computed(() => compareReviewText(props.before, props.after));
const sides = ["before", "after"] as const;
</script>

<template>
  <div :class="variant === 'script' ? 'script-review-diff' : 'transcript-diff'">
    <div v-for="side in sides" :key="side">
      <small>{{
        t(side === "before" ? "transcript.before" : "transcript.after")
      }}</small>
      <div
        class="review-text"
        dir="auto"
        :data-testid="
          variant === 'script' ? 'script-review-' + side : 'review-' + side
        "
      >
        <component
          :is="span.changed ? (side === 'before' ? 'del' : 'ins') : 'span'"
          v-for="(span, index) in comparison[side]"
          :key="index"
          >{{ span.text }}</component
        >
      </div>
    </div>
  </div>
  <p v-if="descriptionId" :id="descriptionId" class="editor-note">
    <strong
      v-if="comparison.shorterBy"
      class="review-shorter"
      data-testid="review-shorter"
      >{{
        t(
          "transcript.shorterSuggestion",
          { count: comparison.shorterBy },
          comparison.shorterBy,
        )
      }}</strong
    >
    {{
      t(
        variant === "script"
          ? "transcript.wholeScriptField"
          : "transcript.wholeSegment",
      )
    }}
  </p>
  <p v-if="before !== after && !comparison.highlighted" class="editor-note">
    {{ t("transcript.diffPlain") }}
  </p>
</template>

<style scoped>
.review-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}
.review-text del {
  color: var(--of-danger);
  background: var(--of-danger-soft);
  text-decoration: line-through;
}
.review-text ins {
  color: var(--of-success);
  background: var(--of-success-soft);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.review-shorter {
  display: block;
  color: var(--of-warning);
  margin-bottom: var(--of-space-1);
}
</style>
