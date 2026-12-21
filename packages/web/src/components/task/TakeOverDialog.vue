<script setup lang="ts">
import { computed } from 'vue';
import type { ApiError } from '../../api.js';
import AppButton from '../ui/AppButton.vue';
import AppDialog from '../ui/AppDialog.vue';
import ErrorBanner from '../ui/ErrorBanner.vue';

/**
 * Start refused because someone else is assigned: asks whether to take the task over (the
 * current user becomes the only assignee) or to keep the assignee. Open while `from` is not null.
 */
const props = defineProps<{
  taskRef: string;
  /** Logins the task is assigned to, null when the dialog is closed. */
  from: readonly string[] | null;
  /** A write is running: the buttons are disabled and the dialog cannot be dismissed. */
  busy: boolean;
  /** Why the last start from this dialog was refused. */
  error: ApiError | null;
}>();
const emit = defineEmits<{ choose: [choice: 'take-over' | 'keep']; close: [] }>();

const names = computed(() => {
  const logins = props.from ?? [];
  return logins.length === 0 ? 'someone else' : logins.join(', ');
});
</script>

<template>
  <AppDialog
    :open="from !== null"
    :title="`Start ${taskRef}`"
    :dismissible="!busy"
    @close="emit('close')"
  >
    <p class="m-0 text-[13px] text-text-secondary" data-testid="take-over-message">
      {{ taskRef }} is assigned to {{ names }}. Take it over (you become the only assignee), or keep
      the current assignee?
    </p>
    <ErrorBanner v-if="error" :error="error" />
    <template #actions>
      <AppButton :disabled="busy" data-testid="take-over-cancel" @click="emit('close')">
        Cancel
      </AppButton>
      <AppButton :disabled="busy" data-testid="take-over-keep" @click="emit('choose', 'keep')">
        Keep assignee and start
      </AppButton>
      <AppButton
        variant="primary"
        :disabled="busy"
        data-testid="take-over-confirm"
        @click="emit('choose', 'take-over')"
      >
        Take over and start
      </AppButton>
    </template>
  </AppDialog>
</template>
