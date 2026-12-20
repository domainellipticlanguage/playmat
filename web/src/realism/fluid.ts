/**
 * Spilled drink: a shallow-water simulation on the GPU covering the tabletop.
 *
 * It's the "virtual pipes" scheme: each cell holds a depth, and water flows to
 * a neighbor in proportion to the difference in surface height. On top of
 * plain water it knows that
 *  - a dry surface resists being wetted, so a puddle stops with a rounded,
 *    irregular edge instead of thinning out to nothing;
 *  - glasses standing in the way are walls;
 *  - napkins draw it in from around them, and soak it up;
 *  - knife scratches are channels, so beer runs along whatever you carved;
 *  - each drink tints what's under it by absorbing light with depth, and
 *    drinks mix.
 */
import * as THREE from 'three';

export interface Splat {
  /** Table units. */
  x: number;
  y: number;
  /** Volume, in table-units² at unit depth. */
  amount: number;
  /** Where it was heading, −1…1. */
  vx: number;
  vy: number;
  absorb: readonly [number, number, number];
}

const MAX_SPLATS = 512;
const MAX_DISCS = 16;
const MAX_BLAZE = 16;
const MAX_FIZZ = 12;
const TABLE = 2400;
/** The wooden part (see Battlefield's surfaceInset). */
const EDGE = 60 / TABLE;

const QUAD = `varying vec2 uv_; void main() { uv_ = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

/** Shared by the passes: bed height, with walls where glasses stand. */
const GROUND = `
  uniform sampler2D depth, bed; uniform vec2 px; uniform vec3 walls[${MAX_DISCS}]; uniform int nWalls;
  uniform vec4 mops[4]; uniform int nMops;
  float napkin(vec2 p) {
    float on = 0.0;
    for (int i = 0; i < 4; i++) {
      if (i >= nMops) break;
      on = max(on, mops[i].w * (1.0 - smoothstep(mops[i].z * 0.8, mops[i].z, distance(p, mops[i].xy))));
    }
    return on;
  }
  bool onTable(vec2 p) { return all(greaterThan(p, vec2(${EDGE.toFixed(4)}))) && all(lessThan(p, vec2(${(1 - EDGE).toFixed(4)}))); }
  float ground(vec2 p) {
    for (int i = 0; i < ${MAX_DISCS}; i++) {
      if (i >= nWalls) break;
      if (distance(p, walls[i].xy) < walls[i].z) return 50.0;
    }
    return -1.6 * texture2D(bed, p).r - 1.5 * napkin(p);
  }
