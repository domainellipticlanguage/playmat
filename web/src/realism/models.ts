/**
 * Every prop, built in code: no meshes or textures to download. Units are
 * physics units (100 table units; a card is 2.6 wide), z up, with the origin
 * at mid-height.
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { napkin, napkinPaper, type Cloth } from './cloth';
import { Marshmallow, fish, jello, jelloshot, papercup, worm, type Jiggle, type Worm } from './soft';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { buildCat, type CatRig } from './cat';
import { cocaBolas, moxE, redBlast } from './labels';
import { sausage } from './sausage';
import { Dip, chipHalf, dollop, queso, tortilla, type Queso } from './queso';
import { ballNumber, POOL_RADIUS } from './billiards';
import { LIQUIDS, PROPS, servings, type Shape } from './catalog';

/** [radius, height above the base] */
type Profile = [number, number][];

export interface Vessel {
  /** Base and rim heights, relative to the origin. */
  zBase: number;
  zLip: number;
  lipR: number;
  /** Inside radius, for judging how liquid lies when tipped over. */
  r: number;
  /** Highest and lowest the liquid sits when upright. */
  zFull: number;
  zEmpty: number;
  /** How much a full one pours out, in table-units² of puddle. */
  volume: number;
  /** Flow limit: a bottle glugs, a pint dumps. */
  flow: number;
  /** Radius of what actually touches the table. */
  base: number;
  /** Where it meets the table, if that's wider than `r`. */
  foot?: number;
  /** Open at the top, so things can be in it: the floor inside, and how wide
   * it is down there and at its widest. */
  cup?: { z: number; r: number; wall: Profile };
}

export interface Model {
  object: THREE.Group;
  half: number;
  radius: number;
  /** Convex hulls (flat xyz lists) that make up the solid. */
  hulls: Float32Array[];
  /** Extra weight in the base, so glasses stand up. */
  ballast?: { z: number; r: number };
  density: number;
  /** Spread over the hulls, when they don't add up to the right amount. */
  mass?: number;
  /** Rolls: a true sphere, not a hull. */
  ball?: number;
  bounce: number;
  friction: number;
  queso?: Queso;
  dip?: Dip;
  chipTip?: THREE.Mesh;
  cookSausage?: (wear: number, fill: number) => void;
  vessel?: Vessel;
  sealed?: Vessel;
  burnPaper?: (fraction: number) => void;
  nozzle?: THREE.Vector3;
  liquid?: THREE.ShaderMaterial;
  ice?: boolean;
  ashtray?: THREE.InstancedMesh;
  leak?: (damage: number, length: number, fuel: number, shrivelled: number) => void;
  /** Where it's lit, and where its flame or smoke comes from. */
  tip?: THREE.Vector3;
  /** Rotates around the handle hinge. Zero is fully open. */
  blade?: THREE.Group;
  /** The bit that glows when somebody takes a hit. */
  ember?: THREE.MeshStandardMaterial;
  /** Joint: where the paper ends, and burning it back to somewhere. */
  paperwork?: { end: number; burn(to: number): void };
  /** Bong: the smoke in the chamber. */
  chamber?: THREE.MeshBasicMaterial;
  /** Napkin: the sheet, whose vertex colors are what it has soaked up. */
  cloth?: Cloth;
  cat?: CatRig;
  /** The squishy ones' soft parts (see soft.ts). */
  worm?: Worm;
  wobble?: Jiggle;
  mallow?: Marshmallow;
  /** Lighter: what the heat has done to the plastic, 0 to 1. */
  swell?(t: number): void;
  /** Show this much of it left. What's left may be another shape to bump into. */
  bite?(left: number): Float32Array[] | void;
  /** How many bites there are in it, if not three. */
  bites?: number;
  /** A jello shot: whether it's still in there, and how far it has slid out. */
  filled?(left: number, slid: number): void;
  /** Collision groups, if it passes through anything. */
  layer?: number;
  /** Dice: the value on each face and which way that face points. */
  faces?: { value: number; normal: THREE.Vector3; up: THREE.Vector3 }[];
}

const lathe = (p: Profile, half: number, seg = 40) =>
  new THREE.LatheGeometry(p.map(([r, z]) => new THREE.Vector2(r, z - half)), seg).rotateX(Math.PI / 2);

export function ringHull(p: Profile, half: number): Float32Array {
  const out: number[] = [];
  for (const [r, z] of p) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      out.push(Math.cos(a) * r, Math.sin(a) * r, z - half);
    }
  }
  return new Float32Array(out);
}

export const boxHull = (x: number, y: number, z: number) =>
  new Float32Array([-1, 1].flatMap((a) => [-1, 1].flatMap((b) => [-1, 1].flatMap((c) => [a * x, b * y, c * z]))));

export const shifted = (hull: Float32Array, x: number, y: number, z: number) => hull.map((v, i) => v + [x, y, z][i % 3]);

export function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d')!);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Cheap deterministic wobble for lumpy food. */
const lump = (x: number, y: number, z: number, f: number) =>
  Math.sin(x * f + 1.3) * Math.sin(y * f * 1.1 + 4.1) * Math.sin(z * f * 0.9 + 2.2);

function roughen(g: THREE.BufferGeometry, amount: number, freq: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute;
  const n = g.attributes.normal as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const d = amount * (lump(p.getX(i), p.getY(i), p.getZ(i), freq) + 0.5 * lump(p.getZ(i), p.getX(i), p.getY(i), freq * 2.3));
    p.setXYZ(i, p.getX(i) + n.getX(i) * d, p.getY(i) + n.getY(i) * d, p.getZ(i) + n.getZ(i) * d);
  }
  g.computeVertexNormals();
  return g;
}

export const solid = (color: string, roughness = 0.8, extra: THREE.MeshStandardMaterialParameters = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness, ...extra });

const glassMaterial = (color: string, opacity: number) =>
  new THREE.MeshPhysicalMaterial({
    color, opacity, transparent: true, roughness: 0.04, metalness: 0, envMapIntensity: 1.3,
    clearcoat: 1, clearcoatRoughness: 0.03, side: THREE.DoubleSide, depthWrite: false,
  });

export function mesh(g: THREE.BufferGeometry, m: THREE.Material | THREE.Material[], shadow = true): THREE.Mesh {
  const o = new THREE.Mesh(g, m);
  o.castShadow = shadow;
  o.receiveShadow = shadow;
  return o;
}

/**
 * The drink in the glass: a solid the shape of the inside, cut off at a plane
 * that stays (roughly) level while the glass tilts and sloshes. Back faces
 * seen through the cut stand in for the surface.
 */
