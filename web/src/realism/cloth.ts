/**
 * The napkin: a sheet of points tied to their neighbors, pulled down by the
 * same gravity as everything else and caught by the air on the way. To the
 * rest of the engine, and to the other players, it's one point and where it's
 * going; which way it folds each screen works out for itself.
 *
 * A piece of one is that sheet cut along some lines, and which lines is in its
 * id, so there's nothing extra to send.
 */
import * as THREE from 'three';
import { boxHull, mesh, solid, type Model } from './models';

const SIZE = 3.2;
const CELLS = 22;
const STEP = 1 / 120;
const GRAVITY = 160;
const PASSES = 7;
/** How far it stays off whatever it's lying on. */
const THICK = 0.05;
const TOP = 24;
/** Smaller than this isn't worth cutting off. */
const SCRAP = 0.22;
/** Held under the fingers, not by a thread. */
const FINGERS = 0.8;

type Pt = [number, number];
/** A cut: the direction it faces, how far from the middle of the whole sheet
 * it is that way, and which side of it was kept. */
interface Cut { a: number; d: number; far: boolean }

const cutsIn = (id: string): Cut[] =>
  [...id.matchAll(/\.s(\d{1,4})_(\d{1,3})_([01])/g)].slice(0, 12).map(([, a, d, k]) => ({ a: (Number(a) / 1800) * Math.PI, d: (Number(d) - 500) / 100, far: k === '1' }));

/** What's left of a convex shape on one side of a line. */
function clip(shape: Pt[], { a, d, far }: Cut): Pt[] {
  const s = far ? 1 : -1;
  const off = ([x, y]: Pt) => s * (x * Math.cos(a) + y * Math.sin(a) - d);
  return shape.flatMap((p, i) => {
    const q = shape[(i + 1) % shape.length];
    const [f, g] = [off(p), off(q)];
    const cross: Pt[] = f > 0 !== g > 0 ? [[p[0] + ((q[0] - p[0]) * f) / (f - g), p[1] + ((q[1] - p[1]) * f) / (f - g)]] : [];
    return f > 0 ? [p, ...cross] : cross;
  });
}

const area = (s: Pt[]): number => Math.abs(s.reduce((n, [x, y], i) => n + x * s[(i + 1) % s.length][1] - s[(i + 1) % s.length][0] * y, 0)) / 2;

/** Something for it to lie on or hang over. */
export interface Lump {
  p: THREE.Vector3;
  q: THREE.Quaternion;
  v: readonly [number, number, number];
  reach: number;
  bulk: Bulk;
}
/** Roughly what shape that is, in its own terms: round, or boxy. */
export interface Bulk { round: Pt[] | null; min: THREE.Vector3; max: THREE.Vector3 }

const bulks = new WeakMap<Model, Bulk>();
export function bulkOf(m: Model): Bulk {
  const had = bulks.get(m);
  if (had) return had;
  const [min, max] = [new THREE.Vector3().setScalar(Infinity), new THREE.Vector3().setScalar(-Infinity)];
  const ring = new Map<number, number>();
  for (const h of m.hulls) {
    for (let i = 0; i < h.length; i += 3) {
      const v = new THREE.Vector3(h[i], h[i + 1], h[i + 2]);
      min.min(v);
      max.max(v);
      const z = Math.round(v.z * 50) / 50;
      ring.set(z, Math.max(ring.get(z) ?? 0, Math.hypot(v.x, v.y)));
    }
  }
  if (m.ball) {
    min.setScalar(-m.ball);
    max.setScalar(m.ball);
    for (let i = 0; i <= 8; i++) ring.set(-m.ball + (i / 4) * m.ball, m.ball * Math.sin((i / 8) * Math.PI));
  }
  const b: Bulk = { min, max, round: m.vessel || m.ball ? [...ring].sort((a, c) => a[0] - c[0]).map(([z, r]) => [r, z]) : null };
  bulks.set(m, b);
  return b;
}

export interface Around {
  /** Where the fingers are, if it's held. */
  pinch: THREE.Vector3 | null;
  /** Somebody else's: where they say the middle of it is. */
  home: THREE.Vector3 | null;
  /** Something gave it a shove. */
  kick: THREE.Vector3 | null;
  lumps: Lump[];
  table: boolean;
}

