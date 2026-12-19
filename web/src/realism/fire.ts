/**
 * Fire and smoke: an incompressible gas simulated on the GPU over the tabletop
 * ("stable fluids"). Hot gas rises, drags the air round it into curls, cools
 * from flame to nothing, and leaves smoke that thins out.
 *
 * It's flat: a sheet lying on the table as it's seen on screen, in which "up"
 * is away from whoever is looking, the way tall things here lean. So each
 * client runs its own, fed by what's burning, and nothing about it is sent.
 */
import * as THREE from 'three';

export interface Source {
  /** Table units, where it appears against the tabletop. */
  x: number;
  y: number;
  r: number;
  /** Flame, 0…1, and smoke, 0…1. */
  heat: number;
  smoke: number;
  /** Burning spirits rather than paper, 0…1: how blue it is. */
  blue?: number;
  /** Speed it's blown upward at, for a breath out. */
  push?: number;
  /** What it's coming from, if that's a lighter: its own flame does it no harm. */
  of?: string;
}

const MAX_SOURCES = 32;
/** The sheet reaches past the table, so smoke doesn't stop dead at its edge. */
const SPAN = 3200;
const ORIGIN = (2400 - SPAN) / 2;
const STEP = 1 / 60;
const PRESSURE_PASSES = 14;