function liquidMaterial(body: string, foam: string | null): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    // Far side first, then near, when it's see-through.
    forceSinglePass: false,
    uniforms: {
      up: { value: new THREE.Vector3(0, 0, 1) },
      level: { value: 0 },
      body: { value: new THREE.Color(body) },
      foam: { value: new THREE.Color(foam ?? body).multiplyScalar(foam ? 1 : 1.5) },
      head: { value: foam ? 0.42 : 0 },
      /** The head goes as the glass does. */
      froth: { value: 1 },
      /** Water: how see-through, and how hard it's bubbling. */
      solid: { value: 1 }, boil: { value: 0 }, time: { value: 0 },
      /** 1: hardly any head, only islands of it. */
      flat_: { value: 0 },
      /** Carbonation: how much of it shows. `time` is how far it has risen. */
      fizz: { value: 0 },
      /** How wide the glass is where the surface is. */
      rim: { value: 1 },
    },
    vertexShader: `
      uniform vec3 up; uniform float level;
      varying vec3 vP; varying vec3 vN; varying vec3 vO; varying vec3 vEye; varying vec3 vUp; varying float vLevel;
      void main() {
        vO = position;
        vec4 w = modelMatrix * vec4(position, 1.0);
        // The eye and the surface, as the glass sees them.
        vec3 from = modelMatrix[3].xyz;
        vEye = (cameraPosition - from) * mat3(modelMatrix);
        vUp = up * mat3(modelMatrix);
        vLevel = level - dot(from, up);
        vP = w.xyz; vN = mat3(modelMatrix) * normal;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      uniform vec3 up, body, foam; uniform float level, head, froth, solid, boil, time, flat_, fizz, rim;
      varying vec3 vP; varying vec3 vN; varying vec3 vO; varying vec3 vEye; varying vec3 vUp; varying float vLevel;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5); }
      float noise(vec2 p) {
        vec2 i = floor(p), f = smoothstep(0.0, 1.0, fract(p));
        return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + 1.0), f.x), f.y);
      }
      // Round bubbles, so many to a unit: some everywhere, more in patches and
      // more by the glass. Each is a dimple with a glint on it. Too small to
      // see, they fade rather than shimmer.
      float dimples(vec2 at, float scale, vec3 share) {
        vec2 p = at * scale;
        float c = 0.0;
        for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
          vec2 id = floor(p) + vec2(i, j);
          vec2 mid = (id + 0.5) / scale;
          if (hash(id + 91.7) > dot(share, vec3(1.0, noise(mid * 1.9 + 23.0), smoothstep(rim * 0.6, rim, length(mid))))) continue;
          vec2 q = p - id - 0.2 - 0.6 * vec2(hash(id), hash(id + 57.3));
          float size = 0.16 + 0.26 * hash(id + 13.1), d = length(q) / size;
          c += 0.6 * smoothstep(0.5, 0.9, d) * smoothstep(1.15, 0.95, d) + 0.3 * smoothstep(1.0, 0.7, d) - 0.7 * smoothstep(0.4, 0.1, length(q / size - vec2(0.35, 0.35)));
        }
        return c * smoothstep(0.6, 0.2, max(fwidth(p.x), fwidth(p.y)));
      }
      // The top of a full head, at a spot on the surface as the glass sees it.
      vec3 cream(vec2 at) {
        float out_ = smoothstep(rim * 0.6, rim, length(at));
        float soft = noise(at * 1.3 + 3.0) * 0.6 + noise(at * 3.1 + 11.0) * 0.4;
        float patchy = noise(at * 1.9 + 23.0);
        // Creamy, with pinpricks all over; bigger ones gather by the glass.
        float tone = 0.84 + 0.14 * soft + 0.03 * (noise(at * 24.0) - 0.5);
        tone -= 0.13 * dimples(at, 13.0, vec3(0.3, 0.3, 0.0));
        tone -= 0.2 * dimples(at, 5.5, vec3(0.0, 0.25, 0.3));
        // In the shade of the wall, where the drink shows through a little.
        tone *= 1.0 - 0.22 * out_;
        return mix(foam * tone, body, 0.4 * smoothstep(rim - 0.14 - 0.1 * patchy, rim, length(at)));
      }
      void main() {
        float depth = level - dot(vP, up);
        if (depth < 0.0) discard;
        bool top = !gl_FrontFacing;
        float bubbles = sin(vP.x * 31.0) * sin(vP.y * 29.0) * sin(vP.z * 27.0);
        // Under a head of foam there's nothing to see from above.
        bool capped = head > 0.0 && flat_ < 0.5;
        // What's seen through the top is the far wall; the surface is where the
        // line of sight crosses it.
        vec3 sight = vO - vEye;
        vec3 at = vEye + sight * ((vLevel - dot(vEye, vUp)) / dot(sight, vUp));
        vec3 c;
        if (top && capped) c = mix(body * 1.1, cream(at.xy), froth);
        else if (top) {
          vec2 w = vP.xy * 2.3 + 0.7 * sin(vP.yx * 3.1);
          float isle = smoothstep(0.35, 0.8, 0.5 * (sin(w.x * 1.7 + 1.0) * sin(w.y * 1.3) + sin(w.x * 0.9 - w.y * 1.9)) + 0.12 * bubbles);
          c = mix(body * 1.1, foam * (0.86 + 0.05 * bubbles), froth * mix(1.0, isle * 0.75, flat_));
        }
        else {
          vec3 n = normalize(vN);
          vec3 eye = normalize(cameraPosition - vP);
          // The more of it you look through, the deeper the color: most in the
          // middle and at the bottom, least at the sides.
          float through = 0.75 + 0.55 * abs(dot(n.xy, normalize(eye.xy + 1e-4))) + 0.3 * (1.0 - exp(-depth * 0.4));
          vec3 sun = normalize(vec3(0.4, 0.5, 0.8));
          float light = 0.66 + 0.3 * max(dot(n, sun), 0.0) + 0.3 * exp(-depth * 0.6);
          vec3 deep = pow(body, vec3(through)) * light;
          float shine = pow(max(dot(n, normalize(sun + eye)), 0.0), 60.0) * 0.16;
          c = shine + mix(deep, foam * (0.84 + 0.08 * bubbles), froth * (1.0 - smoothstep(head * 0.8, head + 0.001, depth)));
        }
        if (boil > 0.0) {
// Two sizes of bubble, each in its own column at its own pace.
          float b = 0.0;
          for (int k = 0; k < 2; k++) {
            float n = k == 0 ? 4.5 : 8.0;
            vec2 col = floor(vP.xy * n);
            vec2 r = fract(sin(vec2(dot(col, vec2(127.1, 311.7)), dot(col, vec2(269.5, 183.3)) + float(k))) * 43758.5);
            float z = fract(vP.z * n * 0.5 - time * (2.0 + r.x * 2.5) + r.y) - 0.5;
            vec3 q = vec3(fract(vP.xy * n) - 0.5 - (r - 0.5) * 0.45, z);
            b += step(0.35, r.y) * smoothstep(0.3, 0.18, length(q));
          }
          c += boil * 0.4 * min(b, 1.0);
        }
        float bead = 0.0;
        if (fizz > 0.0 && top && !capped) {
          // A collar of fine bubbles around the rim, and a few that come up in
          // the middle, popping as fast as they come.
          float collar = smoothstep(rim - 0.3, rim - 0.04, length(at.xy));
          for (int k = 0; k < 2; k++) {
            float cell = k == 0 ? 0.13 : 0.085;
            vec2 p = at.xy / cell;
            for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
              vec2 id = floor(p) + vec2(i, j);
              float r = fract(sin(dot(id, vec2(127.1, 311.7)) + float(k)) * 43758.5);
              float t = time * (0.5 + r) + r * 9.0;
              vec3 o = fract(sin(vec3(dot(id, vec2(269.5, 183.3)), dot(id, vec2(113.5, 271.9)), dot(id, vec2(71.7, 419.2))) + floor(t) * 1.7) * 43758.5);
              float size = 0.13 + 0.1 * o.x;
              bead += step(o.z, mix(0.05, 0.6, collar)) * smoothstep(size, size * 0.4, distance(p, id + o.xy)) * (1.0 - fract(t) * 0.5);
            }
          }
          c += 0.4 * min(bead, 1.0) * fizz;
        } else if (fizz > 0.0 && !top && depth > head * froth * (1.0 - flat_)) {
          // Angle and height say where on the side it is, but nothing about where
          // on the floor of the glass: there it's specks on a plain grid.
          bool ground = abs(normalize(cross(dFdx(vO), dFdy(vO))).z) > 0.8;
          // Strings of specks, each from its own spot on the glass.
          float r = length(vO.xy);
          float turn = (atan(vO.y, vO.x) + 3.14159) / 6.28319;
          float col = turn * 30.0;
          vec3 o = fract(sin(vec3(1.0, 2.0, 3.0) * (floor(col) * 12.9898 + 4.1)) * 43758.5);
          float z = vO.z * 3.4 - time * (1.5 + o.x * 1.3) + o.y * 7.0;
          float one = fract(sin(floor(z) * 78.233 + o.x * 37.7) * 43758.5);
          vec2 q = vec2((fract(col) - 0.5 - (o.z - 0.5) * 0.6) * 6.28319 * r / 30.0 + 0.012 * sin(z * 2.0), (fract(z) - 0.5 - (one - 0.5) * 0.6) / 3.4);
          float size = 0.028 + 0.016 * one;
          bead = ground ? 0.0 : step(o.y, 0.42) * step(0.2, one) * smoothstep(size, size * 0.4, length(q));
          // And some that only sit there.
          vec2 g = ground ? vO.xy * 4.5 + 50.0 : vec2(turn * 44.0, vO.z * 4.5);
          vec2 s = fract(sin(vec2(dot(floor(g), vec2(127.1, 311.7)), dot(floor(g), vec2(269.5, 183.3)))) * 43758.5);
          q = (fract(g) - 0.5 - (s - 0.5) * 0.6) * vec2(ground ? 1.0 / 4.5 : 6.28319 * r / 44.0, 1.0 / 4.5);
          bead += step(fract(s.x * 17.3 + s.y), 0.16) * smoothstep(0.024, 0.01, length(q)) * 0.7;
          bead = min(bead, 1.0) * fizz;
          c += 0.42 * bead;
        }
        gl_FragColor = vec4(c, min(1.0, solid + bead * 0.3));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

const PROFILES: Record<'bottle' | 'nip' | 'gin' | 'spritzer' | 'soda' | 'shot' | 'can' | 'pint' | 'stein' | 'tumbler' | 'wine' | 'solo' | 'bong', { out: Profile; hulls: [number, number][]; inner: Profile }> = {
  nip: {
    out: [[0, 0.09], [0.59, 0], [0.68, 0.12], [0.68, 1.94], [0.64, 2.1], [0.37, 2.36], [0.32, 2.5], [0.32, 3.2], [0.36, 3.22], [0.36, 3.34], [0.26, 3.34]],
    hulls: [[0, 6], [5, 11]],
    inner: [[0, 0.16], [0.6, 0.16], [0.6, 1.94], [0.56, 2.06], [0.26, 2.36], [0.25, 3.3], [0, 3.3]],
  },
  bottle: {
    out: [[0, 0.12], [1.05, 0], [1.12, 0.06], [1.15, 0.25], [1.15, 4.3], [1.05, 4.9], [0.72, 5.5], [0.5, 6.1], [0.44, 7.2], [0.52, 7.24], [0.52, 7.5], [0.46, 7.6], [0.38, 7.6]],
    hulls: [[0, 6], [5, 13]],
    inner: [[0, 0.22], [1.0, 0.22], [1.07, 0.4], [1.07, 4.3], [0.97, 4.85], [0.64, 5.45], [0.42, 6.1], [0.37, 7.5], [0, 7.5]],
  },
  // Stout, square in the shoulder, short in the neck.
  gin: {
    out: [[0, 0.14], [1.3, 0], [1.42, 0.08], [1.46, 0.3], [1.46, 4.5], [1.38, 4.85], [1.1, 5.1], [0.62, 5.3], [0.5, 5.55], [0.48, 6.5], [0.6, 6.55], [0.6, 6.9], [0.52, 6.98], [0.4, 6.98]],
    hulls: [[0, 8], [7, 14]],
    inner: [[0, 0.45], [1.24, 0.45], [1.34, 0.62], [1.34, 4.45], [1.26, 4.75], [1.0, 4.98], [0.52, 5.2], [0.4, 5.55], [0.38, 6.9], [0, 6.9]],
  },
  spritzer: {
    out: [[0, 0.16], [1.16, 0], [1.32, 0.12], [1.38, 0.38], [1.38, 4.46], [1.32, 4.86], [1.15, 5.19], [0.85, 5.46], [0.55, 5.6], [0.48, 5.8], [0.48, 6.15], [0.37, 6.15]],
    hulls: [[0, 9], [8, 12]],
    inner: [[0, 0.36], [1.15, 0.36], [1.25, 0.5], [1.25, 4.46], [1.18, 4.8], [1.0, 5.12], [0.4, 5.5], [0.34, 6], [0, 6]],
  },
  // Plastic: ribbed at the foot, pinched in for the label, threads at the top.
  soda: {
    out: [[0, 0.2], [0.75, 0], [1.05, 0.15], [1.2, 0.5], [1.1, 0.72], [1.2, 0.95], [1.2, 1.55], [1.12, 1.7], [1.12, 3.9], [1.22, 4.1], [1.15, 4.8], [0.8, 5.7], [0.48, 6.3], [0.46, 6.6], [0.57, 6.65], [0.57, 6.78], [0.45, 6.82], [0.45, 7.2], [0.36, 7.2]],
    hulls: [[0, 11], [10, 19]],
    inner: [[0, 0.25], [1, 0.3], [1.12, 0.6], [1.05, 1.7], [1.05, 3.9], [1.14, 4.1], [1.07, 4.8], [0.72, 5.7], [0.4, 6.3], [0.36, 7.1], [0, 7.1]],
  },
  can: {
    out: [[0, 0.2], [0.85, 0.15], [0.98, 0], [1.25, 0.35], [1.25, 4.3], [1.02, 4.65], [1.04, 4.75], [0.98, 4.72], [0.94, 4.6], [0, 4.6]],
    hulls: [[0, 10]],
    inner: [[0, 0.3], [1, 0.3], [1, 4.5], [0, 4.5]],
  },
  pint: {
    out: [[0, 0.02], [1.1, 0], [1.2, 0.1], [1.32, 2.6], [1.62, 3.9], [1.66, 4.4], [1.6, 5.5], [1.54, 5.5]],
    hulls: [[0, 8]],
    inner: [[0, 0.32], [1.1, 0.32], [1.22, 2.6], [1.52, 3.9], [1.56, 4.4], [1.5, 5.5], [0, 5.5]],
  },
  stein: {
    out: [[0, 0.05], [1.5, 0], [1.68, 0.15], [1.6, 0.5], [1.55, 4.6], [1.62, 4.8], [1.52, 4.85]],
    hulls: [[0, 7]],
    inner: [[0, 0.45], [1.42, 0.45], [1.44, 4.8], [0, 4.8]],
  },
  tumbler: {
    out: [[0, 0.05], [1.28, 0], [1.4, 0.12], [1.46, 1.2], [1.52, 3.0], [1.43, 3.02]],
    hulls: [[0, 6]],
    inner: [[0, 0.5], [1.26, 0.5], [1.34, 1.2], [1.39, 2.95], [0, 2.95]],
  },
  shot: {
    out: [[0, 0.05], [0.6, 0], [0.68, 0.08], [0.74, 0.9], [0.86, 1.95], [0.79, 1.97]],
    hulls: [[0, 6]],
    inner: [[0, 0.5], [0.58, 0.5], [0.66, 0.95], [0.78, 1.92], [0, 1.92]],
  },
  wine: {
    out: [[0, 0.08], [1.25, 0], [1.25, 0.06], [0.3, 0.2], [0.12, 0.5], [0.11, 2.7], [0.4, 3.0], [1.15, 3.6], [1.45, 4.5], [1.35, 5.6], [1.12, 6.6], [1.08, 6.6]],
    hulls: [[0, 3], [3, 7], [6, 12]],
    inner: [[0, 2.95], [0.4, 3.08], [1.1, 3.66], [1.39, 4.5], [1.29, 5.6], [1.06, 6.6], [0, 6.6]],
  },
  // Stepped in twice on the way down, to grip.
  solo: {
    out: [[0, 0.14], [1.06, 0.14], [1.1, 0], [1.18, 0.06], [1.3, 1.5], [1.36, 1.56], [1.46, 2.9], [1.52, 2.96], [1.66, 4.7], [1.76, 4.74], [1.76, 4.86], [1.66, 4.88]],
    hulls: [[0, 12]],
    inner: [[0, 0.2], [1.04, 0.2], [1.2, 1.5], [1.36, 2.9], [1.56, 4.8], [0, 4.8]],
  },
  bong: {
    out: [[0, 0.05], [1.5, 0], [1.62, 0.14], [1.56, 0.6], [0.86, 3.0], [0.6, 3.7], [0.6, 8.0], [0.74, 8.12], [0.74, 8.3], [0.6, 8.35]],
    hulls: [[0, 6], [5, 10]],
    inner: [[0, 0.2], [1.42, 0.2], [1.46, 0.6], [0.76, 3.0], [0.5, 3.7], [0.5, 8.2], [0, 8.2]],
  },
};

function label(brand: [string, string], paper: string, ink: string): THREE.CanvasTexture {
  const electric = brand[1] === 'ENERGY';
  const soda = ['ORANGE', 'LEMON-LIME'].includes(brand[1]);
  // Print once, wrap twice. Centre a panel over the cylinder seam.
  const art = canvasTexture(512, 384, (g) => {
    g.fillStyle = paper;
    g.fillRect(0, 0, 512, 384);
    g.translate(256, 192);
    g.textAlign = 'center';
    g.fillStyle = ink;
    if (brand[0] === 'Mox-E') return moxE(g, brand, ink);
    if (brand[0] === 'Coca-Bolas') return cocaBolas(g, brand[0], ink);
    if (brand[0] === 'Red Ale-mental Blast') return redBlast(g, brand[0], ink);
    if (electric) {
      g.transform(1, -0.09, -0.17, 1, 0, 0);
      for (let i = -1; i <= 1; i++) {
        g.save();
        g.translate(i * 78, 0);
        g.fill(new Path2D('M-24 -205 L33 -210 L-3 -101 L24 -109 L-38 175 L-20 -60 L-46 -51 Z'));
        g.restore();
      }
      g.font = 'italic 1000 104px Impact, sans-serif';
      g.lineWidth = 16;
      g.strokeStyle = paper;
      for (const [i, word] of brand[0].split(' ').entries()) {
        g.strokeText(word.toUpperCase(), 0, -13 + i * 91, 425);
        g.fillStyle = i ? ink : '#faf8ed';
        g.fillText(word.toUpperCase(), 0, -13 + i * 91, 425);
      }
    } else if (brand[0] === 'Bitterblossom') {
      // A faerie silhouetted against a violet moon.
      const halo = g.createRadialGradient(0, -82, 8, 0, -82, 194);
      halo.addColorStop(0, '#8233b5');
      halo.addColorStop(1, paper);
      g.fillStyle = halo;
      g.fillRect(-256, -192, 512, 384);
      g.fillStyle = ink;
      g.beginPath();
      g.arc(0, -94, 66, 0, 2 * Math.PI);
      g.fill();
      for (const side of [-1, 1]) {
        g.save();
        g.scale(side, 1);
        g.fillStyle = '#b678ed';
        g.fillRect(-256, 178, 512, 4);
        g.fillRect(-256, -182, 512, 4);
        g.fillRect(78, 119, 154, 3);
        for (const [x, y] of [[75, -139], [176, -75], [209, -121], [137, -32]]) {
          g.fill(new Path2D(`M${x} ${y - 13} l4 10 8 3 -8 3 -4 10 -4 -10 -8 -3 8 -3Z`));
        }
        g.lineWidth = 4;
        g.strokeStyle = '#deb1ff';
        g.fillStyle = '#852ccb';
        const wings = new Path2D('M6 -80 Q62 -138 163 -148 Q130 -76 54 -77 Q96 -75 103 -28 Q48 -27 6 -80Z');
        g.fill(wings);
        g.stroke(wings);
        g.stroke(new Path2D('M12 -80 Q80 -98 153 -143 M28 -74 Q72 -63 93 -34'));
        g.restore();
      }
      g.fillStyle = paper;
      g.beginPath();
      g.arc(0, -108, 15, 0, 2 * Math.PI);
      g.fill();
      g.fill(new Path2D('M-14 -110 Q-37 -145 -7 -126 L4 -115 M-6 -98 L-13 -85 -44 -62 -12 -74 -9 -62 -32 -37 -7 -44 5 -7 8 -45 30 -37 9 -64 13 -79 35 -95 45 -125 28 -101 5 -93Z'));
      g.fillStyle = ink;
      g.font = 'bold italic 81px Georgia, serif';
      g.fillText(brand[0], 0, 63, 352);
      g.font = 'bold 54px Georgia, serif';
      g.fillText(brand[1].split('').join(' '), 0, 139, 126);
      return;
    } else if (brand[0] === 'Syr Ginger’s') {
      const gold = '#c08a26';
      for (const y of [-187, 167]) {
        g.fillStyle = gold;
        g.fillRect(-256, y, 512, 20);
      }
      g.fill(new Path2D('M-69 -126 L-30 -96 L0 -144 L30 -96 L69 -126 L51 -67 L-51 -67 Z'));
      g.fillStyle = '#a02228';
      g.fill(new Path2D('M0 -117 L10 -96 L0 -78 L-10 -96 Z'));
      g.font = 'italic 900 100px Georgia, serif';
      g.fillText(brand[0], 0, 34, 460);
      g.fillStyle = ink;
      g.font = '900 76px Georgia, serif';
      g.fillText('A L E', 0, 123);
      return;
    } else if (soda) {
      g.globalAlpha = 0.26;
      for (let i = 0; i < 24; i++) {
        g.rotate(Math.PI / 12);
        g.fill(new Path2D('M0 0 L-8 -340 L25 -340 Z'));
      }
      g.globalAlpha = 1;
      if (brand[0] === 'Lime Walk') g.translate(0, -21);
      g.rotate(-0.12);
      g.beginPath();
      g.ellipse(0, -15, 224, 112, 0, 0, 7);
      g.fill();
      g.fillStyle = paper;
      if (brand[0] === 'Lime Walk') {
        g.font = 'italic 900 104px Georgia, serif';
        const [top, bottom] = brand[0].split(' ');
        g.fillText(top, 0, -28, 265);
        g.fillText(bottom, 0, 53, 285);
      } else {
        g.font = 'italic 900 166px Georgia, serif';
        g.fillText(brand[0], 0, 30, 390);
      }
      g.rotate(0.12);
    } else {
      const gold = '#ba8536';
      for (const y of [-182, 166]) {
        g.fillStyle = ink;
        g.fillRect(-256, y, 512, 16);
        g.fillStyle = gold;
        g.fillRect(-256, y < 0 ? y + 20 : y - 8, 512, 4);
      }
      // A woodcut mountain seal above the name.
      g.fillStyle = gold;
      g.beginPath();
      g.arc(0, -96, 52, 0, 7);
      g.fill();
      g.fillStyle = ink;
      g.fill(new Path2D('M-128 -47 L-61 -103 L-42 -87 L-4 -134 L35 -87 L53 -108 L127 -47 Z'));
      g.fillStyle = paper;
      g.fill(new Path2D('M-30 -95 L-4 -127 L18 -98 L2 -106 L-6 -91 L-12 -105 Z'));
      g.font = 'italic 900 112px Georgia, serif';
      g.fillStyle = ink;
      g.fillText(brand[0], 0, 44, 452);
      g.font = '700 54px Georgia, serif';
      g.fillText(brand[1], 0, 103, 380);
      g.font = 'bold 23px Georgia, serif';
      g.fillText('DRINK RESPONSIBLY  •  BLOCK POORLY', 0, 143, 419);
      return;
    }
    g.fillStyle = ink;
    g.font = '900 38px sans-serif';
    g.fillText(brand[1].split('').join(' '), 0, 150, 394);
    if (brand[0] === 'Lime Walk') {
      g.font = 'bold italic 29px Georgia, serif';
      g.fillStyle = '#fffde3';
      g.fillText('Take an extra sip after this one.', 0, 189, 345);
    }
  });
  art.wrapS = THREE.RepeatWrapping;
  art.repeat.x = 2;
  art.offset.x = 0.5;
  return art;
}

// Stamp the groove, opening, rivet and pull tab into one small lid texture.
function canLid() {
  return canvasTexture(256, 256, (g) => {
    const metal = g.createLinearGradient(0, 40, 256, 200);
    ['#777d82', '#f1efea', '#a6a8aa', '#d3d4d6', '#737982'].forEach((c, i) => metal.addColorStop(i / 4, c));
    g.fillStyle = metal;
    g.fillRect(0, 0, 256, 256);
    const oval = (y: number, w: number, h: number, fill: string | CanvasGradient, edge: string) => {
      g.beginPath();
      g.ellipse(128, y, w, h, 0, 0, 7);
      g.fillStyle = fill;
      g.fill();
      g.strokeStyle = edge;
      g.lineWidth = 4;
      g.stroke();
    };
    oval(128, 120, 120, metal, '#646669');
    oval(128, 115, 115, metal, '#eeeeeb');
    oval(69, 50, 41, '#111114', '#e3e4e5');
    g.shadowColor = '#22252a';
    g.shadowBlur = 6;
    g.shadowOffsetY = 5;
    g.beginPath();
    g.roundRect(92, 90, 72, 129, 32);
    g.fillStyle = metal;
    g.fill();
    g.shadowColor = 'transparent';
    g.strokeStyle = '#f5f6f7';
    g.stroke();
    oval(178, 24, 26, '#777b80', '#55565a');
    oval(124, 15, 15, metal, '#696a6f');
  });
}

/** The insides of the open ones, roughly: what things rattle around in. */
const CUPS: Partial<Record<Shape, Profile>> = {
  pint: [[1.08, 0.32], [1.48, 3.9], [1.47, 5.5]],
  stein: [[1.4, 0.45], [1.42, 4.8]],
  solo: [[1.03, 0.2], [1.56, 4.86]],
  tumbler: [[1.24, 0.5], [1.37, 2.98]],
  shot: [[0.57, 0.5], [0.77, 1.94]],
  wine: [[0.4, 3.08], [1.36, 4.5], [1.05, 6.6]],
};

/** A glass isn't a lump: walls, in staves like a barrel's, and a solid base. */
export function hollow(out: Profile, cup: Profile, half: number): Float32Array[] {
  const outer = (z: number): number => {
    const rim = out.filter(([r]) => r > 0.3);
    for (let i = 1; i < rim.length; i++) {
      const [[r0, z0], [r1, z1]] = [rim[i - 1], rim[i]];
      if (z >= z0 && z <= z1 && z1 > z0) return r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
    }
    return rim[rim.length - 1][0];
  };
  const staves = 14;
  const hulls: Float32Array[] = [];
  for (let k = 1; k < cup.length; k++) {
    for (let i = 0; i < staves; i++) {
      const pts: number[] = [];
      for (const a of [i, i + 1].map((n) => (n / staves) * Math.PI * 2)) {
        for (const [r, z] of [cup[k - 1], cup[k]]) {
          for (const at of [r, Math.max(r + 0.06, outer(z))]) pts.push(Math.cos(a) * at, Math.sin(a) * at, z - half);
        }
      }
      hulls.push(new Float32Array(pts));
    }
  }
  return hulls;
}

/**
 * Ice is nearly all reflection, and an ordinary transparent material fades its
 * reflections along with the rest of it. So this works them out itself: a
 * window's light in each slightly rounded face, the far edges seen through it,
 * and the white that's frozen into the middle.
 */
const iceMaterial = () =>
  new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, premultipliedAlpha: true,
    blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    uniforms: { seed: { value: Math.random() * 10 } },
    vertexShader: `
      varying vec3 vO, vN, vE; varying mat3 vTurn;
      void main() {
        vO = position; vN = normal;
        vec4 w = modelMatrix * vec4(position, 1.0);
        vE = (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz - position;
        vTurn = mat3(normalize(modelMatrix[0].xyz), normalize(modelMatrix[1].xyz), normalize(modelMatrix[2].xyz));
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: `
      varying vec3 vO, vN, vE; varying mat3 vTurn; uniform float seed;
      float lumps(vec3 p) {
        p = p * 5.0 + seed;
        return 0.5 + 0.25 * sin(p.x + 1.7 * sin(p.y * 1.3)) * sin(p.y * 1.1 + 1.3 * sin(p.z)) + 0.25 * sin(p.z * 1.7 + 1.5 * sin(p.x * 1.9 + p.y));
      }
      float box(vec2 p, vec2 size, float soft) {
        vec2 d = smoothstep(size + soft, size - soft, abs(p));
        return d.x * d.y;
      }
      void main() {
        vec3 flat_ = normalize(vN);
        // Melting rounds each face off and leaves it a little uneven.
        vec3 n = normalize(flat_ + 0.75 * (vO - flat_ * dot(vO, flat_))
          + 0.035 * sin(vO.yzx * 11.0 + seed) + 0.012 * sin(vO.zxy * 23.0 + seed * 2.0));
        vec3 eye = normalize(vE);
        float facing = max(dot(n, eye), 0.0);
        float fresnel = 0.05 + 0.95 * pow(1.0 - facing, 3.5);

        // What it mirrors: a bright window up where the sun comes from, some bounce
        // from the other side, and a dim room.
        vec3 r = vTurn * reflect(-eye, n);
        vec2 p = r.xy / max(r.z, 0.15) - vec2(0.3, 0.42);
        float pane = r.z > 0.0 ? box(p, vec2(0.2, 0.4), 0.14) : 0.0;
        float bounce = r.z > 0.0 ? box(p + vec2(0.95, 1.05), vec2(0.4, 0.22), 0.2) : 0.0;
        float shine = 0.6 * pane + 0.22 * bounce + fresnel * (0.3 + 0.35 * max(r.z, 0.0));

        // The bevels catch it, most of all on the bright side.
        float bevel = smoothstep(0.02, 0.3, 1.0 - max(abs(flat_.x), max(abs(flat_.y), abs(flat_.z))));
        shine += bevel * (0.14 + 0.5 * pow(max(dot(vTurn * flat_, normalize(vec3(0.24, 0.35, 0.6))), 0.0), 3.0));

        // Look in: bent on the way, and out through the far side.
        vec3 d = refract(-eye, n, 0.76);
        vec3 out_ = abs(sign(d) * 0.43 - vO) / (abs(d) + 1e-4);
        vec3 far = abs(vO + d * min(out_.x, min(out_.y, out_.z)));
        float second = far.x + far.y + far.z - max(far.x, max(far.y, far.z)) - min(far.x, min(far.y, far.z));
        float edges = smoothstep(0.35, 0.41, second) * (1.0 - bevel);

        // Air, frozen in: thickest in the middle, with a flaw or two across it.
        vec3 in_ = vO + d * 0.36;
        float core = smoothstep(0.42, 0.08, length(in_));
        float cloud = core * smoothstep(0.35, 0.85, lumps(in_));
        float flaw = core * smoothstep(0.05, 0.0, abs(lumps(in_.zxy * 0.8 + 3.0) - 0.52)) * 0.5;

        float white = 0.4 * cloud + 0.3 * flaw + 0.2 * edges;
        float body = 0.1 + 0.16 * fresnel;
        vec3 c = vec3(0.62, 0.83, 0.93) * body + vec3(0.88, 0.96, 1.0) * white + vec3(1.0, 0.99, 0.96) * shine;
        float a = clamp(body + white + shine, 0.0, 1.0);
        gl_FragColor = vec4(min(c, vec3(a)), a);
      }`,
  });

