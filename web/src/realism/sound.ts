/**
 * Most effects are synthesized locally. Cats and pool balls use samples.
 * Pool contacts are signaled by the player simulating the collision.
 *
 * Struck things ring at a few fixed, inharmonic pitches that die away at their
 * own rates; what it's made of is which pitches and how fast.
 */
import { useGame } from '../store';

export type Noise = 'clack' | 'break' | 'die' | 'coin' | 'glass' | 'wineglass' | 'metal' | 'plastic' | 'thunk' | 'flick' | 'bubble' | 'shatter' | 'meow' | 'purr' | 'boom' | 'crunch' | 'lap' | 'hic' | 'scratch' | 'pong' | 'squish' | 'pop' | 'fizzle' | 'hiss' | 'blast';

interface Ring {
  /** Pitch of the lowest partial, and the rest as multiples of it. */
  hz: number;
  partials: number[];
  /** Seconds the lowest takes to die away. */
  ring: number;
  /** The knock itself: how loud, and where its noise is centered. */
  knock: number;
  knockHz: number;
  gain: number;
}

const STRUCK: Partial<Record<Noise, Ring>> = {
  die: { hz: 1500, partials: [1, 1.83, 2.71], ring: 0.028, knock: 0.9, knockHz: 3200, gain: 0.5 },
  coin: { hz: 3900, partials: [1, 1.52, 2.36], ring: 0.2, knock: 0.2, knockHz: 6000, gain: 0.26 },
  pong: { hz: 1150, partials: [1, 2.1, 3.4], ring: 0.022, knock: 0.35, knockHz: 1700, gain: 0.5 },
  plastic: { hz: 820, partials: [1, 1.7, 2.9], ring: 0.035, knock: 0.7, knockHz: 1900, gain: 0.4 },
  glass: { hz: 1750, partials: [1, 2.32, 4.25], ring: 0.22, knock: 0.3, knockHz: 5200, gain: 0.34 },
  wineglass: { hz: 1180, partials: [1, 2.41, 4.4, 6.7], ring: 0.95, knock: 0.15, knockHz: 5500, gain: 0.28 },
  metal: { hz: 640, partials: [1, 1.51, 2.63, 3.9, 5.2], ring: 0.1, knock: 0.6, knockHz: 2600, gain: 0.32 },
  thunk: { hz: 125, partials: [1, 1.6, 2.3], ring: 0.07, knock: 0.35, knockHz: 420, gain: 0.5 },
};

const hiss = new WeakMap<BaseAudioContext, AudioBuffer>();
function noise(ctx: BaseAudioContext): AudioBufferSourceNode {
  let b = hiss.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    hiss.set(ctx, b);
  }
  const s = ctx.createBufferSource();
  s.buffer = b;
  return s;
}

/** Straight up, then away to nothing. */
function envelope(ctx: BaseAudioContext, to: AudioNode, at: number, peak: number, secs: number, attack = 0.001): GainNode {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), at + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, at + attack + secs);
  g.connect(to);
  return g;
}

function tone(ctx: BaseAudioContext, to: AudioNode, at: number, hz: number, peak: number, secs: number, endHz = hz): void {
  const o = ctx.createOscillator();
  o.frequency.setValueAtTime(hz, at);
  if (endHz !== hz) o.frequency.exponentialRampToValueAtTime(endHz, at + secs);
  o.connect(envelope(ctx, to, at, peak, secs));
  o.start(at);
  o.stop(at + secs + 0.02);
}

function burst(ctx: BaseAudioContext, to: AudioNode, at: number, type: BiquadFilterType, hz: number, q: number, peak: number, secs: number, attack?: number): void {
  const s = noise(ctx);
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  f.Q.value = q;
  s.connect(f).connect(envelope(ctx, to, at, peak, secs, attack));
  s.start(at, Math.random() * 0.5);
  s.stop(at + secs + 0.05);
}

const vary = (k: number) => 1 + (Math.random() - 0.5) * k;

