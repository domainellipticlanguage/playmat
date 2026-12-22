/**
 * The squishy ones. To physics each is one rigid lump, which is all anybody is
 * sent; what's here hangs the soft part off that, on each screen for itself.
 */
import * as THREE from 'three';
import { boxHull, mesh, ringHull, solid, type Model } from './models';

/** What's cut or squeezed out of something is the color that was. */
function seedOf(id: string): number {
  let h = 2166136261;
  for (const c of id.split('.')[0]) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return (h ^ (h >>> 13)) >>> 0;
}

// --- gummy worm -------------------------------------------------------------

const GUMMY = ['#d3121f', '#f2b705', '#1f9a3a', '#f06a0c', '#1d6fd0', '#e0479a'];
const LINKS = 13;
const LONG = 3.3;
const GIRTH = 0.21;
const RINGS = 150;
const SIDES = 14;

/** A chain of beads, each tied to its neighbors and drawn, weakly, to where it
 * would be if the worm lay as it was molded. */
export class Worm {
  private readonly rest: THREE.Vector3[] = [];
  private readonly p: THREE.Vector3[] = [];
  private readonly was: THREE.Vector3[] = [];
  private readonly goal: THREE.Vector3[] = [];
  /** How far apart neighbors are, and every second and third: the last two
   * are what keep it from folding. */
  private readonly ties: number[][] = [];
  private placed = false;
  /** How much it has soaked up, 0 to 1. */
  private full = 0;
  /** For how long nothing has happened to it. */
  private still = 0;
  private had = -1;

  /** How many beads, and how long. */
  private readonly n: number;
  private readonly long: number;

  /** The part of a worm from one bead to another. */
  constructor(private readonly g: THREE.BufferGeometry, readonly from: number, readonly to: number) {
    this.n = to - from + 1;
    this.long = (LONG * (to - from)) / (LINKS - 1);
    for (let i = from; i <= to; i++) {
      const t = i / (LINKS - 1) - 0.5;
      this.rest.push(new THREE.Vector3(t * LONG * 0.97, 1.5 * t * t - 0.125 + 0.12 * Math.sin(t * 7), 0));
      for (const a of [this.p, this.was, this.goal]) a.push(new THREE.Vector3());
    }
    const mid = this.rest.reduce((m, r) => m.add(r), new THREE.Vector3()).divideScalar(this.n);
    for (const r of this.rest) r.sub(mid);
    for (let k = 1; k <= 3; k++) this.ties.push(this.rest.slice(k).map((r, i) => r.distanceTo(this.rest[i])));
    this.draw(new THREE.Vector3(), new THREE.Quaternion(), this.rest);
  }

