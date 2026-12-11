import { AVATARS, EMOTES, THROWABLES } from '@kanbai/poker-server/protocol';
import { describe, expect, it } from 'vitest';
import { artLabel, artUrl, avatarOrRandom } from './index.js';

describe('art registry', () => {
  it('has an illustration and an accessible name for every id of the protocol', () => {
    const ids = [
      ...AVATARS.map((name) => ['avatars', name] as const),
      ...THROWABLES.map((name) => ['throwables', name] as const),
      ...EMOTES.map((name) => ['emotes', name] as const),
      ...(['consensus', 'spicy', 'coffee', 'clueless'] as const).map(
        (name) => ['moods', name] as const,
      ),
      ...(['chip', 'crown', 'high', 'low', 'splat', 'impact'] as const).map(
        (name) => ['misc', name] as const,
      ),
    ];

    for (const [kind, name] of ids) {
      expect(artUrl(kind, name), `${kind}/${name}`).toMatch(/\.svg|^data:image\/svg/);
      expect(artLabel(kind, name), `${kind}/${name}`).not.toBe('');
    }
    expect(artLabel('avatars', 'fox')).toBe('Fox');
    expect(artLabel('throwables', 'roll')).toBe('Toilet roll');
  });

  it('knows nothing of an emoji or an id of another kind', () => {
    expect(artUrl('avatars', '🦊')).toBeNull();
    expect(artUrl('avatars', 'tomato')).toBeNull();
    expect(artLabel('emotes', '👏')).toBe('');
  });

  it('keeps a saved avatar, and replaces an emoji saved by an older version', () => {
    expect(avatarOrRandom('owl')).toBe('owl');
    expect(avatarOrRandom('🦉', () => 0)).toBe(AVATARS[0]);
    expect(avatarOrRandom(null, () => 0.999)).toBe(AVATARS[AVATARS.length - 1]);
  });
});