/** Decode samples on first use. Keep the cat voice list separate from pool sounds. */
const CLIPS = import.meta.glob<string>('./meows/*.mp3', { eager: true, query: '?url', import: 'default' });
const POOL = import.meta.glob<string>('./pool/*.mp3', { eager: true, query: '?url', import: 'default' });
const POOL_GAIN = 10 ** (4 / 20); // +4 dB before the shared compressor
const CATS = [...new Set(Object.keys(CLIPS).map((f) => f.slice(8).split('-')[0]))].filter((c) => !c.endsWith('.mp3'));

/** Which cat this one sounds like, and how much higher or lower: the same on
 * every screen. */
export function voiceOf(id: string): { clips: string[]; rate: number } {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const cat = CATS[h % CATS.length];
  return { clips: Object.keys(CLIPS).filter((f) => f.startsWith(`./meows/${cat}-`)), rate: 0.93 + ((h >>> 12) % 100) / 620 };
}

const decoded = new Map<string, Promise<AudioBuffer>>();
function clip(ctx: BaseAudioContext, to: AudioNode, file: string, gain: number, rate: number): void {
  let b = decoded.get(file);
  if (!b) {
    b = fetch(CLIPS[file] ?? POOL[file]).then((r) => r.arrayBuffer()).then((raw) => ctx.decodeAudioData(raw));
    decoded.set(file, b);
    b.catch(() => decoded.delete(file));
  }
  const asked = performance.now();
  void b.then((buffer) => {
    // Took too long to arrive? The moment's gone.
    if (performance.now() - asked > 1200) return;
    const s = ctx.createBufferSource();
    const g = ctx.createGain();
    s.buffer = buffer;
    s.playbackRate.value = rate;
    g.gain.value = gain;
    s.connect(g).connect(to);
    s.start();
  }).catch(() => undefined);
}