  /** True while it's still wriggling. `grip`: where it's held, from its middle. */
  step(dt: number, soaked: number, resting: boolean, at: THREE.Vector3, q: THREE.Quaternion, grip: THREE.Vector3 | null, glass: { at: THREE.Vector3; q: THREE.Quaternion; wall: [number, number][]; lip: number } | null): boolean {
    const { p, was, goal, rest, n } = this;
    // Wedged in a glass it would strain against the sides for good.
    this.still = resting && !grip && soaked === this.had ? this.still + dt : 0;
    this.had = soaked;
    if (this.still > 4) return false;
    const before = this.full;
    this.full = this.placed ? before + (soaked - before) * (1 - Math.exp(-dt * 1.5)) : soaked;
    const longer = 1 + 0.22 * this.full;
    const girth = GIRTH * (1 + 0.6 * this.full);
    goal.forEach((g, i) => g.copy(rest[i]).multiplyScalar(longer).applyQuaternion(q).add(at));
    if (!this.placed || p[n >> 1].distanceTo(goal[n >> 1]) > 5) {
      this.placed = true;
      goal.forEach((g, i) => was[i].copy(p[i].copy(g)));
    }
    const pinch = grip ? Math.round(THREE.MathUtils.clamp(grip.x / this.long + 0.5, 0, 1) * (n - 1)) : 0;
    const steps = Math.min(10, Math.max(1, Math.round(dt * 120)));
    const d = new THREE.Vector3();
    const back = (glass?.q ?? q).clone().invert();
    let fastest = 0;
    const speed = p.map(() => new THREE.Vector3());
    for (let s = 0; s < steps; s++) {
      for (let i = 0; i < n; i++) {
        speed[i].copy(p[i]).sub(was[i]).multiplyScalar(0.992);
        was[i].copy(p[i]);
      }
      for (let i = 0; i < n; i++) {
        // It's dense, dead stuff: the parts drag on each other, so a shake
        // runs out fast, though the whole still flies.
        d.copy(speed[Math.max(0, i - 1)]).add(speed[Math.min(n - 1, i + 1)]).multiplyScalar(0.5);
        p[i].add(d.lerp(speed[i], 0.65));
        // The same gravity as everything else's.
        p[i].z -= 160 / 120 ** 2;
        p[i].lerp(goal[i], grip ? (Math.abs(i - pinch) < 1 ? 0.9 : 0) : 0.06);
      }
      const tie = (a: THREE.Vector3, b: THREE.Vector3, want: number, k: number) => {
        d.copy(b).sub(a);
        const long = d.length() || 1e-6;
        d.multiplyScalar(((long - want) / long) * 0.5 * k);
        a.add(d);
        b.sub(d);
      };
      for (let pass = 0; pass < 8; pass++) {
        this.ties.forEach((far, k) => far.forEach((want, i) => tie(p[i], p[i + k + 1], want * longer, [1, 0.22, 0.1][k])));
      }
      for (let i = 0; i < n; i++) {
        const b = p[i];
        if (glass) {
          // As the glass sees it, however it's being held.
          d.copy(b).sub(glass.at).applyQuaternion(back);
          const { wall } = glass;
          if (d.z < glass.lip) {
            const off = Math.hypot(d.x, d.y);
            // It narrows on the way down.
            let k = 1;
            while (k < wall.length - 1 && d.z > wall[k][1]) k++;
            const [[r0, z0], [r1, z1]] = [wall[k - 1], wall[k]];
            const room = Math.max(0.05, r0 + (r1 - r0) * THREE.MathUtils.clamp((d.z - z0) / (z1 - z0), 0, 1) - girth - 0.06);
            const low = d.z < wall[0][1] + girth;
            if (off > room) [d.x, d.y] = [(d.x * room) / off, (d.y * room) / off];
            if (low) d.z = wall[0][1] + girth;
            if (low || off > room) b.copy(d.applyQuaternion(glass.q).add(glass.at));
            if (low) was[i].lerp(b, 0.45);
          }
        }
        if (b.z < girth && b.z > -1.5 && b.x > 0 && b.x < 24 && b.y < 0 && b.y > -24) {
          b.z = girth;
          // Sticky.
          was[i].lerp(b, 0.45);
        }
        fastest = Math.max(fastest, b.distanceTo(was[i]) * 120);
      }
    }
    this.draw(at, q.clone().invert(), p);
    return fastest > 0.12 || Math.abs(this.full - soaked) > 0.01;
  }

  /** Let go of: how the lump it hangs off would have to lie to be where the
   * worm has got to, so that it doesn't jump back. */
  fit(a = 0, b = this.n - 1): { at: THREE.Vector3; yaw: number; v: THREE.Vector3 } {
    const some = <T>(of: T[]) => of.slice(a, b + 1);
    const mean = (of: THREE.Vector3[]) => of.reduce((m, o) => m.add(o), new THREE.Vector3()).divideScalar(of.length);
    const [p, was, rest] = [some(this.p), some(this.was), some(this.rest)];
    const [at, mid] = [mean(p), mean(rest)];
    const v = at.clone().sub(mean(was)).multiplyScalar(120);
    let [sin, cos] = [0, 0];
    p.forEach((o, i) => {
      const [x, y, rx, ry] = [o.x - at.x, o.y - at.y, rest[i].x - mid.x, rest[i].y - mid.y];
      sin += rx * y - ry * x;
      cos += rx * x + ry * y;
    });
    return { at, yaw: Math.atan2(sin, cos), v };
  }