function iceCube(): Model {
  const object = new THREE.Group();
  const ice = mesh(new RoundedBoxGeometry(0.86, 0.86, 0.86, 4, 0.13), iceMaterial(), false);
  ice.renderOrder = 2;
  object.add(ice);
  return { object, ice: true, half: 0.43, radius: 0.75, hulls: [], density: 0.5, bounce: 0.14, friction: 0.16 };
}

// Pressurized soda siphon. The spout ends on the same downward slope as the jet.
function siphon(object: THREE.Group, half: number): THREE.Vector3 {
  const metal = solid('#cde3e7', 0.22, { metalness: 0.78 });
  const enamel = solid('#075560', 0.28, { metalness: 0.35 });
  const brass = solid('#eab960', 0.3, { metalness: 0.62 });
  const tip = new THREE.Vector3(1.96, 0, 6.4 - half);
  const spout = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.28, 0, 6.65 - half), new THREE.Vector3(1.17, 0, 6.74 - half),
    new THREE.Vector3(1.61, 0, 6.6 - half), tip,
  ]);
  object.add(
    mesh(lathe([[0, 5.68], [0.57, 5.68], [0.57, 5.94], [0.45, 6.04], [0.45, 6.89], [0.33, 7.04], [0, 7.04]], half, 24), metal),
    mesh(lathe([[0.455, 6.14], [0.49, 6.19], [0.49, 6.8], [0.455, 6.87]], half, 24), enamel),
    mesh(new THREE.TubeGeometry(spout, 12, 0.15, 10, false), metal),
    mesh(new THREE.CircleGeometry(0.145, 12).rotateY(2.09).translate(tip.x, 0, tip.z), enamel),
    mesh(new RoundedBoxGeometry(1.88, 0.36, 0.19, 2, 0.08).rotateY(-0.18).translate(-0.76, 0, 7.12 - half), brass),
    mesh(new THREE.CylinderGeometry(0.066, 0.066, 5.36, 10).rotateX(Math.PI / 2).translate(0, 0, 3.22 - half), metal),
  );
  const wrap = mesh(new THREE.CylinderGeometry(1.393, 1.393, 1.75, 40, 1, true)
    .rotateX(Math.PI / 2).translate(0, 0, 2.46 - half), solid('#ffffff', 0.42, { map: label(['Cascade', 'CLUB SODA'], '#fff4cf', '#00676f') }));
  wrap.renderOrder = 4;
  object.add(wrap);
  return tip;
}

// The ceramic prize shares the glass stein's interior so it can still catch
// ice, pour, and take a ping pong ball. Only the outside is thrown differently.
const stoneware: Profile = [
  [0, 0.06], [1.55, 0], [1.72, 0.03], [1.79, 0.1], [1.79, 0.18], [1.73, 0.26],
  [1.7, 0.34], [1.71, 0.5], [1.59, 4.31], [1.57, 4.48], [1.61, 4.6],
  [1.66, 4.7], [1.65, 4.79], [1.58, 4.85], [1.5, 4.85], [1.46, 4.8],
];

function honorsStein(object: THREE.Group, half: number) {
  const glaze = canvasTexture(512, 512, g => {
    g.fillStyle = '#124453';
    g.fillRect(0, 0, 512, 512);
    for (let i = 0; i < 16000; i++) {
      const x = i * 173.231 % 512, y = Math.abs(Math.sin(i * 12.31) * 35841) % 512;
      const size = i < 700 ? 5 : i < 3200 ? 2 : 0.9;
      g.fillStyle = i % 3 ? '#04183038' : '#77c2b642';
      g.beginPath();
      g.ellipse(x, y, size, size * (i % 5 + 1) / 3, i, 0, 2 * Math.PI);
      g.fill();
    }
  });
  const teal = solid('#ffffff', 0.22, { map: glaze, envMapIntensity: 0.56 });
  const lip = solid('#654732', 0.25);
  const body = lathe([...stoneware, [1.47, 0.43], [0, 0.43]], half, 80);
  object.add(mesh(body, teal));
  for (const [r, z] of [[1.573, 4.83], [1.762, 0.08]]) {
    object.add(mesh(new THREE.TorusGeometry(r, 0.035, 10, 80).translate(0, 0, z - half), lip));
  }
  const handle = new THREE.CatmullRomCurve3([
    [1.68, 4.02], [2.19, 4.29], [2.71, 4.13], [2.86, 3.56],
    [2.67, 2.83], [2.22, 1.86], [1.87, 1.02], [1.73, 0.69],
  ].map(([x, z]) => new THREE.Vector3(x, 0, z - half)));
  object.add(mesh(new THREE.TubeGeometry(handle, 54, 0.19, 16), teal));
  for (const [x, z] of [[1.68, 4], [1.76, 0.7]]) {
    object.add(mesh(new THREE.SphereGeometry(0.26, 20, 14).scale(0.74, 1.18, 1.28).translate(x, 0, z - half), teal));
  }

  const plaque = canvasTexture(512, 640, g => {
    const clay = g.createLinearGradient(0, 0, 512, 640);
    clay.addColorStop(0, '#edbd81');
    clay.addColorStop(0.5, '#be7f48');
    clay.addColorStop(1, '#f5c383');
    g.fillStyle = clay;
    g.fillRect(0, 0, 512, 640);
    for (let i = 0; i < 35000; i++) {
      g.fillStyle = i % 2 ? '#56270e23' : '#fff5be31';
      g.fillRect((i * 67.58) % 512, (i * i * 0.7143) % 640, 2, 2);
    }
    const ink = '#4e2919';
    g.strokeStyle = g.fillStyle = ink;
    g.shadowColor = '#ffdfa1';
    g.shadowOffsetY = 3;
    g.lineWidth = 9;
    g.strokeRect(16, 16, 480, 608);
    g.lineWidth = 3;
    g.strokeRect(29, 29, 454, 582);
    g.textAlign = 'center';
    const type = (s: string, size: number, y: number) => {
      g.font = 'bold ' + size + 'px Georgia, serif';
      g.fillText(s, 256, y, 422);
    };
    type('THE UNIVERSITY OF', 36, 86);
    type('MAINE', 119, 190);
    type('P H A S E', 56, 251);
    type('✦  Honors  ✦', 55, 322);
    // Gilt pages and a dark, debossed spine.
    for (const side of [-1, 1]) {
      g.save();
      g.translate(256, 0);
      g.scale(side, 1);
      g.fill(new Path2D('M0 485 Q62 454 148 477 L148 364 L126 364 L126 347 Q60 330 0 357 Z'));
      g.fillStyle = '#ffdb93';
      g.fill(new Path2D('M6 456 Q67 425 118 445 L118 356 Q66 339 6 366 Z'));
      g.strokeStyle = '#976038';
      for (let y = 378; y <= 434; y += 14) {
        g.beginPath();
        g.moveTo(19, y);
        g.quadraticCurveTo(65, y - 19, 105, y - 11);
        g.stroke();
      }
      g.restore();
    }
    type('—  ∞  —', 71, 545);
    type('PLANESWALKER', 37, 592);
  });
  // A raised clay tablet curved to match the taper, on both faces.
  for (const angle of [0, Math.PI]) {
    const panel = (r: number, height: number, arc: number) => new THREE.CylinderGeometry(
      r, r + 0.11, height, 48, 1, true, angle - arc / 2, arc
    ).rotateX(Math.PI / 2);
    object.add(mesh(panel(1.635, 3.68, 1.69), lip));
    object.add(mesh(panel(1.65, 3.58, 1.63), solid('#ffffff', 0.62, { map: plaque, emissiveMap: plaque, emissive: '#ffffff', emissiveIntensity: 0.16 })));
  }
}