/** `power`, 0…1: how hard it was hit. */
export function render(ctx: BaseAudioContext, to: AudioNode, what: Noise, power: number, at: number, who = ''): void {
  if (what === 'clack' || what === 'break') {
    clip(ctx, to, './pool/' + what + '.mp3', power * POOL_GAIN, vary(0.055));
    return;
  }
  const struck = STRUCK[what];
  if (struck) {
    const hz = struck.hz * vary(0.14);
    const loud = struck.gain * power;
    struck.partials.forEach((m, i) =>
      // Harder hits are brighter, not just louder.
      tone(ctx, to, at, hz * m * vary(0.02), (loud * (i ? 0.35 + power * 0.65 : 1)) / (i + 1), struck.ring / (1 + i * 0.6))
    );
    burst(ctx, to, at, 'bandpass', struck.knockHz * vary(0.2), 0.9, loud * struck.knock, 0.018);
    return;
  }
  if (what === 'flick') {
    // The wheel's rasp, twice, and the gas catching.
    for (let i = 0; i < 7; i++) burst(ctx, to, at + i * 0.008, 'bandpass', 4200 * vary(0.3), 2, 0.22 * power, 0.008);
    burst(ctx, to, at + 0.065, 'highpass', 5000, 0.7, 0.25 * power, 0.02);
    burst(ctx, to, at + 0.09, 'lowpass', 700, 0.7, 0.4 * power, 0.3, 0.05);
  } else if (what === 'bubble') {
    const hz = 260 + Math.random() * 420;
    tone(ctx, to, at, hz, 0.2 * power, 0.05 + Math.random() * 0.05, hz * (1.5 + Math.random() * 0.6));
  } else if (what === 'meow') {
    const { clips, rate } = voiceOf(who);
    clip(ctx, to, clips[Math.floor(Math.random() * clips.length)], 0.9 * power, rate * vary(0.06));
  } else if (what === 'crunch') {
    for (let i = 0; i < 5; i++) burst(ctx, to, at + i * 0.022 * vary(0.5), 'bandpass', 2100 * vary(0.5), 1.2, 0.3 * power, 0.012);
  } else if (what === 'lap') {
    // The tongue's soft slap, then the little column of liquid it drew up
    // falling back in.
    burst(ctx, to, at, 'lowpass', 750 * vary(0.3), 0.6, 0.3 * power, 0.03, 0.008);
    burst(ctx, to, at + 0.03, 'bandpass', 1300 * vary(0.3), 1, 0.07 * power, 0.035, 0.012);
    const hz = 560 * vary(0.4);
    if (Math.random() < 0.7) tone(ctx, to, at + 0.075 * vary(0.4), hz, 0.045 * power, 0.045, hz * 1.5);
  } else if (what === 'squish') {
    const hz = 210 * vary(0.3);
    tone(ctx, to, at, hz, 0.2 * power, 0.09, hz * 0.5);
    burst(ctx, to, at, 'bandpass', 900 * vary(0.3), 1.2, 0.28 * power, 0.07, 0.012);
    burst(ctx, to, at + 0.05, 'lowpass', 500, 0.8, 0.2 * power, 0.05, 0.015);
  } else if (what === 'pop') {
    tone(ctx, to, at, 420, 0.48 * power, 0.08, 1150);
    burst(ctx, to, at, 'bandpass', 2800, 0.8, 0.36 * power, 0.035);
  } else if (what === 'fizzle') {
    burst(ctx, to, at, 'highpass', 3800, 0.6, 0.22 * power, 0.28, 0.01);
    burst(ctx, to, at + 0.05, 'bandpass', 6200, 1.5, 0.1 * power, 0.16, 0.02);
  } else if (what === 'hiss') {
    // Gas finding its way out.
    burst(ctx, to, at, 'bandpass', 5200 * (0.8 + power * 0.5), 2.5, 0.16 * power, 0.3, 0.08);
  } else if (what === 'blast') {
    // A crack, the thump behind it, and the air settling down again.
    burst(ctx, to, at, 'highpass', 1800, 0.6, 1.1 * power, 0.05);
    tone(ctx, to, at, 130, 1.6 * power, 0.55, 30);
    burst(ctx, to, at, 'lowpass', 900, 0.6, 1.6 * power, 0.22);
    burst(ctx, to, at + 0.06, 'lowpass', 240, 0.7, 1.1 * power, 1.1, 0.04);
  } else if (what === 'hic') {
    const hz = 520 * vary(0.2);
    tone(ctx, to, at, hz, 0.22 * power, 0.07, hz * 2.1);
    burst(ctx, to, at + 0.06, 'lowpass', 600, 0.8, 0.15 * power, 0.02);
  } else if (what === 'purr') {
    clip(ctx, to, './meows/purr.mp3', 1.1 * power, 1);
  } else if (what === 'scratch') {
    // A point dragged through something, catching as it goes.
    for (let t = 0; t < 0.24; t += 0.012) burst(ctx, to, at + t * vary(0.3), 'bandpass', 2600 * vary(0.5), 1.1, (0.05 + Math.random() * 0.09) * power, 0.014, 0.003);
  } else if (what === 'boom') {
    tone(ctx, to, at, 95, 1.1 * power, 0.35, 42);
    burst(ctx, to, at, 'lowpass', 320, 0.8, 0.9 * power, 0.16);
  } else if (what === 'shatter') {
    burst(ctx, to, at, 'highpass', 2600, 0.7, 0.7 * power, 0.16);
    burst(ctx, to, at, 'lowpass', 500, 0.7, 0.5 * power, 0.07);
    // Pieces, most of them at once and the last few skittering off.
    for (let i = 0; i < 30; i++) {
      const t = at + Math.random() ** 2.5 * 0.85;
      tone(ctx, to, t, 2200 + Math.random() * 6500, 0.13 * power * (1 - (t - at) * 0.8), 0.04 + Math.random() * 0.16);
    }
  }
}