  /** A blade went from one place to another: which bead it came down by, if
   * it went through, and if that leaves enough on both sides. */
  crossed(a: { x: number; y: number }, b: { x: number; y: number }): number | null {
    if (!this.placed || this.n < 5) return null;
    const side = (p: { x: number; y: number }, q: { x: number; y: number }, o: { x: number; y: number }) => (q.x - p.x) * (o.y - p.y) - (q.y - p.y) * (o.x - p.x);
    for (let i = 1; i < this.n; i++) {
      const [c, d] = [this.p[i - 1], this.p[i]];
      if (c.z > 1 || side(a, b, c) * side(a, b, d) > 0 || side(c, d, a) * side(c, d, b) > 0) continue;
      return THREE.MathUtils.clamp(Math.hypot(a.x - c.x, a.y - c.y) < Math.hypot(a.x - d.x, a.y - d.y) ? i - 1 : i, 2, this.n - 3);
    }
    return null;
  }

  private draw(at: THREE.Vector3, back: THREE.Quaternion, beads: THREE.Vector3[]): void {
    const curve = new THREE.CatmullRomCurve3(beads.map((b) => b.clone().sub(at).applyQuaternion(back)));
    const pos = this.g.attributes.position as THREE.BufferAttribute;
    const side = new THREE.Vector3(0, 1, 0);
    const c = new THREE.Vector3();
    const along = new THREE.Vector3();
    const up = new THREE.Vector3();
    for (let i = 0; i <= RINGS; i++) {
      const u = i / RINGS;
      curve.getPoint(u, c);
      curve.getTangent(u, along);
      // How far along the whole worm, if it's a piece of one.
      const t = (this.from + u * (this.to - this.from)) / (LINKS - 1);
      // Cut square.
      const end = Math.min(1, Math.min(i, RINGS - i) / 2);
      // Carried from ring to ring, so it doesn't twist.
      side.addScaledVector(along, -side.dot(along)).normalize();
      up.crossVectors(along, side);
      // Round at the ends, thinner toward the tail, and finely ridged but for
      // its head.
      const ridge = THREE.MathUtils.smoothstep(t, 0.12, 0.17) * (1 - THREE.MathUtils.smoothstep(t, 0.95, 0.98));
      const r = GIRTH * (1 + 0.6 * this.full) * Math.sqrt(Math.max(0, 1 - Math.abs(t * 2 - 1) ** 16)) * (1 - 0.22 * t * t) * end * (1 - ridge * 0.05 * Math.cos(t * Math.PI * 2 * 24) ** 2);
      for (let j = 0; j < SIDES; j++) {
        const a = (j / SIDES) * Math.PI * 2;
        const [x, y] = [Math.cos(a) * r, Math.sin(a) * r];
        pos.setXYZ(i * SIDES + j, c.x + side.x * x + up.x * y, c.y + side.y * x + up.y * y, c.z + side.z * x + up.z * y);
      }
    }
    pos.needsUpdate = true;
    this.g.computeVertexNormals();
    this.g.computeBoundingSphere();
  }
}

/** Which part of a worm a piece is, as its `wear`. */
export const wormWear = (from: number, to: number): number => (from * LINKS + to) / LINKS ** 2;

