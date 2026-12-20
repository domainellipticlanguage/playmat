/** The rings cold drinks leave, drawn on a 2D canvas under the cards. */
import { TABLE } from '../view';
import { CARVE_PX } from './carve';
import type { Ring } from './sync';

export function drawRings(canvas: HTMLCanvasElement, rings: Ring[]): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  g.setTransform(CARVE_PX / TABLE, 0, 0, CARVE_PX / TABLE, 0, 0);
  g.clearRect(0, 0, TABLE, TABLE);
  for (const { x, y, r, wet, ash } of rings) {
    // The same ring comes out the same every time it's drawn, on every screen.
    let seed = Math.round(x) * 7919 + Math.round(y);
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
    const n = 72;
    for (const [color, width, shift] of [['10, 6, 3', 11, 0], ['236, 228, 210', 6, 0], ['255, 252, 244', 2, -3]] as const) {
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        // Heavier on one side, broken here and there.
        const thick = 0.55 + 0.45 * Math.sin(a + phase) * Math.sin(a * 3 + phase * 2);
        const alpha = (0.22 + 0.28 * wet) * thick * (width === 11 ? 0.7 : 1);
        if (alpha < 0.03) continue;
        g.strokeStyle = `rgba(${color}, ${alpha.toFixed(3)})`;
        g.lineWidth = width * (0.6 + 0.6 * thick);
        g.beginPath();
        g.arc(x, y, r + shift, a, a + (Math.PI * 2) / n + 0.004);
        g.stroke();
      }
    }
    for (let i = 0; i < 9 * wet; i++) {
      const a = rnd() * 7;
      const d = r * (0.85 + rnd() * 0.4);
      g.fillStyle = `rgba(240, 234, 220, ${0.12 + 0.2 * wet})`;
      g.beginPath();
      g.arc(x + Math.cos(a) * d, y + Math.sin(a) * d, 2 + rnd() * 4, 0, 7);
      g.fill();
    }
  }
}
