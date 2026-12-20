/** What fire leaves behind, in the table or whatever mat is there: drawn on a
 * 2D canvas under the cards. */
import { TABLE } from '../view';
import { CARVE_PX, surfaces } from './carve';
import type { Scorch } from './sync';

/** As black as ever for a while, then it wears away. */
const FRESH_MS = 5 * 60_000;
const GONE_MS = 20 * 60_000;
export const scorchLeft = (ageMs: number): number => Math.min(1, Math.max(0, (GONE_MS - ageMs) / (GONE_MS - FRESH_MS)));
/** They're dated by the table's clock: tenths of a second, and then whose. */
export const ageOf = (s: Scorch): number => Math.max(0, Date.now() - s.n / 10);

type Rnd = () => number;
type G = CanvasRenderingContext2D;

/** A lumpy oval (or, for a card, something squarer), `k` times life size. */
function blob(g: G, s: Scorch, k: number, rough: number, phase: number[], cx = s.x, cy = s.y): void {
  const corner = s.kind !== 'burn' || s.w === s.h ? 2 : 3.5;
  g.beginPath();
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    const r = (Math.abs(c) ** corner + Math.abs(d) ** corner) ** (-1 / corner)
      * (1 + rough * (0.5 * Math.sin(3 * a + phase[0]) + 0.3 * Math.sin(7 * a + phase[1]) + 0.25 * Math.sin(15 * a + phase[2])));
    g.lineTo(cx + (c * r * k * s.w) / 2, cy + (d * r * k * s.h) / 2);
  }
  g.closePath();
}

/** Many thin coats, each smaller than the last: a soft edge, but not a smooth one. */
function stain(g: G, s: Scorch, from: number, to: number, color: string, alpha: number, rough: number, phase: number[]): void {
  const n = 9;
  for (let i = 0; i < n; i++) {
    g.fillStyle = `rgba(${color}, ${(alpha * (0.6 + (0.8 * i) / n)).toFixed(3)})`;
    blob(g, s, from + ((to - from) * i) / (n - 1), rough, phase.map((p, j) => p + i * 0.13 * (j + 1)));
    g.fill();
  }
}

/** Somewhere in the middle of it. */
const within = (s: Scorch, k: number, rnd: Rnd): [number, number] => {
  const a = rnd() * Math.PI * 2;
  const d = Math.sqrt(rnd()) * k;
  return [s.x + (Math.cos(a) * d * s.w) / 2, s.y + (Math.sin(a) * d * s.h) / 2];
};

/** Burned wood shrinks and cracks into uneven scales, longer along the grain.
 * Toward the edge they're lost in the soot. */
function crackle(g: G, s: Scorch, k: number, much: number, rnd: Rnd): void {
  const [rx, ry] = [(s.w * k) / 2, (s.h * k) / 2];
  const [wide, high] = [Math.max(21, rx / 8), Math.max(13, ry / 8)];
  const [cols, rows] = [Math.ceil(rx / wide), Math.ceil(ry / high)];
  const spots = new Map<string, [number, number]>();
  for (let i = -cols - 2; i <= cols + 2; i++) for (let j = -rows - 2; j <= rows + 2; j++) {
    spots.set(`${i},${j}`, [(i + (rnd() - 0.5) * 0.95) * wide, (j + (rnd() - 0.5) * 0.95) * high]);
  }
  for (let i = -cols; i <= cols; i++) for (let j = -rows; j <= rows; j++) {
    const [x, y] = spots.get(`${i},${j}`)!;
    const shade = 0.35 + 0.65 * rnd();
    const deep = 1 - Math.hypot(x / rx, y / ry);
    if (deep <= 0) continue;
    // Everything nearer to this spot than to any other, less half a crack.
    let cell = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => [a * wide * 2, b * high * 2]);
    for (let a = -2; a <= 2; a++) for (let b = -2; b <= 2; b++) {
      if (!a && !b) continue;
      const [ox, oy] = spots.get(`${i + a},${j + b}`)!;
      const [dx, dy] = [ox - x, oy - y];
      const far = Math.hypot(dx, dy) || 1;
      const past = ([px, py]: number[]) => (px * dx + py * dy) / far - (far / 2 - 0.9);
      cell = cell.flatMap((p, n) => {
        const q = cell[(n + 1) % cell.length];
        const [u, v] = [past(p), past(q)];
        const t = u / (u - v);
        return [...(u <= 0 ? [p] : []), ...(u <= 0 !== v <= 0 ? [[p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]] : [])];
      });
    }
    if (cell.length < 3) continue;
    // Each is a little domed: duller at its lower right.
    const at = [s.x + x, s.y + y];
    const dome = g.createRadialGradient(at[0] - 3, at[1] - 3, 0, at[0], at[1], wide * 0.75);
    const alpha = 0.36 * Math.min(1, deep * 2) * much * shade;
    dome.addColorStop(0, `rgba(84, 75, 69, ${alpha.toFixed(3)})`);
    dome.addColorStop(1, `rgba(50, 44, 41, ${(alpha * 0.35).toFixed(3)})`);
    g.fillStyle = dome;
    g.beginPath();
    for (const [px, py] of cell) g.lineTo(at[0] + px, at[1] + py);
    g.closePath();
    g.fill();
  }
}