export function worm(id: string, wear = 0): Model {
  const part = Math.round(wear * LINKS ** 2);
  let [from, to] = [Math.floor(part / LINKS), part % LINKS];
  if (to - from < 2) [from, to] = [0, LINKS - 1];
  const share = (to - from) / (LINKS - 1);
  const seed = seedOf(id);
  const one = seed % GUMMY.length;
  const two = (one + 1 + ((seed >>> 8) % (GUMMY.length - 1))) % GUMMY.length;
  const [a, b] = [new THREE.Color(GUMMY[one]), new THREE.Color(GUMMY[two])];
  const g = new THREE.BufferGeometry();
  const colors: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= RINGS; i++) {
    const c = a.clone().lerp(b, THREE.MathUtils.smoothstep((from + (i / RINGS) * (to - from)) / (LINKS - 1), 0.4, 0.6));
    for (let j = 0; j < SIDES; j++) {
      colors.push(c.r, c.g, c.b);
      if (i === RINGS) continue;
      const [k, l] = [i * SIDES + j, i * SIDES + ((j + 1) % SIDES)];
      index.push(k, l, k + SIDES, l, l + SIDES, k + SIDES);
    }
  }
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array((RINGS + 1) * SIDES * 3), 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  g.setIndex(index);
  const object = new THREE.Group();
  const body = mesh(g, solid('#ffffff', 0.34, { vertexColors: true, side: THREE.DoubleSide, envMapIntensity: 0.35, transparent: true, opacity: 0.93 }));
  body.frustumCulled = false;
  object.add(body);
  // Shorter than it looks: the ends give. A knife goes through it.
  return { object, worm: new Worm(g, from, to), layer: 0x0004fff7, half: GIRTH, radius: Math.max(0.5, 1.6 * share), hulls: [boxHull(Math.max(0.2, 0.6 * share), 0.24, 0.2)], density: 0.4, bounce: 0.35, friction: 1 };
}

// --- jello ------------------------------------------------------------------

const JELLO = ['#d4101e', '#1fa83c', '#f0700a', '#2456d8', '#8a1fb8'];
const LOW_R = 0.78;
const TOP_R = 1;
const TALL = 1.2;
/** Cuts until a piece is too small to bother with. */
export const MAX_CUTS = 3;
export const cutsOf = (wear: number): number => Math.round(wear * 8);
/** Half the angle of a piece cut so many times. */
export const halfAngle = (cuts: number): number => Math.PI / 2 ** cuts;
/** How far a piece's middle is from what was the middle of the whole. */
export const middle = (h: number): number => ((2 / 3) * TOP_R * 0.9 * Math.sin(h)) / h;

/** A wobble: a spring from side to side, and one up and down. */
export class Jiggle {
  readonly lean = new THREE.Vector3();
  readonly u = { uLean: { value: new THREE.Vector3() }, uSquash: { value: 0 }, uHalf: { value: TALL / 2 } };
  private readonly v = new THREE.Vector3();
  private at: THREE.Vector3 | null = null;
  private readonly speed = new THREE.Vector3();

  /** Knocked: so much sideways (x, y) and down (z). */
  kick(x: number, y: number, z: number): void {
    this.v.add(new THREE.Vector3(x, y, z));
  }

  step(dt: number, p: THREE.Vector3, q: THREE.Quaternion): boolean {
    if (this.at && dt > 0) {
      const now = p.clone().sub(this.at).divideScalar(dt).clampLength(0, 60);
      const d = now.clone().sub(this.speed);
      this.speed.copy(now);
      this.kick(-d.x * 0.3, -d.y * 0.3, -d.z * 0.16);
    }
    this.at = (this.at ?? new THREE.Vector3()).copy(p);
    const n = Math.max(1, Math.ceil(dt * 240));
    for (let i = 0; i < n; i++) {
      const h = dt / n;
      this.v.addScaledVector(this.lean, -900 * h).multiplyScalar(Math.exp(-3.2 * h));
      this.lean.addScaledVector(this.v, h);
    }
    const side = Math.hypot(this.lean.x, this.lean.y);
    if (side > 0.42) [this.lean.x, this.lean.y] = [(this.lean.x * 0.42) / side, (this.lean.y * 0.42) / side];
    this.lean.z = THREE.MathUtils.clamp(this.lean.z, -0.35, 0.35);
    this.u.uLean.value.set(this.lean.x, this.lean.y, 0).applyQuaternion(q.clone().invert());
    this.u.uSquash.value = this.lean.z;
    // Whichever end is down is the one that stays put.
    this.u.uHalf.value = (1 - 2 * (q.x ** 2 + q.y ** 2) < 0 ? -1 : 1) * (TALL / 2);
    return this.lean.length() > 0.004 || this.v.length() > 0.12;
  }
}

