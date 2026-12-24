// The number travels in wear (quantized to thousandths on the wire).
// Single balls have fill 1. Rack balls have fill 0 and leave the sequence alone.
export const POOL_RADIUS = 0.92;
export const ballNumber = (wear: number) => Math.round(wear * 15);

// Only speed along the line between centers transfers into the hit.
// Leave headroom for a full break after the cue ball has crossed the felt.
export function collisionGain(closingSpeed: number): number {
  return closingSpeed <= 1 ? 0 : Math.min(1, closingSpeed / 42);
}

export function nextBall(props: Iterable<{ kind: string; fill: number; wear: number }>): number {
  let last = 7;
  for (const p of props) if (p.kind === 'billiard' && p.fill) last = ballNumber(p.wear);
  return (last + 1) % 16;
}

export function diamond(x: number, y: number, angle: number, side: number) {
  const gap = POOL_RADIUS * 2 + 0.025;
  const rows = [[1], [8, 3], [4, 9, 5], [6, 7], [2]];
  const offsets = rows.flatMap((row, i) => row.map((n, j) => ({
    n, along: (2 - i) * gap * Math.sqrt(3) / 2, across: (j - (row.length - 1) / 2) * gap,
  })));
  offsets.push({ n: 0, along: 10, across: 0 });
  const c = Math.cos(angle), s = Math.sin(angle);
  const points = offsets.map(({ n, along, across }) => ({ n, dx: c * along - s * across, dy: s * along + c * across }));
  // Translate the entire formation together near an edge.
  const fit = (value: number, d: number[]) => Math.max(1.8 - Math.min(...d), Math.min(value, side - 1.8 - Math.max(...d)));
  const cx = fit(x, points.map(p => p.dx)), cy = fit(y, points.map(p => p.dy));
  return points.map(({ n, dx, dy }) => ({ n, x: cx + dx, y: cy + dy }));
}
