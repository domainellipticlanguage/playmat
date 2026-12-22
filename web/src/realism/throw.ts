/**
 * Cards have momentum: let go of one while it's moving and it slides on, a
 * little from a nudge, off the table if you really mean it.
 *
 * As far as the game goes it's an ordinary move to wherever the card ends up,
 * published once — undo, control changes and late joiners all just work. Only
 * the slide is realistic mode's business.
 */
import { unlock } from '../actions';
import { useGame } from '../store';
import { REACH, TABLE, liveView, screenToWorld } from '../view';
import { engineHooks, onFloor, sendFling, useRealism } from './sync';

/** Table units/s at release, and units/s² lost to the table. */
const MAX_SPEED = 10_500;
const FRICTION = 7000;
/** Slides shorter than this would only make careful placing imprecise. */
const MIN_SLIDE = 30;

let trail: { x: number; y: number; t: number }[] = [];
window.addEventListener(
  'pointermove',
  (e) => {
    if (useRealism.getState().mode === 'off' || !e.buttons) return;
    trail.push({ x: e.clientX, y: e.clientY, t: performance.now() });
    if (trail.length > 24) trail = trail.slice(-12);
  },
  { capture: true, passive: true }
);

export function throwCards<T extends { guid: string; x: number; y: number }>(moves: T[]): T[] {
  const { mode, unavailable } = useRealism.getState();
  if (mode === 'off' || unavailable) return moves;
  const landed = slide(moves);
  const { cards } = useGame.getState();
  if (landed.some(m => {
    const card = cards[m.guid];
    return card && !card.die && !onFloor(card) && onFloor(m);
  })) unlock('floor');
  return landed;
}

function slide<T extends { guid: string; x: number; y: number }>(moves: T[]): T[] {
  const now = performance.now();
  const recent = trail.filter((p) => now - p.t < 90);
  trail = [];
  if (recent.length < 2) return moves;
  const a = recent[0];
  const b = recent[recent.length - 1];
  // Stopped before letting go: that's a placement.
  if (b.t - a.t < 8 || now - b.t > 60) return moves;
  const from = screenToWorld(liveView.current, a.x, a.y);
  const to = screenToWorld(liveView.current, b.x, b.y);
  const vx = ((to.x - from.x) / (b.t - a.t)) * 1000;
  const vy = ((to.y - from.y) / (b.t - a.t)) * 1000;
  const speed = Math.hypot(vx, vy);
  if (!speed) return moves;

  const d = Math.min(speed, MAX_SPEED) ** 2 / (2 * FRICTION);
  const lead = moves[0];
  // Never further than anyone can pan to go and get it.
  const c = TABLE / 2;
  const out = { x: lead.x + (vx / speed) * d - c, y: lead.y + (vy / speed) * d - c };
  const k = Math.min(1, REACH / Math.hypot(out.x, out.y));
  const dx = c + out.x * k - lead.x;
  const dy = c + out.y * k - lead.y;
  const run = Math.hypot(dx, dy);
  if (run < MIN_SLIDE) return moves;
  // Loose dice tumble for themselves; one riding a card slides with it.
  const roll = engineHooks.throwDie;
  const cards = useGame.getState().cards;
  const dice = new Set(
    roll ? moves.filter((m) => cards[m.guid]?.die?.kind === 'die' && !moves.some((o) => o.guid === cards[m.guid].die!.on)).map((m) => m.guid) : []
  );
  if (dice.size) setTimeout(() => dice.forEach((g) => roll!(g, vx, vy)));
  const sliding = moves.filter((m) => !dice.has(m.guid));
  if (!sliding.length) return moves;
  const ms = Math.sqrt((2 * run) / FRICTION) * 1000;
  // Whole turns only: the game has no such thing as a crooked card.
  const spin = Math.sign(vx || 1) * 360 * Math.round(run / 900);
  setTimeout(() => sendFling({ guids: sliding.map((m) => m.guid), dx, dy, ms, spin }));
  return moves.map((m) => (dice.has(m.guid) ? m : { ...m, x: m.x + dx, y: m.y + dy }));
}

/** Play the slide on the cards themselves: they're already at the far end. */
export function animateFling(root: HTMLElement, f: { guids: string[]; dx: number; dy: number; ms: number; spin: number }): void {
  if (![f.dx, f.dy, f.ms, f.spin].every(Number.isFinite) || f.ms <= 0 || f.ms > 5000) return;
  requestAnimationFrame(() => {
    for (const g of f.guids.slice(0, 100)) {
      const el = root.querySelector<HTMLElement>(`[data-guid="${CSS.escape(String(g))}"]`);
      const end = el?.style.transform;
      if (!el || !end) continue;
      const spin = el.hasAttribute('data-die') ? 0 : f.spin;
      el.animate(
        [
          { transform: `translate(${-f.dx}px, ${-f.dy}px) ${end} rotate(${-spin}deg)` },
          { transform: `translate(0px, 0px) ${end} rotate(0deg)` },
        ],
        // Constant friction: speed falls off in a straight line.
        { duration: f.ms, easing: 'cubic-bezier(0.5, 1, 0.89, 1)' }
      );
    }
  });
}
