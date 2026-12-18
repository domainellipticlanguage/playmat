/** Knife marks. In the table (or whatever mat is there) they're drawn on a
 * canvas that lies under the cards; in a card, see CardCuts. */
import { TABLE, matRect } from '../view';

export const CARVE_PX = 1536;

let canvas: HTMLCanvasElement | null = null;
let seats: number[] = [];

export function setCarveCanvas(c: HTMLCanvasElement | null): void {
  canvas = c;
}

type Layer = [color: string, width: number, shift: number];
/** A groove lit from the top left: dark near wall, pale torn wood on the far one. */
const WOOD: Layer[] = [['#b98d55', 11, 2.2], ['#120a04', 9, 0], ['#3b2612', 4, 1.5]];
/** Cloth over rubber: it parts cleanly, the lips stand up a little and catch
 * the light, and there's only black in between. */
const CLOTH: Layer[] = [['rgba(0,0,0,.4)', 15, 1.5], ['rgba(235,230,220,.46)', 10, -0.6], ['#26262a', 7, 0.8], ['#050506', 4.5, 0]];

function line(g: CanvasRenderingContext2D, pts: number[], shift: number): void {
  g.beginPath();
  for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i] + shift, pts[i + 1] + shift);
}

function stroke(g: CanvasRenderingContext2D, pts: number[], layers: Layer[]): void {
  for (const [color, width, shift] of layers) {
    g.strokeStyle = color;
    g.lineWidth = width;
    line(g, pts, shift);
    g.stroke();
  }
}

/** Loose threads along the edges, always the same ones for the same cut. */
function fray(g: CanvasRenderingContext2D, pts: number[]): void {
  g.strokeStyle = 'rgba(225,220,208,.4)';
  g.lineWidth = 1.2;
  g.beginPath();
  for (let i = 2; i < pts.length; i += 2) {
    const [x0, y0, x, y] = [pts[i - 2], pts[i - 1], pts[i], pts[i + 1]];
    const long = Math.hypot(x - x0, y - y0);
    if (!long) continue;
    const [dx, dy] = [(x - x0) / long, (y - y0) / long];
    for (let d = 3; d < long; d += 9) {
      const r = Math.abs(Math.sin((x0 + dx * d) * 12.99 + (y0 + dy * d) * 78.23) * 437.5) % 1;
      if (r < 0.45) continue;
      const side = r > 0.72 ? 1 : -1;
      const [px, py] = [x0 + dx * d - dy * side * 3, y0 + dy * d + dx * side * 3];
      const out = 3 + r * 4;
      g.moveTo(px, py);
      g.lineTo(px - dy * side * out + dx * (r - 0.7) * 14, py + dx * side * out + dy * (r - 0.7) * 14);
    }
  }
  g.stroke();
}

/** Each surface shows the part of the cut that's in it. */
function draw(g: CanvasRenderingContext2D, pts: number[]): void {
  const mats = new Path2D();
  for (const s of seats) {
    const r = matRect(s, (q) => seats.includes(q));
    mats.roundRect(r.x0, r.y0, r.x1 - r.x0, r.y1 - r.y0, 56);
  }
  const bare = new Path2D(mats);
  bare.rect(0, 0, TABLE, TABLE);
  g.save();
  g.clip(bare, 'evenodd');
  stroke(g, pts, WOOD);
  g.restore();
  g.save();
  g.clip(mats);
  stroke(g, pts, CLOTH);
  fray(g, pts);
  g.restore();
}

function pen(): CanvasRenderingContext2D | null {
  const g = canvas?.getContext('2d') ?? null;
  g?.setTransform(CARVE_PX / TABLE, 0, 0, CARVE_PX / TABLE, 0, 0);
  if (g) g.lineCap = g.lineJoin = 'round';
  return g;
}

export function drawCuts(cuts: { pts: number[]; on?: string }[], matsAt: number[]): void {
  seats = matsAt;
  const g = pen();
  if (!g) return;
  g.clearRect(0, 0, TABLE, TABLE);
  for (const c of cuts) if (!c.on) draw(g, c.pts);
}

/** My own knife, drawn as it moves rather than once the cut is sent. */
export function carveLive(pts: number[]): void {
  const g = pen();
  if (g) draw(g, pts);
}

/** A short name for what's showing (an image URL, or a face's name). */
export const sideName = (shown: string): string => {
  let h = 0;
  for (const ch of shown) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
};

export const pathOf = (pts: number[]): string => {
  let d = '';
  for (let i = 0; i < pts.length; i += 2) d += `${i ? 'L' : 'M'}${pts[i]} ${pts[i + 1]}`;
  return d;
};

/** The same, when it's a card that's being cut. */
export function carveCardLive(guid: string, pts: number[]): void {
  const d = pathOf(pts);
  document.querySelectorAll(`.tcard[data-guid="${CSS.escape(guid)}"] .card-cuts .live`).forEach((p) => p.setAttribute('d', d));
}
