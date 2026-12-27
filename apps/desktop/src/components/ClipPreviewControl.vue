<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from "vue";
import { useI18n } from "vue-i18n";
import type { Job, ProxySourceState } from "@openfilm/core";
import { api } from "../api";
import { localizeError } from "../i18n";

// This component is keyed to the project and source identity. It may
// disappear while the worker finishes. Only an explicit cancel stops a job.
const props = defineProps<{
  projectId: string;
  assetId: string;
  sourceVersion?: number;
  jobs?: readonly Job[];
  blocked: boolean;
}>();
const emit = defineEmits<{ activity: []; reload: [projectId: string] }>();
const { t } = useI18n();
const state = shallowRef<ProxySourceState>();
const error = ref("");
const submitting = ref(false);
const owner = new AbortController();
let read: AbortController | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
const job = computed(() =>
  props.jobs?.find(
    (entry) =>
      entry.type === "proxy" &&
      entry.assetId === props.assetId &&
      entry.proxyCache?.projectId === props.projectId,
  ),
);
const preparing = computed(
  () =>
    state.value?.status === "running" || state.value?.status === "cancelling",
);
// The source read and job list refresh independently. Never display another
// attempt's clock, including the previous asset during a rapid selection.
const encoding = computed(() => {
  const current = job.value;
  if (
    !current ||
    !state.value ||
    current.id !== state.value.jobId ||
    state.value.status !== "running" ||
    current.status !== "running" ||
    current.proxyCache?.cancelRequestedAt
  )
    return undefined;
  if (current.stage === "encoding" || current.stage === "checking")
    return current;
  return undefined;
});
const progress = computed(() => {
  const fraction = encoding.value?.progress;
  return fraction && fraction > 0 && fraction < 1 ? fraction : undefined;
});
const ready = computed(() => state.value?.status === "ready");

const hint = computed(() =>
  t(ready.value ? "proxyStorage.clipReadyHint" : "proxyStorage.clipHint"),
);
const action = computed(() =>
  error.value
    ? "refresh"
    : ready.value
      ? "reloadClip"
      : preparing.value
        ? "cancel"
        : "prepareClip",
);

function activate() {
  if (submitting.value) return;
  if (error.value) return refresh();
  if (preparing.value) return submit(true);
  if (props.blocked) return;
  if (ready.value) emit("reload", props.projectId);
  else return submit(false);
}

function schedule(delay: number) {
  clearTimeout(timer);
  if (!owner.signal.aborted) timer = setTimeout(() => void refresh(), delay);
}
async function refresh() {
  if (owner.signal.aborted || submitting.value) return;
  read?.abort();
  const controller = new AbortController();
  read = controller;
  try {
    const { source } = await api.proxySource(
      props.projectId,
      props.assetId,
      controller.signal,
    );
    if (controller.signal.aborted || source.assetId !== props.assetId) return;
    state.value = source;
    error.value = "";
    // The activity list is bounded and can omit this job.
    if (preparing.value) schedule(1500);
  } catch (cause) {
    if (!controller.signal.aborted) error.value = localizeError(cause);
  }
}

async function submit(cancel: boolean) {
  const current = state.value;
  if (!current || submitting.value || (!cancel && props.blocked)) return;
  const { signal } = owner;
  const { projectId, assetId } = props;
  clearTimeout(timer);
  read?.abort();
  submitting.value = true;
  error.value = "";
  try {
    if (cancel) {
      if (current.jobId)
        await api.proxyCancelOne(projectId, current.jobId, signal);
    } else {
      let id = current.status === "queued" ? current.jobId : undefined;
      if (!id) {
        const requestId = crypto.randomUUID();
        const { jobs } =
          current.jobId &&
          (current.status === "failed" || current.status === "cancelled")
            ? await api.proxyResume(
                { projectId, requestId, jobIds: [current.jobId] },
                signal,
              )
            : await api.proxyQueue(
                { projectId, requestId, assetIds: [assetId] },
                signal,
              );
        if (signal.aborted) return;
        id = jobs.find(
          (item) => item.type === "proxy" && item.assetId === assetId,
        )?.id;
      }
      if (id && !signal.aborted)
        await api.proxyRunSelected(projectId, [id], signal);
    }
  } catch (cause) {
    if (!signal.aborted) error.value = localizeError(cause);
  } finally {
    if (!signal.aborted) {
      submitting.value = false;
      emit("activity");
      if (!error.value) await refresh();
    }
  }
}

// Rapid selection changes should not query the cache for every clip.
onMounted(() => schedule(300));
watch(
  () =>
    [
      props.sourceVersion,
      job.value?.id,
      job.value?.status,
      job.value?.proxyCache?.cancelRequestedAt,
    ] as const,
  (next, prev) => {
    if (next.some((value, index) => value !== prev[index]) && !submitting.value)
      schedule(150);
  },
);
onBeforeUnmount(() => {
  clearTimeout(timer);
  read?.abort();
  owner.abort();
});
</script>

<template>
  <section
    class="clip-preview-control"
    :aria-label="t('proxyStorage.clipHeading')"
  >
    <div v-if="state || error" class="clip-preview-actions">
      <button
        class="editor-button"
        type="button"
        :title="error ? undefined : hint"
        :aria-description="error ? undefined : hint"
        :disabled="
          submitting ||
          (!error &&
            (preparing
              ? !state?.jobId || state.status === 'cancelling'
              : blocked))
        "
        @click="activate"
      >
        {{ t(`proxyStorage.${action}`) }}
      </button>
      <button
        v-if="!error && state?.jobId && state.status === 'queued'"
        class="editor-button"
        type="button"
        :disabled="submitting"
        @click="submit(true)"
      >
        {{ t("proxyStorage.cancel") }}
      </button>
      <span role="status" aria-live="polite">
        {{
          state
            ? t(`proxyStorage.status.${encoding?.stage ?? state.status}`)
            : ""
        }}
      </span>
      <span v-if="progress !== undefined && !error" aria-hidden="true"
        >{{ Math.round(progress * 100) }}%</span
      >
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <progress
      v-else-if="preparing || submitting"
      :aria-label="t('proxyStorage.clipHeading')"
      max="1"
      :value="progress"
    />
  </section>
</template>

<style scoped>
.clip-preview-control {
  display: grid;
  min-width: 0;
  min-height: 40px;
  gap: var(--of-space-1);
  color: var(--of-text-secondary);
  font-size: var(--of-font-caption);
  overflow-wrap: anywhere;
}
.clip-preview-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--of-space-2);
}
.clip-preview-actions button {
  height: auto;
  white-space: normal;
}
.clip-preview-actions button:first-child {
  color: var(--of-success);
  background: var(--of-accent-soft);
  font-weight: 600;
}
.clip-preview-actions button:first-child:hover:not(:disabled) {
  color: var(--of-accent-ink);
  background: var(--of-accent-hover);
}
.clip-preview-control p {
  margin: 0;
  color: var(--of-danger);
}
.clip-preview-control progress {
  width: 100%;
  accent-color: var(--of-accent);
}
</style>