let ctx: AudioContext | null = null;
let out: AudioNode | null = null;
let recent: number[] = [];
/** The last few, for the smoke test. */
export const played: Noise[] = [];

/** Browsers only allow sound once the page has been touched. */
export function wakeSound(): void {
  if (ctx?.state === 'suspended') void ctx.resume().catch(() => undefined);
}

/** What it's like to hear all this after a few. Drink stuffs your ears with
 * wool and lets the pitch slide about; weed puts it all in a big soft room. */
export function head(ctx: BaseAudioContext, to: AudioNode): { in: AudioNode; feel(drunk: number, high: number): void } {
  const wool = ctx.createBiquadFilter();
  wool.type = 'lowpass';
  wool.frequency.value = 20_000;
  // A delay that keeps changing its mind is a pitch that does.
  const slide = ctx.createDelay(0.1);
  slide.delayTime.value = 0;
  const depth = ctx.createGain();
  depth.gain.value = 0;
  const sway = ctx.createOscillator();
  sway.frequency.value = 0.8;
  sway.connect(depth).connect(slide.delayTime);
  sway.start();
  wool.connect(slide).connect(to);
  const room = ctx.createGain();
  room.gain.value = 0;
  const echo = ctx.createDelay(1);
  echo.delayTime.value = 0.31;
  const again = ctx.createGain();
  again.gain.value = 0;
  const soft = ctx.createBiquadFilter();
  soft.type = 'lowpass';
  soft.frequency.value = 1800;
  slide.connect(room).connect(echo).connect(soft).connect(to);
  soft.connect(again).connect(echo);
  return {
    in: wool,
    feel(drunk, high) {
      const set = (p: AudioParam, v: number) => p.setTargetAtTime(v, ctx.currentTime, 0.15);
      set(wool.frequency, 20_000 * (900 / 20_000) ** (drunk ** 0.7));
      const swing = 0.018 * drunk + 0.005 * high;
      set(depth.gain, swing);
      set(slide.delayTime, swing * 1.05);
      set(room.gain, 0.6 * high + 0.15 * drunk);
      set(again.gain, 0.6 * high);
    },
  };
}

let mine: ReturnType<typeof head> | null = null;
let mood: [number, number] = [0, 0];
/** How far gone I am, 0 to 1 each way. */
export function hearing(drunk: number, high: number): void {
  if (Math.abs(drunk - mood[0]) + Math.abs(high - mood[1]) < 0.01 && (drunk + high > 0 || mood[0] + mood[1] === 0)) return;
  mood = [drunk, high];
  mine?.feel(drunk, high);
}

/** `pan`: −1 at the left of my screen, 1 at the right. */
/** `who`: whose voice, for the ones with a voice. */
export function play(what: Noise, power = 1, pan = 0, who = ''): void {
  if (useGame.getState().prefs.muteRealism || document.hidden || power < 0.02) return;
  const now = performance.now();
  // A dropped handful is a clatter, not a wall of noise.
  recent = recent.filter((t) => now - t < 120);
  if (recent.length >= 12) return;
  recent.push(now);
  played.push(what);
  if (played.length > 200) played.shift();
  try {
    if (!ctx) {
      ctx = new AudioContext();
      const squash = ctx.createDynamicsCompressor();
      const volume = ctx.createGain();
      volume.gain.value = 0.6;
      mine = head(ctx, squash);
      mine.feel(...mood);
      volume.connect(mine.in);
      squash.connect(ctx.destination);
      out = volume;
    }
    // Not allowed yet: say nothing, rather than everything at once later.
    if (ctx.state !== 'running') return wakeSound();
    const side = ctx.createStereoPanner();
    side.pan.value = Math.max(-1, Math.min(1, pan)) * 0.6;
    side.connect(out!);
    render(ctx, side, what, Math.min(1, power), ctx.currentTime, who);
    setTimeout(() => side.disconnect(), 2500);
  } catch {
    /* no audio here: the game goes on in silence */
  }
}
