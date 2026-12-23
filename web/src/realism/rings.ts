/** The rings cold drinks leave, drawn on the felt and card sleeves. */
import { CARD_H, CARD_W, TABLE } from '../view';
import { CARVE_PX } from './carve';
import type { Ring } from './sync';

type Point = { x: number; y: number };
type Surface = { guid: string; side: string; at: Point; angle: number };
const N = 72;
const STEP = 2 * Math.PI / N;

/** Assign each short stroke to the topmost surface under its midpoint. */
export function splitRing(ring: Ring, cards: Surface[]): Ring[] {
  if (!cards.length) return [ring];
  const parts = new Map<Surface | undefined, number[]>();
  for (let i = 0; i < N; i++) {
    const card = cards.find(({ at, angle }) => {
      const a = (i + 0.5) * STEP + angle;
      const x = at.x + ring.r * Math.cos(a), y = at.y + ring.r * Math.sin(a);
      return x >= 0 && x <= CARD_W && y >= 0 && y <= CARD_H;
    });
    if (!parts.has(card)) parts.set(card, []);
    parts.get(card)!.push(i);
  }
  return Array.from(parts, ([card, segments]) => ({
    ...ring,
    ...(card && { ...card.at, on: card.guid, side: card.side, angle: card.angle }),
    ...(segments.length < N && { segments }),
  }));
}

export function touchesRing(r: Ring, touch: Point, reach: number, cards: Surface[]): boolean {
  const p = r.on ? cards.find(c => c.guid === r.on && c.side === r.side)?.at : touch;
  if (!p) return false;
  const dx = p.x - r.x, dy = p.y - r.y;
  if (!r.segments) return Math.hypot(dx, dy) <= reach;
  return r.segments.some(i => {
    const a = (i + 0.5) * STEP + (r.angle ?? 0);
    return Math.hypot(dx - r.r * Math.cos(a), dy - r.r * Math.sin(a)) <= reach;
  });
}

export function drawRings(canvas: HTMLCanvasElement, rings: Ring[], card = false): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  const scale = card ? 1 : CARVE_PX / TABLE;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, canvas.width / scale, canvas.height / scale);
  for (const { x, y, r, wet, ash, segments, angle = 0 } of rings) {
    // The same ring comes out the same every time it's drawn, on every screen.
    let seed = Math.abs(Math.round(x) * 7919 + Math.round(y));
    const rnd = () => (seed = (seed * 16807 + 11) % 2147483647) / 2147483647;
    if (ash) {
      for (let i = 0; i < 260 * ash; i++) {
        const a = rnd() * 7;
        const d = r * rnd() ** 1.6;
        g.fillStyle = ['#c4beb6', '#302d29', '#79736d'][Math.floor(rnd() * 3)];
        g.beginPath();
        g.ellipse(x + d * Math.cos(a), y + d * Math.sin(a), 2 + rnd() * 6, 1 + rnd() * 3, a, 0, 7);
        g.fill();
      }
      continue;
    }
    const phase = rnd() * 7;
    const visible = segments && new Set(segments);
    for (const [color, width, shift] of [['10, 6, 3', 11, 0], ['236, 228, 210', 6, 0], ['255, 252, 244', 2, -3]] as const) {
      for (let i = 0; i < N; i++) {
        if (visible && !visible.has(i)) continue;
        const a = i * STEP + angle;
        // Heavier on one side, broken here and there.
        const thick = 0.55 + 0.45 * Math.sin(a + phase) * Math.sin(a * 3 + phase * 2);
        const alpha = (0.22 + 0.28 * wet) * thick * (width === 11 ? 0.7 : 1);
        if (alpha < 0.03) continue;
        g.strokeStyle = `rgba(${color}, ${alpha.toFixed(3)})`;
        g.lineWidth = width * (0.6 + 0.6 * thick);
        g.beginPath();
        g.arc(x, y, r + shift, a, a + STEP + 0.004);
        g.stroke();
      }
    }
    for (let i = 0; i < 9 * wet; i++) {
      const a = rnd() * 2 * Math.PI + angle;
      if (visible && !visible.has(Math.floor((a - angle) / STEP))) continue;
      const d = r * (0.85 + rnd() * 0.4);
      g.fillStyle = `rgba(240, 234, 220, ${0.12 + 0.2 * wet})`;
      g.beginPath();
      g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 2 + rnd() * 4, 0, 7);
      g.fill();
    }
  }
}