/** The stuff itself, `cuts` times halved: a round, or a wedge of one, set
 * about its own middle. Grids all over, for teeth to make marks in. */
function jelly(id: string, cuts: number, wobble: Jiggle): { parts: THREE.Mesh[]; bite(left: number): void } {
  const seed = seedOf(id);
  const color = JELLO[seed % JELLO.length];
  const m = new THREE.MeshPhysicalMaterial({
    color, roughness: 0.5, transparent: true, opacity: 0.86, clearcoat: 0.25, clearcoatRoughness: 0.2, side: THREE.DoubleSide,
    emissive: color, emissiveIntensity: 0.16, envMapIntensity: 0.15,
  });
  // It's the paper that burns.
  m.userData.fireproof = true;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, wobble.u);
    s.vertexShader = `uniform vec3 uLean; uniform float uSquash, uHalf;\n${s.vertexShader}`.replace('#include <begin_vertex>', `#include <begin_vertex>
      float wh = clamp((position.z + uHalf) / (2.0 * uHalf), 0.0, 1.0);
      transformed += uLean * wh * (0.4 + 0.6 * wh);
      transformed.z += uSquash * wh * uHalf * 2.0;
      transformed.xy *= 1.0 - uSquash * 0.5 * (1.0 - 0.4 * wh);`);
  };
  const h = halfAngle(cuts);
  const off = cuts ? middle(h) : 0;
  const z = TALL / 2;
  // Bottom, side, over the edge and across the top.
  const profile: [number, number][] = [[0, -z], [LOW_R * 0.5, -z], [LOW_R, -z]];
  for (let i = 1; i <= 10; i++) profile.push([LOW_R + (TOP_R - LOW_R) * (i / 10) * 0.97, -z + (TALL - 0.08) * (i / 10)]);
  for (let i = 0; i <= 8; i++) profile.push([(TOP_R - 0.07) * (1 - i / 8), z - 0.05 + 0.17 * Math.sin((i / 8) * Math.PI / 2)]);
  const around = Math.max(10, Math.round(56 / 2 ** cuts));
  const grids: THREE.BufferGeometry[] = [];
  const grid = (w: number, t: number, f: (u: number, v: number) => [number, number, number]) => {
    const g = new THREE.PlaneGeometry(1, 1, w, t);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let j = 0; j <= t; j++) for (let i = 0; i <= w; i++) {
      const [x, y, zz] = f(i / w, j / t);
      p.setXYZ(j * (w + 1) + i, x - off, y, zz);
    }
    g.computeVertexNormals();
    g.userData.was = (p.array as Float32Array).slice();
    grids.push(g);
  };
  grid(around, profile.length - 1, (u, v) => {
    const [r, zz] = profile[Math.round(v * (profile.length - 1))];
    const a = (u * 2 - 1) * h;
    return [Math.cos(a) * r, Math.sin(a) * r, zz];
  });
  if (cuts) for (const a of [-h, h]) {
    grid(10, 10, (u, v) => {
      const r = u * (LOW_R + (TOP_R - 0.05 - LOW_R) * v);
      return [Math.cos(a) * r, Math.sin(a) * r, -z + v * TALL];
    });
  }
  const sites = (cuts ? [-0.55, 0.6, 0.05].map((k) => k * h) : [0, 2.2, 4.1].map((k) => k + (seed % 63) / 10));
  return {
    parts: grids.map((g) => mesh(g, m)),
    bite(left) {
      const marks = sites.slice(0, Math.round((1 - left) * 3)).map((a) => new THREE.Vector3(Math.cos(a) * 1.02 - off, Math.sin(a) * 1.02, z * 0.75));
      const size = cuts > 1 ? 0.38 : 0.56;
      const v = new THREE.Vector3();
      for (const g of grids) {
        const p = g.attributes.position as THREE.BufferAttribute;
        (p.array as Float32Array).set(g.userData.was as Float32Array);
        for (const c of marks) {
          for (let i = 0; i < p.count; i++) {
            v.fromBufferAttribute(p, i).sub(c);
            const d = v.length();
            if (d >= size || d < 1e-4) continue;
            // Pushed back to the edge of the bite, which is scalloped by teeth.
            v.multiplyScalar((size * (1 - 0.07 * Math.abs(Math.sin(Math.atan2(v.y, v.x) * 6)))) / d).add(c);
            p.setXYZ(i, v.x, v.y, Math.max(-z, v.z));
          }
        }
        p.needsUpdate = true;
        g.computeVertexNormals();
      }
    },
  };
}

