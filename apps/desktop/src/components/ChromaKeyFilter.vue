<script setup lang="ts">
// SPDX-License-Identifier: Apache-2.0
import { computed } from "vue";
import { validateChromaKey, type ChromaKeyV1 } from "@openfilm/core";

const props = defineProps<{ id: string; settings: ChromaKeyV1 }>();
const key = computed(() => validateChromaKey(props.settings));
// FFmpeg colorkey uses a hard threshold at blend <= 0.0001. A steep
// ramp spans less than one 8-bit step while keeping equal colors clear.
const slope = computed(() =>
  key.value.blend > 0.0001 ? 1 / key.value.blend : 10000,
);
</script>

<template>
  <svg
    width="0"
    height="0"
    aria-hidden="true"
    focusable="false"
    class="chroma-key-definitions"
  >
    <defs>
      <filter
        :id="id"
        x="0%"
        y="0%"
        width="100%"
        height="100%"
        color-interpolation-filters="sRGB"
      >
        <!-- Compare unassociated RGB, then multiply the matte by source alpha. -->
        <feColorMatrix
          in="SourceGraphic"
          type="matrix"
          values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 0 1"
          result="opaque"
        />
        <feFlood :flood-color="key.color" result="screen" />
        <feBlend in="opaque" in2="screen" mode="difference" result="delta" />
        <feComposite in="delta" in2="delta" operator="arithmetic" k1="1" />
        <!-- Normalized Euclidean distance = sqrt(mean squared RGB delta). -->
        <feColorMatrix
          type="matrix"
          values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0.33333333 0.33333333 0.33333333 0 0"
        />
        <feComponentTransfer>
          <feFuncA type="gamma" amplitude="1" exponent="0.5" offset="0" />
        </feComponentTransfer>
        <feComponentTransfer result="matte">
          <feFuncA
            type="linear"
            :slope="slope"
            :intercept="-key.similarity * slope"
          />
        </feComponentTransfer>
        <feComposite in="SourceGraphic" in2="matte" operator="in" />
      </filter>
    </defs>
  </svg>
</template>

<style scoped>
.chroma-key-definitions {
  position: absolute;
  pointer-events: none;
  overflow: hidden;
}
</style>
