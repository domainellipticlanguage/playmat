/**
 * What all this does to whoever is having it. Only to them, only on their own
 * screen, and only to the table: the hand, the menus and the card preview stay
 * as sharp as ever, so the game can still be played. Nothing is sent.
 */
import { hearing, play } from './sound';
import { PROPS } from './catalog';
import { engineHooks } from './sync';

/** How much is in one, next to a bottle of beer. */
const SIZE: Partial<Record<string, number>> = { nip: 0.45, shot: 0.4, wine: 0.7, tumbler: 0.8, stein: 2, pint: 1.3, gin: 3, solo: 1, jelloshot: 0.5, jello: 0.6 };
/** Seven beers or so and that's as drunk as it gets. */
const STRENGTH = 0.55;

/** What's gone down but not to the head yet, and what has. 1 is plenty. */
const now_ = { drunk: 0, high: 0 };
const coming = { drunk: 0, high: 0 };
const ONSET = { drunk: 9, high: 7 };
const LASTS = { drunk: 420, high: 480 };
const listeners = new Set<() => void>();

function have(what: 'drunk' | 'high', much: number): void {
  if (!(much > 0)) return;
  // There's no such thing as drunker than that.
  coming[what] = Math.min(coming[what] + much, 1.3 - now_[what]);
  listeners.forEach((f) => f());
}

/** Some of a drink (or some jello), as a share of a whole one. */
export const drink = (kind: string, share: number): void =>
  have('drunk', share * (SIZE[PROPS[kind].shape] ?? 1) * Math.max(0, PROPS[kind].proof ?? 0) * STRENGTH);

/** One hit. */
export const toke = (kind: string): void => have('high', { bong: 0.32, bowl: 0.25 }[PROPS[kind].shape as string] ?? 0.17);

export const feeling = (): { drunk: number; high: number } => ({ drunk: Math.min(1, now_.drunk), high: Math.min(1, now_.high) });
export const buzzed = (): boolean => now_.drunk + now_.high + coming.drunk + coming.high > 0.01;

export function soberUp(): void {
  now_.drunk = now_.high = coming.drunk = coming.high = 0;
  listeners.forEach((f) => f());
}

function pass(dt: number): void {
  for (const k of ['drunk', 'high'] as const) {
    const more = coming[k] * (1 - Math.exp(-dt / ONSET[k]));
    coming[k] -= more;
    now_[k] = Math.max(0, now_[k] + more - dt / LASTS[k]);
    if (coming[k] < 0.002) coming[k] = 0;
  }
}

/** Show it, on the table and in the haze over it, until it has worn off. */
export function showBuzz(table: HTMLElement, filter: SVGFilterElement, haze: HTMLElement, props: HTMLCanvasElement, trail: HTMLCanvasElement): () => void {
  const [warp, blur, shift, mix] = ['feDisplacementMap', 'feGaussianBlur', 'feOffset', 'feComposite'].map((n) => filter.querySelector(n)!);
  const steady = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let raf = 0;
  let last = 0;
  let hic = 0;
  // After-images: what moves leaves a bit of itself behind. It's under the
  // things themselves, so what's lying still hides its own.
  const g = trail.getContext('2d')!;
  let linger = 0;
  engineHooks.drawn = () => {
    if (linger < 0.05 || steady) return;
    const [w, h] = [props.width >> 1, props.height >> 1];
    if (trail.width !== w || trail.height !== h) Object.assign(trail, { width: w, height: h });
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 0.5 * linger;
    g.drawImage(props, 0, 0, w, h);
  };
  const clear = () => {
    linger = 0;
    hearing(0, 0);
    g.clearRect(0, 0, trail.width, trail.height);
    table.style.filter = '';
    haze.style.opacity = '0';
  };
  const frame = (now: number) => {
    raf = 0;
    if (!buzzed()) return clear();
    raf = requestAnimationFrame(frame);
    // Thirty a second is plenty for somebody in this state.
    if (now - last < 30) return;
    pass(last ? Math.min(60, (now - last) / 1000) : 0);
    last = now;
    const { drunk: d, high: h } = feeling();
    if (d + h < 0.01) return clear();
    linger = Math.min(1, h * 1.4 + Math.max(0, d - 0.4) * 0.8);
    g.globalCompositeOperation = 'destination-out';
    g.globalAlpha = 0.2 - 0.12 * linger;
    g.fillRect(0, 0, trail.width, trail.height);
    hearing(d, h);
    const t = steady ? 1 : now / 1000;
    const wave = (period: number, off = 0) => (steady ? 0.5 : Math.sin((t / period) * 2 * Math.PI + off));
    const two = Math.min(1, Math.max(0, (d - 0.1) / 0.5));
    const apart = 30 * d ** 1.2;
    warp.setAttribute('scale', (110 * d ** 1.15 * wave(4.7) + 90 * h * wave(11, 1)).toFixed(1));
    blur.setAttribute('stdDeviation', Math.max(0, 2.4 * d ** 1.5 * (0.7 + 0.3 * wave(6.1)) + 0.5 * h * h).toFixed(2));
    shift.setAttribute('dx', (apart * (0.6 + 0.4 * wave(5.3))).toFixed(1));
    shift.setAttribute('dy', (apart * 0.4 * wave(7.9, 2)).toFixed(1));
    mix.setAttribute('k2', (1 - 0.48 * two).toFixed(3));
    mix.setAttribute('k3', (0.48 * two).toFixed(3));
    // Weed is for looking at the colors.
    table.style.filter = `url(#buzz) saturate(${(1 + 1.1 * h - 0.15 * d).toFixed(3)}) hue-rotate(${(22 * h * wave(17)).toFixed(1)}deg) brightness(${(1 + 0.1 * h + 0.06 * d * wave(3.7)).toFixed(3)})`;
    haze.style.opacity = '1';
    haze.style.setProperty('--drunk', (d * (0.85 + 0.15 * wave(4.7))).toFixed(3));
    haze.style.setProperty('--high', (h * (0.8 + 0.2 * wave(9))).toFixed(3));
    if (d > 0.5 && now > hic) {
      if (hic) play('hic', 0.7);
      hic = now + 12_000 + Math.random() * 25_000;
    }
  };
  const wake = () => {
    if (raf) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  listeners.add(wake);
  wake();
  return () => {
    listeners.delete(wake);
    engineHooks.drawn = undefined;
    cancelAnimationFrame(raf);
    clear();
  };
}
