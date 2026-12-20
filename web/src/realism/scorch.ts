/** What fire leaves behind, in the table or whatever mat is there: drawn on a
 * 2D canvas under the cards. */
import { CARD_H, CARD_W, TABLE } from '../view';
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

/** How far the heat got: browned, not burned. */
function brown(g: G, s: Scorch, cloth: boolean, phase: number[]): void {
  const size = 0.6 + 0.4 * s.heat;
  if (s.kind === 'burn') stain(g, s, 1.3 * size, 0.85 * size, cloth ? '24, 16, 11' : '34, 15, 4', 0.13 * (0.5 + s.heat / 2), 0.09, phase);
  else if (s.kind === 'flash') stain(g, s, 1.1, 0.7, cloth ? '28, 19, 13' : '26, 12, 4', 0.1 * s.heat, 0.18, phase);
  else stain(g, s, 0.95, 0.3, cloth ? '20, 14, 11' : '20, 10, 5', 0.1 * s.heat, 0.2, phase);
}

/** Something sat there and burned: black in the middle, browned around it. */
function burn(g: G, s: Scorch, cloth: boolean, phase: number[], rnd: Rnd): void {
  const size = 0.6 + 0.4 * s.heat;
  stain(g, s, 0.98 * size, 0.5 * size, '8, 6, 5', 0.25 * s.heat, 0.16, phase);
  const deep = Math.max(0, (s.heat - 0.3) / 0.7);
  if (deep && !cloth) crackle(g, s, 0.8 * size, deep, rnd);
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
  if (!cloth) crackle(g, pit, 0.95, s.heat, rnd);
}

const KINDS = { burn, flash, blast };

/** The same one comes out the same every time it's drawn, on every screen. */
function seeded(s: Scorch): { rnd: Rnd; phase: number[] } {
  let seed = [...s.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 2147483647, 7);
  const rnd = () => (seed = (seed * 16807 + 11) % 2147483647) / 2147483647;
  return { phase: [rnd() * 7, rnd() * 7, rnd() * 7], rnd };
}

// --- burned right through ---------------------------------------------------

/** How much of a mark on a mat is hole, if any. */
function holeIn(s: Scorch): number {
  const deep = Math.max(0, (s.heat - 0.3) / 0.7);
  if (!deep || s.kind === 'flash') return 0;
  return s.kind === 'blast' ? 0.36 * Math.sqrt(deep) : (0.6 + 0.4 * s.heat) * (0.42 + 0.34 * deep);
}

/** Its outline: eaten away, in big bites and small ones. */
function holeEdge(s: Scorch, k: number, phase: number[]): [number, number][] {
  const corner = s.w === s.h ? 2 : 3;
  const ragged = s.kind === 'blast' ? 1.7 : 1;
  const n = 150;
  return Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const [c, d] = [Math.cos(a), Math.sin(a)];
    const wave = 0.1 * Math.sin(2 * a + phase[0]) + 0.07 * Math.sin(5 * a + phase[1]) + 0.045 * Math.sin(11 * a + phase[2])
      + 0.03 * Math.sin(23 * a + phase[0] * 3) + 0.02 * Math.sin(41 * a + phase[1] * 5);
    const r = ((Math.abs(c) ** corner + Math.abs(d) ** corner) ** (-1 / corner)) * k * (1 + ragged * wave);
    return [s.x + (c * r * s.w) / 2, s.y + (d * r * s.h) / 2];
  });
}

const layers: HTMLCanvasElement[] = [];
/** A clean sheet the size of the table, to work something out on. */
function sheet(i: number): G {
  const c = (layers[i] ??= document.createElement('canvas'));
  c.width = c.height = CARVE_PX;
  const g = c.getContext('2d')!;
  g.setTransform(CARVE_PX / TABLE, 0, 0, CARVE_PX / TABLE, 0, 0);
  g.lineCap = g.lineJoin = 'round';
  return g;
}

let wood: HTMLImageElement | null = null;
/** The picture of the table that's under the mats. `ready`: it has come. */
function tableWood(ready: () => void): HTMLImageElement | null {
  const el = document.querySelector('.table-surface');
  const url = /url\("?(.*?)"?\)/.exec(el ? getComputedStyle(el).backgroundImage : '')?.[1];
  if (!url) return null;
  if (wood?.src !== url) {
    wood = new Image();
    wood.src = url;
  }
  if (wood.complete) return wood.naturalWidth ? wood : null;
  wood.addEventListener('load', ready, { once: true });
  return null;
}

/** Where a mat burned through, there's the table. Holes run into one another,
 * so they're cut out together: one edge around the lot. */
