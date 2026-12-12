<script setup lang="ts">
import { computed } from 'vue';
import { artLabel, artUrl, type ArtKind } from '../art/index.js';

/**
 * One illustration of the room, `size` pixels square. `name` may come from the server: an unknown
 * one keeps its place and stays empty. `decorative` hides it from assistive technology, for an
 * image next to text that already says the same.
 */
const props = defineProps<{
  kind: ArtKind;
  name: string;
  size: number;
  label?: string;
  decorative?: boolean;
}>();

const url = computed(() => artUrl(props.kind, props.name));
const alt = computed(() =>
  props.decorative ? '' : (props.label ?? artLabel(props.kind, props.name)),
);
</script>

<template>
  <img
    v-if="url"
    :src="url"
    :alt="alt"
    :width="size"
    :height="size"
    :data-art="`${kind}/${name}`"
    draggable="false"
    class="inline-block shrink-0 select-none"
  />
  <span
    v-else
    class="inline-block shrink-0"
    :style="{ width: `${String(size)}px`, height: `${String(size)}px` }"
    :data-art-missing="`${kind}/${name}`"
  />
</template>
