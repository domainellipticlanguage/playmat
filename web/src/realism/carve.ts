/** Knife marks, drawn on a 2D canvas that lies on the wood under the cards. */
import { TABLE } from '../view';

export const CARVE_PX = 1536;

let canvas: HTMLCanvasElement | null = null;

export function setCarveCanvas(c: HTMLCanvasElement | null): void {
  canvas = c;
}

function stroke(g: CanvasRenderingContext2D, pts: number[]): void {
  // A groove lit from the top left: dark near wall, pale torn wood on the far one.
  const layers: [string, number, number][] = [
    ['#b98d55', 11, 2.2],
    ['#120a04', 9, 0],
    ['#3b2612', 4, 1.5],
  ];
  for (const [color, width, shift] of layers) {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i] + shift, pts[i + 1] + shift);
    g.stroke();
  }
}

function pen(): CanvasRenderingContext2D | null {
  const g = canvas?.getContext('2d') ?? null;
  g?.setTransform(CARVE_PX / TABLE, 0, 0, CARVE_PX / TABLE, 0, 0);
  if (g) g.lineCap = g.lineJoin = 'round';
  return g;
}

export function drawCuts(cuts: { pts: number[] }[]): void {
  const g = pen();
  if (!g) return;
  g.clearRect(0, 0, TABLE, TABLE);
  for (const c of cuts) stroke(g, c.pts);
}

/** My own knife, drawn as it moves rather than once the cut is sent. */
export function carveLive(pts: number[]): void {
  const g = pen();
  if (g) stroke(g, pts);
}