function vessel(shape: keyof typeof PROFILES, kind: string): Model {
  const spec = PROPS[kind];
  const { hulls, inner } = PROFILES[shape];
  const out = kind === 'honors' ? stoneware : PROFILES[shape].out;
  const h = shape === 'spritzer' ? 7.3 : Math.max(...out.map((p) => p[1]));
  const half = h / 2;
  const object = new THREE.Group();
  const liquid = LIQUIDS[spec.liquid!];

  let nozzle: THREE.Vector3 | undefined;
  let liquidMat: THREE.ShaderMaterial | undefined;
  if (shape !== 'can') {
    // Through colored glass, beer is mostly the color of the glass.
    const tint = (c: string) => (spec.glass ? `#${new THREE.Color(c).lerp(new THREE.Color(spec.glass), 0.78).getHexString()}` : c);
    liquidMat = liquidMaterial(tint(liquid.body), liquid.foam && tint(liquid.foam));
    if (CUPS[shape] || shape === 'bong' || kind === 'clubsoda' || shape === 'gin') {
      liquidMat.transparent = true;
      liquidMat.depthWrite = false;
      liquidMat.uniforms.solid.value = shape === 'tumbler' ? 0.93 : 0.55;
    }
    // From a keg, into plastic: you look down on beer, not on a head.
    if (shape === 'solo') liquidMat.uniforms.flat_.value = 1;
    const { rim } = liquidMat.uniforms;
    liquidMat.userData.widen = (z: number) => {
      const i = Math.max(1, inner.findIndex((p, n) => n > 0 && p[1] - half >= z));
      const [[r0, z0], [r1, z1]] = [inner[i - 1], inner[i]];
      rim.value = z1 > z0 ? r0 + (r1 - r0) * THREE.MathUtils.clamp((z + half - z0) / (z1 - z0), 0, 1) : r0;
    };
    object.add(mesh(lathe(inner, half), liquidMat, false));
  }

  if (shape === 'can') {
    const art = label(spec.brand!, ...(spec.paint ?? (['#a3201c', '#f3dfb4'] as const)));
    object.add(mesh(lathe(out, half), solid('#8d9195', 0.55, { metalness: 0.75, envMapIntensity: 0.45 })));
    object.add(mesh(new THREE.CylinderGeometry(1.262, 1.262, 3.9, 40, 1, true).rotateX(Math.PI / 2).translate(0, 0, 2.33 - half), solid('#ffffff', 0.35, { map: art, metalness: 0.35 })));
    object.add(mesh(new THREE.CircleGeometry(0.948, 40).translate(0, 0, 4.615 - half), solid('#ffffff', 0.37, { map: canLid(), metalness: 0.42 }), false));
  } else if (kind === 'honors') {
    honorsStein(object, half);
  } else if (shape === 'solo') {
    const inside: Profile = [[0, 0.17], ...inner.slice(1, -1).map(([r, z]): [number, number] => [r + 0.03, z])];
    object.add(mesh(lathe([[1.59, 4.8], [1.63, 4.9], [1.74, 4.91], [1.77, 4.84]], half, 48), solid('#fffbf0', 0.28, { side: THREE.DoubleSide })));
    object.add(mesh(lathe(out, half, 48), solid('#b3111a', 0.38, { side: THREE.DoubleSide })));
    object.add(mesh(lathe(inside, half, 48), solid('#efede8', 0.5, { side: THREE.DoubleSide })));
  } else {
    const glass = glassMaterial(spec.glass ?? '#e8f2f5', shape === 'spritzer' ? 0.28 : shape === 'gin' ? 0.3 : spec.glass ? 0.62 : shape === 'tumbler' ? 0.08 : 0.2);
    const body = mesh(lathe(out, half, 48), glass);
    body.renderOrder = 3;
    body.receiveShadow = false;
    object.add(body);
    if (shape === 'nip') {
      const art = canvasTexture(512, 384, g => {
        g.fillStyle = '#ffda79';
        g.fillRect(0, 0, 512, 384);
        g.strokeStyle = '#8a1c0c';
        g.lineWidth = 10;
        g.strokeRect(9, 9, 494, 366);
        g.textAlign = 'center';
        g.fillStyle = '#27120c';
        g.font = 'bold 78px Georgia';
        g.fillText('FIREBALL', 256, 95, 445);
        g.fillStyle = '#bd250e';
        g.fill(new Path2D('M130 260 Q180 218 142 145 Q205 202 201 122 Q235 182 300 170 Q377 158 373 232 Q354 307 275 275 Q192 238 130 260'));
        g.fillStyle = '#ffb229';
        g.beginPath();
        g.arc(304, 222, 43, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#441c09';
        g.font = 'bold 48px Georgia';
        g.fillText('X', 304, 238);
        g.font = 'bold 28px Georgia';
        g.fillText('SORCERY  •  CINNAMON  •  50 mL', 256, 340, 432);
      });
      art.wrapS = THREE.RepeatWrapping;
      art.repeat.x = 2;
      const paper = mesh(new THREE.CylinderGeometry(0.69, 0.69, 1.5, 40, 1, true).rotateX(Math.PI / 2).translate(0, 0, 1.06 - half), solid('#ffffff', 0.7, { map: art }));
      paper.renderOrder = 4;
      object.add(paper);
      const foil = solid('#bc1a12', 0.32, { side: THREE.DoubleSide });
      object.add(mesh(lathe([[0.33, 2.58], [0.35, 2.66], [0.35, 3.1], [0.37, 3.13], [0.37, 3.2]], half, 32), foil));
    } else if (shape === 'bottle') {
      const art = label(spec.brand!, ...(spec.paint ?? (['#efe3c2', '#2d4a21'] as const)));
      const paper = mesh(new THREE.CylinderGeometry(1.165, 1.165, 2.5, 40, 1, true).rotateX(Math.PI / 2).translate(0, 0, 2.4 - half), solid('#ffffff', 0.75, { map: art }));
      paper.renderOrder = 4;
      object.add(paper);
      const foil = solid(kind === 'wineBottle' ? '#821f34' : kind === 'ipa' ? '#9952bc' : '#c89847', 0.34, { metalness: 0.52, side: THREE.DoubleSide });
      object.add(mesh(lathe([[0.516, 6.05], [0.504, 6.21], [0.467, 6.94], [0.459, 7.08]], half, 32), foil));
    } else if (shape === 'gin') {
      const paper = mesh(new THREE.CylinderGeometry(1.475, 1.475, 2.6, 48, 1, true).rotateX(Math.PI / 2).translate(0, 0, 2.4 - half), solid('#ffffff', 0.7, { map: label(spec.brand!, '#f1efe4', '#1d4d4f') }));
      paper.renderOrder = 4;
      object.add(paper);
    } else if (shape === 'spritzer') {
      nozzle = siphon(object, half);
    } else if (shape === 'soda') {
      const wrap = mesh(new THREE.CylinderGeometry(1.135, 1.135, 2.1, 40, 1, true).rotateX(Math.PI / 2).translate(0, 0, 2.8 - half), solid('#ffffff', 0.35, { map: label(spec.brand!, ...spec.paint!) }));
      wrap.renderOrder = 4;
      object.add(wrap);
    } else {
      // A bright rim: it's what makes a clear glass read as glass.
      const [lipR, lipZ] = out[out.length - 1];
      const rim = mesh(new THREE.TorusGeometry(lipR + 0.03, 0.045, 8, 48).translate(0, 0, lipZ - half), glassMaterial('#ffffff', 0.55), false);
      rim.renderOrder = 5;
      object.add(rim);
    }
    if (shape === 'stein') {
      const path = new THREE.CatmullRomCurve3(
        [[1.5, 4.0], [2.3, 4.05], [2.75, 3.4], [2.75, 1.9], [2.3, 1.15], [1.5, 1.1]].map(([x, z]) => new THREE.Vector3(x, 0, z - half))
      );
      const handle = mesh(new THREE.TubeGeometry(path, 32, 0.24, 12), glassMaterial('#e8f2f5', 0.4));
      handle.renderOrder = 4;
      object.add(handle);
    }
  }

  let extra: Partial<Model> = {};
  if (shape === 'bong') {
    // Downstem, out through the side, with a packed bowl on the end.
    const from = new THREE.Vector3(0.2, 0, 0.7 - half);
    const to = new THREE.Vector3(2.15, 0, 3.6 - half);
    object.add(mesh(new THREE.TubeGeometry(new THREE.LineCurve3(from, to), 1, 0.15, 14), glassMaterial('#5fb98a', 0.55)));
    const piece = lathe([[0.15, 0], [0.2, 0.12], [0.5, 0.5], [0.52, 0.72], [0.42, 0.72], [0.36, 0.55], [0, 0.5]], 0, 24);
    object.add(mesh(piece.translate(to.x, 0, to.z - 0.1), solid('#2f8a62', 0.15, { side: THREE.DoubleSide })));
    const ember = solid('#5d7a2c', 1, { emissive: '#ff5a14', emissiveIntensity: 0 });
    object.add(mesh(roughen(new THREE.SphereGeometry(0.37, 20, 14), 0.08, 11).scale(1, 1, 0.5).translate(to.x, 0, to.z + 0.5), ember));
    const chamber = new THREE.MeshBasicMaterial({ color: '#dfe4e6', transparent: true, opacity: 0, depthWrite: false });
    const fog = mesh(lathe([[0.95, 2.2], [0.74, 3], [0.48, 3.7], [0.48, 7.6]], half), chamber, false);
    fog.renderOrder = 2;
    object.add(fog);
    extra = { ember, chamber, tip: new THREE.Vector3(to.x, 0, to.z + 0.7) };
    for (const z of [4.3, 7.4]) {
      object.add(mesh(new THREE.CylinderGeometry(0.615, 0.615, 0.22, 32, 1, true).rotateX(Math.PI / 2).translate(0, 0, z - half), solid('#2f8a62', 0.2)));
    }
  }

  const [lipR, lipZ] = shape === 'can' ? [0.75, 4.6] : out[out.length - 1];
  const cup = CUPS[shape];
  // Full open vessels leave a sliver of glass above the liquid mesh.
  const closed = {
    nip: [2.56, 50], bottle: [6.2, kind === 'wineBottle' ? 750 : 330], gin: [5.0, 600], spritzer: [5.14, 650],
    soda: [5.7, 400], can: [4.3, 330], bong: [2.3, 260],
  };
  const [zTop, capacity] = shape in closed
    ? closed[shape as keyof typeof closed]
    : [inner[inner.length - 1][1] - 0.06, servings[shape as keyof typeof servings].capacity];
  return {
    ...extra,
    nozzle,
    object, half, radius: Math.hypot(half, out.reduce((m, p) => Math.max(m, p[0]), 0)),
    ...(cup && { mass: Math.PI * 1.1 * h * Math.max(...cup.map(([r]) => r)) ** 2 }),
    hulls: [
      ...(!cup ? hulls.map(([a, b]) => ringHull(out.slice(a, b), half))
        : [
            ...(shape === 'wine' ? [ringHull(out.slice(0, 3), half), ringHull([...out.slice(3, 7), [0.4, 3.06]], half)] : [ringHull([...out.filter(([, z]) => z < cup[0][1] - 0.02), [cup[0][0] + 0.08, cup[0][1]]], half)]),
            ...hollow(out, cup, half),
          ]),
      ...(shape === 'spritzer' ? [
        shifted(boxHull(0.45, 0.44, 0.66), 0, 0, 6.58 - half),
        shifted(boxHull(1.78, 0.16, 0.2), 0.12, 0, 6.7 - half),
      ] : []),
      ...(shape === 'stein' ? [boxHull(0.5, 0.2, 1.5).map((v, i) => (i % 3 === 0 ? v + 2.4 : i % 3 === 2 ? v + 2.6 - half : v)) as Float32Array] : []),
      ...(shape === 'bong' ? [shifted(boxHull(0.5, 0.45, 0.4), 2.1, 0, 3.85 - half)] : []),
    ],
    ballast: { z: 0.35 - half, r: shape === 'wine' ? 1.1 : 0.9 },
    density: 1, bounce: 0.12, friction: 0.55,
    liquid: liquidMat,
    vessel: {
      base: out.find(([, z]) => z === 0)![0], zBase: -half, zLip: lipZ - half, lipR,
      r: shape === 'wine' ? 1.2 : inner[inner.length >> 1][0],
      zEmpty: inner[0][1] - half, zFull: zTop - half,
      volume: capacity * 1000,
      flow: { nip: 0.55, bottle: 0.28, gin: 0.34, spritzer: 0.16, soda: 0.34, can: 0.3, pint: 1.5, stein: 1.6, solo: 1.6, tumbler: 1.4, shot: 1.5, wine: 1.1, bong: 0.7 }[shape],
      foot: shape === 'bong' ? 1.55 : undefined,
      cup: cup && { z: cup[0][1] - half, wall: cup.map(([r, z]) => [r, z - half]), r: Math.max(...cup.map(([r]) => r)) },
    },
  };
}

function marshmallow(): Model {
  const object = new THREE.Group();
  const half = 0.64;
  // A pillow of sugar with rounded shoulders and slightly sunken cut ends.
  const profile: Profile = [
    [0, 0.035], [0.32, 0.02], [0.51, 0], [0.6, 0.035], [0.65, 0.12],
    [0.67, 0.34], [0.68, 0.65], [0.67, 0.94], [0.65, 1.16],
    [0.6, 1.245], [0.51, 1.28], [0.35, 1.27], [0.18, 1.25], [0, 1.24],
  ];
  // LatheGeometry splits the UV seam. This mesh uses vertex colors, so weld
  // the rings and poles before computing normals for each deformation.
  const shell = lathe(profile, half, 40).deleteAttribute('uv').deleteAttribute('normal');
  const geometry = mergeVertices(shell);
  // The collapsed rings at the two ends leave zero-area triangles.
  const index = geometry.index!.array;
  const faces = [];
  for (let i = 0; i < index.length; i += 3) {
    const a = index[i], b = index[i + 1], c = index[i + 2];
    if (a !== b && b !== c && c !== a) faces.push(a, b, c);
  }
  geometry.setIndex(faces);
  geometry.computeVertexNormals();
  roughen(geometry, 0.018, 7);
  const mallow = new Marshmallow(geometry);
  object.add(mesh(geometry, solid('#ffffff', 0.96, { vertexColors: true })));
  return {
    object, half, radius: 1.12, mallow, layer: 0x0004fff7, density: 0.16, bounce: 0.07, friction: 0.7,
    hulls: [ringHull([[0.53, 0], [0.66, 0.14], [0.66, 1.14], [0.53, 1.28]], half)],
  };
}

function pretzel(): Model {
  const pts: [number, number, number][] = [
    [-0.75, -0.95, 0.2], [-0.2, -0.2, 0.16], [0.2, 0.15, -0.14], [0.75, 0.85, 0], [1.4, 0.7, 0], [1.5, -0.2, 0], [0.95, -0.95, 0],
    [0, -1.2, 0], [-0.95, -0.95, 0], [-1.5, -0.2, 0], [-1.4, 0.7, 0], [-0.75, 0.85, 0], [-0.2, 0.15, 0.14], [0.2, -0.2, 0.2], [0.75, -0.95, 0.2],
  ];
  const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
  const object = new THREE.Group();
  // Baked dry: a dull crust, darkest on top, pale where it sat on the tray and
  // wherever it has blistered.
  const crust = solid('#ffffff', 0.93, { vertexColors: true, envMapIntensity: 0.25 });
  const [pale, brown, dark] = ['#c98a45', '#8f4f1d', '#6b3410'].map((c) => new THREE.Color(c));
  const bake = (g: THREE.BufferGeometry) => {
    roughen(g, 0.022, 9);
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const c = new THREE.Color();
    const colors: number[] = [];
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
      const spots = lump(x, y, z, 3.1) * 0.6 + lump(x, y, z, 11) * 0.4;
      c.copy(brown).lerp(dark, THREE.MathUtils.clamp(0.35 + n.getZ(i) * 0.4 + spots * 0.5, 0, 1));
      c.lerp(pale, THREE.MathUtils.clamp(-n.getZ(i) * 0.9 + THREE.MathUtils.smoothstep(spots, 0.35, 0.75) * 0.55, 0, 1));
      colors.push(c.r, c.g, c.b);
    }
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    return mesh(g, crust);
  };
  object.add(bake(new THREE.TubeGeometry(curve, 136, 0.27, 14)));
  const tip = new THREE.SphereGeometry(0.28, 20, 14);
  for (const e of [pts[0], pts[pts.length - 1]]) object.add(bake(tip.clone().translate(...e)));
  const salt = new THREE.InstancedMesh(new THREE.BoxGeometry(0.085, 0.085, 0.085), solid('#f4f0e6', 0.85), 90);
  const m = new THREE.Matrix4();
  const at = new THREE.Vector3();
  for (let i = 0; i < 90; i++) {
    curve.getPointAt(((i * 0.618) % 1) * 0.98 + 0.01, at);
    const a = ((i * 2.399) % 2.2) - 1.1;
    const side = i * 1.7;
    at.add(new THREE.Vector3(Math.sin(a) * 0.27 * Math.cos(side), Math.sin(a) * 0.27 * Math.sin(side), Math.cos(a) * 0.28));
    m.makeRotationFromEuler(new THREE.Euler(i, i * 2, i * 3)).setPosition(at);
    salt.setMatrixAt(i, m);
  }
  object.add(salt);
  return {
    object, half: 0.3, radius: 1.8,
    hulls: [ringHull([[1.35, 0], [1.6, 0.25], [1.35, 0.56]], 0.28).map((v, i) => (i % 3 === 1 ? v * 0.8 - 0.1 : v)) as Float32Array],
    density: 0.5, bounce: 0.25, friction: 0.7,
  };
}

