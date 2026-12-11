import {
  AVATARS,
  type Avatar,
  type EmoteId,
  type Mood,
  type Throwable,
} from '@kanbai/poker-server/protocol';

/**
 * The room's illustrations: one SVG per id, in a folder per kind. Everything that shows one goes
 * through `artUrl` (the `ArtImage` component, or `effects.ts` for flying sprites), always as an
 * `<img>`, so the gradient ids inside one file never meet those of another.
 */
export interface ArtIds {
  avatars: Avatar;
  throwables: Throwable;
  emotes: EmoteId;
  moods: Exclude<Mood, 'normal'>;
  misc: 'chip' | 'crown' | 'high' | 'low' | 'splat' | 'impact';
}

export type ArtKind = keyof ArtIds;

const files = import.meta.glob<string>('./*/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
});

const LABELS: { [Kind in Exclude<ArtKind, 'avatars'>]: Record<ArtIds[Kind], string> } = {
  throwables: {
    tomato: 'Tomato',
    target: 'Dartboard',
    heart: 'Heart',
    rocket: 'Rocket',
    roll: 'Toilet roll',
    alarm: 'Alarm clock',
  },
  emotes: {
    clap: 'Applause',
    fire: 'On fire',
    laugh: 'Laughing',
    mindblown: 'Mind blown',
    eyes: 'Watching',
    hide: 'Cannot look',
  },
  moods: {
    consensus: 'Party popper',
    spicy: 'Chili pepper',
    coffee: 'Cup of coffee',
    clueless: 'Puzzled',
  },
  misc: {
    chip: 'Poker chip',
    crown: 'Crown',
    high: 'Highest',
    low: 'Lowest',
    splat: 'Splat',
    impact: 'Impact',
  },
};

/** The URL of an illustration, null when `name` is not one of the kind (an older client's value). */
export function artUrl(kind: ArtKind, name: string): string | null {
  return files[`./${kind}/${name}.svg`] ?? null;
}

/** The accessible name of an illustration: `Fox`, `Toilet roll`. Empty when unknown. */
export function artLabel(kind: ArtKind, name: string): string {
  if (artUrl(kind, name) === null) return '';
  if (kind === 'avatars') return name.charAt(0).toUpperCase() + name.slice(1);
  return (LABELS[kind] as Record<string, string>)[name] ?? '';
}

export function isAvatar(value: unknown): value is Avatar {
  return AVATARS.some((avatar) => avatar === value);
}

/** The saved avatar when it still exists (older versions saved an emoji), a random one otherwise. */
export function avatarOrRandom(saved: string | null, random: () => number = Math.random): Avatar {
  if (isAvatar(saved)) return saved;
  return AVATARS[Math.floor(random() * AVATARS.length)] ?? AVATARS[0];
}

/** Fetches every illustration of `kinds` ahead of time, so a thrown item never flies blank. */
export function preloadArt(kinds: readonly ArtKind[]): void {
  for (const [path, url] of Object.entries(files)) {
    if (kinds.some((kind) => path.startsWith(`./${kind}/`))) new Image().src = url;
  }
}