export class Cloth {
  /** Its points, where they are and where they were. */
  readonly p: Float32Array;
  private readonly was: Float32Array;
  /** Where on the whole sheet each one is. */
  readonly on: Pt[] = [];
  /** Which others each one touches, for the wet to spread along. */
  readonly near: number[][] = [];
  readonly middle: Pt;
  readonly area: number;
  readonly mid = new THREE.Vector3();
  /** How fast the whole of it is going. */
  readonly v = new THREE.Vector3();
  /** How much of it is on the table, and where. */
  touching = 0;
  readonly touch = new THREE.Vector3();

  private readonly ties: Int32Array;
  private readonly long: Float32Array;
  private readonly firm: Float32Array;
  private readonly tris: Int32Array;
  private readonly rough: Float32Array;
  private placed = false;
  private held = -1;
  /** What's under the fingers, and where each bit is from the one in the middle. */
  private grip: { i: number; x: number; y: number }[] = [];
  private still = 0;
  private since = 0;
  private scene = '';

  constructor(readonly g: THREE.BufferGeometry, id: string) {
    const h = SIZE / 2;
    const whole: Pt[] = [[-h, -h], [h, -h], [h, h], [-h, h]];
    let cuts = cutsIn(id);
    let shape = cuts.reduce(clip, whole);
    // Not something a knife did.
    if (shape.length < 3 || area(shape) < SCRAP / 2) [cuts, shape] = [[], whole];
    this.area = area(shape);

    const seen = new Map<string, number>();
    const point = ([x, y]: Pt): number => {
      const key = `${Math.round(x * 500)},${Math.round(y * 500)}`;
      let i = seen.get(key);
      if (i === undefined) {
        seen.set(key, (i = this.on.length));
        this.on.push([x, y]);
      }
      return i;
    };
    const tris: number[] = [];
    const cross: [number, number][] = [];
    const c = SIZE / CELLS;
    for (let i = 0; i < CELLS; i++) for (let j = 0; j < CELLS; j++) {
      const [x, y] = [i * c - h, j * c - h];
      const cell: Pt[] = [[x, y], [x + c, y], [x + c, y + c], [x, y + c]];
      // Every other one the other way, so it has no grain.
      if ((i + j) % 2) cell.push(cell.shift()!);
      const ids = [...new Set(cuts.reduce(clip, cell).map(point))];
      for (let k = 2; k < ids.length; k++) tris.push(ids[0], ids[k - 1], ids[k]);
      if (ids.length === 4) cross.push([ids[1], ids[3]]);
    }
    this.tris = new Int32Array(tris);
    const ties = new Map<string, [number, number, number]>();
    const tie = (a: number, b: number, k: number) => a !== b && ties.set(a < b ? `${a},${b}` : `${b},${a}`, [a, b, k]);
    // Tissue: it'll bend any way you like, but not for nothing.
    this.on.forEach(([x, y], a) => {
      for (const [dx, dy] of [[2 * c, 0], [0, 2 * c]]) {
        const b = seen.get(`${Math.round((x + dx) * 500)},${Math.round((y + dy) * 500)}`);
        if (b !== undefined) tie(a, b, 0.3);
      }
    });
    for (const [a, b] of cross) tie(a, b, 0.5);
    for (let t = 0; t < tris.length; t += 3) for (let k = 0; k < 3; k++) tie(tris[t + k], tris[t + ((k + 1) % 3)], 1);
    const all = [...ties.values()];
    this.ties = new Int32Array(all.flatMap(([a, b]) => [a, b]));
    this.firm = new Float32Array(all.map(([, , k]) => k * 0.5));
    this.long = new Float32Array(all.map(([a, b]) => Math.hypot(this.on[a][0] - this.on[b][0], this.on[a][1] - this.on[b][1])));
    this.on.forEach(() => this.near.push([]));
    for (const [a, b, k] of all) if (k === 1) {
      this.near[a].push(b);
      this.near[b].push(a);
    }
    const n = this.on.length;
    this.middle = [this.on.reduce((s, [x]) => s + x, 0) / n, this.on.reduce((s, [, y]) => s + y, 0) / n];
    this.p = new Float32Array(n * 3);
    this.was = new Float32Array(n * 3);
    // Never quite flat, even lying on a table.
    this.rough = new Float32Array(this.on.map(([x, y]) => 0.12 + 0.06 * Math.sin(x * 2.1 + y) + 0.045 * Math.sin(y * 3.3 - x * 1.7) + 0.012 * Math.sin(x * 7 + y * 5)));
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
    g.setIndex(tris);
    this.lay(new THREE.Vector3(), new THREE.Quaternion());
    this.placed = false;
  }