export function jello(id: string, wear: number): Model {
  const cuts = Math.min(MAX_CUTS, cutsOf(wear));
  const wobble = new Jiggle();
  const { parts, bite } = jelly(id, cuts, wobble);
  const object = new THREE.Group();
  object.add(...parts);
  const h = halfAngle(cuts);
  const off = cuts ? middle(h) : 0;
  const pts: number[] = [];
  for (const [r, z] of [[LOW_R, -TALL / 2], [TOP_R, TALL / 2]]) {
    if (cuts) pts.push(-off, 0, z);
    for (let i = 0; i <= 10; i++) {
      const a = (i / 5 - 1) * h;
      pts.push(Math.cos(a) * r - off, Math.sin(a) * r, z);
    }
  }
  return {
    object, wobble, bite, layer: 0x0004ffe7, half: TALL / 2, radius: cuts ? Math.max(off, Math.hypot(Math.cos(h) * TOP_R - off, Math.sin(h) * TOP_R), 0.5) + 0.1 : 1.16,
    hulls: [new Float32Array(pts)], density: 0.9, bounce: 0.25, friction: 0.95,
  };
}

const CUP: [number, number][] = [[0, 0.03], [0.82, 0], [0.86, 0.04], [1.09, 1.42], [1.13, 1.45], [1.09, 1.48]];

/** Pleated, the way little ones are. */
export function cupPaper(half: number): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let k = 1; k < CUP.length; k++) {
    const n = k === 3 ? 12 : 1;
    for (let i = 0; i < n; i++) pts.push(new THREE.Vector2(...CUP[k - 1]).lerp(new THREE.Vector2(...CUP[k]), i / n));
  }
  pts.push(new THREE.Vector2(...CUP[CUP.length - 1]));
  const g = new THREE.LatheGeometry(pts, 96).rotateX(Math.PI / 2);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const k = z > 0.1 && z < 1.4 ? 1 + 0.018 * Math.sin(Math.atan2(y, x) * 24) : 1;
    p.setXYZ(i, x * k, y * k, z - half);
  }
  g.computeVertexNormals();
  return g;
}
const paper = () => solid('#f1eee6', 0.95, { side: THREE.DoubleSide });

export function jelloshot(id: string): Model {
  const half = 0.74;
  const wobble = new Jiggle();
  const object = new THREE.Group();
  object.add(mesh(cupPaper(half), paper()));
  const inside = new THREE.Group();
  inside.add(...jelly(id, 0, wobble).parts);
  inside.position.z = 0.08 + TALL / 2 - half;
  inside.scale.set(1.02, 1.02, 1);
  object.add(inside);
  const sits = inside.position.z;
  const filled = (left: number, slid: number) => {
    inside.visible = left > 0.5;
    inside.position.z = sits + slid;
  };
  return { object, wobble, filled, layer: 0x0010fff3, half, radius: 1.34, hulls: [ringHull(CUP.slice(1), half)], density: 0.7, bounce: 0.15, friction: 0.8 };
}