`;

const FLOW = `
  precision highp float; varying vec2 uv_; uniform sampler2D flow;
  ${GROUND}
  // How deep liquid must pile up before it creeps onto dry wood: lumpy, so
  // puddles come out blobby rather than round.
  float grip(vec2 p) {
    p *= 26.0;
    return 1.0 + 0.4 * sin(p.x * 1.1 + 2.0 * sin(p.y * 0.6)) * sin(p.y * 1.2 + 1.5 * sin(p.x * 0.7))
               + 0.08 * sin(p.x * 3.1 + p.y * 2.3);
  }
  float out_(float h, float top, vec2 q, float was) {
    if (!onTable(q)) return max(0.0, was * 0.96 + 0.2 * h);
    float hq = texture2D(depth, q).r;
    float f = max(0.0, was * 0.955 + 0.11 * (top - hq - ground(q)));
    if (hq < 0.03 && h + (top - h - ground(q)) < grip(q)) f = 0.0;
    return f;
  }
  void main() {
    float h = texture2D(depth, uv_).r;
    if (h < 0.0005 || !onTable(uv_)) { gl_FragColor = vec4(0.0); return; }
    float top = h + ground(uv_);
    vec4 was = texture2D(flow, uv_);
    vec4 f = vec4(
      out_(h, top, uv_ - vec2(px.x, 0.0), was.x), out_(h, top, uv_ + vec2(px.x, 0.0), was.y),
      out_(h, top, uv_ - vec2(0.0, px.y), was.z), out_(h, top, uv_ + vec2(0.0, px.y), was.w));
    // Wet wood holds on to a film, so a puddle never tears itself apart.
    float spare = max(0.0, h - 0.4) * 0.9;
    float total = f.x + f.y + f.z + f.w;
    if (total > spare) f *= spare / total;
    gl_FragColor = f;
  }`;

const MOVE = `
  precision highp float; varying vec2 uv_; uniform sampler2D flow; uniform float dry;
  uniform vec4 blaze[${MAX_BLAZE}]; uniform int nBlaze;
  ${GROUND}
  vec4 from(vec2 q, int side) {
    vec4 f = texture2D(flow, q);
    float a = side == 0 ? f.y : side == 1 ? f.x : side == 2 ? f.w : f.z;
    vec4 s = texture2D(depth, q);
    // Color travels with the liquid it's dissolved in.
    return s.r > 0.0005 ? vec4(a, s.gba * (a / s.r)) : vec4(a, vec3(0.0));
  }
  void main() {
    if (!onTable(uv_)) { gl_FragColor = vec4(0.0); return; }
    vec4 s = texture2D(depth, uv_);
    vec4 f = texture2D(flow, uv_);
    float gone = s.r > 0.0005 ? (f.x + f.y + f.z + f.w) / s.r : 0.0;
    s *= 1.0 - min(gone, 1.0);
    s += from(uv_ - vec2(px.x, 0.0), 0) + from(uv_ + vec2(px.x, 0.0), 1)
       + from(uv_ - vec2(0.0, px.y), 2) + from(uv_ + vec2(0.0, px.y), 3);
    // Burning off.
    float off = dry;
    for (int i = 0; i < ${MAX_BLAZE}; i++) {
      if (i >= nBlaze) break;
      if (distance(uv_, blaze[i].xy) < blaze[i].z) off = max(off, dry + blaze[i].w);
    }
    float keep = s.r > 0.0 ? max(0.0, s.r - off) / s.r : 0.0;
    keep *= 1.0 - 0.035 * napkin(uv_);
    s *= keep;
    gl_FragColor = s.r < 0.002 ? vec4(0.0) : min(s, vec4(60.0));
  }`;

const SHOW = `
  precision highp float; varying vec2 vUv; uniform sampler2D depth; uniform vec2 px; uniform vec3 eye; varying vec3 vP;
  uniform vec4 fizz[${MAX_FIZZ}]; uniform int nFizz; uniform float time;
  // Specks that come up, burst, and come up again somewhere else: anywhere at
  // all, so look next door too. Kept to their own squares, they'd show a grid.
  float bubbles(vec2 p, float rate, float many) {
    float wide = fwidth(p.x) + fwidth(p.y);
    float sum = 0.0;
    for (int i = -1; i <= 1; i++) for (int j = -1; j <= 1; j++) {
      vec2 id = floor(p) + vec2(i, j);
      float r = fract(sin(dot(id, vec2(127.1, 311.7))) * 43758.5);
      float t = time * rate * (0.5 + r) + r * 9.0;
      vec3 o = fract(sin(vec3(dot(id, vec2(269.5, 183.3)), dot(id, vec2(113.5, 271.9)), dot(id, vec2(71.7, 419.2))) + floor(t) * 1.7) * 43758.5);
      float size = 0.1 + 0.14 * o.x * o.y;
      sum += step(o.z, many) * smoothstep(size + wide * 0.4, size * 0.3, distance(p, id + o.xy)) * (1.0 - 0.7 * fract(t));
    }
    return min(sum, 1.0);
  }
  void main() {
    vec4 s = texture2D(depth, vUv);
    // Round off the grid: the edge is where a blurred depth crosses a line.
    float soft = s.r * 0.2; vec2 g = vec2(0.0);
    vec4 mixed = s * 0.2;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 0.7854;
      vec2 d = vec2(cos(a), sin(a));
      vec4 t = texture2D(depth, vUv + d * px * (i % 2 == 0 ? 6.0 : 3.2));
      g += d * min(t.r, 2.0);
      soft += min(t.r, 1.5) * 0.1; mixed += t * 0.1;
    }
    s = mixed;
    float cover = smoothstep(0.2, 0.34, soft);
    if (cover < 0.004) discard;
    // The slope of the same blur: a soft meniscus at the edge, flat inside.
    vec3 n = normalize(vec3(-g * 0.3, 1.0));
    vec3 view = normalize(eye - vP);
    vec3 lit = exp(-s.gba / max(s.r, 0.001) * (0.5 + min(s.r, 2.2)) * 1.25);
    float keep = dot(lit, vec3(0.34, 0.42, 0.24));
    float alpha = (1.0 - keep) * 0.92;
    vec3 tint = lit * (0.55 + 0.3 * n.z) * alpha;
    vec3 sun = normalize(vec3(0.45, 0.55, 0.85));
    float shine = pow(max(dot(n, normalize(sun + view)), 0.0), 220.0) * 0.8;
    float sky = pow(1.0 - max(dot(n, view), 0.0), 3.0) * 0.5 + length(n.xy) * 0.16 * max(0.0, dot(n.xy, vec2(0.6, 0.8)) + 0.3);
    vec3 gloss = vec3(1.0, 0.97, 0.9) * (shine + sky);
    float shade = length(n.xy) * 0.35;
    vec3 c = tint * (1.0 - shade) + gloss;
    float white = 0.0;
    for (int i = 0; i < ${MAX_FIZZ}; i++) {
      if (i >= nFizz) break;
      white = max(white, fizz[i].w * (1.0 - smoothstep(fizz[i].z * 0.6, fizz[i].z, distance(vUv, fizz[i].xy))));
    }
    if (white > 0.0) {
      vec2 p = vUv * ${TABLE.toFixed(1)};
      // It gathers in patches, and along the edge, and those go last.
      vec2 w = p / 46.0;
      float patch_ = 0.5 + 0.5 * sin(w.x + 1.7 * sin(w.y * 0.8 + 1.0)) * sin(w.y * 1.2 + 1.4 * sin(w.x * 0.7));
      float edge = 1.0 - smoothstep(0.3, 1.0, soft);
      float foam = smoothstep(1.0 - white, 1.5 - white, max(patch_ * 0.85, edge));
      white = min(1.0, foam * 0.16 + (bubbles(p / 14.0, 1.5, 0.05 + 0.5 * foam) + 0.7 * bubbles(p / 8.5 + 31.3, 2.2, 0.04 + 0.5 * foam)) * 0.6) * smoothstep(0.0, 0.35, white);
      c = mix(c, vec3(0.95), white);
    }
    gl_FragColor = vec4(c, clamp(max(max(alpha + shade * 0.4, white), max(gloss.r, 0.0)), 0.0, 1.0)) * cover;
  }`;

export class Fluid {
  /** The surface to put in the scene (physics units). */
  readonly mesh: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.Camera();
  private readonly quad: THREE.Mesh;
  private depth: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private flow: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private readonly probe: THREE.WebGLRenderTarget;
  private readonly flowMat: THREE.ShaderMaterial;
  private readonly moveMat: THREE.ShaderMaterial;
  private readonly showMat: THREE.ShaderMaterial;
  private readonly probeMat: THREE.ShaderMaterial;
  private readonly leftMat: THREE.ShaderMaterial;
  private readonly splatScene = new THREE.Scene();
  private readonly splats: THREE.Points;
  private readonly splatMat: THREE.ShaderMaterial;
  private readonly bedCanvas = document.createElement('canvas');
  private readonly bed: THREE.CanvasTexture;
  private readonly shared: Record<string, THREE.IUniform>;
  private queue: Splat[] = [];
  private lastSplat = -Infinity;
  private lastStep = 0;

  /** False if this GPU can't render to the float textures it needs. */
  static supported(r: THREE.WebGLRenderer): boolean {
    return !!(r.extensions.get('EXT_color_buffer_float') || r.extensions.get('EXT_color_buffer_half_float'));
  }

  constructor(private readonly r: THREE.WebGLRenderer, readonly size: number) {
    const target = () =>
      new THREE.WebGLRenderTarget(size, size, {
        type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
        minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      });
    this.depth = [target(), target()];
    this.flow = [target(), target()];
    this.probe = new THREE.WebGLRenderTarget(96, 96, { depthBuffer: false });
    this.bedCanvas.width = this.bedCanvas.height = size;
    this.bed = new THREE.CanvasTexture(this.bedCanvas);
    this.bed.flipY = false;
    this.setCuts([]);

    const walls = Array.from({ length: MAX_DISCS }, () => new THREE.Vector3());
    this.shared = {
      px: { value: new THREE.Vector2(1 / size, 1 / size) },
      bed: { value: this.bed }, walls: { value: walls }, nWalls: { value: 0 },
      depth: { value: null }, flow: { value: null },
      nMops: { value: 0 }, mops: { value: Array.from({ length: 4 }, () => new THREE.Vector4()) },
    };
    const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform> = {}) =>
      new THREE.ShaderMaterial({
        vertexShader: QUAD, fragmentShader, uniforms: { ...this.shared, ...uniforms },
        depthTest: false, depthWrite: false, blending: THREE.NoBlending,
      });
    this.flowMat = pass(FLOW);
    this.moveMat = pass(MOVE, { dry: { value: 0 }, blaze: { value: Array.from({ length: MAX_BLAZE }, () => new THREE.Vector4()) }, nBlaze: { value: 0 } });
    this.probeMat = pass(`varying vec2 uv_; uniform sampler2D depth; void main() { vec4 s = texture2D(depth, uv_); gl_FragColor = vec4(s.r * 0.5, exp(-s.gba / max(s.r, 0.001))); }`);
    this.leftMat = pass(`varying vec2 uv_; uniform sampler2D depth; void main() {
      float most = 0.0;
      for (int i = 0; i < 5; i++) for (int j = 0; j < 5; j++) most = max(most, texture2D(depth, uv_ + (vec2(i, j) - 2.0) / ${(5 * 96).toFixed(1)}).r);
      gl_FragColor = vec4(most * 0.5);
    }`);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.flowMat);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);

    const g = new THREE.BufferGeometry();
    for (const [name, n] of [['position', 3], ['what', 4], ['push', 2]] as const) {
      g.setAttribute(name, new THREE.BufferAttribute(new Float32Array(MAX_SPLATS * n), n).setUsage(THREE.DynamicDrawUsage));
    }
    this.splatMat = new THREE.ShaderMaterial({
      uniforms: { size: { value: 9 }, toFlow: { value: false } },
      vertexShader: `
        attribute vec4 what; attribute vec2 push; varying vec4 vW; varying vec2 vPush; uniform float size;
        void main() { vW = what; vPush = push; gl_PointSize = size; gl_Position = vec4(position.xy * 2.0 - 1.0, 0.0, 1.0); }`,
      fragmentShader: `
        varying vec4 vW; varying vec2 vPush; uniform bool toFlow;
        void main() {
          vec2 d = gl_PointCoord * 2.0 - 1.0;
          float w = max(0.0, 1.0 - dot(d, d));
          float a = vW.x * w;
          gl_FragColor = toFlow ? a * 0.5 * vec4(max(-vPush.x, 0.0), max(vPush.x, 0.0), max(-vPush.y, 0.0), max(vPush.y, 0.0))
                                : vec4(a, a * vW.yzw);
        }`,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendEquation: THREE.AddEquation,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor,
    });
    this.splats = new THREE.Points(g, this.splatMat);
    this.splats.frustumCulled = false;
    this.splatScene.add(this.splats);

    this.showMat = new THREE.ShaderMaterial({
      uniforms: { depth: { value: null }, px: this.shared.px, eye: { value: new THREE.Vector3() }, time: { value: 0 }, nFizz: { value: 0 }, fizz: { value: Array.from({ length: MAX_FIZZ }, () => new THREE.Vector4()) } },
      vertexShader: `varying vec2 vUv; varying vec3 vP; void main() { vUv = uv; vP = position; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0); }`,
      fragmentShader: SHOW,
      transparent: true, premultipliedAlpha: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    // Grid space has y running with the table's y (down); the scene's runs up.
    const plane = new THREE.BufferGeometry();
    plane.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.02, 24, 0, 0.02, 24, -24, 0.02, 0, -24, 0.02], 3));
    plane.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    plane.setIndex([0, 2, 1, 0, 3, 2]);
    this.mesh = new THREE.Mesh(plane, this.showMat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 1;
    this.clear();
  }

  splat(s: Splat): void {
    if (this.queue.length < MAX_SPLATS * 3) this.queue.push(s);
  }

  /** Scratches become channels in the bed. */
  setCuts(cuts: { pts: number[] }[]): void {
    const g = this.bedCanvas.getContext('2d')!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#000';
    g.fillRect(0, 0, this.size, this.size);
    g.setTransform(this.size / TABLE, 0, 0, this.size / TABLE, 0, 0);
    g.strokeStyle = '#fff';
    g.lineWidth = 13;
    g.lineCap = g.lineJoin = 'round';
    for (const { pts } of cuts) {
      g.beginPath();
      for (let i = 0; i < pts.length; i += 2) g.lineTo(pts[i], pts[i + 1]);
      g.stroke();
    }
    this.bed.needsUpdate = true;
  }

  /** Still moving? Once settled it only needs a look now and then to dry. */
  lively(now: number): boolean {
    return this.queue.length > 0 || now - this.lastSplat < 9000;
  }

  get present(): boolean {
    return this.mesh.visible;
  }

  /** Where it's on fire: [x, y, radius] in table units. */
  blaze: [number, number, number][] = [];

  /** Milliseconds between steps once a puddle has settled. */
  static readonly IDLE_MS = 500;
  private drying = 0;
  private lastLook = 0;
  private gone = false;

  /**
   * Advance the puddles. Circles are [x, y, radius] in table units: `walls`
   * are glasses standing on the table, `mops` are napkins (`busy`: on the move),
   * with how well each still takes anything up.
   */
  step(now: number, walls: [number, number, number][], mops: [number, number, number, number][], busy: boolean): void {
    if (!this.mesh.visible && !this.queue.length) return;
    const lively = this.lively(now) || busy || this.blaze.length > 0;
    if (!lively && now - this.lastStep < Fluid.IDLE_MS) return;
    const elapsed = Math.min(1, (now - this.lastStep) / 1000);
    this.lastStep = now;

    const fill = (u: THREE.IUniform, n: THREE.IUniform, from: [number, number, number][]) => {
      n.value = Math.min(from.length, u.value.length);
      for (let i = 0; i < n.value; i++) u.value[i].set(from[i][0] / TABLE, from[i][1] / TABLE, from[i][2] / TABLE);
    };
    fill(this.shared.walls, this.shared.nWalls, walls);
    const { mops: m, nMops } = this.shared;
    nMops.value = Math.min(mops.length, m.value.length);
    for (let i = 0; i < nMops.value; i++) m.value[i].set(mops[i][0] / TABLE, mops[i][1] / TABLE, mops[i][2] / TABLE, mops[i][3]);

    const before = this.r.getRenderTarget();
    const auto = this.r.autoClear;
    this.r.autoClear = false;
    if (this.queue.length) this.addSplats(now);
    const steps = this.size > 300 ? 4 : 2;
    // A film takes about five minutes to dry. The textures can't hold a
    // frame's worth of that, so it's saved up and taken off in one go.
    this.drying += elapsed * 0.0028;
    const { blaze, nBlaze } = this.moveMat.uniforms;
    nBlaze.value = Math.min(MAX_BLAZE, this.blaze.length);
    // A glassful, spread out, is gone in five seconds or so.
    for (let i = 0; i < nBlaze.value; i++) blaze.value[i].set(...(this.blaze[i].map((v) => v / TABLE) as [number, number, number]), Math.min(0.02, (elapsed * 0.16) / steps));
    for (let i = 0; i < steps; i++) {
      const due = i === 0 && this.drying > 0.004;
      this.moveMat.uniforms.dry.value = due ? this.drying : 0;
      if (due) this.drying = 0;
      this.shared.depth.value = this.depth[0].texture;
      this.shared.flow.value = this.flow[0].texture;
      this.pass(this.flowMat, this.flow[1]);
      this.flow.reverse();
      this.shared.flow.value = this.flow[0].texture;
      this.pass(this.moveMat, this.depth[1]);
      this.depth.reverse();
    }
    this.r.setRenderTarget(before);
    this.r.autoClear = auto;
    this.showMat.uniforms.depth.value = this.depth[0].texture;
    // No deadline: it's over when it has all dried up.
    if (!lively && now - this.lastLook > 5000) {
      this.lastLook = now;
      void this.anyLeft().then((left) => !left && !this.gone && this.lastSplat < now && this.clear()).catch(() => undefined);
    }
  }

  private pass(m: THREE.ShaderMaterial, to: THREE.WebGLRenderTarget): void {
    this.quad.material = m;
    this.r.setRenderTarget(to);
    this.r.render(this.scene, this.cam);
  }

  private addSplats(now: number): void {
    const batch = this.queue.splice(0, MAX_SPLATS);
    const g = this.splats.geometry;
    const cell = TABLE / this.size;
    const size = this.size > 300 ? 11 : 7;
    this.splatMat.uniforms.size.value = size;
    // The paraboloid kernel sums to π r² / 2 cells.
    const spread = cell * cell * Math.PI * (size / 2) ** 2 * 0.5;
    batch.forEach((s, i) => {
      g.attributes.position.setXYZ(i, s.x / TABLE, s.y / TABLE, 0);
      g.attributes.what.setXYZW(i, s.amount / spread, ...s.absorb);
      g.attributes.push.setXY(i, s.vx, s.vy);
    });
    for (const a of Object.values(g.attributes)) a.needsUpdate = true;
    g.setDrawRange(0, batch.length);
    this.splatMat.uniforms.toFlow.value = false;
    this.r.setRenderTarget(this.depth[0]);
    this.r.render(this.splatScene, this.cam);
    this.splatMat.uniforms.toFlow.value = true;
    this.r.setRenderTarget(this.flow[0]);
    this.r.render(this.splatScene, this.cam);
    this.lastSplat = now;
    this.mesh.visible = true;
  }

  /** Is there anything still to be seen? Takes the deepest of every few cells,
   * so as not to overlook a lone drop. */
  private async anyLeft(): Promise<boolean> {
    const n = this.probe.width;
    const before = this.r.getRenderTarget();
    this.shared.depth.value = this.depth[0].texture;
    this.pass(this.leftMat, this.probe);
    this.r.setRenderTarget(before);
    const px = new Uint8Array(n * n * 4);
    await this.r.readRenderTargetPixelsAsync(this.probe, 0, 0, n, n, px);
    for (let i = 0; i < px.length; i += 4) if (px[i] > 12) return true;
    return false;
  }

  /**
   * What's lying where, read back without stalling: asked about a spot, gives
   * the color light comes through it, or null where it's dry.
   */
  async sample(): Promise<(x: number, y: number) => [number, number, number] | null> {
    const n = this.probe.width;
    const before = this.r.getRenderTarget();
    this.shared.depth.value = this.depth[0].texture;
    this.pass(this.probeMat, this.probe);
    this.r.setRenderTarget(before);
    const px = new Uint8Array(n * n * 4);
    await this.r.readRenderTargetPixelsAsync(this.probe, 0, 0, n, n, px);
    return (x, y) => {
      const i = Math.floor((x / TABLE) * n);
      const j = Math.floor((y / TABLE) * n);
      if (i < 0 || j < 0 || i >= n || j >= n) return null;
      const at = (j * n + i) * 4;
      return px[at] > 25 ? [px[at + 1] / 255, px[at + 2] / 255, px[at + 3] / 255] : null;
    };
  }

  /** Where it's fizzing: [x, y, radius, how much] in table units. */
  setFizz(now: number, at: (readonly [number, number, number, number])[]): void {
    const { fizz, nFizz, time } = this.showMat.uniforms;
    time.value = (now / 1000) % 1000;
    nFizz.value = Math.min(MAX_FIZZ, at.length);
    at.slice(-MAX_FIZZ).forEach(([x, y, r, much], i) => fizz.value[i].set(x / TABLE, y / TABLE, r / TABLE, much));
  }

  get fizzing(): boolean {
    return this.mesh.visible && this.showMat.uniforms.nFizz.value > 0;
  }

  setEye(x: number, y: number, z: number): void {
    this.showMat.uniforms.eye.value.set(x, y, z);
  }

  /** Told when there's none left. */
  /** All of it, for somebody else's screen: six bytes for each wet spot, being
   * where, how deep, and its color. */
  async pack(): Promise<string> {
    if (!this.mesh.visible) return '';
    const n = this.probe.width;
    const before = this.r.getRenderTarget();
    this.shared.depth.value = this.depth[0].texture;
    this.pass(this.probeMat, this.probe);
    this.r.setRenderTarget(before);
    const px = new Uint8Array(n * n * 4);
    await this.r.readRenderTargetPixelsAsync(this.probe, 0, 0, n, n, px);
    let out = '';
    for (let i = 0; i < n * n; i++) {
      if (px[i * 4] > 8) out += String.fromCharCode(i >> 8, i & 255, px[i * 4], px[i * 4 + 1], px[i * 4 + 2], px[i * 4 + 3]);
    }
    return btoa(out);
  }

  /** In place of whatever's here. */
  unpack(packed: string): void {
    this.clear();
    const n = this.probe.width;
    const cell = TABLE / n;
    let raw = '';
    try {
      raw = atob(packed);
    } catch {
      return;
    }
    for (let i = 0; i + 5 < raw.length && i < n * n * 6; i += 6) {
      const b = [0, 1, 2, 3, 4, 5].map((k) => raw.charCodeAt(i + k));
      const at = b[0] * 256 + b[1];
      if (at >= n * n) continue;
      this.queue.push({
        x: ((at % n) + 0.5) * cell, y: (Math.floor(at / n) + 0.5) * cell, vx: 0, vy: 0, amount: ((b[2] / 255) * 2) * cell * cell,
        absorb: [b[3], b[4], b[5]].map((c) => -Math.log(Math.max(1, c) / 255)) as [number, number, number],
      });
    }
  }

  onClear?: () => void;

  clear(): void {
    this.onClear?.();
    const before = this.r.getRenderTarget();
    for (const t of [...this.depth, ...this.flow]) {
      this.r.setRenderTarget(t);
      this.r.setClearColor(0, 0);
      this.r.clear();
    }
    this.r.setRenderTarget(before);
    this.queue = [];
    this.lastSplat = -Infinity;
    this.mesh.visible = false;
  }

  dispose(): void {
    this.gone = true;
    for (const t of [...this.depth, ...this.flow, this.probe]) t.dispose();
    for (const m of [this.flowMat, this.moveMat, this.showMat, this.probeMat, this.leftMat, this.splatMat]) m.dispose();
    this.mesh.geometry.dispose();
    this.quad.geometry.dispose();
    this.splats.geometry.dispose();
    this.bed.dispose();
  }
}
