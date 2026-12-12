import { ref, watch } from 'vue';

const MUTED_KEY = 'kanbai-poker:muted';

function storedMuted(): boolean {
  try {
    return localStorage.getItem(MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

export const muted = ref(storedMuted());
watch(muted, (value) => {
  try {
    localStorage.setItem(MUTED_KEY, value ? '1' : '0');
  } catch {
    // Storage refused (private window): the choice lasts until reload.
  }
});

let context: AudioContext | null = null;

/** Browsers start audio only after a user gesture, so the context is made on first use. */
function audio(): AudioContext | null {
  if (muted.value || typeof AudioContext === 'undefined') return null;
  context ??= new AudioContext();
  if (context.state === 'suspended') void context.resume();
  return context;
}

interface Tone {
  readonly freq: number;
  readonly to?: number;
  readonly at?: number;
  readonly length: number;
  readonly type?: OscillatorType;
  readonly volume?: number;
}

function play(tones: readonly Tone[]): void {
  const ctx = audio();
  if (ctx === null) return;
  for (const tone of tones) {
    const start = ctx.currentTime + (tone.at ?? 0);
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = tone.type ?? 'sine';
    oscillator.frequency.setValueAtTime(tone.freq, start);
    if (tone.to !== undefined) {
      oscillator.frequency.exponentialRampToValueAtTime(tone.to, start + tone.length);
    }
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(tone.volume ?? 0.08, start + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + tone.length);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + tone.length + 0.02);
  }
}

export const sounds = {
  card: () => play([{ freq: 900, to: 500, length: 0.07, type: 'triangle', volume: 0.06 }]),
  tick: () => play([{ freq: 1200, length: 0.05, type: 'square', volume: 0.025 }]),
  flip: () =>
    play([0, 0.06, 0.12].map((at) => ({ freq: 700, to: 1400, at, length: 0.06, volume: 0.04 }))),
  splat: () => play([{ freq: 220, to: 60, length: 0.25, type: 'sawtooth', volume: 0.06 }]),
  whoosh: () => play([{ freq: 300, to: 900, length: 0.18, type: 'triangle', volume: 0.03 }]),
  nudge: () =>
    play(
      [0, 0.12, 0.24, 0.36].map((at) => ({
        freq: 1500,
        at,
        length: 0.08,
        type: 'square',
        volume: 0.04,
      })),
    ),
  consensus: () =>
    play(
      [523, 659, 784, 1047].map((freq, index) => ({
        freq,
        at: index * 0.09,
        length: 0.3,
        type: 'triangle',
      })),
    ),
  spicy: () =>
    play([
      { freq: 180, to: 90, length: 0.35, type: 'sawtooth', volume: 0.05 },
      { freq: 240, to: 120, at: 0.05, length: 0.3, type: 'sawtooth', volume: 0.04 },
    ]),
  stamp: () =>
    play([
      { freq: 150, to: 50, length: 0.2, type: 'square', volume: 0.08 },
      { freq: 880, at: 0.1, length: 0.25, type: 'triangle', volume: 0.05 },
      { freq: 1320, at: 0.18, length: 0.3, type: 'triangle', volume: 0.05 },
    ]),
  pop: () => play([{ freq: 600, to: 1200, length: 0.08, volume: 0.04 }]),
};
