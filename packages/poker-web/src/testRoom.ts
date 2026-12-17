import { createRoom, type RoomStore } from './room.js';

export function testRoom(overrides: Partial<RoomStore>): RoomStore {
  return { ...createRoom(), ...overrides };
}