function cheeto(): Model {
  const curve = new THREE.CatmullRomCurve3([[-1, -0.12, 0], [-0.4, 0.14, 0], [0.3, -0.05, 0], [1, 0.16, 0]].map((p) => new THREE.Vector3(...(p as [number, number, number]))));
  const g = new THREE.TubeGeometry(curve, 48, 0.24, 14);
  // Taper the ends into nubs.
  const p = g.attributes.position as THREE.BufferAttribute;
  const c = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    const t = Math.floor(i / 15) / 48;
    curve.getPointAt(t, c);
    const k = Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(t * 2 - 1), 7)));
    p.setXYZ(i, c.x + (p.getX(i) - c.x) * k, c.y + (p.getY(i) - c.y) * k, c.z + (p.getZ(i) - c.z) * k);
  }
  const object = new THREE.Group();
  object.add(mesh(roughen(g, 0.09, 9), solid('#f46a06', 1)));
  return { object, half: 0.26, radius: 1.1, hulls: [boxHull(0.95, 0.17, 0.17), boxHull(0.8, 0.25, 0.25)], density: 0.15, bounce: 0.3, friction: 0.9 };
}

function chip(): Model {
  const object = new THREE.Group();
  const chipTip = chipHalf(true);
  object.add(chipHalf(false), chipTip);
  const hulls = [-0.5, 0.5].map(x => shifted(boxHull(0.5, 0.8, 0.17), x, 0, 0));
  return { object, chipTip, half: 0.15, radius: 1.2, hulls, density: 0.15, bounce: 0.2, friction: 0.6 };
}

/** Bites in the slice, and then in its crust. */
export const SLICE = 5;
const CRUST = 3;

function pizza(): Model {
  const object = new THREE.Group();
  const s = (k: number) => (Math.random() - 0.5) * k;
  const W = 3.5;
  const H = 4.6;
  const PX = 512;
  // Where things are on the slice, x across and y from tip (−2.5) to crust.
  const pepperoni = [[-0.62, 1.05, 0.43], [0.62, 0.95, 0.45], [0.02, -0.05, 0.42], [-0.02, -1.25, 0.34]];
  const top = canvasTexture(PX, PX, (g) => {
    const at = (x: number, y: number): [number, number] => [((x + W / 2) / W) * PX, (1 - (y + 2.5) / H) * PX];
    const blot = (x: number, y: number, r: number, inner: string, outer: string) => {
      const [u, v] = at(x, y);
      const f = g.createRadialGradient(u, v, 0, u, v, (r / W) * PX);
      f.addColorStop(0, inner);
      f.addColorStop(1, outer);
      g.fillStyle = f;
      g.beginPath();
      g.ellipse(u, v, (r / W) * PX, (r / H) * PX * (0.8 + Math.random() * 0.4), Math.random() * 3, 0, 7);
      g.fill();
    };
    const inside = (): [number, number] => {
      const t = Math.sqrt(Math.random());
      return [s(2) * 1.6 * t, -2.5 + t * 4.2];
    };
    // Sauce, then cheese melted over it in pools, then where it caught.
    g.fillStyle = '#b8391a';
    g.fillRect(0, 0, PX, PX);
    for (let i = 0; i < 90; i++) blot(...inside(), 0.12 + Math.random() * 0.2, 'rgba(120,24,8,0.5)', 'rgba(120,24,8,0)');
    for (let i = 0; i < 150; i++) blot(...inside(), 0.2 + Math.random() * 0.34, i % 3 ? 'rgba(242,205,118,0.95)' : 'rgba(250,228,168,0.95)', 'rgba(232,170,72,0)');
    for (let i = 0; i < 34; i++) blot(...inside(), 0.05 + Math.random() * 0.15, 'rgba(146,74,22,0.75)', 'rgba(190,110,40,0)');
    // Grease, where the pepperoni sweated.
    for (const [x, y, r] of pepperoni) blot(x, y, r * 1.5, 'rgba(208,78,14,0.75)', 'rgba(226,130,40,0)');
    for (let i = 0; i < 130; i++) {
      const [u, v] = at(...inside());
      g.fillStyle = i % 2 ? 'rgba(56,74,24,0.85)' : 'rgba(96,52,20,0.6)';
      g.fillRect(u, v, 2 + Math.random() * 4, 1.5 + Math.random() * 2);
    }
  });

  // The cheese: a lumpy sheet, sagging over the cut edges.
  const rows = 34;
  const cols = 26;
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= rows; i++) {
    for (let k = 0; k <= cols; k++) {
      const t = i / rows;
      const across = (k / cols) * 2 - 1;
      const ragged = 1 + 0.05 * Math.sin(t * 31 + across * 2);
      const x = across * (0.06 + t * 1.56) * ragged;
      const y = -2.5 + t * 4.25;
      const edge = Math.max(0, Math.abs(across) - 0.86) / 0.14;
      const tip = Math.max(0, 0.05 - t) * 2;
      pos.push(x, y, 0.07 + 0.05 * lump(x, y, 0.7, 4.3) + 0.03 * lump(y, x, 1.3, 9) - edge ** 2 * 0.15 - tip);
      uv.push((x + W / 2) / W, (y + 2.5) / H);
      const a = i * (cols + 1) + k;
      if (i < rows && k < cols) index.push(a, a + 1, a + cols + 2, a, a + cols + 2, a + cols + 1);
    }
  }
  const sheet = new THREE.BufferGeometry();
  sheet.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  sheet.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  sheet.setIndex(index);
  sheet.computeVertexNormals();
  const slice = new THREE.Group();
  object.add(slice);
  slice.add(mesh(sheet, solid('#ffffff', 0.42, { map: top, side: THREE.DoubleSide })));

  const dough = (outline: [number, number][]) =>
    new THREE.ExtrudeGeometry(new THREE.Shape(outline.map(([x, y]) => new THREE.Vector2(x, y))), { depth: 0.1, bevelSize: 0.03, bevelThickness: 0.03, bevelSegments: 2 }).translate(0, 0, -0.17);
  const back: [number, number][] = [[1.6, 1.7], [0.8, 1.92], [-0.8, 1.92], [-1.6, 1.7]];
  const base = mesh(dough([[0, -2.48], ...back]), solid('#d9a860', 0.9));
  slice.add(base);

  // Crust: uneven, blistered, darkest on top.
  const baked = canvasTexture(256, 128, (g) => {
    g.fillStyle = '#cf9248';
    g.fillRect(0, 0, 256, 128);
    for (let i = 0; i < 170; i++) {
      const dark = i % 4 === 0;
      const r = dark ? 3 + Math.random() * 10 : 8 + Math.random() * 20;
      const [x, y] = [Math.random() * 256, Math.random() * 128];
      const f = g.createRadialGradient(x, y, 0, x, y, r);
      const c = dark ? '74,34,10' : i % 3 ? '166,94,32' : '228,180,104';
      f.addColorStop(0, `rgba(${c},0.7)`);
      f.addColorStop(1, `rgba(${c},0)`);
      g.fillStyle = f;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    }
  });
  const crustMat = solid('#ffffff', 0.85, { map: baked });
  const path = new THREE.CatmullRomCurve3([[-1.68, 1.62], [-0.85, 1.93], [0, 2.02], [0.85, 1.93], [1.68, 1.62]].map(([x, y]) => new THREE.Vector3(x, y, 0.04)));
  const crust = new THREE.Group();
  object.add(crust);
  crust.add(mesh(roughen(roughen(new THREE.TubeGeometry(path, 60, 0.3, 18), 0.07, 3.1), 0.035, 11), crustMat));
  for (const e of [-1.68, 1.68]) crust.add(mesh(roughen(new THREE.SphereGeometry(0.29, 16, 12), 0.04, 7).translate(e, 1.62, 0.04), crustMat));

  // Pepperoni: cupped by the oven, charred round the rim.
  const meat = canvasTexture(128, 128, (g) => {
    const f = g.createRadialGradient(64, 64, 10, 64, 64, 64);
    f.addColorStop(0, '#b83a1e');
    f.addColorStop(0.7, '#a02a15');
    f.addColorStop(0.88, '#6d160b');
    f.addColorStop(1, '#3a0d06');
    g.fillStyle = f;
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 90; i++) {
      g.fillStyle = i % 3 ? 'rgba(226,140,96,0.5)' : 'rgba(70,12,6,0.5)';
      g.beginPath();
      g.arc(Math.random() * 128, Math.random() * 128, 1 + Math.random() * 2.6, 0, 7);
      g.fill();
    }
  });
  const meatMat = solid('#ffffff', 0.7, { map: meat, side: THREE.DoubleSide });
  for (const [x, y, r] of pepperoni) {
    const ring = new THREE.RingGeometry(0.001, r, 36, 6);
    const p = ring.attributes.position as THREE.BufferAttribute;
    const phase = s(6);
    for (let i = 0; i < p.count; i++) {
      const d = Math.hypot(p.getX(i), p.getY(i)) / r;
      const a = Math.atan2(p.getY(i), p.getX(i));
      p.setZ(i, 0.13 + d ** 3 * (0.1 + 0.04 * Math.sin(a * 3 + phase)));
    }
    ring.computeVertexNormals();
    slice.add(mesh(ring.rotateZ(s(6)).translate(x, y, 0), meatMat));
  }
  // A couple of basil leaves.
  for (const [x, y, a] of [[0.45, 0.2, 0.7], [-0.4, -0.45, 2.3]]) {
    const leaf = new THREE.SphereGeometry(0.27, 14, 8).scale(1, 0.5, 0.12).rotateZ(a).translate(x, y, 0.17);
    slice.add(mesh(roughen(leaf, 0.02, 9), solid('#2f5a1e', 0.6)));
  }
  const flat = (outline: number[][]) => [new Float32Array([-0.2, 0.2].flatMap((z) => outline.flatMap(([x, y]) => [x, y, z])))];
  /** Whatever of it is past the teeth is pushed back to where they went in. */
  const push = (group: THREE.Group, f: (p: THREE.BufferAttribute, i: number) => void) => {
    for (const o of group.children as THREE.Mesh[]) {
      if (o === base) continue;
      const p = o.geometry.attributes.position as THREE.BufferAttribute;
      (p.array as Float32Array).set((o.geometry.userData.was ??= (p.array as Float32Array).slice()) as Float32Array);
      for (let i = 0; i < p.count; i++) f(p, i);
      p.needsUpdate = true;
      o.geometry.computeVertexNormals();
    }
  };
  const teeth = (u: number) => 0.07 * Math.abs(Math.sin(u * 6.5));
  return {
    object, half: 0.25, radius: 2.6, hulls: flat([[0, -2.5], [-1.7, 1.6], [1.7, 1.6], [-0.8, 2.1], [0.8, 2.1]]), density: 0.4, bounce: 0.05, friction: 0.9,
    bites: SLICE + CRUST,
    // From the tip up to the crust, and then that, from one end.
    bite(left) {
      const n = Math.round((1 - left) * (SLICE + CRUST));
      slice.visible = n < SLICE;
      const y0 = -2.5 + n * 0.8;
      // A mouth is round, and never quite in the middle.
      const front = (x: number) => (n ? y0 + 0.28 * Math.cos((x - 0.25 * Math.sin(n * 2.4)) * 1.5) + teeth(x) : -9);
      const x0 = n > SLICE ? -2 + (n - SLICE) * 1.3 : -9;
      if (slice.visible) {
        push(slice, (p, i) => {
          if (p.getY(i) >= front(p.getX(i))) return;
          p.setY(i, front(p.getX(i)));
        });
        const uvs = sheet.attributes.uv as THREE.BufferAttribute;
        for (let i = 0; i < uvs.count; i++) uvs.setY(i, (sheet.attributes.position.getY(i) + 2.5) / H);
        uvs.needsUpdate = true;
        const wide = (y: number) => Math.max(0, (1.6 * (y + 2.48)) / 4.18);
        const bitten: [number, number][] = [];
        for (let k = 0; n && k <= 24; k++) {
          const x = (k / 12 - 1) * wide(y0 + 0.1);
          bitten.push([x, Math.min(1.65, front(x) + 0.03)]);
        }
        base.geometry.dispose();
        base.geometry = dough([...(n ? bitten : [[0, -2.48] as [number, number]]), ...back]);
      }
      push(crust, (p, i) => {
        // (It's curved: along it, not just across.)
        const mid = (x: number) => 2.02 - 0.142 * x * x;
        const x = p.getX(i);
        const off = p.getY(i) - mid(x);
        const to = x0 + teeth(off * 2 + p.getZ(i));
        if (x < to) p.setXY(i, to, mid(to) + off);
      });
      if (!n) return;
      const w = Math.max(0.4, (1.65 * (y0 + 2.5)) / 4.1);
      return flat(n < SLICE ? [[-w, y0], [w, y0], [-1.7, 1.6], [1.7, 1.6], [-0.8, 2.1], [0.8, 2.1]] : [[Math.max(-1.9, x0), 1.35], [1.9, 1.35], [Math.max(-1.9, x0), 2.2], [1.9, 2.2]]);
    },
  };
}

