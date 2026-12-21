import { computed, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue';
import { ApiError } from '../api.js';

/** Where a field write stands: shown as nothing, a spinner, a check or a cross. */
export type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

/** How long the check or the cross stays after a write, in milliseconds. */
const SAVE_FEEDBACK_MS = 2000;

/** Runs writes one after the other, each once the previous one is over (failed or not). */
export type WriteQueue = <R>(write: () => Promise<R>) => Promise<R>;

/**
 * A queue for the writes of one forge object. The fields of a task share one, so that the forge
 * receives the writes in the order they were chosen, and the answer to the last write, which
 * carries every field, arrives last.
 */
export function createWriteQueue(): WriteQueue {
  let tail: Promise<unknown> = Promise.resolve();
  return (write) => {
    const run = tail.then(write, write);
    tail = run.catch(() => undefined);
    return run;
  };
}

export interface OptimisticFieldOptions<T> {
  /**
   * When a value set and a value of `source` are the same (`Object.is` by default). A field the
   * forge may spell differently (a login in another case) passes a looser one, so that the
   * forge's own spelling replaces what was set once the write is over.
   */
  readonly equals?: (a: T, b: T) => boolean;
  /**
   * The queue the writes wait in. The fields of one task share one; by default, each field has
   * its own, so that its own writes never overlap.
   */
  readonly queue?: WriteQueue;
}

/**
 * A field written to the forge without waiting: `set(value)` shows `value` at once and runs
 * `save` meanwhile. `state` goes `saving`, then `saved` (or `failed`) for `SAVE_FEEDBACK_MS`,
 * then `idle`. When the write fails, the field goes back to `source` and `error` says why.
 *
 * Writes never overlap: each waits in `queue` for the previous ones to be over, so that the forge
 * ends with the last value chosen. A newer `set` wins over a write still running or waiting: a
 * write still waiting when a newer `set` comes is not sent at all.
 *
 * The value set stays shown after a success until `source` changes, so that the field does not
 * flash back to the old value before the caller has read the task again.
 */
export function useOptimisticField<T>(
  source: () => T,
  save: (value: T) => Promise<unknown>,
  { equals = Object.is, queue = createWriteQueue() }: OptimisticFieldOptions<T> = {},
): {
  readonly value: Readonly<Ref<T>>;
  readonly state: Readonly<Ref<SaveState>>;
  readonly error: Readonly<Ref<ApiError | null>>;
  set(value: T): Promise<void>;
} {
  const pending = shallowRef<{ value: T } | null>(null);
  const state = ref<SaveState>('idle');
  const error = shallowRef<ApiError | null>(null);
  let version = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const value = computed(() => (pending.value === null ? source() : pending.value.value));

  // Fresh data from the forge replaces what was set, once the write is over.
  watch(source, () => {
    if (state.value !== 'saving') pending.value = null;
  });

  function settle(next: 'saved' | 'failed'): void {
    state.value = next;
    clearTimeout(timer);
    timer = setTimeout(() => (state.value = 'idle'), SAVE_FEEDBACK_MS);
  }

  async function set(next: T): Promise<void> {
    if (equals(next, value.value)) return;
    const current = ++version;
    pending.value = { value: next };
    error.value = null;
    clearTimeout(timer);
    state.value = 'saving';
    try {
      await queue(async () => {
        // A newer value waits behind this one: write that one only.
        if (current === version) await save(next);
      });
    } catch (failure) {
      if (current !== version) return;
      pending.value = null;
      error.value = ApiError.from(failure);
      settle('failed');
      return;
    }
    if (current !== version) return;
    if (equals(source(), next)) pending.value = null;
    settle('saved');
  }

  onBeforeUnmount(() => clearTimeout(timer));

  return { value, state, error, set };
}
