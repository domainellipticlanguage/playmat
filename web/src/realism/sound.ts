/**
 * Realistic mode's noises, synthesized: no files to load. Each client makes
 * its own from what it sees happen, so nothing about them is sent.
 *
 * Struck things ring at a few fixed, inharmonic pitches that die away at their
 * own rates; what it's made of is which pitches and how fast.
 */
import { useGame } from '../store';

export type Noise = 'die' | 'coin' | 'glass' | 'wineglass' | 'metal' | 'plastic' | 'thunk' | 'flick' | 'bubble' | 'shatter' | 'meow' | 'purr' | 'boom' | 'crunch' | 'lap' | 'hic';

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

/** [when, pitch] through the call, as fractions of its length and the cat's own pitch. */
type Tune = [number, number][];
const TUNES: { tune: Tune; secs: number; /** When the mouth is widest. */ open: number; trill?: boolean }[] = [
  // The full me-ow.
  { tune: [[0, 0.82], [0.25, 1.12], [0.5, 1.08], [1, 0.7]], secs: 0.72, open: 0.45 },
  // Mew: small, and over quickly.
  { tune: [[0, 1.12], [0.3, 1.3], [1, 1.0]], secs: 0.3, open: 0.35 },
  // Mrrp? Rolled, and going up.
  { tune: [[0, 0.68], [0.5, 0.8], [1, 1.25]], secs: 0.34, open: 0.8, trill: true },
  // A complaint.
  { tune: [[0, 0.95], [0.15, 1.1], [0.7, 0.98], [1, 0.62]], secs: 1.05, open: 0.3 },
];

interface Voice { hz: number; size: number; rasp: number; wobble: number; says: number[] }

/** Every cat has its own, the same on every screen. */
export function voiceOf(id: string): Voice {
  let h = 2166136261;
  for (const ch of id) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    h = (Math.imul(h ^ (h >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
    return h / 2 ** 32;
  };
  const high = next();
  return {
    // Kitten to tomcat; the big ones have the longer throats.
    hz: 390 * 2 ** (high * 1.1),
    size: 0.82 + high * 0.34 + (next() - 0.5) * 0.12,
    rasp: next() ** 2,
    wobble: next(),
    // Two things it says, the first of them mostly.
    says: [Math.floor(next() * 4), Math.floor(next() * 4)],
  };
}

function meow(ctx: BaseAudioContext, to: AudioNode, power: number, at: number, v: Voice): void {
  const { tune, secs: usual, open, trill } = TUNES[v.says[Math.random() < 0.7 ? 0 : 1]];
  const secs = usual * vary(0.3);
  const hz = v.hz * vary(0.1);
  const end = at + secs;
  const glide = (p: AudioParam, points: [number, number][]) =>
    points.forEach(([t, to], i) => (i ? p.linearRampToValueAtTime(to, at + t * secs) : p.setValueAtTime(to, at)));

  const throat = ctx.createGain();
  // A voice wavers; a machine doesn't.
  const waver = ctx.createOscillator();
  const depth = ctx.createGain();
  waver.frequency.value = 5.5 + v.wobble * 4;
  depth.gain.value = hz * (0.008 + v.wobble * 0.02);
  waver.connect(depth);
  for (const [type, gain, off] of [['sawtooth', 0.3, 0], ['triangle', 0.55, 5]] as const) {
    const o = ctx.createOscillator();
    o.type = type;
    o.detune.value = off;
    glide(o.frequency, tune.map(([t, k]) => [t, hz * k]));
    depth.connect(o.frequency);
    const g = ctx.createGain();
    g.gain.value = gain;
    o.connect(g).connect(throat);
    o.start(at);
    o.stop(end + 0.02);
  }
  const breath = noise(ctx);
  const air = ctx.createGain();
  air.gain.value = 0.02 + v.rasp * 0.07;
  breath.connect(air).connect(throat);
  breath.start(at, Math.random() * 0.3);
  breath.stop(end + 0.02);
  waver.start(at);
  waver.stop(end + 0.02);

  // Rolled Rs, or a rough edge: the loudness flutters.
  const flutter = trill ? 0.45 : v.rasp * 0.25;
  const roll = ctx.createOscillator();
  const rolled = ctx.createGain();
  roll.frequency.value = trill ? 27 : 62;
  glide(rolled.gain, [[0, flutter], [0.7, flutter * 0.7], [1, 0]]);
  const rough = ctx.createGain();
  rough.gain.value = 1 - flutter / 2;
  roll.connect(rolled).connect(rough.gain);
  roll.start(at);
  roll.stop(end + 0.02);

  // The mouth: shut on the m, wide on the vowel, closing to an oo. Resonances
  // sit on top of the voice rather than cutting it to ribbons.
  const mouth = ctx.createBiquadFilter();
  mouth.type = 'lowpass';
  mouth.Q.value = 0.7;
  glide(mouth.frequency, [[0, 850], [open, 5200 * v.size], [1, 1000]]);
  let last: AudioNode = throat.connect(rough).connect(mouth);
  const vowel: [number, number, number, number][] = [[480, 1050, 560, 11], [2300, 1750, 950, 10], [3600, 3300, 2900, 5]];
  for (const [shut, wide, oo, gain] of vowel) {
    const f = ctx.createBiquadFilter();
    f.type = 'peaking';
    f.Q.value = 3;
    f.gain.value = gain;
    glide(f.frequency, [[0, shut * v.size], [open, wide * v.size], [1, oo * v.size]]);
    last = last.connect(f);
  }
  const loud = ctx.createGain();
  const peak = 0.26 * power;
  glide(loud.gain, [[0, 0.0001], [0.12, peak * 0.5], [open, peak], [0.8, peak * 0.55], [1, 0.0001]]);
  last.connect(loud).connect(to);
}

/** `power`, 0…1: how hard it was hit. */
export function render(ctx: BaseAudioContext, to: AudioNode, what: Noise, power: number, at: number, who = ''): void {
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
    meow(ctx, to, power, at, voiceOf(who));
  } else if (what === 'crunch') {
    for (let i = 0; i < 5; i++) burst(ctx, to, at + i * 0.022 * vary(0.5), 'bandpass', 2100 * vary(0.5), 1.2, 0.3 * power, 0.012);
  } else if (what === 'lap') {
    tone(ctx, to, at, 420 * vary(0.2), 0.1 * power, 0.035, 900);
    burst(ctx, to, at, 'bandpass', 1500, 1.5, 0.12 * power, 0.02);
  } else if (what === 'hic') {
    const hz = 520 * vary(0.2);
    tone(ctx, to, at, hz, 0.22 * power, 0.07, hz * 2.1);
    burst(ctx, to, at + 0.06, 'lowpass', 600, 0.8, 0.15 * power, 0.02);
  } else if (what === 'purr') {
    // Twenty-five soft thuds a second, in and out with its breath.
    for (let t = 0; t < 2.2; t += 0.04) {
      const breath = 0.6 + 0.4 * Math.sin(t * 5.2);
      burst(ctx, to, at + t * vary(0.01), 'lowpass', 210 + 70 * breath, 1.5, 0.5 * power * breath * Math.min(1, t * 4, (2.3 - t) * 3), 0.032, 0.004);
    }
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
      volume.connect(squash).connect(ctx.destination);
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
