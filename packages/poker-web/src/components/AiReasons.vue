<script setup lang="ts">
import type { Card, PlayerView } from '@kanbai/poker-server/protocol';
import { computed } from 'vue';
import { useRoom } from '../room.js';
import CardFace from './CardFace.vue';
import PlayerAvatar from './PlayerAvatar.vue';

/**
 * What the AI players at the table think. Before the reveal the server sends neither their cards
 * nor their reasons, so nobody is anchored: this only says who is still thinking. Once revealed,
 * each AI player's card with its explanation (at most 2 sentences).
 */
const room = useRoom();
const snapshot = computed(() => room.snapshot.value);
const revealed = computed(() => snapshot.value?.phase === 'revealed');
const agents = computed(() =>
  (snapshot.value?.players ?? []).filter((player) => player.ai && !player.spectator),
);
const explained = computed(() =>
  agents.value.filter(
    (player): player is PlayerView & { card: Card; reason: string } =>
      player.card !== null && player.reason !== null,
  ),
);
const waiting = computed(() => agents.value.filter((player) => !player.voted));
</script>

<template>
  <section
    v-if="agents.length > 0"
    class="rounded-card border border-border bg-surface p-3 shadow-sm"
    aria-labelledby="ai-reasons-title"
    data-ai-reasons
  >
    <h2 id="ai-reasons-title" class="flex items-center gap-2 text-sm font-semibold text-text">
      <span class="ai-badge" aria-hidden="true">AI</span>
      {{ revealed ? 'AI reasoning' : 'AI at the table' }}
    </h2>

    <Transition name="reasons" mode="out-in">
      <ul v-if="revealed && explained.length > 0" key="revealed" class="mt-2 flex flex-col gap-2">
        <li
          v-for="player in explained"
          :key="player.id"
          class="flex items-start gap-3 rounded-control bg-surface-muted p-2.5"
          :data-reason="player.id"
        >
          <PlayerAvatar :avatar="player.avatar" :size="32" decorative />
          <div class="min-w-0 flex-1">
            <p class="flex items-center gap-2 text-xs font-semibold text-text-secondary">
              {{ player.name }}
              <span
                class="inline-flex h-6 min-w-5 items-center justify-center rounded border border-border-strong bg-card px-1 text-xs font-black text-card-text shadow-sm"
                :aria-label="`played ${player.card}`"
              >
                <CardFace :card="player.card" :size="16" />
              </span>
            </p>
            <blockquote class="mt-1 text-sm leading-snug text-text">{{ player.reason }}</blockquote>
          </div>
        </li>
      </ul>
      <p v-else-if="revealed" key="none" class="mt-1 text-xs text-text-muted">
        No AI card this round.
      </p>
      <p v-else key="voting" class="mt-1 text-xs text-text-muted">
        <template v-if="waiting.length > 0">
          Thinking: {{ waiting.map((player) => player.name).join(', ') }}.
        </template>
        AI cards and their reasons show at the reveal, so nobody is anchored.
      </p>
    </Transition>
  </section>
</template>