/** Cloth over rubber shrinks back from the heat, and beads up round the hole. */
function melt(g: G, s: Scorch, k: number, much: number, phase: number[], rnd: Rnd): void {
  blob(g, s, k, 0.16, phase);
  g.fillStyle = `rgba(13, 12, 13, ${0.9 * much})`;
  g.fill();
  g.strokeStyle = `rgba(0, 0, 0, ${0.8 * much})`;
  g.lineWidth = 7;
  g.stroke();
  g.strokeStyle = `rgba(176, 162, 146, ${0.4 * much})`;
  g.lineWidth = 2.2;
  blob(g, s, k * 1.04, 0.16, phase);
  g.stroke();
  for (let i = 0; i < 26 * much; i++) {
    const [x, y] = within(s, k * 0.95, rnd);
    const r = 1.5 + rnd() * 4;
    g.fillStyle = 'rgba(48, 45, 46, .8)';
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    g.fill();
    g.fillStyle = 'rgba(205, 200, 192, .35)';
    g.beginPath();
    g.arc(x - r * 0.35, y - r * 0.35, r * 0.35, 0, 7);
    g.fill();
  }
}

/** How far the heat got: browned, not burned. */
function brown(g: G, s: Scorch, cloth: boolean, phase: number[]): void {
  const size = 0.6 + 0.4 * s.heat;
  if (s.kind === 'burn') stain(g, s, 1.3 * size, 0.85 * size, cloth ? '58, 36, 20' : '34, 15, 4', 0.13 * (0.5 + s.heat / 2), 0.09, phase);
  else if (s.kind === 'flash') stain(g, s, 1.1, 0.7, cloth ? '52, 34, 22' : '26, 12, 4', 0.1 * s.heat, 0.18, phase);
  else stain(g, s, 0.95, 0.3, cloth ? '40, 28, 20' : '20, 10, 5', 0.1 * s.heat, 0.2, phase);
}

/** Something sat there and burned: black in the middle, browned around it. */
function burn(g: G, s: Scorch, cloth: boolean, phase: number[], rnd: Rnd): void {
  const size = 0.6 + 0.4 * s.heat;
  stain(g, s, 0.98 * size, 0.5 * size, '8, 6, 5', 0.25 * s.heat, 0.16, phase);
  const deep = Math.max(0, (s.heat - 0.3) / 0.7);
  if (!deep) return;
  if (cloth) melt(g, s, 0.62 * size * (0.5 + deep / 2), deep, phase, rnd);
  else crackle(g, s, 0.8 * size, deep, rnd);
}

