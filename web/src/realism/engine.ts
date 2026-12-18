/**
 * Realistic mode's physics and rendering: a transparent WebGL canvas laid over
 * the (DOM) table. Loaded on demand, and only runs while something moves — a
 * settled table costs nothing.
 *
 * The camera is a fixed eye above the table, set back toward my edge, with an
 * off-axis projection arranged so the tabletop plane lands pixel-for-pixel on
 * the DOM table at any pan or zoom. Things with height lean away from me, as
 * they would if I were sitting there.
 *
 * Physics units are 100 table units; x right, y away from seat 0, z up.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { CARD_H, CARD_W, DIE, TABLE, screenToWorld, type ViewTransform } from '../view';
import { cardName, useGame } from '../store';
import { useUI } from '../uiStore';
import * as actions from '../actions';
import { dieShape } from '../components/TableDie';
import { CARD_BURNS, DIRTY, LIQUIDS, PROPS } from './catalog';
import { Fire, type Source } from './fire';
import { Fluid } from './fluid';
import { NAPKIN_CELLS, buildModel, disposeModel, type Model } from './models';
import { carveLive } from './carve';
import {
  HELD, MOVING, RESTING, TAB, burnedOut, cutTable, dieOf, dieProp, douse, engineHooks, ignite, props, removeProps, sendProps, sendPuff, stain, useRealism,
  type Fling, type PropRec,
} from './sync';

const STEP = 1 / 120;
/** Slower than true gravity at this scale, so falls and spills read well. */
const GRAVITY = 160;
const EYE_HEIGHT = 42;
const EYE_BACK = 17;
/** Below this a prop has fallen past the table and is gone. */
const FLOOR = -28;
const MAX_DROPS = 1600;
/** A peer silent this long mid-motion has left; someone else picks it up. */
const ABANDONED_MS = 3000;

interface Prop {
  rec: PropRec;
  model: Model;
  body: RAPIER.RigidBody;
  heard: number;
  sent: number;
  /** Final pose still to be repeated (the channel may drop one). */
  echoAt: number;
  stillFor: number;
  /** Where it last was when it last went anywhere, and how long ago. */
  post: { p: THREE.Vector3; for: number };
  /** Napkins: wet underneath until about this time. */
  soakingUntil: number;
  /** Dice: in the middle of a roll worth announcing. */
  rolling: boolean;
  /** Somebody else's die that's been going fast enough to be a roll. */
  spun: boolean;
  /** Times it's been tapped off the edge it landed on. */
  nudges: number;
  slosh: { x: number; y: number; vx: number; vy: number; lastV: THREE.Vector3 };
  pourDebt: number;
  /** When somebody last took a hit from it (or flicked it). */
  hitAt: number;
  shownP: THREE.Vector3;
  shownQ: THREE.Quaternion;
}

/**
 * A die that belongs to the game (CardState.die) and is lying still: just its
 * body. The game says where it is and what it shows; nothing here is shared.
 * Set in motion, it's a prop like any other until it lands (see setRolling).
 */
interface Die {
  kind: string;
  value: number;
  model: Model;
  body: RAPIER.RigidBody;
  p: THREE.Vector3;
  q: THREE.Quaternion;
  /** How it lies showing `value`. */
  flat: THREE.Quaternion;
  /** Just landed: give the game's own record until then to catch up. */
  until: number;
  lifted: boolean;
  /** Where it's meant to be, and since when that has been inside another die. */
  goal: THREE.Vector3;
  clashAt: number;
  /** I just let go of it. */
  mineAt: number;
}

interface Hold {
  prop: Prop;
  pointerId: number;
  /** Where the pointer is, viewport-local. */
  at: { x: number; y: number };
  start: { x: number; y: number };
  /** Where on the prop my hand is, from its origin. */
  grip: THREE.Vector3;
  /** 0: held high enough to control. 1: by the bottom, so it's top-heavy. */
  low: number;
  /** How high off the table the hand started. */
  z: number;
  /** From the pointer's ray to the hand. */
  offset: THREE.Vector3;
  /** The hand's last velocity, and its smoothed acceleration. */
  v: THREE.Vector3;
  a: THREE.Vector3;
  tilt: number;
  tipping: number;
  moved: boolean;
  menuTimer: ReturnType<typeof setTimeout> | null;
}

interface Drop {
  p: THREE.Vector3;
  v: THREE.Vector3;
  amount: number;
  absorb: readonly [number, number, number];
  mine: boolean;
}

/** Crucible closes an open card menu on a document-level pointerdown, which the
 * presses we swallow would never become. */
const closeCardMenus = () => document.dispatchEvent(new PointerEvent('pointerdown'));

const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpC = new THREE.Color();
const UP = new THREE.Vector3(0, 0, 1);
const BLACK = new THREE.Color('#0d0a08');
const GREY = new THREE.Color('#6b6864');
/** One hit, in and out. */
const HIT_MS = 4200;
/** How high a die is carried: clear of the others. */
const LIFT = 1.6;