const QUAD = `varying vec2 p; void main() { p = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const HEAD = `precision highp float; varying vec2 p; uniform sampler2D vel, gas, work; uniform vec2 px, up; uniform float time;`;

const ADVECT = `${HEAD}
  uniform bool isGas;
  void main() {
    vec2 from = p - texture2D(vel, p).xy * ${STEP.toFixed(5)};
    if (isGas) {
      vec4 g = texture2D(gas, from);
      // Flame dies quickly, and fastest where it's thin; smoke lingers.
      g.r = max(0.0, g.r * 0.945 - 0.007);
      g.g = max(0.0, g.g * 0.9915 - 0.0004);
      gl_FragColor = g;
    } else gl_FragColor = texture2D(vel, from) * 0.994;
  }`;

/** Buoyancy, then vorticity confinement to put back the curls the grid loses. */
const PUSH = `${HEAD}
  float curl(vec2 q) {
    return texture2D(vel, q + vec2(px.x, 0.0)).y - texture2D(vel, q - vec2(px.x, 0.0)).y
         - texture2D(vel, q + vec2(0.0, px.y)).x + texture2D(vel, q - vec2(0.0, px.y)).x;
  }
  void main() {
    vec2 v = texture2D(vel, p).xy;
    vec4 g = texture2D(gas, p);
    v += up * (min(g.r, 1.5) * 1.1 + g.g * 0.2) * ${STEP.toFixed(5)};
    float c = curl(p);
    vec2 grad = vec2(abs(curl(p + vec2(px.x, 0.0))) - abs(curl(p - vec2(px.x, 0.0))),
                     abs(curl(p + vec2(0.0, px.y))) - abs(curl(p - vec2(0.0, px.y))));
    grad /= length(grad) + 1e-4;
    v += vec2(grad.y, -grad.x) * c * 0.22;
    // A draft, so nothing burns in a perfectly straight line.
    vec2 side = vec2(-up.y, up.x);
    v += side * sin(time * 2.3 + dot(p, up) * 40.0 + dot(p, side) * 17.0) * 0.0016 * min(1.0, g.r * 3.0 + g.g);
    vec2 edge = smoothstep(vec2(0.0), vec2(0.04), p) * smoothstep(vec2(0.0), vec2(0.04), 1.0 - p);
    gl_FragColor = vec4(clamp(v, -1.2, 1.2) * edge.x * edge.y, 0.0, 1.0);
  }`;

const ADD = `${HEAD}
  uniform vec4 src[${MAX_SOURCES}]; uniform vec3 how[${MAX_SOURCES}]; uniform int n; uniform bool isGas;
  float hash(vec2 q) { return fract(sin(dot(q, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    vec4 v = texture2D(work, p);
    for (int i = 0; i < ${MAX_SOURCES}; i++) {
      if (i >= n) break;
      vec2 d = p - src[i].xy;
      float w = exp(-dot(d, d) / (src[i].z * src[i].z));
      if (w < 0.01) continue;
      float flicker = 0.55 + 0.9 * hash(floor(p / px / 3.0) + floor(time * 24.0));
      if (isGas) {
        v.r = max(v.r, how[i].x * w * flicker * 1.05);
        if (how[i].x > 0.0) v.b = mix(v.b, how[i].z, min(1.0, w * 1.5));
        v.g = min(1.6, v.g + how[i].y * w * 0.11);
      } else v.xy += up * src[i].w * w * 0.12;
    }
    gl_FragColor = v;
  }`;

const DIVERGE = `${HEAD}
  void main() {
    float d = texture2D(vel, p + vec2(px.x, 0.0)).x - texture2D(vel, p - vec2(px.x, 0.0)).x
            + texture2D(vel, p + vec2(0.0, px.y)).y - texture2D(vel, p - vec2(0.0, px.y)).y;
    gl_FragColor = vec4(0.0, d * 0.5, 0.0, 1.0);
  }`;

/** r: pressure so far. g: the divergence it has to cancel. */
const PRESSURE = `${HEAD}
  void main() {
    float s = texture2D(work, p + vec2(px.x, 0.0)).r + texture2D(work, p - vec2(px.x, 0.0)).r
            + texture2D(work, p + vec2(0.0, px.y)).r + texture2D(work, p - vec2(0.0, px.y)).r;
    float d = texture2D(work, p).g;
    gl_FragColor = vec4((s - d) * 0.25, d, 0.0, 1.0);
  }`;

const PROJECT = `${HEAD}
  void main() {
    vec2 g = vec2(texture2D(work, p + vec2(px.x, 0.0)).r - texture2D(work, p - vec2(px.x, 0.0)).r,
                  texture2D(work, p + vec2(0.0, px.y)).r - texture2D(work, p - vec2(0.0, px.y)).r);
    gl_FragColor = vec4(texture2D(vel, p).xy - g, 0.0, 1.0);
  }`;

const SHOW = `
  precision highp float; varying vec2 vUv; uniform sampler2D gas;
  void main() {
    vec4 g = texture2D(gas, vUv);
    float t = clamp(g.r, 0.0, 1.4);
    // Most of a flame is pale yellow; only its thin, cooling edge is orange.
    vec3 fire = mix(vec3(0.8, 0.16, 0.01), vec3(1.0, 0.42, 0.05), smoothstep(0.03, 0.2, t));
    fire = mix(fire, vec3(1.0, 0.68, 0.2), smoothstep(0.18, 0.5, t));
    fire = mix(fire, vec3(1.0, 0.9, 0.58), smoothstep(0.55, 1.15, t));
    // Alcohol burns clean: deep blue at the edge, paler within, and see-through.
    vec3 spirit = mix(vec3(0.03, 0.08, 0.55), vec3(0.16, 0.4, 1.0), smoothstep(0.03, 0.3, t));
    spirit = mix(spirit, vec3(0.62, 0.78, 1.0), smoothstep(0.4, 1.0, t));
    float blue = clamp(g.b, 0.0, 1.0);
    fire = mix(fire, spirit, blue);
    float glow = smoothstep(0.02, 0.32, t);
    fire *= glow;
    float a = (1.0 - exp(-g.g * 1.5)) * 0.72;
    vec3 smoke = mix(vec3(0.66, 0.66, 0.67), vec3(0.3, 0.29, 0.28), clamp(g.g - 0.35, 0.0, 1.0)) + vec3(0.4, 0.2, 0.07) * glow;
    gl_FragColor = vec4(smoke * a * (1.0 - glow) + fire, max(a * (1.0 - glow), glow * mix(0.62, 0.3, blue)));
    if (gl_FragColor.a < 0.004) discard;
  }`;

export class Fire {
  readonly mesh: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.Camera();
  private readonly quad: THREE.Mesh;
  private readonly targets: THREE.WebGLRenderTarget[];
  private vel: THREE.WebGLRenderTarget;
  private gas: THREE.WebGLRenderTarget;
  private spare: THREE.WebGLRenderTarget;
  private other: THREE.WebGLRenderTarget;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly mats: Record<'advect' | 'push' | 'add' | 'diverge' | 'pressure' | 'project', THREE.ShaderMaterial>;
  private readonly show: THREE.ShaderMaterial;
  private behind = 0;
  private lastFed = -Infinity;

  constructor(private readonly r: THREE.WebGLRenderer, size: number) {
    const target = () =>
      new THREE.WebGLRenderTarget(size, size, {
        type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      });
    this.targets = [target(), target(), target(), target()];
    [this.vel, this.gas, this.spare, this.other] = this.targets;
    this.u = {
      vel: { value: null }, gas: { value: null }, work: { value: null },
      px: { value: new THREE.Vector2(1 / size, 1 / size) }, up: { value: new THREE.Vector2(0, -1) }, time: { value: 0 },
      src: { value: Array.from({ length: MAX_SOURCES }, () => new THREE.Vector4()) },
      how: { value: Array.from({ length: MAX_SOURCES }, () => new THREE.Vector3()) },
      n: { value: 0 }, isGas: { value: false },
    };
    const pass = (fragmentShader: string) =>
      new THREE.ShaderMaterial({ vertexShader: QUAD, fragmentShader, uniforms: this.u, depthTest: false, depthWrite: false, blending: THREE.NoBlending });
    this.mats = { advect: pass(ADVECT), push: pass(PUSH), add: pass(ADD), diverge: pass(DIVERGE), pressure: pass(PRESSURE), project: pass(PROJECT) };
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mats.advect);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    this.show = new THREE.ShaderMaterial({
      uniforms: { gas: { value: null } },
      vertexShader: `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: SHOW, transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    const a = ORIGIN / 100;
    const b = (ORIGIN + SPAN) / 100;
    const plane = new THREE.BufferGeometry();
    plane.setAttribute('position', new THREE.Float32BufferAttribute([a, -a, 0, b, -a, 0, b, -b, 0, a, -b, 0], 3));
    plane.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    plane.setIndex([0, 2, 1, 0, 3, 2]);
    this.mesh = new THREE.Mesh(plane, this.show);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 10;
    this.clear();
  }

  /** Anything still in the air? */
  lively(now: number): boolean {
    return now - this.lastFed < 7000;
  }

  /** `away`: which way is up the screen, in physics axes. */
  step(now: number, dt: number, sources: Source[], away: THREE.Vector3): void {
    if (sources.length) this.lastFed = now;
    if (!this.lively(now)) {
      if (this.mesh.visible) this.clear();
      return;
    }
    this.mesh.visible = true;
    const { u } = this;
    u.up.value.set(away.x, -away.y);
    u.n.value = Math.min(MAX_SOURCES, sources.length);
    for (let i = 0; i < u.n.value; i++) {
      const s = sources[i];
      u.src.value[i].set((s.x - ORIGIN) / SPAN, (s.y - ORIGIN) / SPAN, s.r / SPAN, s.push ?? 0);
      u.how.value[i].set(s.heat, s.smoke, s.blue ?? 0);
    }
    const before = this.r.getRenderTarget();
    const auto = this.r.autoClear;
    this.r.autoClear = false;
    this.behind = Math.min(this.behind + dt, STEP * 2);
    while (this.behind >= STEP) {
      this.behind -= STEP;
      u.time.value = (now / 1000) % 1000;
      this.tick();
    }
    this.r.setRenderTarget(before);
    this.r.autoClear = auto;
    this.show.uniforms.gas.value = this.gas.texture;
  }

  private tick(): void {
    const { u, mats } = this;
    const run = (m: THREE.ShaderMaterial, which: 'vel' | 'gas', isGas = false) => {
      u.isGas.value = isGas;
      u.work.value = this[which].texture;
      this.pass(m, this.spare);
      [this[which], this.spare] = [this.spare, this[which]];
      u[which].value = this[which].texture;
    };
    u.vel.value = this.vel.texture;
    u.gas.value = this.gas.texture;
    run(mats.advect, 'gas', true);
    run(mats.advect, 'vel');
    if (u.n.value) {
      run(mats.add, 'gas', true);
      run(mats.add, 'vel');
    }
    run(mats.push, 'vel');
    this.pass(mats.diverge, this.other);
    for (let i = 0; i < PRESSURE_PASSES; i++) {
      u.work.value = this.other.texture;
      this.pass(mats.pressure, this.spare);
      [this.other, this.spare] = [this.spare, this.other];
    }
    u.work.value = this.other.texture;
    this.pass(mats.project, this.spare);
    [this.vel, this.spare] = [this.spare, this.vel];
  }

  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget): void {
    this.quad.material = m;
    this.r.setRenderTarget(to);
    this.r.render(this.scene, this.cam);
  }

  clear(): void {
    const before = this.r.getRenderTarget();
    for (const t of this.targets) {
      this.r.setRenderTarget(t);
      this.r.setClearColor(0, 0);
      this.r.clear();
    }
    this.r.setRenderTarget(before);
    this.lastFed = -Infinity;
    this.mesh.visible = false;
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
    for (const m of [...Object.values(this.mats), this.show]) m.dispose();
    this.quad.geometry.dispose();
    this.mesh.geometry.dispose();
  }
}