  get radius(): number {
    return Math.max(...this.on.map(([x, y]) => Math.hypot(x - this.middle[0], y - this.middle[1])));
  }

  /** Flat, here. */
  private lay(at: THREE.Vector3, q: THREE.Quaternion): void {
    const d = new THREE.Vector3();
    this.on.forEach(([x, y], i) => {
      d.set(x - this.middle[0], y - this.middle[1], this.rough[i]).applyQuaternion(q).add(at).toArray(this.p, i * 3);
    });
    this.was.set(this.p);
    this.placed = true;
    this.sum();
    this.draw(at);
  }

  /** Cut from that one, so it starts out lying just as that did. */
  from(whole: Cloth, at: THREE.Vector3): void {
    const colors = this.g.attributes.color.array as Float32Array;
    this.on.forEach((on, i) => {
      const s = whole.find(on);
      for (let k = 0; k < 3; k++) {
        this.p[i * 3 + k] = s.reduce((n, [j, w]) => n + whole.p[j * 3 + k] * w, 0);
        colors[i * 3 + k] = s.reduce((n, [j, w]) => n + (whole.g.attributes.color.array as Float32Array)[j * 3 + k] * w, 0);
      }
    });
    this.was.set(this.p);
    this.placed = true;
    this.sum();
    this.draw(at);
  }

  /** Which points a place on the sheet is between, and how near each. */
  private find([x, y]: Pt): [number, number][] {
    const { tris, on } = this;
    let best: [number, number][] = [];
    let least = -Infinity;
    for (let t = 0; t < tris.length; t += 3) {
      const [a, b, c] = [tris[t], tris[t + 1], tris[t + 2]];
      const w = within(x, y, on[a], on[b], on[c]);
      const m = w ? Math.min(...w) : -Infinity;
      if (!w || m <= least) continue;
      least = m;
      best = [[a, w[0]], [b, w[1]], [c, w[2]]];
      if (m >= -1e-4) break;
    }
    return best;
  }

  /** The place on the sheet that's uppermost at a spot on the table. */
  under(x: number, y: number): Pt | null {
    const { tris, on, p } = this;
    let top = -Infinity;
    let found: Pt | null = null;
    const at = (i: number): Pt => [p[i * 3], p[i * 3 + 1]];
    for (let t = 0; t < tris.length; t += 3) {
      const ids = [tris[t], tris[t + 1], tris[t + 2]];
      const w = within(x, y, at(ids[0]), at(ids[1]), at(ids[2]));
      if (!w || Math.min(...w) < 0) continue;
      const z = ids.reduce((n, i, k) => n + p[i * 3 + 2] * w[k], 0);
      if (z <= top) continue;
      top = z;
      found = [0, 1].map((k) => ids.reduce((n, i, j) => n + on[i][k] * w[j], 0)) as Pt;
    }
    return found;
  }

