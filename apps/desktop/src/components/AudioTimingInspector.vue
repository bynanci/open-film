<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import {
  audioTimingFromHandles,
  hasAudioStream,
  resolveAudioInterval,
  resolveClipAudioRange,
  validateAudioAutomation,
  type Clip,
  type MediaAsset,
} from "@openfilm/core";
import type { AudioHandleFacts } from "@openfilm/application";
import type { TimelineCommand } from "@openfilm/solver";
import { api, ApiError } from "../api";
import { formatNumber } from "../i18n";
const props = defineProps<{
  projectId: string;
  compositionId: string;
  revision: string;
  compositionDuration: number;
  clip: Clip;
  asset: MediaAsset;
  busy: boolean;
  active: boolean;
  sourceVersion?: number;
  commit: (command: TimelineCommand) => Promise<boolean>;
}>();
const { t } = useI18n(),
  startMs = ref(0),
  endMs = ref(0),
  pending = ref(false),
  error = ref(false),
  facts = ref<AudioHandleFacts>(),
  checking = ref(false),
  checkError = ref<"sourceBusy" | "sourceUnavailable">();
const generation = ref(0);
let disposed = false,
  controller: AbortController | undefined;
const locked = computed(
  () => !!props.clip.locked || !!props.asset.state.locked,
);
const mapped = computed(() => props.clip.audioAutomation?.version === 2);
const hasSound = computed(() => hasAudioStream(props.asset));
const canCheck = computed(
  () =>
    props.active &&
    !locked.value &&
    !mapped.value &&
    props.clip.assetId === props.asset.id &&
    hasSound.value,
);
const owner = computed(() =>
  JSON.stringify([
    props.projectId,
    props.compositionId,
    props.revision,
    props.clip.id,
    props.clip.assetId,
    props.clip.audioTiming,
    props.clip.audioAutomation,
    props.asset.id,
    props.asset.uri,
    props.asset.contentHash,
    locked.value,
    props.active,
    canCheck.value,
    props.sourceVersion ?? 0,
  ]),
);
// Verifying handles hashes and decodes the full source. An offscreen
// inspector still reports the saved range without starting that work.
const section = ref<HTMLElement>();
const canObserve = typeof IntersectionObserver === "function";
let visible = !canObserve;
let observer: IntersectionObserver | undefined;
// Focus can stay on this section while the selected source changes. The
// browser does not send a new focus event when we reuse the same element.
function needsHandles() {
  return (
    visible ||
    (!!section.value && section.value === globalThis.document?.activeElement)
  );
}
onMounted(() => {
  if (!canObserve || !section.value) return;
  observer = new IntersectionObserver((entries) => {
    visible = entries.at(-1)?.isIntersecting ?? false;
    if (visible) void checkHandles();
  });
  observer.observe(section.value);
});
watch(
  owner,
  () => {
    generation.value++;
    controller?.abort();
    controller = undefined;
    facts.value = undefined;
    pending.value = false;
    error.value = false;
    checkError.value = undefined;
    checking.value = false;
    startMs.value = 0;
    endMs.value = 0;
  },
  // Invalidate immediately, even if a lock or source changes back this tick.
  { flush: "sync" },
);
// Vue sets clip, asset and revision props separately. Check the final pair once.
watch(
  generation,
  () => {
    if (needsHandles()) void checkHandles();
  },
  { immediate: true },
);
function isBusyCheck(cause: unknown) {
  return (
    cause instanceof ApiError &&
    cause.status === 409 &&
    cause.code === "jobs.busy"
  );
}
function waitForCancelledDecode(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 350);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}
async function checkHandles(retryBusy = true) {
  if (
    disposed ||
    !canCheck.value ||
    checking.value ||
    facts.value ||
    checkError.value
  )
    return;
  const stamp = generation.value;
  controller = new AbortController();
  checking.value = true;
  const signal = controller.signal;
  const current = () =>
    !disposed && !signal.aborted && stamp === generation.value;
  const needed = () => current() && canCheck.value && needsHandles();
  const read = () =>
    api.audioHandles(
      props.compositionId,
      props.clip.id,
      props.revision,
      signal,
    );
  try {
    const value = await read().catch(async (cause: unknown) => {
      // A cancelled decode can still own the server slot. Allow one retry
      // for the current visible or keyboard-focused inspector only.
      if (!retryBusy || !isBusyCheck(cause) || !needed()) throw cause;
      await waitForCancelledDecode(signal);
      if (!needed()) throw cause;
      return read();
    });
    if (!current()) return;
    if (
      value.version !== 1 ||
      value.clipId !== props.clip.id ||
      value.assetId !== props.asset.id ||
      value.revision !== props.revision ||
      value.sampleRate !== 48000 ||
      !Number.isSafeInteger(value.lengthSamples) ||
      value.lengthSamples <= 0 ||
      (props.asset.contentHash && value.sourceHash !== props.asset.contentHash)
    )
      throw new Error("Stale sound handle facts.");
    facts.value = value;
  } catch (cause) {
    if (!current()) return;
    checkError.value = isBusyCheck(cause) ? "sourceBusy" : "sourceUnavailable";
  } finally {
    if (stamp === generation.value) {
      controller = undefined;
      checking.value = false;
    }
  }
}
function retryCheck() {
  if (
    disposed ||
    props.busy ||
    pending.value ||
    !canCheck.value ||
    checkError.value !== "sourceBusy"
  )
    return;
  // Keep keyboard focus in the section when the Retry button disappears.
  section.value?.focus({ preventScroll: true });
  checkError.value = undefined;
  void checkHandles(false);
}
const verifiedAsset = computed(() =>
  facts.value
    ? {
        ...props.asset,
        metadata: {
          ...props.asset.metadata,
          "openfilm.audio.canonical": {
            version: 1,
            lengthSamples: facts.value.lengthSamples,
          },
        },
      }
    : undefined,
);
const candidate = computed(() => {
  if (
    !verifiedAsset.value ||
    !Number.isInteger(startMs.value) ||
    !Number.isInteger(endMs.value) ||
    Math.abs(startMs.value) > 60000 ||
    Math.abs(endMs.value) > 60000
  )
    return undefined;
  try {
    const timing = audioTimingFromHandles(props.clip, verifiedAsset.value, {
        startOffsetMs: startMs.value,
        endOffsetMs: endMs.value,
      }),
      interval = resolveAudioInterval(
        { ...props.clip, audioTiming: timing },
        verifiedAsset.value,
        props.compositionDuration,
      );
    if (props.clip.audioAutomation)
      validateAudioAutomation(
        props.clip.audioAutomation,
        interval.automationDurationSeconds,
      );
    return timing;
  } catch {
    return undefined;
  }
});
const sound = computed(() => {
  try {
    return resolveAudioInterval(
      props.clip,
      verifiedAsset.value ?? props.asset,
      props.compositionDuration,
    );
  } catch {
    return undefined;
  }
});
const remainder = computed(() => ({
  start: (sound.value?.startSample ?? 0) % 48,
  end: (sound.value?.endSample ?? 0) % 48,
}));
const hint = computed(() => {
  if (locked.value) return "locked";
  if (mapped.value) return "mappedAutomation";
  if (!hasSound.value) return "missingStream";
  if (checking.value) return "checking";
  if (checkError.value) return checkError.value;
  if (!facts.value) return undefined;
  return candidate.value ? "clockHint" : "invalidRange";
});
const disabled = computed(
  () =>
    props.busy ||
    pending.value ||
    !props.active ||
    locked.value ||
    checking.value ||
    !facts.value ||
    !candidate.value ||
    (!!props.clip.audioTiming && startMs.value === 0 && endMs.value === 0),
);
const resetRange = computed(() => {
  try {
    return resolveClipAudioRange(props.clip, props.asset);
  } catch {
    return undefined;
  }
});
function offset(which: "start" | "end", event: Event) {
  const raw = (event.target as HTMLInputElement).value.trim(),
    value = /^-?\d+$/.test(raw) ? Number(raw) : NaN;
  if (which === "start") startMs.value = value;
  else endMs.value = value;
  error.value = false;
}
async function save(reset = false) {
  if (
    disposed ||
    props.busy ||
    pending.value ||
    locked.value ||
    !props.active ||
    (!reset && disabled.value) ||
    !facts.value
  )
    return;
  await commitChange({
    type: "audio.timing",
    clipId: props.clip.id,
    timing: reset ? null : candidate.value!,
  });
}
async function resetAutomation() {
  if (
    disposed ||
    !mapped.value ||
    props.busy ||
    pending.value ||
    locked.value ||
    !props.active
  )
    return;
  await commitChange({
    type: "audio.configure",
    clipId: props.clip.id,
    automation: { version: 1, role: props.clip.audioAutomation!.role },
  });
}
async function commitChange(command: TimelineCommand) {
  const stamp = generation.value;
  pending.value = true;
  error.value = false;
  try {
    const accepted = await props.commit(command);
    if (!disposed && stamp === generation.value) {
      if (accepted) {
        startMs.value = 0;
        endMs.value = 0;
      } else error.value = true;
    }
  } catch {
    if (!disposed && stamp === generation.value) error.value = true;
  } finally {
    if (stamp === generation.value) pending.value = false;
  }
}
onBeforeUnmount(() => {
  disposed = true;
  observer?.disconnect();
  generation.value++;
  controller?.abort();
});
defineExpose({ hasPending: pending });
</script>
<template>
  <!-- Disabled inputs cannot receive Tab. Keep the section reachable until
       verification finishes, including before the first visibility callback. -->
  <section
    ref="section"
    class="editor-sound-timing"
    :tabindex="canCheck && !facts && !checkError ? 0 : -1"
    :aria-label="t('editor.soundTiming.title')"
    :aria-busy="pending || checking"
    @focus="checkHandles()"
  >
    <h4>{{ t("editor.soundTiming.title") }}</h4>
    <p data-testid="sound-state">
      <strong>{{
        t(
          clip.audioTiming
            ? "editor.soundTiming.independent"
            : "editor.soundTiming.linked",
        )
      }}</strong>
    </p>
    <p v-if="sound" class="editor-note">
      {{ t("editor.soundTiming.currentRange") }}
      {{ formatNumber(Math.trunc(sound.startSample / 48)) }}–{{
        formatNumber(Math.trunc(sound.endSample / 48))
      }}
      {{ t("editor.soundTiming.milliseconds") }}
    </p>
    <small
      v-if="remainder.start || remainder.end"
      data-testid="sound-sample-remainder"
      >{{ remainder.start }} / {{ remainder.end }}
      {{ t("editor.soundTiming.sampleRemainder") }}</small
    >
    <p v-if="facts" class="editor-note">
      {{ t("editor.soundTiming.verifiedSource") }}
      {{ formatNumber(Math.floor(facts.lengthSamples / 48)) }}
      {{ t("editor.soundTiming.milliseconds") }}
    </p>
    <fieldset
      class="editor-fields"
      :disabled="busy || pending || locked || checking || !facts || !active"
    >
      <div class="editor-field-pair">
        <label class="editor-field"
          >{{ t("editor.soundTiming.startOffset")
          }}<input
            data-testid="sound-start-ms"
            type="number"
            min="-60000"
            max="60000"
            step="1"
            :value="Number.isFinite(startMs) ? startMs : ''"
            :aria-label="t('editor.soundTiming.startOffset')"
            @input="offset('start', $event)"
        /></label>
        <label class="editor-field"
          >{{ t("editor.soundTiming.endOffset")
          }}<input
            data-testid="sound-end-ms"
            type="number"
            min="-60000"
            max="60000"
            step="1"
            :value="Number.isFinite(endMs) ? endMs : ''"
            :aria-label="t('editor.soundTiming.endOffset')"
            @input="offset('end', $event)"
        /></label>
      </div>
      <button
        type="button"
        class="editor-button primary"
        data-testid="sound-apply"
        :disabled="disabled"
        @click="save()"
      >
        {{
          t(pending ? "editor.soundTiming.saving" : "editor.soundTiming.apply")
        }}
      </button>
      <button
        v-if="clip.audioTiming"
        type="button"
        class="editor-button"
        data-testid="sound-reset"
        :disabled="busy || pending || locked || checking || !facts || !active"
        @click="save(true)"
      >
        {{ t("editor.soundTiming.reset") }}
      </button>
    </fieldset>
    <p v-if="hint" class="editor-note" data-testid="sound-hint">
      {{ t(`editor.soundTiming.${hint}`) }}
    </p>
    <button
      v-if="checkError === 'sourceBusy'"
      type="button"
      class="editor-button"
      data-testid="sound-retry-check"
      :disabled="busy || pending || !canCheck"
      @click="retryCheck"
    >
      {{ t("editor.soundTiming.retryCheck") }}
    </button>
    <template v-if="mapped">
      <p class="editor-note">{{ t("editor.sound.mappedAutomation") }}</p>
      <button
        type="button"
        class="editor-button"
        data-testid="sound-reset-automation"
        :disabled="busy || pending || locked || !active"
        @click="resetAutomation"
      >
        {{ t("editor.sound.resetAutomation") }}
      </button>
    </template>
    <p v-if="clip.audioTiming && resetRange" class="editor-note">
      {{ t("editor.soundTiming.resetHint") }}
      {{ formatNumber(Math.round(resetRange.audioStart * 1000)) }}–{{
        formatNumber(Math.round(resetRange.audioEnd * 1000))
      }}
      {{ t("editor.soundTiming.milliseconds") }}
    </p>
    <p class="editor-note" data-testid="sound-split-hint">
      {{ t("editor.soundTiming.splitHint") }}
    </p>
    <p
      v-if="error"
      data-testid="sound-error"
      class="editor-presentation-warnings"
      role="alert"
    >
      {{ t("editor.soundTiming.saveFailed") }}
    </p>
  </section>
</template>
