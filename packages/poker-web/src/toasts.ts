import { ref } from 'vue';

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly kind: 'info' | 'success' | 'error';
}

const TOAST_MS = 3_500;

export const toasts = ref<Toast[]>([]);
let nextId = 1;

export function toast(message: string, kind: Toast['kind'] = 'info'): void {
  const id = nextId++;
  toasts.value = [...toasts.value.slice(-3), { id, message, kind }];
  setTimeout(() => {
    toasts.value = toasts.value.filter((item) => item.id !== id);
  }, TOAST_MS);
}

export function toastError(error: unknown): void {
  toast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
}
