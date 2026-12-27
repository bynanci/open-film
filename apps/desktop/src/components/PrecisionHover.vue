<script setup lang="ts">
// Read the moving cursor here so its two slots can update independently of
// the editor. Keep the guide in the existing SVG and the label in HTML.
defineProps<{ cursor: { time: number | undefined } }>();
defineSlots<{ default(props: { at: number }): unknown }>();
</script>

<template>
  <slot v-if="cursor.time !== undefined" :at="cursor.time" />
</template>