/** Dice have only a soft shine: they're there to be read. */
const dieFace = (map: THREE.Texture, extra: THREE.MeshStandardMaterialParameters = {}) =>
  solid('#ffffff', 0.8, { map, envMapIntensity: 0.4, ...extra });

function d6(): Model {
  const s = 0.48;
  const spots: Record<number, [number, number][]> = {
    1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, 1], [-1, 1], [1, -1]],
    5: [[-1, -1], [1, 1], [-1, 1], [1, -1], [0, 0]], 6: [[-1, -1], [-1, 0], [-1, 1], [1, -1], [1, 0], [1, 1]],
  };
  const face = (n: number) =>
    dieFace(canvasTexture(128, 128, (g) => {
      g.fillStyle = '#b01e23';
      g.fillRect(0, 0, 128, 128);
      g.fillStyle = '#fff8ea';
      for (const [x, y] of spots[n]) {
        g.beginPath();
        g.arc(64 + x * 32, 64 + y * 32, 12, 0, 7);
        g.fill();
      }
    }));
  // Box faces come in +x −x +y −y +z −z order; opposite faces add up to 7.
  const values = [1, 6, 2, 5, 3, 4];
  const axes: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
  const object = new THREE.Group();
  object.add(mesh(new RoundedBoxGeometry(s * 2, s * 2, s * 2, 3, 0.11), values.map(face)));
  return {
    object, half: s, radius: 0.85, hulls: [boxHull(s, s, s)], density: 1.2, bounce: 0.35, friction: 0.45,
    faces: values.map((value, i) => ({ value, normal: new THREE.Vector3(...axes[i]), up: new THREE.Vector3(...(i === 2 || i === 3 ? [0, 0, 1] : [0, 1, 0]) as [number, number, number]) })),
  };
}

/**
 * A numbered solid. Each face is a convex ring of corners, the first being the
 * one its number points to; `order` numbers half the faces, and each one's
 * opposite gets whatever makes the pair add up to one more than the faces.
 */
