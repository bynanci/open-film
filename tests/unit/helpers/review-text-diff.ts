import { compareReviewText } from "../../../apps/desktop/src/reviewTextDiff";
import { loadComponent } from "./vue-sfc-host";

export function reviewTextDiffPanel(t: unknown) {
  return loadComponent("apps/desktop/src/components/ReviewTextDiff.vue", {
    "vue-i18n": { useI18n: () => ({ t }) },
    "../reviewTextDiff": { compareReviewText },
  });
}