/** What's left of the cup, once it has been squeezed. */
export function papercup(id: string): Model {
  const g = cupPaper(0.74);
  const p = g.attributes.position as THREE.BufferAttribute;
  const s = seedOf(id) % 100;
  for (let i = 0; i < p.count; i++) {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const fold = (f: number, o: number) => Math.abs(((((x * 0.8 + z * 1.1) * f + y * 0.6 * f + o + s) % 2) + 2) % 2 - 1) - 0.5;
    // On its side, pinched flat across the middle, and creased.
    const flat = 0.3 + 0.16 * Math.abs(z);
    p.setXYZ(i, z * 1.02 + fold(2.3, 0) * 0.16, x * 1.12 + fold(1.7, 0.7) * 0.2, y * flat + fold(2.9, 1.3) * 0.17);
  }
  // Creases are sharp.
  const flatShaded = g.toNonIndexed();
  g.dispose();
  flatShaded.computeVertexNormals();
  const object = new THREE.Group();
  object.add(mesh(flatShaded, paper()));
  return { object, half: 0.34, radius: 1.35, hulls: [boxHull(0.7, 1, 0.32)], density: 0.08, bounce: 0.2, friction: 0.8 };
}

// --- swedish fish -----------------------------------------------------------

export function fish(): Model {
  const s = new THREE.Shape();
  s.moveTo(-1.02, 0);
  s.bezierCurveTo(-0.8, 0.42, -0.2, 0.56, 0.22, 0.34);
  s.bezierCurveTo(0.42, 0.24, 0.52, 0.14, 0.6, 0.13);
  s.bezierCurveTo(0.72, 0.2, 0.86, 0.42, 1.04, 0.46);
  s.bezierCurveTo(0.96, 0.2, 0.96, -0.2, 1.04, -0.46);
  s.bezierCurveTo(0.86, -0.42, 0.72, -0.2, 0.6, -0.13);
  s.bezierCurveTo(0.52, -0.14, 0.42, -0.24, 0.22, -0.34);
  s.bezierCurveTo(-0.2, -0.56, -0.8, -0.42, -1.02, 0);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.12, bevelThickness: 0.11, bevelSize: 0.09, bevelSegments: 5, curveSegments: 14 }).translate(0, 0, -0.06);
  const red = solid('#a30012', 0.7, { emissive: '#7a0410', emissiveIntensity: 0.25, envMapIntensity: 0.15 });
  const object = new THREE.Group();
  object.add(mesh(g, red));
  // Molded in: gill, scales, tail and eye, on both faces.
  for (const z of [0.165, -0.165]) {
    const line = (x: number, y: number, r: number, from: number, arc: number) =>
      object.add(mesh(new THREE.TorusGeometry(r, 0.022, 6, 14, arc).rotateZ(from).translate(x, y, z), red, false));
    line(-0.78, 0, 0.36, -0.75, 1.5);
    for (const [x, y] of [[-0.24, 0.17], [-0.24, -0.17], [0.02, 0], [0.02, 0.27], [0.02, -0.27], [0.28, 0.13], [0.28, -0.13]]) line(x - 0.12, y, 0.14, -0.9, 1.8);
    object.add(mesh(new THREE.SphereGeometry(0.065, 12, 8).scale(1, 1, 0.5).translate(-0.72, 0.14, z), red, false));
  }
  return { object, half: 0.18, radius: 1.15, hulls: [boxHull(0.95, 0.4, 0.17)], density: 0.4, bounce: 0.3, friction: 0.9 };
}

// --- marshmallow ------------------------------------------------------------

/** Pressure relaxes directly to equilibrium without the overshoot of jelly.
 * Deform in gravity's frame, so it still pools on the low side if rolled. */
