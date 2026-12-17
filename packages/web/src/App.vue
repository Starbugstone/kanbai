<script setup lang="ts">
import type { HostUser } from '@kanbai/server';
import { computed, onMounted, ref, shallowRef } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { ApiError } from './api.js';
import RefreshButton from './components/layout/RefreshButton.vue';
import AppIcon from './components/ui/AppIcon.vue';
import type { IconName } from './components/ui/icons.js';
import AppPill from './components/ui/AppPill.vue';
import ErrorBanner from './components/ui/ErrorBanner.vue';
import UserAvatar from './components/ui/UserAvatar.vue';
import { useApi } from './composables/useApi.js';
import { provideKeptState } from './composables/useKeptState.js';
import { provideUnsavedChanges } from './composables/useUnsavedChanges.js';
import { sectionFrom, type SectionKey } from './navigation.js';

/*
 * The shell every screen plugs into (v1 `App.vue` layout): side navigation, header with the
 * current user of each followed host and the Refresh button, and the current screen.
 */

const NAV_GROUPS: readonly {
  title: string;
  items: readonly { key: SectionKey; label: string; to: string; icon: IconName }[];
}[] = [
  {
    title: 'Work',
    items: [
      { key: 'backlog', label: 'Backlog', to: '/backlog', icon: 'backlog' },
      { key: 'kanban', label: 'Kanban', to: '/kanban', icon: 'kanban' },
      { key: 'reports', label: 'Reports', to: '/reports', icon: 'sprints' },
      { key: 'reviews', label: 'Reviews', to: '/reviews', icon: 'review' },
    ],
  },
  {
    title: 'Settings',
    items: [{ key: 'repositories', label: 'Repositories', to: '/repositories', icon: 'projects' }],
  },
];

const route = useRoute();
/** Highlighted section: the screen's own, or the one its `?from=` names (`sectionFrom`). */
const section = computed(() => sectionFrom(route) ?? route.meta.section);
// Leaving a screen, closing the tab or Refresh asks first while a form holds unsaved input.
provideUnsavedChanges();
// Refresh and a reload keep the state a screen declares with `useKeptState`.
provideKeptState();
const me = useApi();
const health = useApi();

const hosts = ref<readonly HostUser[]>([]);
const mode = ref<'real' | 'fake' | null>(null);
const pokerUrl = ref<string | null>(null);
const refreshError = shallowRef<ApiError | null>(null);
/**
 * Bumped by Refresh: the current screen is mounted again, so it reads its data again. The key
 * uses the path only, so a screen that keeps its filters in the query is not remounted by them.
 */
const generation = ref(0);

const users = computed(() => hosts.value.filter((host) => host.ok));
const hostErrors = computed(() =>
  hosts.value.flatMap((host) =>
    host.ok
      ? []
      : [
          {
            host: host.host,
            error: new ApiError(0, host.error.code, host.error.message, host.error.details),
          },
        ],
  ),
);

async function loadUsers(): Promise<void> {
  const body = await me.call((api) => api.api.me.$get());
  if (body !== undefined) hosts.value = body.hosts;
}

async function loadHealth(): Promise<void> {
  const body = await health.call((api) => api.api.health.$get());
  if (body === undefined) return;
  mode.value = body.mode;
  pokerUrl.value = body.pokerUrl;
}

function onRefreshed(): void {
  refreshError.value = null;
  generation.value += 1;
  void loadUsers();
}

onMounted(() => {
  void loadUsers();
  void loadHealth();
});
</script>

<template>
  <div class="grid min-h-screen grid-cols-[232px_minmax(0,1fr)] max-[860px]:grid-cols-1">
    <aside
      class="sticky top-0 flex h-screen flex-col gap-5 overflow-y-auto border-r border-border bg-surface px-3 py-4.5 max-[860px]:static max-[860px]:h-auto print:hidden"
    >
      <div class="flex items-center gap-2.5 px-2">
        <span
          class="inline-flex size-8 items-center justify-center rounded-[9px] bg-accent text-on-accent"
        >
          <AppIcon name="layout" :size="18" />
        </span>
        <span class="text-lg font-semibold">KanbAI</span>
      </div>

      <nav aria-label="Main navigation" class="flex flex-col gap-4">
        <div v-for="group in NAV_GROUPS" :key="group.title">
          <p
            class="m-0 mb-1 px-2.5 text-[11px] font-semibold tracking-wider text-text-muted uppercase"
          >
            {{ group.title }}
          </p>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            <li v-for="item in group.items" :key="item.key">
              <RouterLink
                :to="item.to"
                :data-testid="`nav-${item.key}`"
                :aria-current="section === item.key ? 'page' : undefined"
                class="flex w-full cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-1.75 text-[13px] text-text-secondary no-underline hover:bg-surface-hover hover:text-text aria-[current=page]:bg-accent-soft aria-[current=page]:font-semibold aria-[current=page]:text-accent-text"
              >
                <AppIcon :name="item.icon" />
                {{ item.label }}
              </RouterLink>
            </li>
          </ul>
        </div>
        <div v-if="pokerUrl">
          <p
            class="m-0 mb-1 px-2.5 text-[11px] font-semibold tracking-wider text-text-muted uppercase"
          >
            Ceremonies
          </p>
          <form action="/api/poker/launch" method="post" target="_blank" rel="noopener">
            <button
              type="submit"
              data-testid="nav-poker"
              class="flex w-full cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-1.75 text-[13px] text-text-secondary no-underline hover:bg-surface-hover hover:text-text"
            >
              <AppIcon name="poker" />
              Scrum poker
              <span class="sr-only">(new tab)</span>
              <AppIcon name="external" :size="12" class="ml-auto text-text-muted" />
            </button>
          </form>
        </div>
      </nav>
    </aside>

    <div class="flex min-w-0 flex-col">
      <header
        class="sticky top-0 z-20 flex flex-wrap items-center gap-4 border-b border-border bg-page px-7 py-3 max-[860px]:px-4 print:hidden"
      >
        <h1 class="m-0 flex-1 text-lg font-semibold" data-testid="screen-title">
          {{ route.meta.title }}
        </h1>
        <AppPill v-if="mode === 'fake'" tone="warning" data-testid="fake-forge">Fake forge</AppPill>
        <div class="flex items-center -space-x-1.5" data-testid="current-users">
          <UserAvatar
            v-for="host in users"
            :key="`${host.forge} ${host.host}`"
            :user="host.user"
            :host="host.host"
            class="ring-2 ring-page"
          />
        </div>
        <RefreshButton @refreshed="onRefreshed" @failed="(error) => (refreshError = error)" />
      </header>

      <main class="flex flex-col gap-4 px-7 pt-5.5 pb-10 max-[860px]:p-4">
        <ErrorBanner v-if="refreshError" :error="refreshError" title="Refresh failed." />
        <ErrorBanner v-if="me.error.value" :error="me.error.value" />
        <ErrorBanner
          v-for="failure in hostErrors"
          :key="failure.host"
          :error="failure.error"
          :title="`${failure.host}:`"
        />
        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="`${route.path} ${generation}`" />
        </RouterView>
      </main>
    </div>
  </div>
</template>