  /** The knife went from here to here on it: what to call the pieces, and
   * where each is. Nothing, if it didn't get across. */
  snip(id: string, a: Pt, b: Pt): { id: string; at: THREE.Vector3 }[] | null {
    const far = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (far < 0.25) return null;
    const turn = Math.atan2(b[0] - a[0], a[1] - b[1]);
    const deg = Math.round((((turn % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) * (1800 / Math.PI)) % 3600;
    const face = (deg / 1800) * Math.PI;
    const d = Math.round((a[0] * Math.cos(face) + a[1] * Math.sin(face)) * 100) + 500;
    const h = SIZE / 2;
    const shape = cutsIn(id).reduce(clip, [[-h, -h], [h, -h], [h, h], [-h, h]] as Pt[]);
    const cut = { a: face, d: (d - 500) / 100 };
    const halves = [false, true].map((side) => clip(shape, { ...cut, far: side }));
    if (halves.some((s) => s.length < 3 || area(s) < SCRAP) || cutsIn(id).length >= 12) return null;
    // How far it was across, along that line.
    const on = halves[0].filter(([x, y]) => Math.abs(x * Math.cos(face) + y * Math.sin(face) - cut.d) < 1e-3);
    const across = Math.max(0, ...on.flatMap((p) => on.map((q) => Math.hypot(p[0] - q[0], p[1] - q[1]))));
    if (far < across * 0.6) return null;
    return halves.map((s, k) => {
      const c: Pt = [s.reduce((n, [x]) => n + x, 0) / s.length, s.reduce((n, [, y]) => n + y, 0) / s.length];
      const at = new THREE.Vector3();
      for (const [i, w] of this.find(c)) at.addScaledVector(new THREE.Vector3().fromArray(this.p, i * 3), w);
      return { id: `${id}.s${deg}_${d}_${k}`, at };
    });
  }

  /** Get hold of it, whichever way round (and up) it's lying. */
  private take(): void {
    const { p, on, held, mid, middle } = this;
    let [xx, xy, yx, yy] = [0, 0, 0, 0];
    on.forEach(([x, y], i) => {
      const [u, v] = [x - middle[0], y - middle[1]];
      const [a, b] = [p[i * 3] - mid.x, p[i * 3 + 1] - mid.y];
      xx += u * a;
      xy += u * b;
      yx += v * a;
      yy += v * b;
    });
    const over = xx * yy - xy * yx < 0 ? -1 : 1;
    const yaw = Math.atan2(xy - over * yx, xx + over * yy);
    const [c, s] = [Math.cos(yaw), Math.sin(yaw)];
    this.grip = on.flatMap(([x, y], i) => {
      const [u, v] = [x - on[held][0], (y - on[held][1]) * over];
      return i !== held && Math.hypot(u, v) < FINGERS ? [{ i: i * 3, x: u * c - v * s, y: u * s + v * c }] : [];
    });
  }

  private sum(): void {
    const { p, was, mid, v, touch } = this;
    const n = p.length / 3;
    mid.set(0, 0, 0);
    v.set(0, 0, 0);
    touch.set(0, 0, 0);
    let down = 0;
    for (let i = 0; i < p.length; i += 3) {
      mid.x += p[i];
      mid.y += p[i + 1];
      mid.z += p[i + 2];
      v.x += p[i] - was[i];
      v.y += p[i + 1] - was[i + 1];
      v.z += p[i + 2] - was[i + 2];
      if (p[i + 2] > 0.3 || p[i + 2] < -0.5) continue;
      down++;
      touch.x += p[i];
      touch.y += p[i + 1];
    }
    mid.divideScalar(n);
    v.divideScalar(n * STEP);
    this.touching = down / n;
    if (down) touch.divideScalar(down);
  }

  /** True while it's still settling. */
  step(dt: number, at: THREE.Vector3, q: THREE.Quaternion, { pinch, home, kick, lumps, table }: Around): boolean {
    if (!this.placed) this.lay(at, q);
    const { p, was, ties, long, firm } = this;
    const n = p.length / 3;
    // Anything new? Then it has something to settle.
    const scene = `${table}${lumps.map((l) => l.p.toArray().map((x) => Math.round(x * 12)).join()).join(';')}`;
    const drift = home ? Math.hypot(home.x - this.mid.x, home.y - this.mid.y) : 0;
    if (pinch || kick || scene !== this.scene || drift > 0.15) this.still = this.since = 0;
    this.scene = scene;
    this.since += dt;
    // It could fidget for ever over something awkward.
    if (this.still > 0.5 || this.since > 12) return false;

    if (pinch && this.held < 0) {
      let least = Infinity;
      for (let i = 0; i < n; i++) {
        const d = (p[i * 3] - pinch.x) ** 2 + (p[i * 3 + 1] - pinch.y) ** 2;
        if (d < least) [least, this.held] = [d, i];
      }
      this.take();
    } else if (!pinch) this.held = -1;
    const held = this.held * 3;
    if (kick) for (let i = 0; i < p.length; i += 3) {
      // Not all of it alike, or it would go like a board.
      const k = STEP * (0.75 + 0.5 * Math.abs(Math.sin(i * 0.37)));
      was[i] -= kick.x * k;
      was[i + 1] -= kick.y * k;
      was[i + 2] -= kick.z * k;
    }

    const normal = this.g.attributes.normal.array as Float32Array;
    const turns = lumps.map((l) => ({ ...l, m: new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(l.q)).elements }));
    const steps = Math.min(8, Math.max(1, Math.round(dt / STEP)));
    const from = pinch && this.held >= 0 ? new THREE.Vector3().fromArray(p, held) : null;
    let fastest = 0;
    for (let s = 1; s <= steps; s++) {
      for (let i = 0; i < p.length; i += 3) {
        let vx = p[i] - was[i];
        let vy = p[i + 1] - was[i + 1];
        let vz = p[i + 2] - was[i + 2];
        // Flat on, the air holds it up; edge on, it slips through.
        const [nx, ny, nz] = [normal[i], normal[i + 1], normal[i + 2]];
        const face = (vx * nx + vy * ny + vz * nz) * 0.13;
        vx = (vx - nx * face) * 0.996;
        vy = (vy - ny * face) * 0.996;
        vz = (vz - nz * face) * 0.996;
        const fast = Math.hypot(vx, vy, vz);
        const cap = fast > 0.6 ? 0.6 / fast : 1;
        was[i] = p[i];
        was[i + 1] = p[i + 1];
        was[i + 2] = p[i + 2];
        p[i] += vx * cap;
        p[i + 1] += vy * cap;
        p[i + 2] += vz * cap - GRAVITY * STEP * STEP;
      }
      for (let pass = 0; pass < PASSES; pass++) {
        if (from) {
          const t = s / steps;
          p[held] = from.x + (pinch!.x - from.x) * t;
          p[held + 1] = from.y + (pinch!.y - from.y) * t;
          p[held + 2] = from.z + (pinch!.z - from.z) * t;
          // Smoothed out as it's picked up, but not in a snap.
          for (const { i, x, y } of this.grip) {
            p[i] += (p[held] + x - p[i]) * 0.04;
            p[i + 1] += (p[held + 1] + y - p[i + 1]) * 0.04;
            p[i + 2] += (p[held + 2] - p[i + 2]) * 0.04;
          }
        }
        for (let t = 0; t < long.length; t++) {
          const a = ties[t * 2] * 3;
          const b = ties[t * 2 + 1] * 3;
          const dx = p[b] - p[a];
          const dy = p[b + 1] - p[a + 1];
          const dz = p[b + 2] - p[a + 2];
          const d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-6;
          const k = ((d - long[t]) / d) * firm[t];
          p[a] += dx * k;
          p[a + 1] += dy * k;
          p[a + 2] += dz * k;
          p[b] -= dx * k;
          p[b + 1] -= dy * k;
          p[b + 2] -= dz * k;
        }
      }
      for (const l of turns) this.rest(l);
      for (let i = 0; i < p.length; i += 3) {
        const [x, y] = [p[i], p[i + 1]];
        if (table && p[i + 2] < THICK && p[i + 2] > -1.5 && x > 0 && x < TOP && y < 0 && y > -TOP) {
          p[i + 2] = THICK;
          was[i + 2] = THICK;
          // It clings.
          const slip = Math.hypot(x - was[i], y - was[i + 1]) < 0.006 ? 0.1 : 0.72;
          was[i] = x - (x - was[i]) * slip;
          was[i + 1] = y - (y - was[i + 1]) * slip;
        }
        fastest = Math.max(fastest, (p[i] - was[i]) ** 2 + (p[i + 1] - was[i + 1]) ** 2 + (p[i + 2] - was[i + 2]) ** 2);
      }
      if (home && !pinch) {
        // All together, so it doesn't look pulled.
        this.sum();
        const [dx, dy] = [(home.x - this.mid.x) * 0.12, (home.y - this.mid.y) * 0.12];
        for (let i = 0; i < p.length; i += 3) {
          p[i] += dx;
          was[i] += dx;
          p[i + 1] += dy;
          was[i + 1] += dy;
        }
      }
    }
    if (!Number.isFinite(p[0] + p[p.length - 1])) this.lay(at, q);
    this.sum();
    this.still = Math.sqrt(fastest) / STEP < 0.9 ? this.still + dt : 0;
    return true;
  }

  /** Keep it out of something. */
  private rest({ p: at, m, v, reach, bulk: { round, min, max } }: Lump & { m: number[] }): void {
    const { p, was } = this;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i] - at.x;
      const y = p[i + 1] - at.y;
      const z = p[i + 2] - at.z;
      // Under its foot is a fair place to be.
      if (p[i + 2] < 0.3 || x * x + y * y + z * z > reach * reach) continue;
      // As it would see it: its columns are the axes.
      let a = x * m[0] + y * m[1] + z * m[2];
      let b = x * m[3] + y * m[4] + z * m[5];
      let c = x * m[6] + y * m[7] + z * m[8];
      const t = THICK + 0.03;
      if (c > max.z + t || c < min.z - t) continue;
      const up = m[8] >= 0 ? max.z + t - c : c - min.z + t;
      if (round) {
        let k = 1;
        while (k < round.length - 1 && c > round[k][1]) k++;
        const [r0, z0] = round[k - 1];
        const [r1, z1] = round[k];
        const r = r0 + (r1 - r0) * THREE.MathUtils.clamp((c - z0) / (z1 - z0 || 1), 0, 1) + t;
        const off = Math.hypot(a, b);
        if (off >= r) continue;
        if (Math.abs(m[8]) > 0.5 && up < (r - off) * 1.6) c += m[8] >= 0 ? up : -up;
        else [a, b] = [(a * r) / (off || 1), (b * r) / (off || 1)];
      } else {
        if (a > max.x + t || a < min.x - t || b > max.y + t || b < min.y - t) continue;
        const out = [max.x + t - a, a - min.x + t, max.y + t - b, b - min.y + t, max.z + t - c, c - min.z + t];
        // Up, unless it's very nearly out some other way.
        let best = 0;
        let least = Infinity;
        for (let k = 0; k < 6; k++) {
          const lift = (k % 2 ? -1 : 1) * m[(k >> 1) * 3 + 2];
          const cost = out[k] * (lift > 0.6 ? 0.5 : lift < -0.3 ? 50 : 1);
          if (cost < least) [least, best] = [cost, k];
        }
        const by = (best % 2 ? -1 : 1) * out[best];
        if (best < 2) a += by;
        else if (best < 4) b += by;
        else c += by;
      }
      const deep = p[i + 2];
      p[i] = at.x + a * m[0] + b * m[3] + c * m[6];
      p[i + 1] = at.y + a * m[1] + b * m[4] + c * m[7];
      p[i + 2] = at.z + a * m[2] + b * m[5] + c * m[8];
      // Lying on top of it, it stays put unless it's really pulled.
      if (p[i + 2] - deep > Math.hypot(p[i] - at.x - x, p[i + 1] - at.y - y)) {
        const [tx, ty] = [was[i] + v[0] * STEP, was[i + 1] + v[1] * STEP];
        if (Math.hypot(p[i] - tx, p[i + 1] - ty) < 0.003) [p[i], p[i + 1]] = [tx, ty];
      }
      // It goes along with what it's on, and clings to it if it's barely moving.
      const slip = Math.hypot(p[i] - was[i] - v[0] * STEP, p[i + 1] - was[i + 1] - v[1] * STEP, p[i + 2] - was[i + 2] - v[2] * STEP) < 0.02 ? 0.05 : 0.55;
      for (let k = 0; k < 3; k++) was[i + k] = p[i + k] - (p[i + k] - was[i + k]) * slip - v[k] * STEP * (1 - slip);
    }
  }

  draw(at: THREE.Vector3): void {
    const { p, rough } = this;
    const pos = this.g.attributes.position as THREE.BufferAttribute;
    const to = pos.array as Float32Array;
    for (let i = 0; i < p.length; i += 3) {
      to[i] = p[i] - at.x;
      to[i + 1] = p[i + 1] - at.y;
      to[i + 2] = p[i + 2] - at.z + rough[i / 3];
    }
    pos.needsUpdate = true;
    this.g.computeVertexNormals();
    this.g.computeBoundingSphere();
  }
}

/** Where a spot is in a triangle, as shares of its corners. */
function within(x: number, y: number, a: Pt, b: Pt, c: Pt): [number, number, number] | null {
  const d = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
  if (Math.abs(d) < 1e-9) return null;
  const u = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / d;
  const v = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / d;
  return [u, v, 1 - u - v];
}

/** Whose piece this is, if it's a piece. */
export const wholeOf = (id: string): string | null => /^(.*)\.s\d+_\d+_[01]$/.exec(id)?.[1] ?? null;

export function napkin(id: string): Model {
  const g = new THREE.BufferGeometry();
  const cloth = new Cloth(g, id);
  const sheet = mesh(g, solid('#f4f1ea', 0.95, { side: THREE.DoubleSide, vertexColors: true }));
  sheet.frustumCulled = false;
  const object = new THREE.Group();
  object.add(sheet);
  const half = Math.sqrt(cloth.area) / 2;
  return { object, cloth, half: 0.08, radius: cloth.radius, hulls: [boxHull(half, half, 0.07)], density: 0.15, bounce: 0, friction: 0.8 };
}