function numbered(rings: THREE.Vector3[][], order: number[], color: string, textSize: number, density = 1.2): Model {
  const cols = 5;
  const rows = Math.ceil(rings.length / cols);
  const cell = 160;
  const faces = rings.map((ring) => {
    const normal = ring[1].clone().sub(ring[0]).cross(ring[2].clone().sub(ring[0])).normalize();
    const center = ring.reduce((c, v) => c.add(v), new THREE.Vector3()).divideScalar(ring.length);
    if (normal.dot(center) < 0) {
      normal.negate();
      ring.splice(1, ring.length - 1, ...ring.slice(1).reverse());
    }
    const up = ring[0].clone().sub(center).addScaledVector(normal, -ring[0].clone().sub(center).dot(normal)).normalize();
    return { value: 0, normal, up, center, ring };
  });
  let next = 0;
  for (const f of faces) {
    if (f.value) continue;
    f.value = order[next++];
    faces.find((o) => o.normal.dot(f.normal) < -0.99)!.value = rings.length + 1 - f.value;
  }
  const art = canvasTexture(cell * cols, cell * rows, (g) => {
    g.fillStyle = color;
    g.fillRect(0, 0, cell * cols, cell * rows);
    g.fillStyle = '#f4e3ae';
    g.font = `700 ${textSize}px Georgia, serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    faces.forEach(({ value: v }, i) =>
      g.fillText(v === 6 || v === 9 ? `${v}.` : String(v), ((i % cols) + 0.5) * cell, (Math.floor(i / cols) + 0.53) * cell)
    );
  });
  const reach = Math.max(...faces.flatMap((f) => f.ring.map((v) => v.distanceTo(f.center)))) * 2.1;
  const pos: number[] = [];
  const uv: number[] = [];
  faces.forEach((f, i) => {
    const right = f.up.clone().cross(f.normal);
    const put = (v: THREE.Vector3) => {
      const d = v.clone().sub(f.center);
      pos.push(v.x, v.y, v.z);
      uv.push(((i % cols) + 0.5 + d.dot(right) / reach) / cols, 1 - (Math.floor(i / cols) + 0.5 - d.dot(f.up) / reach) / rows);
    };
    for (let k = 1; k + 1 < f.ring.length; k++) [f.ring[0], f.ring[k], f.ring[k + 1]].forEach(put);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  const object = new THREE.Group();
  object.add(mesh(g, dieFace(art, { flatShading: true })));
  const corners = rings.flat();
  return {
    object, half: faces[0].center.dot(faces[0].normal), radius: Math.max(...corners.map((v) => v.length())),
    hulls: [new Float32Array(corners.flatMap((v) => [v.x, v.y, v.z]))], density, bounce: 0.35, friction: 0.45,
    faces: faces.map(({ value, normal, up }) => ({ value, normal, up })),
  };
}

function d10(): Model {
  // A pentagonal trapezohedron: ten kites. The zigzag's height is whatever
  // makes each kite flat.
  const r = 0.8;
  const tip = 0.86;
  const c = Math.cos(Math.PI / 5);
  const zig = (tip * (1 - c)) / (1 + c);
  const ring = Array.from({ length: 10 }, (_, i) => {
    const a = (i * Math.PI) / 5;
    return new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, i % 2 ? -zig : zig);
  });
  const rings = ring.map((v, i) => [new THREE.Vector3(0, 0, i % 2 ? tip : -tip), ring[(i + 9) % 10].clone(), v.clone(), ring[(i + 1) % 10].clone()]);
  return numbered(rings, [1, 7, 3, 9, 5], '#1d5a41', 62);
}

function d20(): Model {
  const p = new THREE.IcosahedronGeometry(0.82, 0).attributes.position as THREE.BufferAttribute;
  const rings = Array.from({ length: 20 }, (_, i) => [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, i * 3 + k)));
  return numbered(rings, [1, 13, 7, 17, 5, 11, 3, 15, 9, 19], '#20306e', 54);
}

/** A side of the coin, as heights: black is the field, white stands proudest. */
function struck(tails: boolean): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, 512, 512);
  g.translate(256, 256);
  // Soft shoulders, as if pressed rather than printed.
  const raise = (level: number, soft: number, draw: () => void) => {
    g.filter = `blur(${soft}px)`;
    g.fillStyle = g.strokeStyle = `rgb(${level},${level},${level})`;
    g.beginPath();
    draw();
  };
  const oval = (x: number, y: number, rx: number, ry: number, turn = 0) => {
    g.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
    g.ellipse(x, y, rx, ry, turn, 0, Math.PI * 2);
  };
  raise(150, 1.5, () => {
    for (let i = 0; i < 60; i++) oval(Math.cos((i / 60) * Math.PI * 2) * 222, Math.sin((i / 60) * Math.PI * 2) * 222, 6.5, 6.5);
  });
  g.fill();
  if (tails) {
    // Sat with its back to you.
    raise(165, 5, () => {
      oval(-22, 78, 82, 92);
      oval(-22, -18, 56, 62);
    });
    g.fill();
    raise(205, 4, () => {
      oval(-22, -82, 52, 46);
      for (const k of [-1, 1]) {
        g.moveTo(-22 + k * 50, -92);
        g.lineTo(-22 + k * 46, -158);
        g.lineTo(-22 + k * 8, -122);
      }
    });
    g.fill();
    g.lineCap = 'round';
    g.lineWidth = 30;
    raise(255, 3, () => {
      g.moveTo(34, 150);
      g.bezierCurveTo(150, 168, 168, 60, 120, 14);
      g.bezierCurveTo(84, -22, 92, -84, 140, -78);
    });
    g.stroke();
    g.lineWidth = 5;
    raise(70, 2, () => {
      g.moveTo(-22, -24);
      g.quadraticCurveTo(-14, 50, -22, 130);
    });
    g.stroke();
  } else {
    raise(170, 5, () => {
      oval(0, 26, 128, 108);
      for (const k of [-1, 1]) {
        g.moveTo(k * 124, 10);
        g.lineTo(k * 116, -150);
        g.lineTo(k * 22, -78);
      }
    });
    g.fill();
    raise(60, 3, () => {
      for (const k of [-1, 1]) {
        g.moveTo(k * 102, -52);
        g.lineTo(k * 99, -112);
        g.lineTo(k * 56, -74);
      }
    });
    g.fill();
    raise(225, 4, () => {
      oval(-27, 74, 34, 27);
      oval(27, 74, 34, 27);
      for (const k of [-1, 1]) oval(k * 54, 8, 33, 25, k * -0.25);
    });
    g.fill();
    raise(30, 1.5, () => {
      for (const k of [-1, 1]) oval(k * 54, 8, 8, 22);
      g.moveTo(-15, 44);
      g.lineTo(15, 44);
      g.lineTo(0, 60);
    });
    g.fill();
    g.lineWidth = 5;
    g.lineCap = 'round';
    raise(255, 1.5, () => {
      for (const k of [-1, 1]) for (const [a, b] of [[66, 48], [78, 80], [90, 112]]) {
        g.moveTo(k * 62, a);
        g.lineTo(k * 172, b);
      }
    });
    g.stroke();
  }
  return c;
}

function coin(): Model {
  const r = 0.72;
  const h = 0.075;
  const gold = (extra: THREE.MeshStandardMaterialParameters = {}) => solid('#b88a35', 0.36, { metalness: 0.82, envMapIntensity: 0.85, ...extra });
  const object = new THREE.Group();

  // A raised rim, and ridges all round the edge.
  const round = 120;
  const body = lathe([[0.64, 0], [0.655, 0.018], [0.7, 0.018], [r, 0.002], [r, -2 * h - 0.002], [0.7, -2 * h - 0.018], [0.655, -2 * h - 0.018], [0.64, -2 * h]].map(([a, z]) => [a, z + h] as [number, number]), 0, round);
  const p = body.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const away = Math.hypot(p.getX(i), p.getY(i));
    if (away < r - 0.005) continue;
    const a = Math.atan2(p.getY(i), p.getX(i));
    const k = 1 - (Math.round((a / (Math.PI * 2)) * round) & 1) * 0.022;
    p.setXYZ(i, p.getX(i) * k, p.getY(i) * k, p.getZ(i));
  }
  body.computeVertexNormals();
  object.add(mesh(body, gold({ side: THREE.DoubleSide })));

  for (const tails of [false, true]) {
    const height = struck(tails);
    // Years of other people's pockets: dark in the low places, bright on top.
    const worn = canvasTexture(512, 512, (g) => {
      g.fillStyle = '#6f5a3a';
      g.fillRect(0, 0, 512, 512);
      g.globalCompositeOperation = 'lighter';
      g.drawImage(height, 0, 0);
    });
    const bump = new THREE.CanvasTexture(height);
    bump.anisotropy = 8;
    const g = new THREE.CircleGeometry(0.645, 64).translate(0, 0, h);
    object.add(mesh(tails ? g.rotateX(Math.PI) : g, gold({ color: '#d9bd7c', map: worn, bumpMap: bump, bumpScale: 2.5 })));
  }
  const hull: number[] = [];
  for (let i = 0; i < 24; i++) for (const z of [-h, h]) hull.push(Math.cos((i * Math.PI) / 12) * r, Math.sin((i * Math.PI) / 12) * r, z);
  return {
    object, half: h, radius: r, hulls: [new Float32Array(hull)], density: 4, bounce: 0.35, friction: 0.4,
    faces: [
      { value: 1, normal: new THREE.Vector3(0, 0, 1), up: new THREE.Vector3(0, 1, 0) },
      { value: 2, normal: new THREE.Vector3(0, 0, -1), up: new THREE.Vector3(0, -1, 0) },
    ],
  };
}

/** Past here a joint is only twisted paper, which goes up in a flame. */
export const TWIST = 1.32;

function joint(): Model {
  const object = new THREE.Group();
  const mouth = -1.45;
  // Rolled by hand: thin at the mouth, fat toward the end, twisted shut.
  const shape: [number, number][] = [[mouth, 0.105], [-0.6, 0.135], [0.6, 0.175], [1.3, 0.195], [1.46, 0.14], [1.56, 0.06], [1.78, 0.045], [1.86, 0.01]];
  const thick = (x: number): number => {
    const k = Math.max(1, shape.findIndex(([at]) => at >= x));
    const [a, b] = [shape[k - 1], shape[k]];
    return THREE.MathUtils.lerp(a[1], b[1], THREE.MathUtils.clamp((x - a[0]) / (b[0] - a[0]), 0, 1));
  };
  const steps = 90;
  const g = new THREE.LatheGeometry(
    Array.from({ length: steps + 1 }, (_, i) => mouth + (i / steps) * (1.86 - mouth)).map((x) => new THREE.Vector2(thick(x), x)), 20
  ).rotateZ(-Math.PI / 2);
  roughen(g, 0.012, 9);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const whole = (pos.array as Float32Array).slice();
  const color = new THREE.BufferAttribute(new Float32Array(pos.count * 3).fill(1), 3);
  g.setAttribute('color', color);
  object.add(mesh(g, solid('#f1ebdc', 0.9, { vertexColors: true, side: THREE.DoubleSide })));
  object.add(mesh(new THREE.CircleGeometry(0.1, 16).rotateY(-Math.PI / 2).translate(mouth + 0.01, 0, 0), solid('#6b7042', 1)));

  // The lit end, sized for a paper of radius 1 and moved along as it burns.
  const lit = new THREE.Group();
  lit.visible = false;
  const ember = solid('#2a1a12', 1, { emissive: '#ff3600', emissiveIntensity: 0 });
  const round = (r0: number, r1: number, len: number) => new THREE.CylinderGeometry(r1, r0, len, 20, 4).rotateZ(-Math.PI / 2).translate(len / 2, 0, 0);
  lit.add(mesh(round(1.06, 1, 0.13), ember));
  const ash = mesh(roughen(round(0.96, 0.72, 1), 0.1, 5), solid('#73706b', 1));
  ash.position.x = 0.12;
  lit.add(ash);
  object.add(lit);

  const paperwork = {
    end: 1.86,
    burn(to: number) {
      if (Math.abs(to - paperwork.end) < 1e-4) return;
      paperwork.end = to;
      const r = thick(to);
      lit.visible = true;
      // What has burned is still there, as ash, until it's long enough to drop.
      ash.scale.x = 0.04 + (to < TWIST ? (TWIST - to) % 0.34 : 0);
      lit.position.x = to;
      lit.scale.set(1, r, r);
      for (let i = 0; i < pos.count; i++) {
        const x = whole[i * 3];
        const k = x > to ? (r * 0.97) / Math.max(1e-4, Math.hypot(whole[i * 3 + 1], whole[i * 3 + 2])) : 1;
        pos.setXYZ(i, Math.min(x, to), whole[i * 3 + 1] * k, whole[i * 3 + 2] * k);
        // Scorched just behind the burn.
        const c = THREE.MathUtils.smoothstep(to - x, 0.02, 0.26);
        color.setXYZ(i, 0.13 + 0.87 * c, 0.08 + 0.92 * c ** 1.3, 0.05 + 0.95 * c ** 1.7);
      }
      pos.needsUpdate = color.needsUpdate = true;
      g.computeVertexNormals();
    },
  };
  return {
    object, half: 0.2, radius: 1.6, hulls: [shifted(boxHull(1.45, 0.14, 0.14), 0.05, 0, 0), shifted(boxHull(0.55, 0.19, 0.19), 0.6, 0, 0)],
    density: 0.2, bounce: 0.2, friction: 0.8, paperwork, ember, tip: new THREE.Vector3(1.55, 0, 0),
  };
}

function bowl(): Model {
  const object = new THREE.Group();
  const swirl = canvasTexture(256, 256, (g) => {
    g.fillStyle = '#1f5f8c';
    g.fillRect(0, 0, 256, 256);
    g.lineWidth = 15;
    ['#e7a63a', '#8fd0e8', '#b4472e', '#12364f'].forEach((c, i) => {
      g.strokeStyle = c;
      g.beginPath();
      for (let x = 0; x <= 256; x += 8) g.lineTo(x, 32 + i * 64 + Math.sin((x / 256) * Math.PI * 4 + i) * 22);
      g.stroke();
    });
  });
  const glass = solid('#ffffff', 0.08, { map: swirl, metalness: 0.1 });
  object.add(mesh(new THREE.SphereGeometry(0.62, 32, 22).scale(1, 1, 0.82).translate(-0.95, 0, 0), glass));
  const stem = new THREE.CatmullRomCurve3([[-0.6, 0, 0], [0.3, 0, -0.06], [1.2, 0, 0], [1.75, 0, 0.1]].map(([x, y, z]) => new THREE.Vector3(x, y, z)));
  object.add(mesh(new THREE.TubeGeometry(stem, 30, 0.26, 18), glass));
  object.add(mesh(new THREE.SphereGeometry(0.28, 18, 12).scale(0.6, 1, 1).translate(1.75, 0, 0.1), glass));
  object.add(mesh(new THREE.TorusGeometry(0.37, 0.07, 10, 28).translate(-0.95, 0, 0.44), glass));
  const ember = solid('#5d7a2c', 1, { emissive: '#ff5a14', emissiveIntensity: 0 });
  object.add(mesh(roughen(new THREE.SphereGeometry(0.35, 18, 12), 0.07, 11).scale(1, 1, 0.45).translate(-0.95, 0, 0.45), ember));
  return {
    ember, tip: new THREE.Vector3(-0.95, 0, 0.55),
    object, half: 0.5, radius: 2,
    hulls: [shifted(ringHull([[0.36, 0], [0.62, 0.5], [0.42, 1]], 0.5), -0.95, 0, 0), shifted(boxHull(1.2, 0.24, 0.24), 0.75, 0, -0.1)],
    density: 0.9, bounce: 0.15, friction: 0.6,
  };
}

function billiard(n: number): Model {
  const object = new THREE.Group();
  const r = POOL_RADIUS;
  const ivory = '#fff9e7';
  const colors = ['#14151a', '#f5bb16', '#154cad', '#ce232a', '#612d91', '#f47412', '#14764c', '#831d35'];
  const map = canvasTexture(768, 384, g => {
    g.fillStyle = ivory;
    g.fillRect(0, 0, 768, 384);
    if (!n) return;
    g.fillStyle = colors[n % 8];
    if (n > 8) g.fillRect(0, 100, 768, 184);
    else g.fillRect(0, 0, 768, 384);
    for (const x of [192, 576]) {
      g.fillStyle = ivory;
      g.beginPath();
      g.arc(x, 192, 65, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#17161b';
      g.textAlign = 'center';
      g.font = 'bold 88px Arial';
      g.fillText(String(n), x, 222, 99);
      if (n === 6 || n === 9) g.fillRect(x - 19, 229, 38, 5);
    }
  });
  object.add(mesh(new THREE.SphereGeometry(r, 48, 32), solid('#ffffff', 0.18, { map })));
  return { object, half: r, radius: r, hulls: [], density: 3.4, bounce: 0.96, friction: 0.065 };
}

function pong(): Model {
  const r = 0.8;
  const object = new THREE.Group();
  object.add(mesh(new THREE.SphereGeometry(r, 40, 28), solid('#f6f3ea', 0.5)));
  // The seam, just.
  object.add(mesh(new THREE.TorusGeometry(r, 0.007, 6, 64), solid('#d9d4c6', 0.7), false));
  return { object, half: r, radius: r, hulls: [], ball: r, density: 0.1, bounce: 0.86, friction: 0.35 };
}

function knife(folded: boolean): Model {
  // The origin is the hinge. Opening the blade leaves the handle in place.
  const object = new THREE.Group();
  const blade = new THREE.Group();
  object.add(blade);
  blade.rotation.z = folded ? -Math.PI : 0;
  const steel = (color: string, roughness: number) => solid(color, roughness, { metalness: 0.86, envMapIntensity: 0.48 });
  const shell = solid('#087553', 0.32, { envMapIntensity: 0.42 });
  const liner = steel('#bfc8cf', 0.32);
  const inlay = solid('#fff9df', 0.32);
  const dark = steel('#424b51', 0.48);

  const tipX = 2.5;
  const rear = 0.05 - tipX; // Leave clearance for the folded tip before the ring mount.
  // Capsule-shaped scales on either side of a slot wide enough for the blade.
  function scale(z: number, width: number, depth: number, material: THREE.Material) {
    const r = width / 2;
    const shape = new THREE.Shape();
    shape.moveTo(rear, -r);
    shape.lineTo(0, -r);
    shape.absarc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    shape.lineTo(rear, r);
    shape.absarc(rear, 0, r, Math.PI / 2, 1.5 * Math.PI, false);
    const bevel = material === shell ? 0.052 : 0.008;
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4,
    }).translate(0, 0, z - depth / 2);
    if (material === shell) {
      // A shallow crown across the polished plastic catches a strip of light.
      const { position, normal } = geometry.attributes;
      for (let i = 0; i < normal.count; i++) {
        const x = position.getX(i);
        const dx = x - THREE.MathUtils.clamp(x, rear, 0);
        normal.setXYZ(i, normal.getX(i) + dx, normal.getY(i) + position.getY(i), normal.getZ(i));
      }
      geometry.normalizeNormals();
    }
    object.add(mesh(geometry, material));
  }
  for (const side of [-1, 1]) {
    scale(side * 0.085, 0.68, 0.026, liner);
    scale(side * 0.17, 0.61, 0.036, shell);
    // Ivory shield and cross, readable from either side of the table.
    const shield = new THREE.Shape();
    shield.moveTo(-0.18, 0.18);
    shield.lineTo(0.18, 0.18);
    shield.quadraticCurveTo(0.21, -0.13, 0, -0.22);
    shield.quadraticCurveTo(-0.21, -0.13, -0.18, 0.18);
    shield.holes.push(new THREE.Path(shield.getPoints().map(p => p.multiplyScalar(0.83))));
    const face = mesh(new THREE.ShapeGeometry(shield), inlay);
    face.position.set(-0.42, 0, side * 0.241);
    if (side < 0) face.rotation.x = Math.PI;
    object.add(face);
    for (const [w, h] of [[0.244, 0.069], [0.069, 0.244]]) {
      object.add(mesh(new THREE.BoxGeometry(w, h, 0.005).translate(-0.42, 0, side * 0.245), inlay));
    }
  }
  // Back spring, split ring and the narrow end of the tweezers.
  object.add(mesh(new RoundedBoxGeometry(-rear - 0.32, 0.065, 0.12, 2, 0.02).translate((rear - 0.32) / 2, 0.307, 0), dark));
  object.add(mesh(new THREE.TorusGeometry(0.185, 0.034, 8, 32).translate(rear - 0.45, 0, 0), liner));
  object.add(mesh(new RoundedBoxGeometry(0.34, 0.16, 0.12, 2, 0.045).translate(rear - 0.26, 0, 0), liner));
  object.add(mesh(new RoundedBoxGeometry(0.23, 0.1, 0.034, 2, 0.016).translate(rear - 0.15, 0.13, 0.225), liner));

  // Drop point, polished bevel and nail nick.
  const profile = (depth: number, inset: number) => {
    const s = new THREE.Shape();
    s.moveTo(-0.06, 0.2);
    s.lineTo(tipX - 0.9, 0.2);
    s.quadraticCurveTo(tipX - 0.45, 0.16, tipX, -0.04);
    s.quadraticCurveTo(tipX - 0.35, -0.24 + inset, tipX - 0.8, -0.26 + inset);
    s.lineTo(0.4, -0.24 + inset);
    s.lineTo(0.32, -0.16);
    s.lineTo(-0.06, -0.16);
    return new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 12 }).translate(0, 0, -depth / 2);
  };
  blade.add(mesh(profile(0.05, 0), steel('#eef4ff', 0.22)));
  blade.add(mesh(profile(0.09, 0.12), steel('#8593a1', 0.48)));
  blade.add(mesh(new THREE.SphereGeometry(1, 24, 10).scale(0.31, 0.038, 0.053).translate(tipX / 2, 0.12, 0), dark));
  return {
    object, blade, tip: new THREE.Vector3(tipX, -0.04, 0), layer: 0x0008fffb, half: 0.24, radius: 0.67 - rear,
    hulls: [
      shifted(boxHull(0.34 - rear / 2, 0.34, 0.24), rear / 2, 0, 0),
      shifted(boxHull((tipX - 0.35) / 2, 0.22, 0.05), (tipX + 0.31) / 2, 0, 0),
    ],
    density: 2.5, bounce: 0.15, friction: 0.5,
  };
}

const SCORCHED = new THREE.Color('#1d0d08');

function lighter(): Model {
  const object = new THREE.Group();
  const part = (w: number, d: number, h: number, x: number, r: number, m: THREE.Material) =>
    object.add(mesh(new RoundedBoxGeometry(w, d, h, 3, r).translate(x, 0, 0), m));
  // Rounded by hand, in small enough pieces that it can swell.
  const body = new THREE.BoxGeometry(2.1, 0.85, 0.46, 30, 12, 8);
  const p = body.attributes.position as THREE.BufferAttribute;
  const half = new THREE.Vector3(1.05, 0.425, 0.23);
  const v = new THREE.Vector3();
  const core = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    core.copy(v.fromBufferAttribute(p, i)).clamp(half.clone().negate().addScalar(0.2), half.clone().subScalar(0.2));
    v.sub(core).setLength(0.2).add(core);
    p.setXYZ(i, v.x, v.y, v.z);
  }
  body.computeVertexNormals();
  const rest = p.clone();
  const red = solid('#d8262c', 0.18);
  const was = red.color.clone();
  // See-through plastic, red with what's in it. Where the fuel's gone it's
  // pale and clear, with the wall down the middle and the wick's tube.
  const fuel = { value: 1 };
  const charred = { value: 0 };
  red.onBeforeCompile = (shader) => {
    shader.uniforms.fuel = fuel;
    shader.uniforms.charred = charred;
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vIn;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvIn = position;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vIn;\nuniform float fuel, charred;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float top = mix(-1.4, 0.85, fuel) + 0.05 * (1.0 - fuel) * vIn.y * vIn.y * 6.0;
        float dry = smoothstep(top - 0.015, top + 0.015, vIn.x);
        float wall = max(smoothstep(0.27, 0.36, abs(vIn.y)), smoothstep(-1.15, -1.27, vIn.x));
        wall = max(wall, smoothstep(0.045, 0.025, abs(vIn.y)) * 0.8);
        float tube = smoothstep(0.05, 0.035, abs(vIn.y - 0.16)) * step(-1.05, vIn.x);
        vec3 clear_ = mix(mix(diffuseColor.rgb, vec3(0.93, 0.66, 0.63), 0.6), diffuseColor.rgb, wall * 0.75);
        clear_ = mix(clear_, vec3(0.95, 0.92, 0.88), tube * 0.8);
        float line = dry * smoothstep(top + 0.07, top + 0.02, vIn.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(clear_, vec3(1.0, 0.85, 0.82), line * 0.7), dry);
        diffuseColor.a *= mix(1.0, max(0.42, max(wall, max(tube, line)) * 0.85), dry);
        // Burning, it blackens from the far end up.
        float soot = smoothstep(0.0, 0.5, charred * 2.2 - (vIn.x + 1.35) / 2.1 + 0.18 * sin(vIn.x * 17.0 + vIn.y * 11.0) * min(1.0, charred * 4.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.022, 0.018, 0.016), soot * 0.97);
        diffuseColor.a = mix(diffuseColor.a, 1.0, soot);`);
  };
  object.add(mesh(body.translate(-0.3, 0, 0), red));
  let gone = 0;
  let puffed = 0;
  const swell = (t: number) => {
    puffed = t;
    // Out in the middle, where it's weakest, and lumpy with it.
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(rest, i);
      const belly = 1 - Math.min(1, Math.abs(v.x + 0.1) / 1.15) ** 2.5;
      const lumps = 0.5 * Math.sin(v.x * 5.2 + 1) + 0.35 * Math.sin(v.x * 11 + v.y * 6);
      const out = t * belly * (1 + 0.35 * lumps);
      const x = v.x * (1 + 0.06 * t) - 0.3;
      const y = v.y * (1 + 0.62 * out) + 0.1 * t * belly * Math.sin(v.x * 3.1);
      // Shrivelled, it draws up toward the metal, pinched and bent, and slumps.
      const away = Math.min(1, (0.75 - x) / 1.6) * gone;
      const pinch = 1 - away * (0.52 + 0.3 * Math.sin(v.x * 6.3 + 0.7) + 0.12 * Math.sin(v.x * 14 + v.y * 9));
      const z = v.z * (1 + 1.35 * out) * (1 - 0.55 * away + 0.2 * away * Math.sin(v.x * 9 + v.y * 12));
      p.setXYZ(i, 0.75 - (0.75 - x) * (1 - 0.5 * gone), y * pinch + 0.3 * away ** 2, z - 0.1 * away);
    }
    p.needsUpdate = true;
    body.computeVertexNormals();
    red.color.copy(was).lerp(SCORCHED, Math.min(1, Math.max(0, t - 0.15) * 1.25));
    red.roughness = 0.18 + 0.6 * t;
    red.emissive.set('#ff4a0a');
    red.emissiveIntensity = Math.max(0, t - 0.6) * 0.9;
  };
  // Pressed metal guard, with a row of dark vents on both faces.
  const steel = canvasTexture(128, 128, (g) => {
    const shine = g.createLinearGradient(0, 0, 120, 45);
    ['#666972', '#fdfaf2', '#a6a9b1', '#eeeeed'].forEach((c, i) => shine.addColorStop(i / 3, c));
    g.fillStyle = shine;
    g.fillRect(0, 0, 128, 128);
    for (const y of [38, 64, 90]) {
      g.beginPath();
      g.roundRect(49, y - 7, 37, 14, 7);
      g.fillStyle = '#24232b';
      g.fill();
      g.strokeStyle = '#fcf8e8';
      g.stroke();
    }
  });
  part(0.56, 0.78, 0.44, 1.05, 0.08, solid('#ffffff', 0.31, { map: steel, metalness: 0.68 }));
  object.add(mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.34, 18).rotateX(Math.PI / 2).translate(1.3, 0.2, 0), solid('#4b4e52', 0.5, { metalness: 0.8 })));
  part(0.2, 0.34, 0.4, 1.32, 0.05, solid('#1c1c1e', 0.5));
  // Scoring shows on either face. A tapered plume stays attached as it spins.
  const cut = mesh(new THREE.BoxGeometry(0.66, 0.055, 0.47).rotateZ(-0.65).translate(-0.53, 0, 0), solid('#ffc59c'), false);
  const mist = canvasTexture(64, 128, (g) => {
    const fade = g.createLinearGradient(0, 0, 0, 128);
    fade.addColorStop(0, 'rgba(255,255,255,0)');
    fade.addColorStop(0.65, 'rgba(255,255,255,0.65)');
    fade.addColorStop(1, 'white');
    g.fillStyle = fade;
    g.fillRect(0, 0, 64, 128);
    for (let i = 0; i < 12; i++) g.fillRect((i * 19) % 64, 15, 2, 112);
  });
  const plume = mesh(new THREE.CylinderGeometry(0.39, 0.065, 1, 10, 1, true).translate(0, 0.5, 0).rotateZ(Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: mist, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), false);
  plume.position.x = -1.32;
  plume.renderOrder = 7;
  cut.visible = plume.visible = false;
  object.add(cut, plume);
  const leak = (damage: number, length: number, left: number, shrivelled: number) => {
    fuel.value = left;
    if (shrivelled !== gone) {
      gone = charred.value = shrivelled;
      swell(puffed);
    }
    if (red.transparent !== left < 1) {
      red.transparent = left < 1;
      red.needsUpdate = true;
    }
    cut.visible = damage > 0 && gone < 0.08;
    cut.scale.y = damage > 1 ? 1.45 : 1;
    plume.visible = length > 0;
    if (!plume.visible) return;
    plume.scale.set(length, 1, 1);
    const mat = plume.material as THREE.MeshBasicMaterial;
    mat.color.set(damage === 3 ? '#429bff' : '#cee8ff');
    mat.opacity = damage === 3 ? 0.88 : 0.46;
  };
  return { object, swell, leak, tip: new THREE.Vector3(1.5, 0, 0.05), half: 0.24, radius: 1.5, hulls: [boxHull(1.37, 0.41, 0.23)], density: 0.6, bounce: 0.2, friction: 0.5 };
}

