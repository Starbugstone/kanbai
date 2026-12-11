function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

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

  const frame = (now: number) => {
    const elapsed = now - started;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.globalAlpha = Math.max(0, 1 - elapsed / 1800);
    for (const piece of pieces) {
      piece.vy += 0.32;
      piece.vx *= 0.985;
      piece.x += piece.vx;
      piece.y += piece.vy;
      piece.spin += 0.2;
      context.save();
      context.translate(piece.x, piece.y);
      context.rotate(piece.spin);
      context.fillStyle = piece.color;
      context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
      context.restore();
    }
    if (elapsed < 1800) requestAnimationFrame(frame);
    else canvas.remove();
  };
  requestAnimationFrame(frame);
}

/**
 * Throws `emoji` from one element to another along an arc, then splats it and shakes the target.
 * Without motion, the target only shakes.
 */
export function throwEmoji(
  emoji: string,
  from: Element | null,
  to: Element | null,
  onHit: () => void = () => undefined,
): void {
  if (to === null) return;
  const shake = () => {
    onHit();
    to.classList.remove('shake');
    void (to as HTMLElement).offsetWidth;
    to.classList.add('shake');
  };
  if (reducedMotion() || from === null) {
    shake();
    return;
  }

  const start = center(from);
  const end = center(to);
  const flying = document.createElement('div');
  flying.textContent = emoji;
  flying.style.cssText =
    'position:fixed;left:0;top:0;font-size:30px;line-height:1;pointer-events:none;z-index:70;will-change:transform';
  document.body.append(flying);

  const lift = Math.min(160, 60 + Math.hypot(end.x - start.x, end.y - start.y) / 3);
  const at = (t: number) => {
    const x = start.x + (end.x - start.x) * t - 15;
    const y = start.y + (end.y - start.y) * t - lift * 4 * t * (1 - t) - 15;
    return `translate(${String(x)}px, ${String(y)}px) rotate(${String(t * 540)}deg)`;
  };
  const flight = flying.animate(
    [0, 0.25, 0.5, 0.75, 1].map((t) => ({ transform: at(t) })),
    { duration: 520, easing: 'cubic-bezier(0.3, 0.1, 0.7, 1)' },
  );
  flight.onfinish = () => {
    shake();
    const splat = flying.animate(
      [
        { transform: `${at(1)} scale(1)`, opacity: 1 },
        { transform: `${at(1)} scale(2.2)`, opacity: 0 },
      ],
      { duration: 260, easing: 'ease-out' },
    );
    splat.onfinish = () => flying.remove();
  };
}

function center(element: Element): { x: number; y: number } {
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}

/** `emoji` floats up from `seat` and fades, drifting a little to one side. */
export function floatEmote(emoji: string, seat: Element | null): void {
  if (seat === null) return;
  const { x, y } = center(seat);
  const bubble = document.createElement('div');
  bubble.textContent = emoji;
  bubble.className = 'float-up';
  bubble.style.cssText = `position:fixed;left:${String(x)}px;top:${String(y - 20)}px;font-size:28px;line-height:1;pointer-events:none;z-index:70;--drift:${String(Math.round(Math.random() * 40 - 20))}px`;
  document.body.append(bubble);
  bubble.addEventListener('animationend', () => bubble.remove());
  setTimeout(() => bubble.remove(), 2_000);
}

/** A copy of the played card `from` the hand slides onto the player's seat `to`. */
export function flyCard(from: Element | null, to: Element | null): void {
  if (from === null || to === null || reducedMotion()) return;
  const start = from.getBoundingClientRect();
  const end = center(to);
  const ghost = from.cloneNode(true) as HTMLElement;
  ghost.removeAttribute('aria-pressed');
  ghost.style.cssText = `position:fixed;left:${String(start.left)}px;top:${String(start.top)}px;width:${String(start.width)}px;height:${String(start.height)}px;margin:0;pointer-events:none;z-index:65`;
  document.body.append(ghost);
  const dx = end.x - (start.left + start.width / 2);
  const dy = end.y - (start.top + start.height / 2);
  const flight = ghost.animate(
    [
      { transform: 'translate(0, 0) rotate(0) scale(1)', opacity: 1 },
      {
        transform: `translate(${String(dx)}px, ${String(dy)}px) rotate(${String(dx > 0 ? 18 : -18)}deg) scale(0.55)`,
        opacity: 0.2,
      },
    ],
    { duration: 380, easing: 'cubic-bezier(0.3, 0.7, 0.4, 1)' },
  );
  flight.onfinish = () => ghost.remove();
}
