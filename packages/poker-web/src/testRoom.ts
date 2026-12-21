import type { PlayerView, RoomSnapshot, TaskSummary } from '@kanbai/poker-server/protocol';
import { createRoom, type RoomStore } from './room.js';

export function testRoom(overrides: Partial<RoomStore>): RoomStore {
  return { ...createRoom(), ...overrides };
}

export function testSnapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    open: true,
    name: 'Refinement',
    phase: 'voting',
    round: 1,
    autoReveal: false,
    task: null,
    players: [],
    decisions: [],
    decisionCount: 0,
    queueVersion: 0,
    timerEndsAt: null,
    interactions: true,
    interactionsBackAt: null,
    ...overrides,
  };
}

export function testPlayer(
  overrides: Partial<PlayerView> & Pick<PlayerView, 'id' | 'name'>,
): PlayerView {
  return {
    avatar: 'fox',
    online: true,
    spectator: false,
    voted: false,
    card: null,
    hits: 0,
    ai: false,
    reason: null,
    ...overrides,
  };
}

export function testTask(number: number, overrides: Partial<TaskSummary> = {}): TaskSummary {
  return {
    ref: `acme/api#${String(number)}`,
    host: 'github.com',
    path: 'acme/api',
    number,
    title: `Task ${String(number)}`,
    url: `https://github.com/acme/api/issues/${String(number)}`,
    type: 'feature',
    priority: 'normal',
    estimate: null,
    missingStoryPoints: true,
    ...overrides,
  };
}
