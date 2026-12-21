<script setup lang="ts">
import { ref } from 'vue';
import { ApiError } from '../../api.js';
import AppButton from './AppButton.vue';
import AppDialog from './AppDialog.vue';
import ErrorBanner from './ErrorBanner.vue';
import type { IconName } from './icons.js';

/**
 * One operation behind a confirmation (v1 `ConfirmedAction`): the trigger opens a prompt listing
 * the consequences; the action runs once, on confirmation; cancelling runs nothing. A failure
 * stays in the prompt, and is emitted as `failed`. Without `triggerLabel`, there is no trigger:
 * the caller opens the prompt with `show()`. The slot holds extra fields (a reason, a comment); Enter in a one-line
 * field of the slot confirms. The slot gets `pending`, true while the action runs, to lock its
 * fields: what was confirmed is what the action sends.
 */
const props = withDefaults(
  defineProps<{
    triggerLabel?: string | undefined;
    title: string;
    consequences?: readonly string[];
    confirmLabel: string;
    action: () => unknown;
    triggerIcon?: IconName | undefined;
    triggerVariant?: 'default' | 'primary' | 'ghost' | 'danger';
    /** Keeps the confirmation disabled (e.g. a required field of the slot is empty). */
    confirmDisabled?: boolean;
    triggerDisabled?: boolean;
  }>(),
  {
    consequences: () => [],
    triggerLabel: undefined,
    triggerIcon: undefined,
    triggerVariant: 'default',
    confirmDisabled: false,
    triggerDisabled: false,
  },
);
const emit = defineEmits<{ done: []; failed: [error: ApiError] }>();

const open = ref(false);
const pending = ref(false);
const error = ref<ApiError | null>(null);

function show(): void {
  error.value = null;
  open.value = true;
}

function cancel(): void {
  if (!pending.value) open.value = false;
}

async function confirm(): Promise<void> {
  if (pending.value || props.confirmDisabled) return;
  pending.value = true;
  error.value = null;
  try {
    await props.action();
    open.value = false;
    emit('done');
  } catch (failure) {
    error.value = ApiError.from(failure);
    emit('failed', error.value);
  } finally {
    pending.value = false;
  }
}

/** Enter in a one-line field confirms, as in a form; a textarea keeps Enter for new lines. */
function onEnter(event: KeyboardEvent): void {
  if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'text') return;
  event.preventDefault();
  void confirm();
}

defineExpose({ show });
</script>

<template>
  <AppButton
    v-if="triggerLabel !== undefined"
    :variant="triggerVariant"
    :disabled="triggerDisabled || pending"
    data-testid="confirm-trigger"
    :icon="triggerIcon"
    @click="show"
  >
    {{ triggerLabel }}
  </AppButton>
  <AppDialog :open="open" :title="title" :dismissible="!pending" @close="cancel">
    <ul v-if="consequences.length > 0" class="m-0 pl-5 text-[13px] text-text-secondary">
      <li v-for="(consequence, index) in consequences" :key="index">{{ consequence }}</li>
    </ul>
    <div @keydown.enter="onEnter"><slot :pending="pending" /></div>
    <ErrorBanner v-if="error" :error="error" />
    <template #actions>
      <AppButton data-testid="confirm-cancel" :disabled="pending" @click="cancel">Cancel</AppButton>
      <AppButton
        variant="primary"
        data-testid="confirm-confirm"
        :disabled="pending || confirmDisabled"
        @click="confirm"
      >
        {{ confirmLabel }}
      </AppButton>
    </template>
  </AppDialog>
</template>