// Pressed amber glass. Four cuts run across the lip, deep enough for a
// joint to sit below the rim. The floor and the wall are separate hulls.
function ashtray(): Model {
  const object = new THREE.Group();
  const half = 0.48;
  const profile: Profile = [
    [0, 0.06], [0.94, 0.06], [1, 0], [1.21, 0], [1.31, 0.08], [1.46, 0.76],
    [1.46, 0.88], [1.39, 0.96], [1.11, 0.96], [1.04, 0.9], [0.92, 0.38],
    [0.83, 0.29], [0.7, 0.26], [0, 0.26],
  ];
  const shell = lathe(profile, half, 96);
  const pos = shell.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const row = i % profile.length;
    if (row < 5 || row > 9) continue;
    const d = Math.min(Math.abs(pos.getX(i)), Math.abs(pos.getY(i)));
    const cut = 0.3 * (1 - THREE.MathUtils.smoothstep(d, 0.07, 0.32));
    pos.setZ(i, pos.getZ(i) - cut * (row === 5 ? 0.76 : 1));
  }
  shell.computeVertexNormals();
  const glass = mesh(shell, glassMaterial('#dfa45e', 0.5));
  glass.renderOrder = 3;
  object.add(glass);
  // A cut-glass sunburst under the well and a polished foot.
  const facets = new THREE.InstancedMesh(new THREE.OctahedronGeometry(1), glassMaterial('#ffe2a4', 0.65), 24);
  const m = new THREE.Matrix4();
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    facets.setMatrixAt(i, m.makeRotationZ(a).scale(new THREE.Vector3(i % 2 ? 0.29 : 0.43, 0.064, 0.056))
      .setPosition(0.47 * Math.cos(a), 0.47 * Math.sin(a), 0.2 - half));
  }
  facets.renderOrder = 1;
  object.add(facets, mesh(new THREE.TorusGeometry(1.19, 0.045, 6, 48).translate(0, 0, 0.06 - half), solid('#86552d', 0.23, { metalness: 0.42 })));

  // One draw call for the whole pile. Show more of it as the tray fills.
  const ash = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1), solid('#ffffff'), 128);
  for (let i = 0; i < 128; i++) {
    const a = i * 2.4;
    const r = 0.78 * ((i * 0.75487766) % 1) ** 0.76;
    const size = 0.055 + (i * 0.19) % 0.08;
    ash.setMatrixAt(i, m.makeRotationZ(a * 3).scale(new THREE.Vector3(size, size * 0.64, size * 0.52))
      .setPosition(r * Math.cos(a), r * Math.sin(a), 0.3 - half + (1 - r) * i * 0.0016));
    ash.setColorAt(i, new THREE.Color(['#494441', '#bcb6ab', '#79716b', '#322d2b', '#d7cfc1'][i % 5]));
  }
  ash.computeBoundingSphere();
  ash.count = 0;
  object.add(ash);

  const hulls = [ringHull([[1.2, 0], [1.33, 0.26]], half)];
  for (let i = 0; i < 16; i++) {
    const points = [];
    for (const a of [(i - 0.5) * Math.PI / 8, (i + 0.5) * Math.PI / 8]) {
      const top = i % 4 === 0 ? 0.66 : 0.96;
      for (const [r, z] of [[0.92, 0.26], [1.34, 0.26], [1.46, top], [1.04, top]]) {
        points.push(r * Math.cos(a), r * Math.sin(a), z - half);
      }
    }
    hulls.push(new Float32Array(points));
  }
  return { object, half, radius: 1.55, hulls, density: 2, friction: 0.74, bounce: 0.06, ashtray: ash };
}

function grinder(): Model {
  const object = new THREE.Group();
  const metal = solid('#8d949b', 0.3, { metalness: 0.95 });
  const drum = (r: number, h: number, z: number) => object.add(mesh(new THREE.CylinderGeometry(r, r, h, 48).rotateX(Math.PI / 2).translate(0, 0, z), metal));
  drum(0.95, 0.42, -0.24);
  drum(0.89, 0.1, 0);
  drum(0.95, 0.42, 0.24);
  // Grips round the rim.
  const ridge = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.05, 0.3), metal, 72);
  const m = new THREE.Matrix4();
  for (let i = 0; i < 72; i++) {
    const a = ((i % 36) / 36) * Math.PI * 2;
    ridge.setMatrixAt(i, m.makeRotationZ(a).setPosition(Math.cos(a) * 0.95, Math.sin(a) * 0.95, i < 36 ? 0.24 : -0.24));
  }
  object.add(ridge);
  const leaf = canvasTexture(256, 256, (g) => {
    const enamel = g.createRadialGradient(100, 74, 10, 128, 128, 128);
    enamel.addColorStop(0, '#426157');
    enamel.addColorStop(1, '#0c211e');
    g.fillStyle = enamel;
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#edc07b';
    for (const radius of [105, 119]) {
      g.beginPath();
      g.arc(128, 128, radius, 0, 7);
      g.lineWidth = radius === 105 ? 3 : 7;
      g.stroke();
    }
    g.translate(128, 158);
    g.fillStyle = '#ffe1a0';
    for (const [deg, len] of [[0, 110], [-38, 92], [38, 92], [-76, 64], [76, 64], [-112, 36], [112, 36]]) {
      g.save();
      g.rotate((deg * Math.PI) / 180);
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(len * 0.17, -len * 0.5, 0, -len);
      g.quadraticCurveTo(-len * 0.17, -len * 0.5, 0, 0);
      g.fill();
      g.restore();
    }
    g.fillRect(-3, 0, 6, 40);
  });
  object.add(mesh(new THREE.CircleGeometry(0.84, 40).translate(0, 0, 0.456), solid('#ffffff', 0.52, { map: leaf, metalness: 0.18 })));
  return { object, half: 0.46, radius: 1.1, hulls: [ringHull([[0.97, 0], [0.97, 0.92]], 0.46)], density: 1.6, bounce: 0.15, friction: 0.5 };
}

function bud(): Model {
  const object = new THREE.Group();
  const greens = ['#5f7d2e', '#4c6a27', '#76913c'].map((c) => solid(c, 1));
  for (let i = 0; i < 15; i++) {
    const a = i * 2.4;
    const t = i / 14;
    const r = 0.36 * Math.sin(Math.PI * (0.15 + t * 0.8));
    const g = roughen(new THREE.IcosahedronGeometry(0.27 - 0.1 * t, 3), 0.07, 13 + (i % 3));
    object.add(mesh(g.translate(t * 1.15 - 0.55, Math.cos(a) * r, Math.sin(a) * r * 0.8), greens[i % 3]));
  }
  const hair = solid('#c8702a', 0.9);
  for (let i = 0; i < 16; i++) {
    const a = i * 2.1;
    const x = (i / 16) * 1.1 - 0.5;
    const at = (r: number, dx: number) => new THREE.Vector3(x + dx, Math.cos(a) * r, Math.sin(a) * r * 0.85);
    object.add(mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(at(0.42, 0), at(0.62, 0.05), at(0.58, 0.18)), 5, 0.014, 5), hair, false));
  }
  object.add(mesh(new THREE.CylinderGeometry(0.05, 0.06, 0.25, 8).rotateZ(Math.PI / 2).translate(-0.82, 0, 0), solid('#8a9455', 0.9)));
  return { object, half: 0.42, radius: 0.95, hulls: [new Float32Array(new THREE.IcosahedronGeometry(1, 1).scale(0.8, 0.5, 0.42).attributes.position.array)], density: 0.12, bounce: 0.2, friction: 1 };
}

/** What comes out of a grinder: a little heap of crumbs. */
function ground(): Model {
  const object = new THREE.Group();
  object.add(mesh(roughen(new THREE.SphereGeometry(0.5, 24, 16).scale(1, 0.9, 0.36), 0.06, 12).translate(0, 0, -0.06), solid('#566f2b', 1)));
  const crumbs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1), solid('#ffffff', 1), 70);
  const m = new THREE.Matrix4();
  for (let i = 0; i < 70; i++) {
    const a = i * 2.4;
    const r = 0.72 * Math.sqrt((i + 0.5) / 70);
    const size = 0.035 + (i * 0.37) % 0.04;
    crumbs.setMatrixAt(i, m.makeRotationZ(a * 3).scale(new THREE.Vector3(size * 1.5, size, size))
      .setPosition(r * Math.cos(a), r * Math.sin(a), Math.max(-0.14, 0.18 * Math.sqrt(Math.max(0, 1 - (r / 0.5) ** 2)) - 0.04)));
    crumbs.setColorAt(i, new THREE.Color(['#6f8a38', '#4a6325', '#86a048', '#5a7430', '#a8692f'][i % 5]));
  }
  object.add(crumbs);
  return { object, half: 0.17, radius: 0.7, hulls: [boxHull(0.5, 0.45, 0.17)], density: 0.1, bounce: 0, friction: 1 };
}

const FOOD: Partial<Record<Shape, () => Model>> = { tortilla, queso, dollop, marshmallow, pretzel, cheeto, chip, pizza, d6, d10, d20, coin, joint, bowl, lighter, pong, fish, grinder, ashtray, bud, ground };

// The bottle and its physics survive when the folded paper burns away.
function molotov(): Model {
  const { vessel: sealed, ...bottle } = vessel('gin', 'gin');
  const lip = sealed!.zLip;
  // Pinch the paper at the mouth and let its pleats fan out over the shoulder.
  const cols = 24, rows = 48;
  const sheet = new THREE.PlaneGeometry(1, 1, cols, rows);
  const pos = sheet.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const t = pos.getY(i) + 0.5;
    const u = pos.getX(i) * 2;
    const fold = Math.cos(u * Math.PI * 3) * (0.06 + 0.1 * t);
    const x = 2.1 * t * t * (2 - t);
    const z = lip - 0.3 + 4.9 * t - 5.2 * t * t;
    pos.setXYZ(i, x + fold * (1 - t), u * (0.2 + 1.08 * t), z + fold * t - u * u * t * 0.36);
  }
  sheet.computeVertexNormals();
  const paper = mesh(sheet, napkinPaper());
  bottle.object.add(paper);
  const tip = new THREE.Vector3();
  const burnPaper = (fraction: number) => {
    // PlaneGeometry starts at the free edge. Keep the flame at the last visible fold.
    const row = Math.min(rows, Math.floor(fraction * rows));
    sheet.setDrawRange(row * cols * 6, (rows - row) * cols * 6);
    tip.fromBufferAttribute(pos, row * (cols + 1) + cols / 2);
    paper.visible = row < rows;
  };
  burnPaper(0);
  return { ...bottle, sealed, tip, burnPaper };
}

/** `id`: which cat. */
export function buildModel(kind: string, id = '', wear = 0): Model {
  const { shape } = PROPS[kind];
  if (shape === 'sausage' || shape === 'medallion') return sausage(shape === 'medallion');
  if (shape === 'knife') return knife(wear >= 0.5);
  if (shape === 'ice') return iceCube();
  if (kind === 'billiard') return billiard(ballNumber(wear));
  if (kind === 'molotov') return molotov();
  if (shape === 'napkin') return napkin(id);
  if (shape === 'worm') return worm(id, wear);
  if (shape === 'jello') return jello(id, wear);
  if (shape === 'jelloshot') return jelloshot(id);
  if (shape === 'papercup') return papercup(id);
  if (shape === 'cat') return buildCat(id);
  const model = FOOD[shape]?.() ?? vessel(shape as keyof typeof PROFILES, kind);
  if (['tortilla', 'chip', 'pretzel', 'cheeto'].includes(shape)) {
    model.dip = new Dip(model.object, kind);
    model.dip.coating.visible = wear > 0 && !model.chipTip;
    if (model.chipTip && wear > 0) model.chipTip.geometry.setDrawRange(0, 0);
  }
  return model;
}

export function disposeModel(m: Model): void {
  m.object.traverse((o) => {
    const x = o as THREE.Mesh;
    if (x instanceof THREE.InstancedMesh) x.dispose();
    x.geometry?.dispose();
    for (const mat of [x.material ?? []].flat()) {
      (mat as THREE.MeshStandardMaterial).map?.dispose();
      mat.dispose();
    }
  });
}
