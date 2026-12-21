<script setup lang="ts">
/** Why a field is refused, for screen readers only: the field shows it in its tooltip. */
defineProps<{ message: string | undefined }>();
</script>

<template>
  <span v-if="message" role="alert" class="sr-only">{{ message }}</span>
</template>
