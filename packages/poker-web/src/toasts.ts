import { ref } from 'vue';

export interface ToastAction {
  readonly label: string;
  readonly run: () => void;
}

export interface Toast {
  readonly id: number;
  readonly message: string;
  readonly kind: 'info' | 'success' | 'error';
  /** A button in the toast, which then stays until `dismissToast(key)` or its button is used. */
  readonly action?: ToastAction;
  /** Names a lasting toast, to update or dismiss it. */
  readonly key?: string;
}

const TOAST_MS = 3_500;

export const toasts = ref<Toast[]>([]);
let nextId = 1;

export function toast(message: string, kind: Toast['kind'] = 'info'): void {
  const id = nextId++;
  const lasting = toasts.value.filter((item) => item.key !== undefined);
  const passing = toasts.value.filter((item) => item.key === undefined).slice(-3);
  toasts.value = [...lasting, ...passing, { id, message, kind }];
  setTimeout(() => {
    toasts.value = toasts.value.filter((item) => item.id !== id);
  }, TOAST_MS);
}

/** Shows, or updates, the lasting toast `key` with a button; using the button dismisses it. */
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

export function toastError(error: unknown): void {
  toast(error instanceof Error ? error.message : 'Something went wrong.', 'error');
}
