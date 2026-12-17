import { afterEach, expect, it, vi } from 'vitest';
import { floatEmote } from './effects.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

it('moves an emote from an upper-right seat down and left to the table center', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  const seat = document.createElement('button');
  const tableCenter = document.createElement('div');
  seat.getBoundingClientRect = () => new DOMRect(580, 80, 40, 40);
  tableCenter.getBoundingClientRect = () => new DOMRect(200, 250, 200, 100);
  const animate = vi
    .fn<(frames: Keyframe[]) => { finished: Promise<void> }>()
    .mockReturnValue({ finished: Promise.resolve() });
  vi.stubGlobal('Image', function () {
    return Object.assign(document.createElement('img'), { animate });
  });

  await floatEmote('clap', seat, tableCenter);

  const frames = animate.mock.calls[0]?.[0];
  expect(frames?.[0]?.transform).toContain('translate(600px, 100px)');
  expect(frames?.at(-1)?.transform).toContain('translate(300px, 300px)');
  expect(document.querySelector('[data-effect]')).toBeNull();
});
