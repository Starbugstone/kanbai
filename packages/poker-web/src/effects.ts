import { NUDGE } from '@kanbai/poker-server/protocol';
import { artUrl, type ArtKind } from './art/index.js';

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const CONFETTI_MS = 1_500;
const CONFETTI_COLORS = ['#f2c14e', '#2f6fd6', '#e0605f', '#6aad45', '#c3bef4', '#fffdf7'];

/** A burst of confetti over the upper middle of the page. */
export function confetti(): void {
  const x = window.innerWidth / 2;
  const y = window.innerHeight / 2.5;
  if (reducedMotion()) return;
  const canvas = document.createElement('canvas');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:60';
  document.body.append(canvas);
  const context = canvas.getContext('2d');
  if (context === null) {
    canvas.remove();
    return;
  }

  const pieces = Array.from({ length: 140 }, (_, index) => {
    const angle = Math.random() * Math.PI * 2;
    const speed = 4 + Math.random() * 9;
    return {
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed - 6,
      size: 5 + Math.random() * 6,
      spin: Math.random() * Math.PI,
      color: CONFETTI_COLORS[index % CONFETTI_COLORS.length] ?? '#f2c14e',
    };
  });
  const started = performance.now();

  let previous = started;
  const frame = (now: number) => {
    const dt = Math.max(0, Math.min(3, (now - previous) * 0.06));
    previous = now;
    const elapsed = now - started;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = Math.min(1, Math.max(0, (CONFETTI_MS - elapsed) / 500));
    for (const piece of pieces) {
      piece.vy += 0.32 * dt;
      piece.vx *= 0.985 ** dt;
      piece.x += piece.vx * dt;
      piece.y += piece.vy * dt;
      piece.spin += 0.2 * dt;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.spin);
      context.fillStyle = piece.color;
      context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
      context.restore();
    }
    if (elapsed < CONFETTI_MS) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

const THROWN_SIZE = 44;
const EMOTE_SIZE = 44;
const OVERSHOOT = 'cubic-bezier(0.34, 1.56, 0.64, 1)';

interface Point {
  x: number;
  y: number;
}

function center(element: Element): Point {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/**
 * An illustration above the page, moved with `transform` only: `at(point)` centers it on a point
 * of the viewport. Null when `name` has no illustration.
 */
function sprite(kind: ArtKind, name: string, size: number): HTMLImageElement | null {
  const url = artUrl(kind, name);
  if (url === null) return null;
  const image = new Image(size, size);
  image.src = url;
  image.alt = '';
  image.draggable = false;
  image.dataset.effect = `${kind}/${name}`;
  image.setAttribute('aria-hidden', 'true');
  image.style.cssText = `position:fixed;left:${String(-size / 2)}px;top:${String(-size / 2)}px;pointer-events:none;z-index:70;opacity:0;will-change:transform,opacity`;
  document.body.append(image);
  return image;
}

const at = (point: Point, more = '') =>
  `translate(${String(point.x)}px, ${String(point.y)}px) ${more}`;

/** Plays `keyframes` and settles when they end, or at once where animations do not exist. */
function play(
  element: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Promise<void> {
  if (typeof element.animate !== 'function') return Promise.resolve();
  return element.animate(keyframes, { fill: 'both', ...options }).finished.then(
    () => undefined,
    () => undefined,
  );
}

/** The target leans away from the hit and settles, or swells a little for a kind item. */
function recoil(target: Element, direction: number, kind: boolean): void {
  const lean = (x: number, degrees: number, scale = 1) =>
    `translateX(${String(x * direction)}px) rotate(${String(degrees * direction)}deg) scale(${String(scale)})`;
  const keyframes = kind
    ? [{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }]
    : [
        { transform: lean(0, 0) },
        { transform: lean(7, 5, 0.94), offset: 0.22 },
        { transform: lean(-3, -2), offset: 0.6 },
        { transform: lean(0, 0) },
      ];
  void play(target, keyframes, { duration: 340, easing: 'ease-out', fill: 'none' });
}

/**
 * Throws the item `item` from one element to another along an arc. It lands with `onHit`: a tomato
 * splats, a heart swells, the alarm clock rings, anything else bounces off a burst, and the target
 * recoils. Without motion, the item only fades in and out over the target.
 */
export async function throwItem(
  item: string,
  from: Element | null,
  to: Element | null,
  onHit: () => void = () => undefined,
): Promise<void> {
  if (to === null) return;
  const flying = sprite('throwables', item, THROWN_SIZE);
  if (flying === null) {
    onHit();
    return;
  }
  const end = center(to);
  try {
    if (reducedMotion() || from === null) {
      onHit();
      const still = at(end);
      await play(
        flying,
        [
          { transform: still, opacity: 0 },
          { transform: still, opacity: 1, offset: 0.2 },
          { transform: still, opacity: 1, offset: 0.7 },
          { transform: still, opacity: 0 },
        ],
        { duration: 800 },
      );
      return;
    }

    const start = center(from);
    const distance = Math.hypot(end.x - start.x, end.y - start.y);
    const direction = end.x >= start.x ? 1 : -1;
    const lift = Math.min(170, 50 + distance / 3);
    const along = (t: number): Point => ({
      x: start.x + (end.x - start.x) * t,
      y: start.y + (end.y - start.y) * t - lift * 4 * t * (1 - t),
    });
    /** The rocket flies nose first (it is drawn pointing up and right), a tomato tumbles. */
    const turn = (t: number): number => {
      if (item === 'rocket') {
        const a = along(Math.max(0, t - 0.02));
        const b = along(Math.min(1, t + 0.02));
        return (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI + 45;
      }
      if (item === 'tomato' || item === 'roll') return t * 400 * direction;
      return Math.sin(t * Math.PI * 2) * 10 * direction;
    };
    const steps = 18;
    const flight = Array.from({ length: steps + 1 }, (_, index) => {
      const t = index / steps;
      const scale = 0.85 + 0.35 * Math.sin(t * Math.PI);
      return {
        transform: at(along(t), `rotate(${String(turn(t))}deg) scale(${String(scale)})`),
        opacity: index === 0 ? 0 : 1,
      };
    });
    const landed = at(end);
    await play(flying, flight, {
      duration: Math.min(680, 400 + distance * 0.35),
      easing: 'cubic-bezier(0.25, 0, 0.75, 0.9)',
    });

    onHit();
    recoil(to, direction, item === 'heart');
    if (item === 'tomato') {
      flying.src = artUrl('misc', 'splat') ?? flying.src;
      await play(
        flying,
        [
          { transform: `${landed} scale(0.4)`, opacity: 1, easing: OVERSHOOT },
          { transform: `${landed} scale(1.4)`, opacity: 1, offset: 0.4 },
          { transform: `${landed} translateY(3px) scale(1.34)`, opacity: 1, offset: 0.7 },
          { transform: `${landed} translateY(10px) scale(1.3, 1.45)`, opacity: 0 },
        ],
        { duration: 620 },
      );
    } else if (item === 'heart') {
      await play(
        flying,
        [
          { transform: `${landed} scale(0.85)`, opacity: 1 },
          { transform: `${landed} translateY(-14px) scale(1.7)`, opacity: 0 },
        ],
        { duration: 420, easing: 'ease-out' },
      );
    } else if (item === NUDGE) {
      const ring = [0, 14, -14, 12, -12, 8, -8, 0].map((degrees) => ({
        transform: `${landed} rotate(${String(degrees)}deg) scale(1.15)`,
        opacity: 1,
      }));
      await play(flying, ring, { duration: 520, easing: 'ease-in-out' });
      await play(
        flying,
        [
          { transform: `${landed} scale(1.15)`, opacity: 1 },
          { transform: `${landed} scale(0.8)`, opacity: 0 },
        ],
        { duration: 180, easing: 'ease-in' },
      );
    } else {
      const burst = sprite('misc', 'impact', THROWN_SIZE + 10);
      const bounced = play(
        flying,
        [
          { transform: `${landed} rotate(0deg) scale(1, 0.8)`, opacity: 1 },
          {
            transform: `${landed} translate(${String(-16 * direction)}px, -14px) rotate(${String(-40 * direction)}deg)`,
            opacity: 1,
            offset: 0.45,
          },
          {
            transform: `${landed} translate(${String(-26 * direction)}px, 22px) rotate(${String(-90 * direction)}deg)`,
            opacity: 0,
          },
        ],
        { duration: 460, easing: 'ease-out' },
      );
      if (burst !== null) {
        await play(
          burst,
          [
            { transform: `${landed} scale(0.3) rotate(-20deg)`, opacity: 1, easing: OVERSHOOT },
            { transform: `${landed} scale(1.1) rotate(0deg)`, opacity: 1, offset: 0.5 },
            { transform: `${landed} scale(1.3) rotate(8deg)`, opacity: 0 },
          ],
          { duration: 300 },
        ).finally(() => burst.remove());
      }
      await bounced;
    }
  } finally {
    flying.remove();
  }
}

/** The emote `emote` pops out of `seat`, floats up and fades, drifting a little to one side. */
export async function floatEmote(emote: string, seat: Element | null): Promise<void> {
  if (seat === null) return;
  const bubble = sprite('emotes', emote, EMOTE_SIZE);
  if (bubble === null) return;
  const { x, y } = center(seat);
  const drift = Math.round(Math.random() * 40 - 20);
  const still = reducedMotion();
  const rise = (dx: number, dy: number, scale: number) =>
    still
      ? at({ x, y: y - 50 })
      : at({ x: x + dx, y: y + dy }, `rotate(${String(dx / 3)}deg) scale(${String(scale)})`);
  try {
    await play(
      bubble,
      [
        { transform: rise(0, -14, 0.3), opacity: 0, easing: OVERSHOOT },
        { transform: rise(0, -50, 1.15), opacity: 1, offset: 0.2, easing: 'ease-out' },
        { transform: rise(drift, -104, 1), opacity: 1, offset: 0.72, easing: 'ease-in' },
        { transform: rise(drift * 1.3, -124, 0.85), opacity: 0 },
      ],
      { duration: 1_100 },
    );
  } finally {
    bubble.remove();
  }
}

/** A copy of the played card `from` the hand slides onto the player's seat `to`. */
export function flyCard(from: Element | null, to: Element | null): void {
  if (from === null || to === null || reducedMotion()) return;
  const start = from.getBoundingClientRect();
  const end = center(to);
  const ghost = from.cloneNode(true) as HTMLElement;
  ghost.inert = true;
  ghost.removeAttribute('aria-pressed');
  ghost.removeAttribute('data-card');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.cssText = `position:fixed;left:${String(start.left)}px;top:${String(start.top)}px;width:${String(start.width)}px;height:${String(start.height)}px;margin:0;pointer-events:none;z-index:65;will-change:transform,opacity`;
  document.body.append(ghost);
  const dx = end.x - (start.left + start.width / 2);
  const dy = end.y - (start.top + start.height / 2);
  const tilt = dx > 0 ? 14 : -14;
  void play(
    ghost,
    [
      { transform: 'translate(0, 0) rotate(0deg) scale(1)', opacity: 1 },
      {
        transform: `translate(${String(dx * 0.55)}px, ${String(dy * 0.7 - 18)}px) rotate(${String(tilt)}deg) scale(0.8)`,
        opacity: 1,
        offset: 0.55,
      },
      {
        transform: `translate(${String(dx)}px, ${String(dy)}px) rotate(${String(tilt / 2)}deg) scale(0.5)`,
        opacity: 0,
      },
    ],
    { duration: 360, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' },
  ).finally(() => ghost.remove());
}