function holes(g: G, scorches: Scorch[], ready: () => void): void {
  const cut = scorches.flatMap((s) => {
    const k = holeIn(s);
    const left = scorchLeft(ageOf(s));
    if (!k || !left) return [];
    const { phase, rnd } = seeded(s);
    const edge = holeEdge(s, k, phase);
    const path = new Path2D();
    for (const [x, y] of edge) path.lineTo(x, y);
    path.closePath();
    return [{ s, k, left, edge, path, phase, rnd }];
  });
  if (!cut.length) return;

  // The lip: crisp and black, greyed where it has gone to ash. Its inner half
  // goes with the hole.
  for (const [color, width] of [['rgba(5, 4, 4, .55)', 26], ['rgba(8, 7, 7, .9)', 14], ['rgba(104, 92, 82, .26)', 5]] as const) {
    for (const { path, left, s } of cut) {
      g.globalAlpha = left;
      g.strokeStyle = color;
      g.lineWidth = width * Math.min(1, s.w / 130);
      g.stroke(path);
    }
  }

  const mask = sheet(0);
  for (const { path, left } of cut) {
    mask.globalAlpha = left;
    mask.fill(path);
  }
  const floor = sheet(1);
  const grain = tableWood(ready);
  const [at, wide] = [60, TABLE - 120];
  if (grain) {
    // As `background-size: cover` has it.
    const side = Math.min(grain.naturalWidth, grain.naturalHeight);
    floor.drawImage(grain, (grain.naturalWidth - side) / 2, (grain.naturalHeight - side) / 2, side, side, at, at, wide, wide);
  } else {
    floor.fillStyle = '#2b2014';
    floor.fillRect(at, at, wide, wide);
  }
  // The wood caught some of it: sooty toward the edge, where the mat smoldered
  // longest, and toasted in patches.
  for (const { s, k, path, phase, rnd } of cut) {
    floor.save();
    floor.clip(path);
    for (let i = 0; i < 9; i++) {
      const d = within(s, k * 0.85, rnd);
      const bit: Scorch = { ...s, kind: 'flash', x: d[0], y: d[1], w: s.w * k * (0.25 + 0.4 * rnd()), h: s.h * k * (0.15 + 0.3 * rnd()) };
      stain(floor, bit, 1.2, 0.4, '9, 5, 3', 0.05 + 0.04 * rnd(), 0.25, phase.map((p) => p + i));
    }
    if (s.kind === 'blast') crackle(floor, s, k, 0.8, rnd);
    floor.restore();
  }
  // Charred threads, hanging on.
  for (const { s, edge, rnd } of cut) {
    for (let i = 0; i < edge.length; i++) {
      const [x, y] = edge[i];
      const [roll, reach, bend] = [rnd(), rnd(), rnd() - 0.5];
      if (roll > 0.4 || cut.some((o) => o.s !== s && g.isPointInPath(o.path, (x * CARVE_PX) / TABLE, (y * CARVE_PX) / TABLE))) continue;
      const far = Math.hypot(s.x - x, s.y - y) || 1;
      const [dx, dy] = [(s.x - x) / far, (s.y - y) / far];
      const long = Math.min(far * 0.35, 5 + 13 * reach ** 2);
      floor.strokeStyle = 'rgba(10, 8, 8, .9)';
      floor.lineWidth = 1.4 + 2 * reach;
      floor.beginPath();
      floor.moveTo(x - dx * 4, y - dy * 4);
      floor.quadraticCurveTo(x + dx * long * 0.6, y + dy * long * 0.6, x + (dx - dy * bend) * long, y + (dy + dx * bend) * long);
      floor.stroke();
    }
  }
  // The mat has some thickness: its shadow, from the light at the top left.
  const mat = sheet(2);
  mat.fillRect(0, 0, TABLE, TABLE);
  mat.globalCompositeOperation = 'destination-out';
  mat.drawImage(mask.canvas, 0, 0, TABLE, TABLE);
  mat.globalCompositeOperation = 'source-over';
  for (const [blur, shift, alpha] of [[16, 5, 0.75], [5, 3, 0.8]]) {
    floor.shadowColor = `rgba(0, 0, 0, ${alpha})`;
    // Shadows are in the canvas's own pixels, whatever the scale.
    floor.shadowBlur = blur;
    floor.shadowOffsetX = floor.shadowOffsetY = shift;
    floor.drawImage(mat.canvas, 0, 0, TABLE, TABLE);
  }
  floor.shadowColor = 'transparent';
  floor.globalCompositeOperation = 'destination-in';
  floor.drawImage(mask.canvas, 0, 0, TABLE, TABLE);
  g.globalAlpha = 1;
  g.drawImage(floor.canvas, 0, 0, TABLE, TABLE);
}

/** What burns have done to the side of a card that's showing: the browned
 * patches, their blackened rims, and a mask with the holes in it. */
export function cardBurns(marks: Scorch[], side: string): { brown: { x: number; y: number; r: number; heat: number }[]; rims: string; mask: string | null } {
  const path = (pts: [number, number][]) => `M${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L')}Z`;
  // From the other side it's in a mirror.
  const here = marks.map((s) => (s.side === side ? s : { ...s, x: CARD_W - s.x }));
  const rims = here.filter((s) => s.heat > 0.3).map((s) => path(holeEdge(s, 0.3 + 0.45 * s.heat, seeded(s).phase))).join('');
  // Wider than the card, so as not to cut off its shadow or the outline.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-MARGIN} ${-MARGIN} ${CARD_W + 2 * MARGIN} ${CARD_H + 2 * MARGIN}" preserveAspectRatio="none">`
    + `<mask id="m"><rect x="${-MARGIN}" y="${-MARGIN}" width="100%" height="100%" fill="#fff"/><path d="${rims}"/></mask>`
    + `<rect x="${-MARGIN}" y="${-MARGIN}" width="100%" height="100%" mask="url(#m)"/></svg>`;
  return { brown: here.map((s) => ({ x: s.x, y: s.y, r: s.w * (0.5 + 0.45 * s.heat), heat: s.heat })), rims, mask: rims ? `url("data:image/svg+xml,${encodeURIComponent(svg)}")` : null };
}
const MARGIN = 24;

/** Each surface shows its own version of the part that's on it. `ready`: call
 * again, there's more to show now. */
export function drawScorches(canvas: HTMLCanvasElement, scorches: Scorch[], seats: number[], ready: () => void): void {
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
      const { phase, rnd } = seeded(s);
      g.globalAlpha = scorchLeft(ageOf(s));
      if (g.globalAlpha) (draw ?? KINDS[s.kind])(g, s, cloth, phase, rnd);
    }
    if (cloth) holes(g, scorches, ready);
    g.restore();
  }
}
