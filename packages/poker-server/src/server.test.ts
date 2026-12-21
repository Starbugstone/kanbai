import { afterEach, describe, expect, it, vi } from 'vitest';
import { portFromEnv } from './server.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('portFromEnv', () => {
  it('reads the port, or falls back when the variable is unset or blank', () => {
    expect(portFromEnv('POKER_PORT', 4343)).toBe(4343);
    vi.stubEnv('POKER_PORT', ' ');
    expect(portFromEnv('POKER_PORT', 4343)).toBe(4343);
    vi.stubEnv('POKER_PORT', ' 5000 ');
    expect(portFromEnv('POKER_PORT', 4343)).toBe(5000);
  });

  it.each(['0', '65536', '-1', '43.5', 'abc'])('refuses %s', (value) => {
    vi.stubEnv('POKER_PORT', value);
    expect(() => portFromEnv('POKER_PORT', 4343)).toThrow(
      `POKER_PORT must be a port from 1 to 65535, got "${value}".`,
    );
  });
});