/** Spirits burn off what's on top and are gone: patchy, and worst at the rim. */
function flash(g: G, s: Scorch, _: boolean, phase: number[], rnd: Rnd): void {
  for (let i = 0; i < 5; i++) {
    g.strokeStyle = `rgba(10, 6, 4, ${0.22 * s.heat})`;
    g.lineWidth = 5 + i * 6;
    blob(g, s, 0.94, 0.2, phase);
    g.stroke();
  }
  for (let i = 0; i < 11; i++) {
    const [x, y] = within(s, 0.8, rnd);
    const bit = { ...s, w: s.w * (0.12 + rnd() * 0.2), h: s.h * (0.1 + rnd() * 0.16), x, y };
    stain(g, bit, 1.2, 0.4, '10, 7, 5', 0.12 * s.heat, 0.25, phase.map((p) => p + i));
  }
}

/** Thrown outward from one spot: rays of soot, flecks, a crater. */
function blast(g: G, s: Scorch, cloth: boolean, phase: number[], rnd: Rnd): void {
  const r = s.w / 2;
  for (let i = 0; i < 64; i++) {
    const a = ((i + rnd()) / 64) * Math.PI * 2;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    const far = r * (0.55 + 0.85 * rnd() ** 1.5);
    const wide = r * (0.025 + 0.06 * rnd());
    const fade = g.createRadialGradient(s.x, s.y, r * 0.12, s.x, s.y, far);
    fade.addColorStop(0, `rgba(7, 5, 4, ${0.85 * s.heat})`);
    fade.addColorStop(0.55, `rgba(7, 5, 4, ${0.5 * s.heat})`);
    fade.addColorStop(1, 'rgba(7, 5, 4, 0)');
    g.fillStyle = fade;
    g.beginPath();
    g.moveTo(s.x - d * wide * 0.5, s.y + c * wide * 0.5);
    g.lineTo(s.x + c * far * 0.6 - d * wide, s.y + d * far * 0.6 + c * wide);
    g.lineTo(s.x + c * far, s.y + d * far);
    g.lineTo(s.x + c * far * 0.6 + d * wide, s.y + d * far * 0.6 - c * wide);
    g.lineTo(s.x + d * wide * 0.5, s.y - c * wide * 0.5);
    g.fill();
  }
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2;
    const far = r * (0.45 + 0.8 * rnd());
    g.fillStyle = `rgba(6, 5, 4, ${(0.35 + 0.5 * rnd()) * s.heat})`;
    g.beginPath();
    g.ellipse(s.x + Math.cos(a) * far, s.y + Math.sin(a) * far, 2 + rnd() * 6, 1 + rnd() * 1.6, a, 0, 7);
    g.fill();
  }
  const pit = { ...s, w: s.w * 0.4, h: s.h * 0.4 };
  stain(g, pit, 1.1, 0.5, '6, 5, 5', 0.28 * s.heat, 0.2, phase);
  if (cloth) melt(g, pit, 0.6, s.heat, phase, rnd);
  else crackle(g, pit, 0.95, s.heat, rnd);
}

const KINDS = { burn, flash, blast };

/** Each surface shows its own version of the part that's on it. */
export function drawScorches(canvas: HTMLCanvasElement, scorches: Scorch[], seats: number[]): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  g.setTransform(CARVE_PX / TABLE, 0, 0, CARVE_PX / TABLE, 0, 0);
  g.clearRect(0, 0, TABLE, TABLE);
  g.lineCap = g.lineJoin = 'round';
  const { mats, bare } = surfaces(seats);
  for (const cloth of [false, true]) {
    g.save();
    if (cloth) g.clip(mats);
    else g.clip(bare, 'evenodd');
    // All the browning first: it can't lighten what's already black.
    for (const draw of [brown, null]) for (const s of scorches) {
      // The same one comes out the same every time it's drawn, on every screen.
      let seed = [...s.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2147483647, 7);
      const rnd = () => (seed = (seed * 16807 + 11) % 2147483647) / 2147483647;
      const phase = [rnd() * 7, rnd() * 7, rnd() * 7];
      g.globalAlpha = scorchLeft(ageOf(s));
      if (g.globalAlpha) (draw ?? KINDS[s.kind])(g, s, cloth, phase, rnd);
    }
    g.restore();
  }
}
