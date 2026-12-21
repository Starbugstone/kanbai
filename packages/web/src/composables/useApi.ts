import {
  computed,
  inject,
  ref,
  shallowRef,
  type App,
  type InjectionKey,
  type ShallowRef,
} from 'vue';
import { ApiError, createApiClient, type ApiClient, type ResponseLike } from '../api.js';

/** Injection key of the API client. Tests provide a client with their own `fetch`. */
export const API_CLIENT: InjectionKey<ApiClient> = Symbol('kanbai-api-client');

/** Makes `client` the API client of every `useApi()` of the app. */
export function provideApi(app: App, client: ApiClient): void {
  app.provide(API_CLIENT, client);
}

/** A response of the typed client: `json()` gives the body of the success responses. */
export interface ApiResponse<T> extends ResponseLike {
  readonly ok: boolean;
  json(): Promise<T>;
}

/**
 * The API client with `loading` and `error` state. `call` sends one request and gives its JSON
 * body; when it fails (non-2xx answer, or no answer), the `{ error }` body becomes a typed
 * `ApiError` in `error`, and `call` gives `undefined`. `send` does the same but throws the
 * `ApiError`, for callers that must stop on failure (a `ConfirmDialog` action).
 *
 * ```ts
 * const { call, loading, error } = useApi();
 * const health = await call((api) => api.api.health.$get());
 * ```
 */
export function useApi() {
  const api = inject(API_CLIENT, () => createApiClient(), true);
  const pending = ref(0);
  const error = shallowRef<ApiError | null>(null);

  async function send<T>(request: (api: ApiClient) => Promise<ApiResponse<T>>): Promise<T> {
    pending.value += 1;
    error.value = null;
    try {
      const response = await request(api);
      if (!response.ok) throw await ApiError.fromResponse(response);
      return await response.json();
    } catch (failure) {
      error.value = ApiError.from(failure);
      throw error.value;
    } finally {
      pending.value -= 1;
    }
  }

  async function call<T>(
    request: (api: ApiClient) => Promise<ApiResponse<T>>,
  ): Promise<T | undefined> {
    try {
      return await send(request);
    } catch {
      return undefined;
    }
  }

  return { api, call, send, loading: computed(() => pending.value > 0), error };
}

/**
 * Shared state loaded once per `ApiClient` (the app has one; each test has its own, so tests stay
 * apart). A failed load resets the flag so the next caller tries again.
 */
export function createClientCache<T, Body>(
  initial: () => T,
  request: (api: ApiClient) => Promise<ApiResponse<Body>>,
  extract: (body: Body) => T,
): () => ShallowRef<T> {
  interface Entry {
    readonly value: ShallowRef<T>;
    loaded: boolean;
  }
  const states = new WeakMap<ApiClient, Entry>();

  return () => {
    const { api, call } = useApi();
    let state = states.get(api);
    if (state === undefined) {
      state = { value: shallowRef(initial()), loaded: false };
      states.set(api, state);
    }
    if (!state.loaded) {
      state.loaded = true;
      const target = state;
      void call(request).then((body) => {
        if (body === undefined) {
          target.loaded = false;
          return;
        }
        target.value.value = extract(body);
      });
    }
    return state.value;
  };
}
