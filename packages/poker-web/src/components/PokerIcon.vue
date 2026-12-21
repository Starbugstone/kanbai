<script setup lang="ts">
const paths = {
  sound: 'M3 9h4l5-4v14l-5-4H3z M16 9a5 5 0 0 1 0 6 M19 6a9 9 0 0 1 0 12',
  muted: 'M3 9h4l5-4v14l-5-4H3z M16 10l5 5m0-5-5 5',
  link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  refresh: 'M20 5v5h-5 M20 10a8 8 0 1 0 0 5',
  play: 'M6 4l13 8-13 8z',
  external: 'M14 4h6v6 M20 4 9 15 M9 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-4',
  remove: 'M6 6l12 12M6 18 18 6',
  check: 'M4 12l5 5L20 6',
  reveal: 'M2 12Q12 -3 22 12Q12 27 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  chevron: 'M6 9l6 6 6-6',
  next: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  sprint: 'M4 6h16M4 12h10M4 18h6 M17 15l3 3-3 3',
};

defineProps<{ name: keyof typeof paths; size?: number }>();
</script>

<template>
  <svg
    class="inline-block shrink-0 align-middle"
    aria-hidden="true"
    :width="size ?? 16"
    :height="size ?? 16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path :d="paths[name]" />
  </svg>
</template>