export class Marshmallow {
  private readonly rest: THREE.BufferAttribute;
  private readonly colors: THREE.BufferAttribute;
  private readonly spots: Float32Array;
  private readonly up = new THREE.Vector3();
  private readonly lastUp = new THREE.Vector3();
  private readonly inverse = new THREE.Quaternion();
  private readonly point = new THREE.Vector3();
  private readonly color = new THREE.Color();
  private pressure = 0;
  private stage = -1;
  private lastPressure = -1;

  constructor(private readonly geometry: THREE.BufferGeometry) {
    this.rest = (geometry.attributes.position as THREE.BufferAttribute).clone();
    this.colors = new THREE.BufferAttribute(new Float32Array(this.rest.count * 3), 3);
    geometry.setAttribute('color', this.colors);
    this.spots = Float32Array.from({ length: this.rest.count }, (_, i) => {
      const { x, y, z } = this.point.fromBufferAttribute(this.rest, i);
      return Math.sin(6 * x + 2 * z) * Math.sin(5 * y - z) + 0.45 * Math.cos(15 * x + 11 * y + 17 * z);
    });
    this.step(0, this.inverse, 0);
  }

  press(speed: number): void {
    this.pressure = Math.max(this.pressure, Math.min(0.35, speed / 55));
  }

  step(dt: number, q: THREE.Quaternion, cooked: number): boolean {
    this.pressure *= Math.exp(-dt * 9);
    const lively = this.pressure > 0.002;
    const next = Math.floor(cooked * 64);
    const up = this.up.set(0, 0, 1).applyQuaternion(this.inverse.copy(q).invert());
    if (next === this.stage && Math.abs(this.pressure - this.lastPressure) < 0.002
      && up.distanceToSquared(this.lastUp) < 0.0001) return lively;
    this.lastUp.copy(up);
    this.lastPressure = this.pressure;
    this.stage = next;
    const heat = next / 64;
    // Steam inflates the centre before the sugar shell gives way.
    const puff = THREE.MathUtils.smoothstep(heat, 0, 0.17) * (1 - THREE.MathUtils.smoothstep(heat, 0.18, 0.46));
    const melt = THREE.MathUtils.smoothstep(heat, 0.23, 0.6);
    const ash = THREE.MathUtils.smoothstep(heat, 0.6, 1);
    const p = this.geometry.attributes.position;
    const v = this.point;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(this.rest, i);
      const h = up.dot(v);
      const low = 1 - THREE.MathUtils.smoothstep(h, -0.62, 0.4);
      const spot = this.spots[i];
      const spread = melt * low * (0.67 + 0.21 * spot);
      const width = (1 + 0.18 * puff + spread + 0.42 * this.pressure) * (1 - 0.36 * ash);
      const squash = this.pressure - 0.24 * puff + melt * 0.48 + ash * 0.24;
      const height = h - (h + 0.64) * squash;
      v.multiplyScalar(width).addScaledVector(up, height - h * width);
      p.setXYZ(i, v.x, v.y, v.z);

      // The crust browns first. Pale sugar squeezes out underneath.
      const t = heat * (1 + 0.33 * spot) - spread * 0.38 * (1 - ash);
      this.color.copy(CREAM).lerp(GOLD, THREE.MathUtils.smoothstep(t, 0, 0.28))
        .lerp(CARAMEL, THREE.MathUtils.smoothstep(t, 0.22, 0.48))
        .lerp(BURNT, THREE.MathUtils.smoothstep(t, 0.42, 0.76));
      this.colors.setXYZ(i, this.color.r, this.color.g, this.color.b);
    }
    p.needsUpdate = this.colors.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
    return lively;
  }
}

const CREAM = new THREE.Color('#fff7ed'), GOLD = new THREE.Color('#df8a38');
const CARAMEL = new THREE.Color('#803412'), BURNT = new THREE.Color('#211919');
