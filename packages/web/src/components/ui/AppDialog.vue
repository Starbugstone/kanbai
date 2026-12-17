<script lang="ts">
/**
 * Open dialogs, innermost last, with the element each one gives the focus back to on close. Only
 * the innermost one traps the focus and handles Escape.
 */
const openDialogs: { id: symbol; returnFocus: HTMLElement | null }[] = [];
</script>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, useId, watch } from 'vue';

/**
 * Modal dialog, centred over a dimmed page. While open, focus stays inside: Tab and Shift+Tab
 * cycle through its controls, focus moving out (a click elsewhere, a script) is brought back.
 * Escape and a click on the backdrop close it, unless `dismissible` is false. On close, focus
 * goes back to the element that had it before. A dialog opened from another one (a confirmation
 * from a form) takes over until it closes.
 */
const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    dismissible?: boolean;
    /** 720px instead of 480px, for content that needs the width (a code block). */
    wide?: boolean;
  }>(),
  { dismissible: true, wide: false },
);
const emit = defineEmits<{ close: [] }>();

const titleId = useId();
const panel = ref<HTMLElement | null>(null);
const self = Symbol('dialog');
const isInnermost = () => openDialogs.at(-1)?.id === self;

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function focusables(): HTMLElement[] {
  return panel.value === null ? [] : [...panel.value.querySelectorAll<HTMLElement>(FOCUSABLE)];
}

function focusInitial(): void {
  const target =
    panel.value?.querySelector<HTMLElement>('[autofocus]') ?? focusables()[0] ?? panel.value;
  target?.focus();
}

function onKeydown(event: KeyboardEvent): void {
  if (!isInnermost()) return;
  if (event.key === 'Escape') {
    if (props.dismissible) {
      event.preventDefault();
      emit('close');
    }
    return;
  }
  if (event.key !== 'Tab') return;
  const items = focusables();
  const first = items[0];
  const last = items.at(-1);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    return;
  }
  const active = document.activeElement;
  if (event.shiftKey && (active === first || active === panel.value)) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && active === last) {
    event.preventDefault();
    first.focus();
  }
}

function onFocusIn(event: FocusEvent): void {
  if (!isInnermost() || panel.value === null) return;
  if (!(event.target instanceof Node && panel.value.contains(event.target))) focusInitial();
}

function onBackdrop(): void {
  if (props.dismissible && isInnermost()) emit('close');
}

function release(): void {
  document.removeEventListener('focusin', onFocusIn);
  const index = openDialogs.findIndex((dialog) => dialog.id === self);
  const entry = openDialogs[index];
  if (entry === undefined) return;
  openDialogs.splice(index, 1);
  // A dialog closing under one opened from it (both closed in the same tick, or this one
  // unmounted): the inner one's opener goes away with this dialog, so the inner one gives the
  // focus back to this dialog's target instead.
  const inner = openDialogs[index];
  if (inner !== undefined) inner.returnFocus = entry.returnFocus;
  else if (entry.returnFocus?.isConnected) entry.returnFocus.focus();
}

watch(
  () => props.open,
  async (open) => {
    if (open) {
      const active = document.activeElement;
      openDialogs.push({ id: self, returnFocus: active instanceof HTMLElement ? active : null });
      await nextTick();
      // Closed or unmounted before the panel rendered: release() already ran, so adding the
      // listener now would leave it behind.
      if (!openDialogs.some((dialog) => dialog.id === self)) return;
      document.addEventListener('focusin', onFocusIn);
      focusInitial();
    } else {
      release();
    }
  },
  { immediate: true },
);

onBeforeUnmount(release);
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="fixed inset-0 z-100 flex items-center justify-center bg-backdrop p-4"
      data-testid="dialog-backdrop"
      @mousedown.self="onBackdrop"
    >
      <div
        ref="panel"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        tabindex="-1"
        :class="wide ? 'w-[min(720px,calc(100vw-32px))]' : 'w-[min(480px,calc(100vw-32px))]'"
        class="flex max-h-[calc(100vh-64px)] flex-col gap-2.5 overflow-y-auto rounded-dialog border border-border bg-surface px-6 py-5.5 text-text shadow-popover focus:outline-none"
        @keydown="onKeydown"
      >
        <h2 :id="titleId" class="m-0 text-[17px] font-semibold">{{ title }}</h2>
        <slot />
        <div v-if="$slots.actions" class="mt-1 flex flex-wrap justify-end gap-2">
          <slot name="actions" />
        </div>
      </div>
    </div>
  </Teleport>
</template>