/** A soft white blob, for smoke. */
function softDot(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(255,255,255,1)');
  fade.addColorStop(0.5, 'rgba(255,255,255,0.45)');
  fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export class Engine {
  private readonly r: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera();
  private readonly sun = new THREE.DirectionalLight('#fff1dc', 1.9);
  private readonly world = new RAPIER.World({ x: 0, y: 0, z: -GRAVITY });
  private readonly entities = new Map<string, Prop>();
  private readonly dice = new Map<string, Die>();
  /** Dice that wouldn't fit where they were put, so as not to keep trying. */
  private readonly jostled = new Map<string, { at: number; n: number }>();
  private fluid: Fluid | null = null;
  private fire: Fire | null = null;
  private readonly firelight = new THREE.PointLight('#ff8a2e', 0, 14, 1.4);
  /** How long the lighter has been held to each thing. */
  private heating = new Map<string, number>();
  /** Fires I started, or that spread from them: mine to spread and put out. */
  private readonly myFires = new Set<string>();
  private lastSpread = 0;
  private lastSprite = 0;
  private drops: Drop[] = [];
  private readonly dropPoints: THREE.Points;
  private flying: { body: RAPIER.RigidBody; from: THREE.Vector3; d: THREE.Vector3; t0: number; ms: number }[] = [];
  private labels: { sprite: THREE.Sprite; until: number }[] = [];
  private hold: Hold | null = null;
  private cutting: { pointerId: number; pts: number[]; since: number } | null = null;
  private view: ViewTransform = { k: 0.3, theta: 0, cx: 0, cy: 0 };
  private readonly eye = new THREE.Vector3();
  private readonly right = new THREE.Vector3(1, 0, 0);
  private readonly away = new THREE.Vector3(0, 1, 0);
  private size = { w: 1, h: 1 };
  private raf = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private last = 0;
  private behind = 0;
  private busyUntil = 0;
  private lastSend = 0;
  private spilledUntil = 0;
  private lastWetCheck = 0;
  private lastMop = 0;
  private lastSoak = 0;
  private puffs: { sprite: THREE.Sprite; born: number; life: number; v: THREE.Vector3; flame: boolean }[] = [];
  private readonly haze = softDot();
  private dustyUntil = 0;
  private quality = 2;
  private running = false;
  /** Time spent in slow frames, and in all of them, since last judged. */
  private slow = 0;
  private total = 0;
  private dead = false;
  private readonly cleanup: (() => void)[] = [];

  static async create(host: HTMLElement, canvas: HTMLCanvasElement): Promise<Engine> {
    await RAPIER.init();
    return new Engine(host, canvas);
  }

  private constructor(private readonly host: HTMLElement, private readonly canvas: HTMLCanvasElement) {
    this.world.numSolverIterations = 8;
    this.r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.r.setClearColor(0, 0);
    this.r.toneMapping = THREE.NoToneMapping;

    const pmrem = new THREE.PMREMGenerator(this.r);
    const room = new RoomEnvironment();
    this.scene.environment = pmrem.fromScene(room, 0.03).texture;
    this.scene.environmentIntensity = 0.32;
    room.dispose();
    pmrem.dispose();

    this.camera.matrixAutoUpdate = false;
    this.camera.matrixWorldAutoUpdate = false;

    this.sun.position.set(21, 1, 34);
    this.sun.target.position.set(12, -12, 0);
    Object.assign(this.sun.shadow.camera, { left: -18, right: 18, top: 18, bottom: -18, near: 5, far: 75 });
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.03;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target, this.firelight);

    // The DOM table is the table. Here it's a shadow catcher, plus an
    // invisible slab that hides whatever falls off and behind it.
    const shade = new THREE.Mesh(new THREE.PlaneGeometry(22.8, 22.8), new THREE.ShadowMaterial({ opacity: 0.42, depthWrite: false }));
    shade.position.set(12, -12, 0.004);
    shade.receiveShadow = true;
    const slab = new THREE.Mesh(new THREE.BoxGeometry(22.8, 22.8, 1), new THREE.MeshBasicMaterial({ colorWrite: false }));
    slab.position.set(12, -12, -0.75);
    slab.renderOrder = -1;
    this.scene.add(shade, slab);
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(11.4, 11.4, 4).setTranslation(12, -12, -4).setFriction(0.6).setRestitution(0.2));

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_DROPS * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(MAX_DROPS * 3), 3));
    this.dropPoints = new THREE.Points(g, new THREE.ShaderMaterial({
      uniforms: { scale: { value: 1 } },
      vertexShader: `
        attribute vec3 color; varying vec3 vC; uniform float scale;
        void main() { vC = color; vec4 m = viewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * m; gl_PointSize = scale * 0.24 / -m.z; }`,
      fragmentShader: `
        varying vec3 vC;
        void main() {
          vec2 d = gl_PointCoord * 2.0 - 1.0; float r = dot(d, d);
          if (r > 1.0) discard;
          float shine = smoothstep(0.35, 0.0, length(d - vec2(0.3, -0.35)));
          float a = 0.62 * (1.0 - r * r);
          gl_FragColor = vec4(vC * 0.92 + shine * 0.35, a);
        }`,
      transparent: true, depthWrite: false,
    }));
    this.dropPoints.frustumCulled = false;
    this.dropPoints.renderOrder = 2;
    this.scene.add(this.dropPoints);

    let forced: string | null = null;
    try {
      forced = localStorage.getItem('playmat-realism-quality');
    } catch {
      /* storage blocked */
    }
    const modest = (navigator.hardwareConcurrency ?? 8) <= 4 || matchMedia('(pointer: coarse)').matches;
    this.locked = forced !== null;
    this.setQuality(forced !== null ? Number(forced) : modest ? 1 : 2);

    engineHooks.props = (ids) => ids.forEach((id) => this.take(id));
    engineHooks.gone = (ids) => ids.forEach((id) => this.drop(id));
    engineHooks.throwDie = (guid, vx, vy, sides) => this.setRolling(guid, { x: vx / 100, y: -vy / 100 }, sides);
    engineHooks.puff = (id) => {
      const e = this.entities.get(id);
      if (e && PROPS[e.rec.kind].puff) this.puff(e);
    };
    engineHooks.dry = () => {
      this.fluid?.clear();
      this.drops = [];
      this.wake();
    };
    engineHooks.fling = (f, mine) => this.fling(f, mine);
    this.cleanup.push(() => {
      engineHooks.props = engineHooks.gone = engineHooks.throwDie = engineHooks.puff = engineHooks.dry = engineHooks.fling = undefined;
    });
    this.cleanup.push(useRealism.subscribe((s, was) => {
      if (s.cuts !== was.cuts) this.fluid?.setCuts(s.cuts);
      if (s.fires !== was.fires) this.wake();
    }));
    // Orange fingers: whatever card I pick up next gets it.
    this.cleanup.push(useUI.subscribe((s, was) => {
      if (s.dragging && s.dragging !== was.dragging && performance.now() < this.dustyUntil) {
        const c = useGame.getState().cards[s.dragging];
        if (c && !c.die) stain('dust', [s.dragging]);
      }
    }));
    for (const id of props.keys()) this.take(id);
    // The dice follow the game.
    this.cleanup.push(useGame.subscribe((s, was) => {
      if (s.cards !== was.cards || s.drags !== was.drags || s.playerStates !== was.playerStates) this.wake(250);
    }));
    const dragging = () => {
      if (this.dice.size && useUI.getState().dragging) this.wake(250);
    };
    window.addEventListener('pointermove', dragging, { passive: true });
    this.cleanup.push(() => window.removeEventListener('pointermove', dragging));
    useRealism.setState({ drawing: true });
    this.cleanup.push(() => useRealism.setState({ drawing: false }));
    this.listen();
    this.wake(500);
  }

  private readonly locked: boolean;

  /** 2: everything. 1: no shadows, coarser fluid. 0: no fluid. */
  private setQuality(q: number): void {
    this.quality = q;
    this.r.setPixelRatio(Math.min(window.devicePixelRatio || 1, q === 2 ? 2 : 1));
    this.r.shadowMap.enabled = q === 2;
    this.r.shadowMap.type = THREE.PCFShadowMap;
    this.sun.castShadow = q === 2;
    const size = q === 2 ? 512 : q === 1 ? 256 : 0;
    if (this.fluid?.size !== size) {
      if (this.fluid) {
        this.scene.remove(this.fluid.mesh);
        this.fluid.dispose();
        this.fluid = null;
      }
      if (size && Fluid.supported(this.r)) {
        this.fluid = new Fluid(this.r, size);
        this.fluid.setCuts(useRealism.getState().cuts);
        this.scene.add(this.fluid.mesh);
      }
    }
    if (this.fire) {
      this.scene.remove(this.fire.mesh);
      this.fire.dispose();
      this.fire = null;
    }
    if (size && Fluid.supported(this.r)) {
      this.fire = new Fire(this.r, q === 2 ? 384 : 224);
      this.scene.add(this.fire.mesh);
    }
    this.resize(this.size.w, this.size.h);
  }

  resize(w: number, h: number): void {
    this.size = { w: Math.max(1, w), h: Math.max(1, h) };
    this.r.setSize(this.size.w, this.size.h, false);
    this.setView(this.view);
  }

  /** Follow the table's pan/zoom, in the same frame as the DOM does. */
  setView(v: ViewTransform): void {
    this.view = v;
    const { w, h } = this.size;
    const at = (x: number, y: number) => {
      const p = screenToWorld(v, x, y);
      return new THREE.Vector3(p.x / 100, -p.y / 100, 0);
    };
    const tl = at(0, 0);
    const tr = at(w, 0);
    const bl = at(0, h);
    this.right.copy(tr).sub(tl).normalize();
    this.away.copy(tl).sub(bl).normalize();
    this.eye.set(TABLE / 200, -TABLE / 200, EYE_HEIGHT).addScaledVector(this.away, -EYE_BACK);
    this.camera.matrix.makeBasis(this.right, this.away, UP).setPosition(this.eye);
    this.camera.matrixWorld.copy(this.camera.matrix);
    this.camera.matrixWorldInverse.copy(this.camera.matrix).invert();
    const near = 2;
    const on = (p: THREE.Vector3, axis: THREE.Vector3) => (tmpV.copy(p).sub(this.eye).dot(axis) * near) / EYE_HEIGHT;
    this.camera.projectionMatrix.makePerspective(on(tl, this.right), on(tr, this.right), on(tl, this.away), on(bl, this.away), near, 90);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    this.fluid?.setEye(this.eye.x, this.eye.y, this.eye.z);
    (this.dropPoints.material as THREE.ShaderMaterial).uniforms.scale.value = v.k * 100 * EYE_HEIGHT * this.r.getPixelRatio();
    if (this.entities.size || this.dice.size || this.fluid?.present || this.drops.length) this.draw();
  }

  // --- props ----------------------------------------------------------------

  /** The shared record changed (or appeared): follow it. */
  private take(id: string): void {
    const rec = props.get(id);
    if (!rec) return;
    let e = this.entities.get(id);
    if (!e) {
      const model = buildModel(rec.kind);
      const mine = rec.by === TAB;
      const body = this.world.createRigidBody(
        (mine ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.kinematicPositionBased())
          .setTranslation(...rec.p)
          .setRotation({ x: rec.q[0], y: rec.q[1], z: rec.q[2], w: rec.q[3] })
          .setLinvel(...rec.v)
          .setLinearDamping(0.15)
          .setAngularDamping(model.vessel ? 1.8 : 0.7)
          .setCcdEnabled(true)
          // Thin things landing fast: see the table coming.
          .setSoftCcdPrediction(1)
      );
      for (const hull of model.hulls) {
        const c = RAPIER.ColliderDesc.convexHull(hull);
        if (c) this.world.createCollider(c.setDensity(model.density).setFriction(model.friction).setRestitution(model.bounce), body);
      }
      if (model.ballast) {
        const { z, r } = model.ballast;
        this.world.createCollider(RAPIER.ColliderDesc.ball(Math.min(r, 0.34)).setTranslation(0, 0, z).setDensity(260), body);
      }
      e = {
        rec, model, body, heard: performance.now(), sent: 0, echoAt: 0, stillFor: 0, soakingUntil: 0,
        post: { p: new THREE.Vector3(...rec.p), for: 0 },
        rolling: false, nudges: 0, spun: Math.hypot(...rec.v) > 5,
        slosh: { x: 0, y: 0, vx: 0, vy: 0, lastV: new THREE.Vector3() },
        pourDebt: 0, hitAt: -Infinity,
        shownP: new THREE.Vector3(...rec.p), shownQ: new THREE.Quaternion(...rec.q),
      };
      // Things are set down, not dropped.
      if (mine && rec.n === 1) body.setTranslation(this.placeFor(rec.p, model), true);
      this.entities.set(id, e);
      this.scene.add(model.object);
    } else {
      const was = e.rec;
      e.rec = rec;
      e.heard = performance.now();
      if (rec.by !== TAB) {
        // Someone else has it now.
        if (this.hold?.prop === e) this.letGo(false);
        e.rolling = false;
        if (Math.hypot(...rec.v) > 5) e.spun = true;
        if (e.body.isDynamic()) e.body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true);
        if (e.model.faces && was.state !== RESTING && rec.state === RESTING && e.spun) this.showRoll(e, new THREE.Quaternion(...rec.q), rec.p);
      }
    }
    this.wake();
  }

  /**
   * Where a new prop goes when asked for at `at`. A glass is set down in the
   * nearest clear spot, since dropped on something it would only fall over.
   * A snack goes on top of whatever is there, so seconds make a pile.
   */
  private footprint(e: Prop): number {
    const { vessel, radius, half } = e.model;
    const { x, y } = e.shownQ;
    return vessel && 1 - 2 * (x ** 2 + y ** 2) > 0.9 ? Math.sqrt(radius ** 2 - half ** 2) : radius;
  }

  private placeFor(at: readonly [number, number, number], model: Model): { x: number; y: number; z: number } {
    // How far it reaches across the table, as opposed to in any direction.
    const reach = (m: Model, upright: boolean) => (m.vessel && upright ? Math.sqrt(m.radius ** 2 - m.half ** 2) + 0.3 : m.radius);
    const there = [...this.entities.values()].flatMap((e) => {
      const p = e.body.translation();
      const q = e.body.rotation();
      return p.z < 0 ? [] : [{ p, e, r: reach(e.model, 1 - 2 * (q.x ** 2 + q.y ** 2) > 0.9) }];
    });
    const mine = reach(model, true);
    const under = (x: number, y: number) => there.filter((o) => Math.hypot(o.p.x - x, o.p.y - y) < o.r + mine);
    const z = model.half + 0.5;
    const [x, y] = at;
    if (!under(x, y).length) return { x, y, z };

    if (model.vessel) {
      const edge = TABLE / 100 - 1.5;
      for (let ring = 1; ring <= 12; ring++) {
        for (let i = 0; i < ring * 6; i++) {
          const a = (i / (ring * 6)) * Math.PI * 2;
          const nx = x + Math.cos(a) * ring * 0.8;
          const ny = y + Math.sin(a) * ring * 0.8;
          if (nx > 1.5 && nx < edge && -ny > 1.5 && -ny < edge && !under(nx, ny).length) return { x: nx, y: ny, z };
        }
      }
    }
    // Not dead center on the last one, or they'd stack like coins.
    const px = x + (Math.random() - 0.5) * 0.8;
    const py = y + (Math.random() - 0.5) * 0.8;
    return { x: px, y: py, z: Math.max(z, ...under(px, py).map((o) => o.p.z + o.e.model.half + model.half + 0.2)) };
  }

  // --- dice -----------------------------------------------------------------

  /** The die's face-up number, and how squarely it's up. */
  private reading(model: Model, q: THREE.Quaternion): { value: number; up: number } {
    let value = 0;
    let up = -1;
    for (const f of model.faces!) {
      const z = tmpV.copy(f.normal).applyQuaternion(q).z;
      if (z > up) {
        up = z;
        value = f.value;
      }
    }
    return { value, up };
  }

  /** Lying flat with `value` up and facing me — give or take, like a real one. */
  private lying(model: Model, value: number, guid: string): THREE.Quaternion {
    const f = model.faces!.find((x) => x.value === value)!;
    const q = new THREE.Quaternion().setFromUnitVectors(f.normal, UP);
    const up = f.up.clone().applyQuaternion(q);
    const jitter = ((parseInt(guid.slice(0, 4), 16) || 0) / 0xffff - 0.5) * 0.5;
    const yaw = Math.atan2(this.away.y, this.away.x) - Math.atan2(up.y, up.x) + jitter;
    return new THREE.Quaternion().setFromAxisAngle(UP, yaw).multiply(q);
  }

  private dropDie(guid: string): void {
    const d = this.dice.get(guid);
    if (!d) return;
    this.dice.delete(guid);
    this.scene.remove(d.model.object);
    this.world.removeRigidBody(d.body);
    disposeModel(d.model);
  }

  /** Keep the dice where the game has them, showing what it says they show. */
  private followDice(dt: number, now: number): void {
    const { cards, drags } = useGame.getState();
    const rolling = new Set<string>();
    for (const e of this.entities.values()) {
      const guid = dieOf(e.rec.id);
      if (guid) rolling.add(guid);
    }
    for (const guid of this.dice.keys()) {
      const c = cards[guid];
      if (!c?.die || c.zone !== 'battlefield' || rolling.has(guid)) this.dropDie(guid);
    }
    const dragging = useUI.getState().dragging;
    const anyDragged = !!dragging || Object.keys(drags).length > 0;
    const shown: string[] = [];
    for (const guid in cards) {
      const c = cards[guid];
      if (c.die?.kind !== 'die' || c.zone !== 'battlefield' || rolling.has(guid)) continue;
      const kind = dieShape(c.die);
      let d = this.dice.get(guid);
      const landing = d && now < d.until && d.value !== c.die.value;
      if (d && !landing && (d.kind !== kind || c.die.value < 1)) {
        this.dropDie(guid);
        d = undefined;
      }
      // Past 20 it's a counter, not a die.
      if (kind === 'round' || c.die.value < 1) continue;
      if (!d) d = this.layDie(guid, kind, c.die.value, new THREE.Vector3(c.x / 100, -c.y / 100, 0));
      if (landing) continue;
      if (d.value !== c.die.value) {
        d.value = c.die.value;
        d.flat = this.lying(d.model, d.value, guid);
      }
      // Mid-drag its place is wherever the page has it.
      let { x, y } = c;
      d.lifted = false;
      if (anyDragged) {
        const el = this.host.ownerDocument.querySelector<HTMLElement>(`[data-die][data-guid="${CSS.escape(guid)}"]`);
        const at = /translate\(([-\d.e]+)px, ([-\d.e]+)px\)/.exec(el?.style.transform ?? '');
        if (el && at && /\b(remote-)?drag(ging)?\b/.test(el.className)) {
          x = Number(at[1]) + DIE / 2;
          y = Number(at[2]) + DIE / 2;
          d.lifted = true;
          if (!el.classList.contains('remote-drag')) d.mineAt = now;
        }
      }
      d.goal.set(x / 100, -y / 100, d.model.half);
      shown.push(guid);
    }

    // Lowest first, so each can rest on the ones beneath.
    const height = (d: Die) => (d.lifted ? 9 : d.p.z - d.model.half);
    shown.sort((a, b) => {
      const up = height(this.dice.get(a)!) - height(this.dice.get(b)!);
      return Math.abs(up) > 0.5 ? up : (cards[a].z ?? 0) - (cards[b].z ?? 0);
    });
    const loose: string[] = [];
    shown.forEach((guid, i) => {
      const d = this.dice.get(guid)!;
      const clash = !d.lifted && this.stack(d, shown.slice(0, i));
      if (!clash) d.clashAt = 0;
      else d.clashAt ||= now;
      // Let go of just now: hold it up until it's known whether it's thrown,
      // or there's something there for it to fall on.
      const falling = now - d.mineAt < 80;
      if (clash && this.mayDrop(guid, d, now)) loose.push(guid);
      const turning = d.q.angleTo(d.flat);
      tmpV.copy(d.goal);
      if (d.lifted || falling) tmpV.z = d.model.half + LIFT;
      else tmpV.z += Math.min(0.5, turning * 0.35);
      const ease = 1 - Math.exp(-dt * 16);
      const gap = d.p.distanceTo(tmpV);
      d.p.lerp(tmpV, d.lifted ? 1 - Math.exp(-dt * 45) : ease);
      d.q.slerp(d.flat, ease);
      if (gap > 0.01 || turning > 0.01 || falling || clash) this.busyUntil = Math.max(this.busyUntil, now + 100);
      else {
        d.p.copy(tmpV);
        d.q.copy(d.flat);
      }
      d.body.setNextKinematicTranslation(d.p);
      d.body.setNextKinematicRotation(d.q);
      d.model.object.position.copy(d.p);
      d.model.object.quaternion.copy(d.q);
    });
    for (const guid of loose) this.setRolling(guid, undefined, undefined, LIFT);
  }

  /** Set a die on top of any it's squarely over. True if it's stuck in one. */
  private stack(d: Die, beneath: string[]): boolean {
    const shape = d.body.collider(0).shape;
    let clash = false;
    for (const guid of beneath) {
      const o = this.dice.get(guid)!;
      const apart = Math.hypot(d.goal.x - o.goal.x, d.goal.y - o.goal.y);
      if (o.lifted || apart > d.model.radius + o.model.radius) continue;
      const hit = shape.contactShape(d.goal, d.flat, o.body.collider(0).shape, o.goal, o.flat, 0);
      if (!hit || hit.distance > -0.03) continue;
      if (apart < 0.45) d.goal.z = o.goal.z + o.model.half + d.model.half;
      else clash = true;
    }
    if (clash || performance.now() - d.mineAt > 300) return clash;
    // Put down on something that isn't a die? It lands on it.
    return [...this.entities.values()].some((e) => {
      if (dieOf(e.rec.id) || Math.hypot(d.goal.x - e.shownP.x, d.goal.y - e.shownP.y) > d.model.radius + e.model.radius) return false;
      for (let i = 0; i < e.body.numColliders(); i++) {
        const c = e.body.collider(i);
        const hit = shape.contactShape(d.goal, d.flat, c.shape, c.translation(), c.rotation(), 0);
        if (hit && hit.distance < -0.05) return true;
      }
      return false;
    });
  }

  /** Whose job is it to drop a die that's stuck in another? Whoever put it
   * there; failing them, its owner. And only so many times. */
  private mayDrop(guid: string, d: Die, now: number): boolean {
    const wait = now - d.mineAt < 1000 ? 80 : useGame.getState().cards[guid].ownerId === useGame.getState().session?.playerId ? 400 : Infinity;
    if (now - Math.max(d.clashAt, d.mineAt) < wait || now < d.until) return false;
    const was = this.jostled.get(guid);
    const tries = was && now - was.at < 15_000 ? was.n : 0;
    if (tries >= 4) return false;
    this.jostled.set(guid, { at: now, n: tries + 1 });
    return true;
  }

  private layDie(guid: string, kind: string, value: number, at: THREE.Vector3, q?: THREE.Quaternion): Die {
    const model = buildModel(kind);
    const flat = q ?? this.lying(model, value, guid);
    const p = q ? at.clone() : at.clone().setZ(model.half);
    const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(p.x, p.y, p.z).setRotation(flat));
    for (const hull of model.hulls) {
      const c = RAPIER.ColliderDesc.convexHull(hull);
      if (c) this.world.createCollider(c.setFriction(model.friction), body);
    }
    const d: Die = {
      kind, value, model, body, p, q: flat.clone(), flat, until: 0, lifted: false, goal: p.clone(), clashAt: 0, mineAt: -Infinity,
    };
    this.dice.set(guid, d);
    this.scene.add(model.object);
    return d;
  }

  /** Let physics have a die: thrown, or (no velocity) knocked into, or dropped
   * from `above`. */
  private setRolling(guid: string, v?: { x: number; y: number }, sides?: number, above = 0): void {
    const c = useGame.getState().cards[guid];
    if (c?.die?.kind !== 'die' || useGame.getState().session?.seat == null) return;
    for (const e of this.entities.values()) if (dieOf(e.rec.id) === guid) return;
    const shape = sides ? `d${sides}` : dieShape(c.die);
    const kind = shape === 'round' ? 'd20' : shape;
    const d = this.dice.get(guid);
    const p = d?.p ?? new THREE.Vector3(c.x / 100, -c.y / 100, 1);
    const q = d?.q ?? new THREE.Quaternion();
    const id = dieProp(guid);
    const speed = v ? Math.hypot(v.x, v.y) : 0;
    const k = speed > 60 ? 60 / speed : 1;
    props.set(id, {
      id, kind, claim: 1, n: 2, by: TAB, state: MOVING, fill: 1, wear: 0,
      p: [p.x, p.y, above ? Math.max(p.z, above + 0.7) : p.z + (v ? 0.8 : 0.01)], q: [q.x, q.y, q.z, q.w], v: v ? [v.x * k, v.y * k, 9] : [0, 0, 0],
    });
    this.dropDie(guid);
    this.take(id);
    const e = this.entities.get(id)!;
    if (v) {
      e.rolling = true;
      e.body.setLinvel({ x: v.x * k, y: v.y * k, z: 9 }, true);
      this.tumble(e, 1);
    }
    this.publish(e, MOVING, performance.now());
  }

  /** A die of mine has come to rest (or gone over the edge): tell the game. */
  private landed(e: Prop, guid: string, value: number): void {
    const c = useGame.getState().cards[guid];
    if (c?.die) {
      const x = Math.round(e.shownP.x * 100);
      const y = Math.round(-e.shownP.y * 100);
      const sides = e.model.faces!.length;
      if (e.rolling || value !== c.die.value || Math.hypot(x - c.x, y - c.y) > 4) {
        actions.landDie(guid, { x, y }, value, sides, e.rolling ? 'thrown' : 'knocked');
      }
    }
  }

  private drop(id: string): void {
    const e = this.entities.get(id);
    if (!e) return;
    const die = dieOf(id);
    if (die && e.rec.state === RESTING && useGame.getState().cards[die]?.die) {
      // It stays lying just as it fell. On other screens the result may still
      // be on its way.
      const { value } = this.reading(e.model, e.shownQ);
      const f = e.model.faces!.find((x) => x.value === value)!;
      const flat = new THREE.Quaternion().setFromUnitVectors(f.normal.clone().applyQuaternion(e.shownQ), UP).multiply(e.shownQ);
      const d = this.layDie(die, e.rec.kind, value, e.shownP, flat);
      d.until = performance.now() + 1500;
      this.wake(1600);
    }
    if (this.hold?.prop === e) this.letGo(false);
    this.entities.delete(id);
    this.scene.remove(e.model.object);
    this.world.removeRigidBody(e.body);
    disposeModel(e.model);
    this.wake();
  }

  private mine(e: Prop): boolean {
    return e.rec.by === TAB;
  }

  /** Take over simulating a prop: I touched it last. */
  private claim(e: Prop): void {
    if (this.mine(e) || useGame.getState().session?.seat == null) return;
    e.rec = { ...e.rec, by: TAB, claim: e.rec.claim + 1, n: 0, state: MOVING };
    props.set(e.rec.id, e.rec);
    e.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    e.stillFor = 0;
    e.sent = 0;
  }

  /** Anything at rest near something of mine on the move becomes mine too,
   * so a pile-up is simulated in one place. */
  private claimAround(p: RAPIER.Vector, reach: number, self?: Prop): void {
    for (const e of this.entities.values()) {
      if (e === self || this.mine(e) || e.rec.state !== RESTING) continue;
      const q = e.body.translation();
      if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < reach + e.model.radius) this.claim(e);
    }
    // Dice only once they're about to be hit: a near miss shouldn't wake them.
    const near = (self ? this.footprint(self) : 1.6) + 0.95;
    for (const [guid, d] of this.dice) {
      if (d.lifted || p.z - (self ? self.model.half : 0) > 1.4) continue;
      if (Math.hypot(p.x - d.p.x, p.y - d.p.y) < near) this.setRolling(guid);
    }
  }

  /**
   * At rest, by our own reckoning. (Don't force Rapier's hand with sleep():
   * a body put to sleep against one that's moving keeps falling, but stops
   * colliding, and sinks through the table.)
   */
  private still(e: Prop): boolean {
    if (e.rec.state !== RESTING) return e.body.isSleeping() || e.stillFor >= 0.35 || (!e.model.faces && e.post.for > 1.2);
    // Once announced, it's at rest until it has visibly gone somewhere.
    const p = e.body.translation();
    return Math.hypot(p.x - e.rec.p[0], p.y - e.rec.p[1], p.z - e.rec.p[2]) < 0.15;
  }

  private tumble(e: Prop, k: number): void {
    const s = () => (Math.random() - 0.5) * 50 * k;
    e.body.setRotation(new THREE.Quaternion().random(), true);
    e.body.setAngvel({ x: s(), y: s(), z: s() }, true);
  }

  private step(dt: number): void {
    const now = performance.now();
    if (this.hold) this.steerHeld(this.hold, dt);

    for (const e of this.entities.values()) {
      if (this.mine(e)) {
        if (e.body.isSleeping()) continue;
        const v = e.body.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        if (speed > 0.4 || this.hold?.prop === e) this.claimAround(e.body.translation(), e.model.radius + speed * 0.05 + 0.1, e);
        const w = e.body.angvel();
        e.stillFor = speed < 0.6 && Math.hypot(w.x, w.y, w.z) < 0.5 && this.hold?.prop !== e ? e.stillFor + dt : 0;
        // The bottom of a heap can quiver forever without going anywhere.
        const at = e.body.translation();
        e.post.for += dt;
        if (this.hold?.prop === e || Math.hypot(at.x - e.post.p.x, at.y - e.post.p.y, at.z - e.post.p.z) > 0.12) {
          e.post.p.set(at.x, at.y, at.z);
          e.post.for = 0;
        }
      } else {
        const { p, q, v, state } = e.rec;
        // Guess ahead a little while it moves; ease onto the guess.
        const ahead = state === RESTING ? 0 : Math.min(0.12, (now - e.heard) / 1000);
        const ease = 1 - Math.exp(-dt * 16);
        const at = e.body.translation();
        const want = tmpV.set(p[0] + v[0] * ahead, p[1] + v[1] * ahead, p[2] + v[2] * ahead);
        const jump = Math.hypot(want.x - at.x, want.y - at.y, want.z - at.z) > 12;
        want.lerp(new THREE.Vector3(at.x, at.y, at.z), jump ? 0 : 1 - ease);
        const r = e.body.rotation();
        const turn = new THREE.Quaternion(r.x, r.y, r.z, r.w).slerp(tmpQ.set(...q), jump ? 1 : ease);
        e.body.setNextKinematicTranslation(want);
        e.body.setNextKinematicRotation(turn);
      }
    }

    for (const f of this.flying) {
      const t = Math.min(1, (now - f.t0) / f.ms);
      const s = 1 - (1 - t) ** 2;
      const p = { x: f.from.x + f.d.x * s, y: f.from.y + f.d.y * s, z: f.from.z };
      f.body.setNextKinematicTranslation(p);
      this.claimAround(p, 3.2);
    }
    this.flying = this.flying.filter((f) => {
      if (now - f.t0 < f.ms) return true;
      this.world.removeRigidBody(f.body);
      return false;
    });

    this.world.timestep = dt;
    this.world.step();

    for (const d of this.drops) {
      d.v.z -= GRAVITY * 0.55 * dt;
      d.p.addScaledVector(d.v, dt);
    }
  }

  /** Once a frame: pouring, landing drops, things coming to rest or falling. */
  private settle(dt: number, now: number): void {
    const fell: Prop[] = [];
    const landed: string[] = [];
    for (const e of this.entities.values()) {
      const p = e.body.translation();
      const q = e.body.rotation();
      e.shownP.set(p.x, p.y, p.z);
      e.shownQ.set(q.x, q.y, q.z, q.w);
      e.model.object.position.copy(e.shownP);
      e.model.object.quaternion.copy(e.shownQ);
      if (e.model.vessel) this.pour(e, dt, now);

      if (this.mine(e)) {
        if (p.z < FLOOR) {
          fell.push(e);
          continue;
        }
        const state = this.hold?.prop === e ? HELD : this.still(e) ? RESTING : MOVING;
        if (state === RESTING && e.rec.state !== RESTING) {
          const die = dieOf(e.rec.id);
          if (die && e.nudges < 4 && this.reading(e.model, e.shownQ).up < 0.985) {
            // Cocked: leaning on something. Give it a tap.
            e.nudges++;
            e.stillFor = 0;
            const s = (k: number) => (Math.random() - 0.5) * k;
            e.body.setLinvel({ x: s(16), y: s(16), z: 16 }, true);
            e.body.setAngvel({ x: s(24), y: s(24), z: s(24) }, true);
            continue;
          }
          this.publish(e, state, now);
          e.echoAt = now + 700;
          if (die) {
            this.landed(e, die, e.rolling ? this.showRoll(e, e.shownQ, e.rec.p) : this.reading(e.model, e.shownQ).value);
            landed.push(e.rec.id);
          }
        } else if (state !== RESTING) {
          e.rec = { ...e.rec, state };
          props.set(e.rec.id, e.rec);
        }
      } else if (
        e.rec.state !== RESTING && now - e.heard > ABANDONED_MS + (e.rec.id.charCodeAt(0) % 7) * 150 + Math.random() * 400
      ) {
        this.claim(e);
      }
    }
    if (fell.length) {
      for (const e of fell) {
        const it = PROPS[e.rec.kind].noun;
        const die = dieOf(e.rec.id);
        if (e.model.vessel) actions.logNote(`knocked ${it} off the table`);
        else if (die) {
          if (e.rolling) actions.logNote(`threw ${it} clean off the table`);
          e.rolling = false;
          this.landed(e, die, useGame.getState().cards[die]?.die?.value ?? 1);
        }
      }
      removeProps(fell.map((e) => e.rec.id));
    }
    // Removed from the game mid-roll? Then it's gone.
    for (const e of this.entities.values()) {
      const die = dieOf(e.rec.id);
      if (die && this.mine(e) && !useGame.getState().cards[die]) landed.push(e.rec.id);
    }
    if (landed.length) removeProps(landed);

    // One message for everything of mine that moved, at the drag-ghost rate.
    const gap = 1000 / Math.min(12, Math.max(6, useGame.getState().prefs.cursorRate));
    if (now - this.lastSend >= gap) {
      const out: Prop[] = [];
      for (const e of this.entities.values()) {
        if (!this.mine(e)) continue;
        const moved = e.rec.state === MOVING || (e.rec.state === HELD && (now - e.sent > 900 || Math.hypot(...this.velocity(e)) > 0.15 || this.hold?.tipping));
        if (moved || (e.echoAt && now >= e.echoAt)) {
          if (e.rec.state === RESTING) e.echoAt = 0;
          out.push(e);
        }
      }
      if (out.length) {
        this.lastSend = now;
        sendProps(out.map((e) => this.snapshot(e, e.rec.state, now)));
      }
    }
    this.landDrops(now);
  }

  private velocity(e: Prop): [number, number, number] {
    const v = e.body.linvel();
    return [v.x, v.y, v.z];
  }

  private snapshot(e: Prop, state: number, now: number): PropRec {
    const p = e.body.translation();
    const q = e.body.rotation();
    e.rec = { ...e.rec, n: e.rec.n + 1, state, p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: state === RESTING ? [0, 0, 0] : this.velocity(e) };
    props.set(e.rec.id, e.rec);
    e.sent = now;
    return e.rec;
  }

  private publish(e: Prop, state: number, now: number): void {
    sendProps([this.snapshot(e, state, now)]);
  }

  /** Read a die and float the number over it for a moment. */
  /** Read a landed die out, over the die. */
  private showRoll(e: Prop, q: THREE.Quaternion, at: readonly [number, number, number]): number {
    const { value } = this.reading(e.model, q);
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    g.font = '700 84px Georgia, serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 12;
    g.strokeStyle = 'rgba(0,0,0,.85)';
    g.fillStyle = '#f0c95c';
    const text = String(value);
    g.strokeText(text, 64, 68);
    g.fillText(text, 64, 68);
    const map = new THREE.CanvasTexture(c);
    map.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false }));
    sprite.scale.setScalar(2.2);
    sprite.position.set(at[0], at[1], 2.4);
    sprite.renderOrder = 20;
    this.scene.add(sprite);
    this.labels.push({ sprite, until: performance.now() + 3000 });
    return value;
  }

  // --- drinks -----------------------------------------------------------------

  /**
   * Liquid in a glass, and out of it. Whether a glass pours depends only on
   * its tilt and how full it is, so every client works it out for itself;
   * only the owner's count of what's left is shared.
   */
  private pour(e: Prop, dt: number, now: number): void {
    const { vessel } = e.model;
    if (!vessel) return;
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(e.shownQ);
    const up = axis.z;
    const lying = Math.sqrt(Math.max(0, 1 - up * up));
    const fill = e.rec.fill;

    // Slosh: the surface is a damped spring kicked by the glass's acceleration.
    const s = e.slosh;
    const v = new THREE.Vector3(...(this.mine(e) ? this.velocity(e) : e.rec.v));
    if (dt > 0) {
      const ax = THREE.MathUtils.clamp((v.x - s.lastV.x) / dt, -300, 300);
      const ay = THREE.MathUtils.clamp((v.y - s.lastV.y) / dt, -300, 300);
      const h = Math.min(dt, 1 / 30);
      s.vx += (-170 * s.x - 5 * s.vx + ax * 0.5) * h;
      s.vy += (-170 * s.y - 5 * s.vy + ay * 0.5) * h;
      s.x = THREE.MathUtils.clamp(s.x + s.vx * h, -0.7, 0.7);
      s.y = THREE.MathUtils.clamp(s.y + s.vy * h, -0.7, 0.7);
      s.lastV.copy(v);
    }
    const level = (n: THREE.Vector3) => {
      const mid = (vessel.zEmpty + vessel.zFull) / 2;
      const along = mid + (vessel.zEmpty + fill * (vessel.zFull - vessel.zEmpty) - mid) * Math.abs(up);
      return n.dot(tmpV.copy(axis).multiplyScalar(along).add(e.shownP)) + (fill * 2 - 1) * vessel.r * 0.8 * lying;
    };
    if (e.model.liquid) {
      const n = e.model.liquid.uniforms.up.value as THREE.Vector3;
      n.set(s.x, s.y, 1).normalize();
      e.model.liquid.uniforms.froth.value = THREE.MathUtils.clamp(fill * 1.5 - 0.2, 0.12, 1);
      e.model.liquid.uniforms.level.value = fill > 0.005 ? level(n) : -1e6;
    }

    if (fill <= 0) return;
    // The lowest point of the rim. Liquid above it has nowhere to stay.
    const down = new THREE.Vector3(0, 0, -1).addScaledVector(axis, up);
    if (down.lengthSq() < 1e-6) return;
    down.normalize();
    const lip = new THREE.Vector3().copy(e.shownP).addScaledVector(axis, vessel.zLip).addScaledVector(down, vessel.lipR);
    const over = level(UP) + Math.hypot(s.x, s.y) * vessel.lipR * 0.6 - lip.z;
    if (over <= 0.02 || up > 0.97) return;

    const rate = Math.min(1, over * 1.4) * vessel.flow;
    const out = Math.min(fill, rate * dt);
    e.rec = { ...e.rec, fill: fill - out < 0.004 ? 0 : fill - out };
    props.set(e.rec.id, e.rec);
    this.busyUntil = now + 400;
    if (this.mine(e)) this.spilledUntil = now + 8000;

    e.pourDebt += out * vessel.volume;
    const each = 520;
    const clean = LIQUIDS[PROPS[e.rec.kind].liquid!].absorb;
    const absorb = clean.map((a, i) => a + (DIRTY.absorb[i] - a) * e.rec.wear) as [number, number, number];
    while (e.pourDebt >= each && this.drops.length < MAX_DROPS) {
      e.pourDebt -= each;
      const j = () => (Math.random() - 0.5) * 0.34;
      this.drops.push({
        p: lip.clone().add(tmpV.set(j(), j(), j())),
        v: v.clone().multiplyScalar(0.8).addScaledVector(axis, 2 + over * 2.5 * Math.max(0.2, lying)).add(tmpV.set(j() * 5, j() * 5, j() * 3)),
        amount: each, absorb, mine: this.mine(e),
      });
    }
  }

  private landDrops(now: number): void {
    if (!this.drops.length) return;
    this.drops = this.drops.filter((d) => {
      const x = d.p.x * 100;
      const y = -d.p.y * 100;
      const on = x > 60 && y > 60 && x < TABLE - 60 && y < TABLE - 60;
      if (d.p.z > 0.02 || (!on && d.p.z > FLOOR)) return true;
      // Already past the table's edge and under it? Then it missed.
      if (!on || d.p.z < -2) return false;
      if (d.mine) this.splashFires(d.p);
      const c = THREE.MathUtils.clamp;
      this.fluid?.splat({ x, y, amount: d.amount, vx: c(d.v.x / 25, -1, 1), vy: c(-d.v.y / 25, -1, 1), absorb: d.absorb });
      if (!this.fluid && d.mine) this.soak((a, b) => Math.hypot(a - x, b - y) < 60);
      return false;
    });
    this.busyUntil = Math.max(this.busyUntil, now + 300);
  }

  private soak(wet: (x: number, y: number) => boolean): void {
    const hit: string[] = [];
    for (const c of Object.values(useGame.getState().cards)) {
      if (c.zone !== 'battlefield' || c.die) continue;
      const spots = [[0, 0], [-60, -60], [60, -60], [-60, 60], [60, 60]];
      if (spots.some(([dx, dy]) => wet(c.x + dx, c.y + dy))) hit.push(c.guid);
    }
    if (hit.length) stain('wet', hit);
  }

  /** My spill, my call on which cards got wet (see sync.ts). */
  private checkCards(now: number): void {
    if (this.fluid?.present && now < this.spilledUntil && now - this.lastWetCheck > 600) {
      this.lastWetCheck = now;
      void this.fluid.sample().then((at) => !this.dead && this.soak((x, y) => !!at(x, y))).catch(() => undefined);
    }
    if (now - this.lastMop > 250) {
      this.lastMop = now;
      const { stains } = useRealism.getState();
      const cards = useGame.getState().cards;
      for (const e of this.entities.values()) {
        if (PROPS[e.rec.kind].shape !== 'napkin' || !this.mine(e) || e.rec.state === RESTING) continue;
        const { x, y } = e.shownP;
        const wiped = Object.keys(stains).filter((g) => cards[g]?.zone === 'battlefield' && Math.hypot(cards[g].x - x * 100, cards[g].y + y * 100) < CARD_W * 0.7);
        if (wiped.length) stain('clean', wiped);
      }
    }
  }

  /**
   * Napkins take on the color of what they're lying in, vertex by vertex, and
   * it spreads through the paper. Worked out on each screen for itself.
   */
  private soakNapkins(now: number): void {
    if (!this.fluid?.present || now - this.lastSoak < 120) return;
    const napkins = [...this.entities.values()].filter((e) => e.model.paper && Math.abs(e.shownP.z) < 1.2);
    if (!napkins.length) return;
    this.lastSoak = now;
    void this.fluid.sample().then((at) => {
      if (this.dead) return;
      for (const e of napkins) {
        if (!this.entities.has(e.rec.id)) continue;
        const pos = e.model.paper!.attributes.position;
        const color = e.model.paper!.attributes.color as THREE.BufferAttribute;
        const c = color.array as Float32Array;
        const old = c.slice();
        const row = NAPKIN_CELLS + 1;
        for (let i = 0; i < pos.count; i++) {
          tmpV.fromBufferAttribute(pos, i).applyQuaternion(e.shownQ).add(e.shownP);
          const wet = at(tmpV.x * 100, -tmpV.y * 100);
          if (wet) e.soakingUntil = now + 1000;
          const x = i % row;
          const near = [x ? i - 1 : i, x < row - 1 ? i + 1 : i, i >= row ? i - row : i, i + row < pos.count ? i + row : i];
          for (let k = 0; k < 3; k++) {
            let v = old[i * 3 + k];
            // Wicking only ever darkens: the wet spreads, the dry doesn't.
            if (wet) v += (Math.min(v, 0.2 + 0.68 * wet[k]) - v) * 0.5;
            const around = near.reduce((sum, j) => sum + old[j * 3 + k], 0) / 4;
            if (now < e.soakingUntil && around < v) v += (around - v) * 0.5;
            c[i * 3 + k] = v;
          }
        }
        color.needsUpdate = true;
        if (now < e.soakingUntil) this.wake();
      }
    }).catch(() => undefined);
  }

  // --- smoke ------------------------------------------------------------------

  private puff(e: Prop): void {
    e.hitAt = performance.now();
    this.wake();
  }

  /** Light it, or have somebody light it: my hit, so my count. */
  private takeHit(e: Prop): void {
    const { hits } = PROPS[e.rec.kind];
    if (performance.now() - e.hitAt < HIT_MS) return;
    if (hits && PROPS[e.rec.kind].shape === 'bowl' && e.rec.wear >= 1) return;
    sendPuff(e.rec.id);
    if (!hits) return;
    this.claim(e);
    e.rec = { ...e.rec, wear: Math.min(1, e.rec.wear + 1 / hits) };
    props.set(e.rec.id, e.rec);
    this.publish(e, e.rec.state === HELD ? HELD : MOVING, performance.now());
  }

  /** Where a point on a prop is. */
  private spot(e: Prop, local: THREE.Vector3): THREE.Vector3 {
    const p = local.clone();
    if (e.model.paperwork) p.x = -0.95 + (p.x + 0.95) * e.model.paperwork.scale.x;
    return p.applyQuaternion(e.shownQ).add(e.shownP);
  }

  /** Where that appears against the tabletop, in table units. */
  private against(p: THREE.Vector3): { x: number; y: number } {
    const t = this.eye.z / (this.eye.z - p.z);
    return { x: (this.eye.x + (p.x - this.eye.x) * t) * 100, y: -(this.eye.y + (p.y - this.eye.y) * t) * 100 };
  }

  private cardSize(guid: string): { w: number; h: number } {
    const c = useGame.getState().cards[guid];
    const el = this.host.querySelector<HTMLElement>(`[data-guid="${CSS.escape(guid)}"]`);
    const turned = /rotate\((-?[\d.]+)deg/.exec(el?.style.transform ?? '');
    const sideways = Math.abs((turned ? Number(turned[1]) : c?.tapped ? 90 : 0) % 180) === 90;
    return sideways ? { w: CARD_H, h: CARD_W } : { w: CARD_W, h: CARD_H };
  }

  /** Everything lit, glowing or smoking, this frame. */
  private burn(dt: number, now: number): void {
    const out: Source[] = [];
    const { fires, stains } = useRealism.getState();
    const { cards } = useGame.getState();

    for (const e of this.entities.values()) {
      const { shape, puff } = PROPS[e.rec.kind];
      if (!puff) continue;
      const t = (now - e.hitAt) / HIT_MS;
      const at = this.against(this.spot(e, e.model.tip!));
      if (shape === 'lighter') {
        const lit = e.rec.state === HELD || now - e.hitAt < 1500;
        if (lit) out.push({ ...at, r: 15, heat: 1, smoke: 0 });
        if (e.rec.state === HELD && this.hold?.prop === e) this.holdFlame(at, dt);
        continue;
      }
      this.smoulder(e, t, at, out, now);
    }
    if (!this.hold) this.heating.clear();

    let flame: { x: number; y: number } | null = null;
    const done: string[] = [];
    const charred: string[] = [];
    for (const id in fires) {
      const e = this.entities.get(id);
      const c = cards[id];
      if (!e && c?.zone !== 'battlefield') {
        // Not here yet, perhaps; but not for long.
        if (Date.now() - fires[id] > 20_000 || (!c && !props.has(id))) done.push(id);
        continue;
      }
      if (c && stains[id]?.wet) {
        done.push(id);
        continue;
      }
      const secs = e ? PROPS[e.rec.kind].burns ?? 1 : CARD_BURNS;
      const t = (Date.now() - fires[id]) / 1000 / secs;
      if (t >= 1) {
        done.push(id);
        if (c) charred.push(id);
        else if (e && (this.mine(e) || t > 1.5)) removeProps([id]);
        continue;
      }
      // Catches, takes hold, dies down.
      const size = Math.min(1, t * 6) * Math.min(1, (1 - t) * 4);
      const n = e ? 2 : 4;
      for (let i = 0; i < n; i++) {
        let at: { x: number; y: number };
        let r = 34;
        if (e) {
          this.char(e, t);
          const reach = e.model.radius * 45 * (1 - t * 0.5);
          at = this.against(e.shownP);
          at.x += (Math.random() - 0.5) * reach * 1.6;
          at.y += (Math.random() - 0.5) * reach;
        } else {
          const { w, h } = this.cardSize(id);
          at = { x: c.x + (Math.random() - 0.5) * w * 0.9 * size, y: c.y + (Math.random() - 0.5) * h * 0.9 * size };
          r = 42;
        }
        out.push({ ...at, r: r * (0.5 + size * 0.5), heat: 0.35 + size * 0.75, smoke: 0.35 + t * 0.6 });
        flame = at;
      }
    }
    if (done.length) {
      done.forEach((id) => this.myFires.delete(id));
      burnedOut(done, charred);
    }
    if (now - this.lastSpread > 600) {
      this.lastSpread = now;
      this.spread();
    }

    const light = flame ?? out.find((s) => s.heat > 0.5);
    this.firelight.intensity = light ? (flame ? 60 : 14) * (0.8 + Math.random() * 0.4) : 0;
    if (light) this.firelight.position.set(light.x / 100, -light.y / 100, 2.5);
    if (out.length) this.busyUntil = Math.max(this.busyUntil, now + 200);
    if (this.fire) this.fire.step(now, dt, out.slice(0, 32), this.away);
    else if (now - this.lastSprite > 60) {
      this.lastSprite = now;
      for (const s of out) if (Math.random() < 0.5) this.wisp(s);
    }
  }

  /** A smokeable being smoked: t runs 0…1 over the hit. */
  private smoulder(e: Prop, t: number, at: { x: number; y: number }, out: Source[], now: number): void {
    const { model, rec } = e;
    const hit = t < 1;
    const drawing = hit && t < 0.45;
    const { shape } = PROPS[rec.kind];
    if (model.ember) {
      model.ember.emissiveIntensity = drawing ? 2.2 + Math.random() : hit ? 0.8 * (1 - t) : 0;
      if (shape !== 'joint') model.ember.color.set('#5d7a2c').lerp(GREY, shape === 'bowl' ? rec.wear : drawing ? 0.5 : 0);
    }
    if (model.paperwork) model.paperwork.scale.x += (1 - rec.wear * 0.86 - model.paperwork.scale.x) * 0.06;
    if (model.liquid) {
      const u = model.liquid.uniforms;
      u.body.value.set(LIQUIDS.bongwater.body).lerp(tmpC.set(DIRTY.body), Math.sqrt(rec.wear));
      u.foam.value.copy(u.body.value).multiplyScalar(1.35);
      u.solid.value = 0.55 + rec.wear * 0.4;
      u.boil.value = drawing && rec.fill > 0.1 ? 1 : 0;
      u.time.value = (now / 1000) % 100;
    }
    if (model.chamber) model.chamber.opacity = !hit ? 0 : drawing ? (t / 0.45) * 0.72 : Math.max(0, 0.72 * (1 - (t - 0.45) / 0.2));
    if (!hit) {
      // Smoked right down.
      if (model.paperwork && rec.wear >= 1 && this.mine(e) && Number.isFinite(e.hitAt)) removeProps([rec.id]);
      return;
    }
    if (drawing) out.push({ ...at, r: 14, heat: 0.12, smoke: 0.25 });
    // …and breathe out.
    else if (t < 0.8) {
      const from = shape === 'bong' ? this.against(this.spot(e, new THREE.Vector3(0, 0, model.half))) : at;
      out.push({ ...from, r: 40, heat: 0, smoke: 1, push: 1 });
    }
  }

  /** The lighter's flame is at `tip`: whatever it's held to heats up. */
  private holdFlame(tip: { x: number; y: number }, dt: number): void {
    const { fires, stains } = useRealism.getState();
    let target: { id: string; need: number; go: () => void } | null = null;
    let near = Infinity;
    for (const e of this.entities.values()) {
      const { burns, hits, noun } = PROPS[e.rec.kind];
      if ((!burns && !hits) || fires[e.rec.id]) continue;
      const at = this.against(hits ? this.spot(e, e.model.tip!) : e.shownP);
      const d = Math.hypot(at.x - tip.x, at.y - tip.y) - (hits ? 70 : e.model.radius * 75 + 30);
      if (d > 0 || d > near) continue;
      near = d;
      target = {
        id: e.rec.id, need: 0.35,
        go: () => {
          if (hits) return this.takeHit(e);
          this.light([e.rec.id]);
          actions.logNote(`set ${noun} on fire`);
        },
      };
    }
    if (!target) {
      let top = -1;
      const { cards, pool } = useGame.getState();
      for (const g in cards) {
        const c = cards[g];
        if (c.zone !== 'battlefield' || c.die || fires[g] || stains[g]?.wet || stains[g]?.burnt || (c.z ?? 0) < top) continue;
        const { w, h } = this.cardSize(g);
        if (Math.abs(c.x - tip.x) > w / 2 || Math.abs(c.y - tip.y) > h / 2) continue;
        top = c.z ?? 0;
        // Cards take a moment: carrying a lighter past shouldn't do it.
        target = {
          id: g, need: 1,
          go: () => {
            this.light([g]);
            actions.logNote(`set ${cardName(pool, g, c.faceDown)} on fire`);
          },
        };
      }
    }
    const was = target ? this.heating.get(target.id) ?? 0 : 0;
    this.heating.clear();
    if (!target) return;
    this.heating.set(target.id, was + dt);
    if (was + dt >= target.need) {
      this.heating.clear();
      target.go();
    }
  }

  private light(ids: string[]): void {
    ids.forEach((id) => this.myFires.add(id));
    ignite(ids);
  }

  private spread(): void {
    const { fires, stains } = useRealism.getState();
    const { cards } = useGame.getState();
    const caught: string[] = [];
    for (const id of this.myFires) {
      if (!fires[id]) {
        this.myFires.delete(id);
        continue;
      }
      // Only once it's going properly.
      if (Date.now() - fires[id] < 2500) continue;
      const e = this.entities.get(id);
      const x = e ? e.shownP.x * 100 : cards[id]?.x;
      const y = e ? -e.shownP.y * 100 : cards[id]?.y;
      if (x == null || y == null) continue;
      const r = e ? { w: e.model.radius * 120, h: e.model.radius * 120 } : this.cardSize(id);
      for (const o of this.entities.values()) {
        if (!PROPS[o.rec.kind].burns || fires[o.rec.id] || Math.random() > 0.3) continue;
        const reach = o.model.radius * 60;
        if (Math.abs(o.shownP.x * 100 - x) < r.w / 2 + reach && Math.abs(-o.shownP.y * 100 - y) < r.h / 2 + reach) caught.push(o.rec.id);
      }
      for (const g in cards) {
        const c = cards[g];
        if (c.zone !== 'battlefield' || c.die || fires[g] || stains[g]?.wet || stains[g]?.burnt || Math.random() > 0.08) continue;
        const s = this.cardSize(g);
        if (Math.abs(c.x - x) < (r.w + s.w) / 2 && Math.abs(c.y - y) < (r.h + s.h) / 2) caught.push(g);
      }
    }
    if (caught.length) this.light(caught);
  }

  /** Something I spilled landed here. */
  private splashFires(p: THREE.Vector3): void {
    const { fires } = useRealism.getState();
    const { cards } = useGame.getState();
    const wet: string[] = [];
    for (const id in fires) {
      const e = this.entities.get(id);
      const c = cards[id];
      const x = e ? e.shownP.x : c ? c.x / 100 : Infinity;
      const y = e ? e.shownP.y : c ? -c.y / 100 : Infinity;
      if (Math.hypot(p.x - x, p.y - y) < (e ? e.model.radius + 0.4 : 1.7)) wet.push(id);
    }
    douse(wet);
  }

  /** Blacken as it burns, and shrivel. */
  private char(e: Prop, t: number): void {
    e.model.object.scale.setScalar(1 - 0.4 * t * t);
    e.model.object.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.color) return;
      m.userData.was ??= m.color.clone();
      m.color.copy(m.userData.was).lerp(BLACK, Math.min(1, t * 1.5));
    });
  }

  /** Fire without the simulation, for machines that can't run it. */
  private wisp(s: Source): void {
    if (this.puffs.length > 150) return;
    const flame = s.heat > 0.3;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.haze, color: flame ? (Math.random() < 0.6 ? '#ff9a2e' : '#ffe27a') : '#cfd3d2', transparent: true, depthWrite: false, depthTest: false, opacity: 0,
      blending: flame ? THREE.AdditiveBlending : THREE.NormalBlending,
    }));
    sprite.position.set(s.x / 100, -s.y / 100, 0.5);
    sprite.renderOrder = 10;
    this.scene.add(sprite);
    const j = () => (Math.random() - 0.5) * 1.2;
    this.puffs.push({
      sprite, born: performance.now(), life: flame ? 450 : 2400, flame,
      v: new THREE.Vector3(j(), j(), 0.5).addScaledVector(this.away, flame ? 3.5 : 1.8),
    });
  }

  private driftPuffs(dt: number, now: number): void {
    this.puffs = this.puffs.filter((p) => {
      const t = (now - p.born) / p.life;
      if (t < 0) return true;
      const mat = p.sprite.material;
      if (t >= 1) {
        this.scene.remove(p.sprite);
        mat.dispose();
        return false;
      }
      p.sprite.position.addScaledVector(p.v, dt);
      p.v.multiplyScalar(1 - dt * 0.5);
      p.sprite.scale.setScalar(p.flame ? 0.75 * (1 - t * 0.7) : 0.6 + t * 4);
      mat.opacity = p.flame ? 0.9 * (1 - t) : 0.34 * Math.min(1, t * 8) * (1 - t) ** 1.3;
      return true;
    });
  }

  // --- thrown cards -------------------------------------------------------------

  /**
   * The cards are already at their landing spot as far as the game is
   * concerned; this plays the slide. The thrower's card also shoves props.
   */
  private fling(f: Fling, mine: boolean): void {
    const ok = [f.dx, f.dy, f.ms, f.spin].every(Number.isFinite) && f.ms > 0 && f.ms < 5000;
    if (!ok) return;
    requestAnimationFrame(() => {
      for (const g of f.guids.slice(0, 100)) {
        const c = useGame.getState().cards[g];
        if (!c) continue;
        if (mine && !c.die) {
          const from = new THREE.Vector3((c.x - f.dx) / 100, -(c.y - f.dy) / 100, 0.2);
          const body = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(from.x, from.y, from.z));
          this.world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 1.5, 0.18), body);
          this.flying.push({ body, from, d: new THREE.Vector3(f.dx / 100, -f.dy / 100, 0), t0: performance.now(), ms: f.ms });
        }
      }
      this.wake(f.ms);
    });
  }

  // --- hands ----------------------------------------------------------------

  private rayFrom(at: { x: number; y: number }): THREE.Ray {
    const p = screenToWorld(this.view, at.x, at.y);
    return new THREE.Ray(this.eye.clone(), new THREE.Vector3(p.x / 100, -p.y / 100, 0).sub(this.eye).normalize());
  }

  private onPlane(ray: THREE.Ray, z: number): THREE.Vector3 {
    return ray.at((z - ray.origin.z) / ray.direction.z, new THREE.Vector3());
  }

  /** The prop under the pointer, and the point on it. */
  private pick(at: { x: number; y: number }): { prop: Prop; point: THREE.Vector3 } | null {
    const caster = new THREE.Raycaster();
    caster.ray.copy(this.rayFrom(at));
    let best: { prop: Prop; point: THREE.Vector3 } | null = null;
    let near = Infinity;
    for (const e of this.entities.values()) {
      if (dieOf(e.rec.id)) continue;
      if (caster.ray.distanceToPoint(e.shownP) > e.model.radius + 0.4) continue;
      e.model.object.updateMatrixWorld();
      const on = caster.intersectObject(e.model.object, true)[0];
      let hit = on?.distance ?? Infinity;
      // Small things get a forgiving grab area.
      if (hit === Infinity && e.model.radius < 1.3 && caster.ray.distanceToPoint(e.shownP) < 0.75) hit = this.eye.distanceTo(e.shownP) + 1;
      if (hit < near) {
        near = hit;
        best = { prop: e, point: this.mouth(e, caster.ray) ?? on?.point ?? e.shownP.clone() };
      }
    }
    return best;
  }

  /** Reaching into a glass from above is holding it by the rim. */
  private mouth(e: Prop, ray: THREE.Ray): THREE.Vector3 | null {
    const { vessel } = e.model;
    if (!vessel) return null;
    const axis = UP.clone().applyQuaternion(e.shownQ);
    const down = ray.direction.dot(axis);
    if (down > -0.05) return null;
    const lip = e.shownP.clone().addScaledVector(axis, vessel.zLip);
    const p = ray.at(lip.clone().sub(ray.origin).dot(axis) / down, new THREE.Vector3());
    return p.distanceTo(lip) < vessel.lipR ? p : null;
  }

  /** How far off the table things are carried. */
  private lift(e: Prop): number {
    return (e.model.vessel ? 1.1 : PROPS[e.rec.kind].shape === 'napkin' ? 0.12 : 1);
  }

  private grab(e: Prop, point: THREE.Vector3, ev: PointerEvent, at: { x: number; y: number }): void {
    this.claim(e);
    const hand = point;
    const grip = hand.clone().sub(e.shownP).applyQuaternion(e.shownQ.clone().invert());
    this.hold = {
      prop: e, pointerId: ev.pointerId, at, start: at, grip, z: hand.z,
      low: e.model.vessel ? 1 - THREE.MathUtils.smoothstep(grip.z / e.model.half, -0.5, -0.2) : 0,
      offset: hand.clone().sub(this.onPlane(this.rayFrom(at), hand.z)).setZ(0),
      v: new THREE.Vector3(), a: new THREE.Vector3(),
      tilt: 0, tipping: 0, moved: false, menuTimer: null,
    };
    if (ev.pointerType !== 'mouse') {
      this.hold.menuTimer = setTimeout(() => {
        if (!this.hold || this.hold.moved) return;
        this.letGo(true);
        this.openMenu(e, ev.clientX, ev.clientY);
      }, 500);
    }
    e.body.setGravityScale(0, true);
    e.body.wakeUp();
    const shape = PROPS[e.rec.kind].shape;
    if (shape === 'cheeto') this.dustyUntil = performance.now() + 60_000;
    if (shape === 'napkin') this.dustyUntil = 0;
    this.wake();
  }

  /**
   * The hand pulls on the point it's holding, and the rest of the prop follows
   * as its weight dictates. Held anywhere sensible, the wrist keeps it level
   * (or as tipped as I ask). Held by the bottom, nothing does: pull the base
   * out from under a bottle and over it goes.
   */
  private steerHeld(h: Hold, dt: number): void {
    const { body, model } = h.prop;
    h.tilt = THREE.MathUtils.clamp(h.tilt + h.tipping * dt * 2.2, -2.6, 2.6);
    const low = h.tilt ? 0 : h.low;
    const free = h.moved ? low : 0;

    const p = body.translation();
    const r = body.rotation();
    const turn = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const arm = h.grip.clone().applyQuaternion(turn);
    const hand = new THREE.Vector3(p.x, p.y, p.z).add(arm);

    // Carried clear of the table, however it's tipped. A low grip stays
    // low, rising only as the prop goes over and needs the room.
    const clear = model.vessel ? Math.abs(Math.cos(h.tilt)) * model.half + Math.abs(Math.sin(h.tilt)) * model.vessel.r : model.half;
    const carried = clear + this.lift(h.prop) + arm.z;
    const lean = UP.clone().applyQuaternion(turn).z;
    const wide = model.vessel ? model.vessel.foot ?? model.vessel.r * 1.1 : 0;
    const rolling = Math.abs(lean) * model.half + Math.sqrt(Math.max(0, 1 - lean * lean)) * wide + arm.z + 0.15;
    const height = THREE.MathUtils.lerp(carried, free ? rolling : h.z, low);
    const want = this.onPlane(this.rayFrom(h.at), height).add(h.offset);
    const pull = want.sub(hand).multiplyScalar(16).clampLength(0, 90);
    h.a.lerp(tmpV.copy(pull).sub(h.v).divideScalar(dt).clampLength(0, 400), 0.2);
    h.v.copy(pull);

    const was = body.angvel();
    const w = new THREE.Vector3(was.x, was.y, was.z);
    // The wrist: a stiff spring toward upright. Which way it faces is free.
    const up = UP.clone().applyQuaternion(turn);
    const aim = UP.clone().applyAxisAngle(this.away, h.tilt);
    const err = up.clone().cross(aim);
    const sin = err.length();
    if (sin < 1e-4) err.copy(this.away).multiplyScalar(up.dot(aim) < 0 ? Math.PI : 0);
    else err.multiplyScalar(Math.atan2(sin, up.dot(aim)) / sin);
    const held = 1 - free;
    w.x += (err.x * 260 - w.x * 28) * held * dt;
    w.y += (err.y * 260 - w.y * 28) * held * dt;
    w.z -= w.z * (5 + 4 * held) * dt;
    // The weight: gravity and the hand's jerks, acting on the far end of the arm.
    const inertia = arm.lengthSq() + (model.half * model.half) / 3 + 0.1;
    const out = arm.clone().negate();
    const swing = out.clone().cross(tmpV.set(-h.a.x, -h.a.y, -GRAVITY * 0.6)).divideScalar(inertia);
    const trail = out.clone().cross(tmpV.copy(pull).multiplyScalar(-6).setZ(0)).z / inertia;
    const loose = free + held * 0.04;
    w.x += swing.x * loose * dt;
    w.y += swing.y * loose * dt;
    w.z += (swing.z * 0.3 + trail) * dt;
    w.clampLength(0, 25);
    body.setAngvel(w, true);
    // Move the center of mass so that it's the hand that goes where it should.
    const com = body.localCom();
    const reach = tmpV.set(com.x, com.y, com.z).sub(h.grip).applyQuaternion(turn);
    body.setLinvel(w.clone().cross(reach).add(pull), true);
  }

  private letGo(release: boolean): void {
    const h = this.hold;
    if (!h) return;
    this.hold = null;
    if (h.menuTimer) clearTimeout(h.menuTimer);
    if (this.host.hasPointerCapture(h.pointerId)) this.host.releasePointerCapture(h.pointerId);
    const { body, model } = h.prop;
    body.setGravityScale(1, true);
    if (!release) return;
    const v = body.linvel();
    const speed = Math.hypot(v.x, v.y);
    if (speed < 7) {
      // Set down, not dropped. (Already falling over? Then it's too late.)
      const q = body.rotation();
      if (model.vessel && !h.tilt && 1 - 2 * (q.x ** 2 + q.y ** 2) < 0.9) return;
      body.setLinvel({ x: v.x * 0.25, y: v.y * 0.25, z: -5 }, true);
      if (Math.abs(h.tilt) < 0.25) body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    } else {
      const c = Math.min(1, 45 / speed);
      body.setLinvel({ x: v.x * c, y: v.y * c, z: 6 }, true);
      const s = () => (Math.random() - 0.5) * speed * 0.35;
      body.setAngvel({ x: -v.y * 0.15 + s(), y: v.x * 0.15 + s(), z: s() }, true);
    }
  }

  private openMenu(e: Prop, x: number, y: number): void {
    const id = e.rec.id;
    const { vessel } = e.model;
    const change = (f: () => void) => () => {
      if (!this.entities.has(id)) return;
      this.claim(e);
      e.body.wakeUp();
      e.stillFor = 0;
      f();
      this.publish(e, MOVING, performance.now());
      this.wake();
    };
    const refill = (fill: number) => change(() => {
      e.rec = { ...e.rec, fill: Math.max(0, fill) };
      props.set(id, e.rec);
    });
    const worn = (wear: number) => change(() => {
      e.rec = { ...e.rec, wear, fill: 1 };
      props.set(id, e.rec);
    });
    const { group, puff } = PROPS[e.rec.kind];
    const bong = PROPS[e.rec.kind].shape === 'bong';
    useUI.getState().openCtxMenu({
      x, y,
      items: [
        ...(puff ? [{ label: puff, keepOpen: true, action: () => this.takeHit(e) }] : []),
        ...(group === 'smoke' && e.rec.wear > 0 && !vessel && PROPS[e.rec.kind].shape === 'bowl' ? [{ label: 'Pack it again', action: worn(0) }] : []),
        ...(PROPS[e.rec.kind].burns && useRealism.getState().fires[id] ? [{ label: 'Put it out', action: () => douse([id]) }] : []),
        ...(vessel
          ? [
              { label: bong ? 'Drink the bong water' : 'Take a sip', action: refill(e.rec.fill - 0.15) },
              ...(bong ? [] : [{ label: 'Chug it', action: refill(0) }]),
              bong ? { label: 'Fresh water', action: worn(0) } : { label: 'Refill', action: refill(1) },
              {
                label: 'Stand it up',
                action: change(() => {
                  const p = e.body.translation();
                  e.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
                  e.body.setTranslation({ x: p.x, y: p.y, z: e.model.half + 0.05 }, true);
                  e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
                  e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
                }),
              },
              {
                label: 'Knock it over',
                action: change(() => {
                  const a = Math.random() * Math.PI * 2;
                  e.body.setLinvel({ x: Math.cos(a) * 3, y: Math.sin(a) * 3, z: 2 }, true);
                  e.body.setAngvel({ x: -Math.sin(a) * 9, y: Math.cos(a) * 9, z: 0 }, true);
                }),
              },
            ]
          : []),
        { label: group === 'food' ? 'Eat it' : 'Take it away', action: () => removeProps([id]) },
      ],
    });
  }

  private listen(): void {
    if (useGame.getState().session?.seat == null) return;
    const { host } = this;
    const on = <K extends keyof HTMLElementEventMap>(type: K, f: (e: HTMLElementEventMap[K]) => void) => {
      const opts = { capture: true, passive: false };
      host.addEventListener(type, f as EventListener, opts);
      this.cleanup.push(() => host.removeEventListener(type, f as EventListener, opts));
    };
    const local = (e: MouseEvent) => {
      const r = host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const mine = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const inMenu = (e: Event) => !!(e.target as HTMLElement).closest?.('.mtg-card-menu, .ctx-menu');

    on('pointerdown', (e) => {
      if (this.hold || this.cutting) return mine(e);
      if (inMenu(e) || e.button !== 0 || e.altKey || host.classList.contains('space-pan')) return;
      const at = local(e);
      if (useRealism.getState().knife) {
        mine(e);
        useUI.getState().openCtxMenu(null);
        const p = screenToWorld(this.view, at.x, at.y);
        this.cutting = { pointerId: e.pointerId, pts: [p.x, p.y], since: performance.now() };
        host.setPointerCapture(e.pointerId);
        return;
      }
      const hit = this.pick(at);
      if (!hit) return;
      mine(e);
      closeCardMenus();
      useUI.getState().openCtxMenu(null);
      useUI.getState().setHover(null);
      host.setPointerCapture(e.pointerId);
      this.grab(hit.prop, hit.point, e, at);
    });
    on('pointermove', (e) => {
      const at = local(e);
      const h = this.hold;
      if (h?.pointerId === e.pointerId) {
        h.at = at;
        if (Math.hypot(at.x - h.start.x, at.y - h.start.y) > 8) h.moved = true;
        this.wake();
      } else if (this.cutting?.pointerId === e.pointerId) {
        this.cut(screenToWorld(this.view, at.x, at.y));
      } else if (!e.buttons) {
        host.classList.toggle('over-prop', !useRealism.getState().knife && !!this.pick(at));
      }
    });
    const up = (e: PointerEvent) => {
      if (this.hold?.pointerId === e.pointerId) this.letGo(true);
      if (this.cutting?.pointerId === e.pointerId) {
        cutTable(this.cutting.pts);
        this.cutting = null;
      }
    };
    on('pointerup', up);
    on('pointercancel', up);
    on('lostpointercapture', up);
    on('wheel', (e) => {
      if (!this.hold) return;
      mine(e);
      this.hold.tilt = THREE.MathUtils.clamp(this.hold.tilt + e.deltaY * 0.004, -2.6, 2.6);
      this.wake();
    });
    on('contextmenu', (e) => {
      if (inMenu(e)) return;
      if (this.hold) return mine(e);
      const hit = this.pick(local(e));
      if (!hit) return;
      mine(e);
      closeCardMenus();
      this.openMenu(hit.prop, e.clientX, e.clientY);
    });

    const key = (e: KeyboardEvent) => {
      const dir = { q: -1, e: 1 }[e.key.toLowerCase()];
      if (this.hold && dir) {
        this.hold.tipping = e.type === 'keydown' ? dir : 0;
        this.wake();
        e.preventDefault();
        e.stopPropagation();
      } else if (e.key === 'Escape' && e.type === 'keydown') useRealism.setState({ knife: false });
    };
    const opts = { capture: true };
    window.addEventListener('keydown', key, opts);
    window.addEventListener('keyup', key, opts);
    this.cleanup.push(() => {
      window.removeEventListener('keydown', key, opts);
      window.removeEventListener('keyup', key, opts);
      host.classList.remove('over-prop');
    });
    const lost = (e: Event) => {
      e.preventDefault();
      useRealism.setState({ unavailable: 'the graphics driver gave up' });
    };
    this.canvas.addEventListener('webglcontextlost', lost);
    this.cleanup.push(() => this.canvas.removeEventListener('webglcontextlost', lost));
  }

  private cut(p: { x: number; y: number }): void {
    const c = this.cutting!;
    const x = THREE.MathUtils.clamp(p.x, 64, TABLE - 64);
    const y = THREE.MathUtils.clamp(p.y, 64, TABLE - 64);
    const n = c.pts.length;
    if (Math.hypot(x - c.pts[n - 2], y - c.pts[n - 1]) < 7) return;
    carveLive([c.pts[n - 2], c.pts[n - 1], x, y]);
    c.pts.push(x, y);
    // Sent in pieces as it goes, so the table watches you do it.
    if (performance.now() - c.since > 250 || c.pts.length > 400) {
      cutTable(c.pts);
      c.pts = [x, y];
      c.since = performance.now();
    }
  }

  // --- the loop -------------------------------------------------------------

  /** Something's happening: run until it stops. */
  wake(ms = 400): void {
    this.busyUntil = Math.max(this.busyUntil, performance.now() + ms);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (!this.raf && !this.dead) this.raf = requestAnimationFrame(this.frame);
  }

  private busy(now: number): boolean {
    if (now < this.busyUntil || this.hold || this.drops.length || this.flying.length || this.labels.length || this.puffs.length || this.fire?.lively(now)) return true;
    if (this.fluid?.present && this.fluid.lively(now)) return true;
    for (const e of this.entities.values()) if (e.rec.state !== RESTING || e.echoAt) return true;
    return false;
  }

  private readonly frame = (): void => {
    this.raf = 0;
    if (this.dead) return;
    try {
      const now = performance.now();
      const gap = now - this.last;
      this.last = now;
      // The gap since an idle spell says nothing about speed.
      const resumed = !this.running;
      this.running = false;
      this.watchSpeed(gap, resumed);
      const dt = resumed ? 1 / 60 : Math.min(0.1, gap / 1000);

      this.behind = Math.min(this.behind + dt, STEP * 8);
      while (this.behind >= STEP) {
        this.step(STEP);
        this.behind -= STEP;
      }
      this.settle(dt, now);
      this.followDice(dt, now);
      this.stepFluid(now);
      this.checkCards(now);
      this.soakNapkins(now);
      this.burn(dt, now);
      this.driftPuffs(dt, now);
      this.labels = this.labels.filter((l) => {
        l.sprite.position.z += dt * 0.5;
        (l.sprite.material as THREE.SpriteMaterial).opacity = Math.min(1, (l.until - now) / 600);
        if (now < l.until) return true;
        this.scene.remove(l.sprite);
        l.sprite.material.map?.dispose();
        l.sprite.material.dispose();
        return false;
      });
      this.draw();

      if (this.busy(now)) {
        this.running = true;
        this.raf = requestAnimationFrame(this.frame);
      }
      else if (this.fluid?.present) this.idleTimer = setTimeout(this.frame, Fluid.IDLE_MS);
    } catch (err) {
      // A toy must never take the game down with it.
      console.error('[realism]', err);
      useRealism.setState({ unavailable: 'it crashed' });
    }
  };

  private stepFluid(now: number): void {
    if (!this.fluid) return;
    const walls: [number, number, number][] = [];
    const mops: [number, number, number][] = [];
    let wiping = false;
    for (const e of this.entities.values()) {
      const { x, y, z } = e.shownP;
      if (e.model.vessel && Math.abs(z - e.model.half) < 0.12) walls.push([x * 100, -y * 100, (e.model.vessel.foot ?? e.model.vessel.r) * 92]);
      if (PROPS[e.rec.kind].shape === 'napkin' && z > -0.5 && z < 1.2) {
        mops.push([x * 100, -y * 100, 165]);
        wiping ||= e.rec.state !== RESTING || now < e.soakingUntil;
      }
    }
    this.fluid.step(now, walls, mops, wiping);
  }

  /** Step down, and finally bow out, if this machine can't keep up. */
  private watchSpeed(gap: number, resumed: boolean): void {
    if (this.locked || resumed || document.hidden) return;
    // One long hitch (a tab switch, a big image) isn't a verdict.
    const t = Math.min(gap, 400);
    this.total += t;
    if (gap > (this.quality > 0 ? 30 : 55)) this.slow += t;
    if (this.total < 2500) return;
    const struggling = this.slow > this.total * 0.65;
    this.slow = this.total = 0;
    if (!struggling) return;
    if (this.quality > 0) this.setQuality(this.quality - 1);
    else useRealism.setState({ unavailable: 'this computer was struggling with it' });
  }

  private draw(): void {
    const g = this.dropPoints.geometry;
    this.drops.forEach((d, i) => {
      g.attributes.position.setXYZ(i, d.p.x, d.p.y, d.p.z);
      g.attributes.color.setXYZ(i, Math.exp(-d.absorb[0] * 0.6), Math.exp(-d.absorb[1] * 0.6), Math.exp(-d.absorb[2] * 0.6));
    });
    g.setDrawRange(0, this.drops.length);
    g.attributes.position.needsUpdate = g.attributes.color.needsUpdate = true;
    this.r.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.dead) return;
    this.dead = true;
    cancelAnimationFrame(this.raf);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.letGo(false);
    for (const f of this.cleanup) f();
    for (const e of this.entities.values()) disposeModel(e.model);
    for (const d of this.dice.values()) disposeModel(d.model);
    this.dice.clear();
    this.entities.clear();
    for (const p of this.puffs) p.sprite.material.dispose();
    this.haze.dispose();
    this.fluid?.dispose();
    this.fire?.dispose();
    this.scene.environment?.dispose();
    this.world.free();
    this.r.dispose();
  }
}
