import { ref } from 'vue';

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly kind: 'info' | 'success' | 'error';
  readonly action?: ToastAction;
  readonly key?: string;
}

const TOAST_MS = 3_500;
const MAX_PASSING = 4;
const MAX_ERRORS = 3;

export const toasts = ref<Toast[]>([]);
let nextId = 1;

export function toast(message: string, kind: 'info' | 'success' = 'info'): void {
  const id = nextId++;
  const lasting = toasts.value.filter((item) => item.key !== undefined);
  const passing = toasts.value.filter((item) => item.key === undefined).slice(1 - MAX_PASSING);
  toasts.value = [...lasting, ...passing, { id, message, kind }];
  setTimeout(() => dismissId(id), TOAST_MS);
}

export function actionToast(key: string, message: string, action: ToastAction): void {
  const existing = toasts.value.find((item) => item.key === key);
  const item: Toast = {
    id: existing?.id ?? nextId++,
    key,
    message,
    kind: 'info',
    action: {
      label: action.label,
      run: () => {
        dismissToast(key);
        action.run();
      },
    },
  };
  toasts.value = existing
    ? toasts.value.map((current) => (current.key === key ? item : current))
    : [item, ...toasts.value];
}

export function dismissToast(key: string): void {
  toasts.value = toasts.value.filter((item) => item.key !== key);
}

function dismissId(id: number): void {
  toasts.value = toasts.value.filter((item) => item.id !== id);
}

export function toastError(error: unknown): void {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  const key = `error:${message}`;
  if (toasts.value.some((item) => item.key === key)) return;
  const errors = toasts.value.filter((item) => item.kind === 'error');
  const dropped = new Set(
    errors.slice(0, Math.max(0, errors.length + 1 - MAX_ERRORS)).map((item) => item.id),
  );
  toasts.value = [
    ...toasts.value.filter((item) => !dropped.has(item.id)),
    { id: nextId++, key, message, kind: 'error' },
  ];
}
