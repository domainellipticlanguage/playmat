/**
 * Realism mode's physics and rendering: a transparent WebGL canvas laid over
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
import { faceAt } from '../cards';
import { cardName, useGame } from '../store';
import { useUI } from '../uiStore';
import * as actions from '../actions';
import { dieShape } from '../components/TableDie';
import { ballNumber, collisionGain } from './billiards';
import { CARD_BURNS, DIRTY, STALE, LIQUIDS, PROPS, servingFill, type Blend, type Liquid, type Shape } from './catalog';
import { Fire, type Source } from './fire';
import { Fluid } from './fluid';
import { drink, toke } from './buzz';
import { bulkOf, wholeOf, type Cloth } from './cloth';
import { SLICE, TWIST, buildModel, disposeModel, type Model } from './models';
import { BEER, BURNT, COOKED, SPLIT, WINE } from './sausage';
import { heldSnackLayer, level as quesoLevel } from './queso';
import { bisects, canDiscover, icedGoals, makesGinTonic, mixedGoals, spillGoals } from '../achievements';
import { carveCardLive, carveLive } from './carve';
import { MAX_CUTS, cutsOf, halfAngle, middle, wormWear } from './soft';
import { BACK, BAT, EAT, JUMP, LEG_UP, LOAF, PAW, REACH, SIT, SOBER, STAND, drunkOf, poseOf, washing, wearOf, wiredOf } from './cat';
import { blend, colorDrink, Slosh, sloshLoss } from './drinks';
import { splitRing, touchesRing } from './rings';
import { Shake } from './shake';
import { GONE_MS } from './flip';
import { GROUND, Shards } from './shards';
import { play, wakeSound, type Noise } from './sound';
import {
  HELD, MOVING, RESTING, TAB, addRing, aimItems, burnedOut, carve, dieOf, dieProp, douse, engineHooks, ignite, newId, onFloor, place, props, removeProps, scatterAsh, scorch, sendProps, sendBlast, sendClack, sendPuff, stain, takeWaiting, useRealism, wipeRings,
  type Fling, type PropRec, type Shot, type Spills,
  fireproof,
} from './sync';

const STEP = 1 / 120;
/** Slower than true gravity at this scale, so falls and spills read well. */
const GRAVITY = 160;
const EYE_HEIGHT = 42;
const EYE_BACK = 17;
/** Below this a prop has fallen past the table and is gone. */
const FLOOR = -28;
const MAX_DROPS = 1600;
/** Dots, at most, along the path of a shot. */
const ARC = 90;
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
  /** Shot at the table, to come up off it: how fast it's falling. */
  bank?: number;
  /** Ignition timestamp at the last table bounce, invalidated on pickup. */
  burningBounce?: number;
  bounced?: boolean;
  inCup?: boolean;
  /** Joints: how near to catching light, where its body was last cut off, how
   * long it's been pressed on something, and when it went out. */
  warm?: number;
  flameAt?: number;
  cutAt?: number;
  pressed?: number;
  /** …and how often it's been rubbed back and forth in an ashtray, and which way last. */
  rub?: { x: number; y: number; turns: number; at: number };
  outAt?: number;
  /** Lighters: how much heat is on it just now, the last time that was worked
   * out, how far gone it looks, and how far gone the others think it is. */
  heat?: number;
  heatAt?: number;
  swollen?: number;
  shrunk?: number;
  told?: number;
  ashedAt?: number;
  meltAt?: number;
  /** Ice: how much of its `wear` has already run out onto the table here. */
  dripped?: number;
  lickedUntil?: number;
  sprayUntil?: number;
  kickAt?: number;
  /** A grinder with something in it: until when it'll be at it. */
  grindUntil?: number;
  scoring?: boolean;
  roastSince?: number;
  dipping?: THREE.Vector3;
  mount?: { knife: Prop; slot: number; collider: RAPIER.Collider; x: number };
  /** Napkins: how fast I last said it was going. Any difference is a shove. */
  drift?: THREE.Vector3;
  iceLevel?: number;
  /** Glass containing this worm or ice cube. */
  inside?: Prop | null;
  /** Dice: in the middle of a roll worth announcing. */
  rolling: boolean;
  /** Somebody else's die that's been going fast enough to be a roll. */
  spun: boolean;
  /** Times it's been tapped off the edge it landed on. */
  nudges: number;
  slosh: Slosh;
  splashAngle?: number;
  pourDebt: number;
  /** Not mine: how full it was when I last let any out of it here. */
  seenFill: number;
  /** When somebody last took a hit from it (or flicked it). */
  hitAt: number;
  /** When its drink was last stirred up, if it's a fizzy one. */
  fizzAt: number;
  /** Lighter: is there a flame? */
  lit: boolean;
  /** When it last made a noise. */
  soundAt: number;
  /** Jello: how much was left when last drawn. */
  bitten?: number;
  /** Jello shot: 0 stuck fast, 1 out; and how fast its cup was going. */
  loose?: number;
  wasV?: THREE.Vector3;
  /** Fraction consumed, including the current flame until someone puts it out. */
  paperBurnt?: number;
  /** The owner resolves a thrown bottle's first impact after the physics step. */
  shattered?: boolean;
  poolShot?: 'direct' | 'indirect';
  /** Cold drinks: where it's standing, sweating onto the table. */
  stood: { x: number; y: number; since: number } | null;
  whim: Whim | null;
  /** When a cat last had a paw on it. */
  battedAt: number;
  shownP: THREE.Vector3;
  shownQ: THREE.Quaternion;
}

/**
 * A die that belongs to the game (CardState.die) and is lying still: just its
 * body. The game says where it is and what it shows; nothing here is shared.
 * Set in motion, it's a prop like any other until it lands (see setRolling).
 */
/** What a cat has in mind. Only whoever is simulating it knows. */
interface Whim {
  mode: 'idle' | 'walk' | 'bat' | 'eat' | 'lap' | 'leave' | 'left';
  /** When it'll have had enough of this. */
  until: number;
  since: number;
  yaw: number;
  x: number;
  y: number;
  /** How it'll settle when it gets there. */
  then: number;
  prey: string | null;
  bats: number;
  batAt: number;
  /** Running from a fire until then. */
  calmAt: number;
  /** The puddle it's after. */
  puddle: Puddle | null;
  /** When it last sobered up a bit. */
  soberAt: number;
  recovering?: boolean;
}

/** Where something was spilled, in table units, and how strong it was. */
interface Puddle {
  gin: number;
  x: number;
  y: number;
  proof: number;
  /** How much has gone in, and how much of it would burn (and how blue). */
  much: number;
  spirit: number;
  /** Which fire it's part of, and since when. */
  fire?: string;
  lit: number;
  /** The patch it covered once it was burning: that's what it scorches. */
  scar?: { x: number; y: number; w: number; h: number };
  /** Where it's still wet, for flames to stand on. */
  spots: [number, number][];
  /** When something fizzy last went in. */
  fizzAt: number;
}

/** A puddle that's alight goes by the place it was lit. Everyone works out the
 * rest of it from there. */
const spillFire = (x: number, y: number): string => `spill:${Math.round(x)}:${Math.round(y)}`;
const spillAt = (id: string): { x: number; y: number } | null => {
  const [, x, y] = /^spill:(-?\d+):(-?\d+)$/.exec(id) ?? [];
  return x ? { x: Number(x), y: Number(y) } : null;
};
/** Thinned with much else, it won't. */
const BURNABLE = 0.4;
/** An ice cube's worth of water, in table-units²: about a shot (models.ts). */
const ICE_WATER = 45_000;

/** The oval these spots make up. */
function patchOf(spots: [number, number][]): { x: number; y: number; w: number; h: number } {
  const mean = (f: (s: [number, number]) => number) => spots.reduce((n, s) => n + f(s), 0) / spots.length;
  const [x, y] = [mean((s) => s[0]), mean((s) => s[1])];
  const wide = (i: 0 | 1, mid: number) => THREE.MathUtils.clamp(4 * Math.sqrt(mean((s) => (s[i] - mid) ** 2)), 90, 460);
  return { x, y, w: wide(0, x), h: wide(1, y) };
}
// Open cups reuse wear for the fraction of clear mixer, independent of fill.
const mixer = (e: Prop) => e.model.vessel?.cup ? e.rec.wear : 0;
const weakDrink = (e: Prop) => e.rec.fill < 0.05 || (PROPS[e.rec.kind].spirit ?? 0) * (1 - mixer(e)) <= BURNABLE;


interface Die {
  kind: string;
  value: number;
  model: Model;
  body: RAPIER.RigidBody;
  p: THREE.Vector3;
  q: THREE.Quaternion;
  /** How it lies showing `value`. */
  flat: THREE.Quaternion;
  /** The glass it's in. */
  cup: Prop | null;
  /** How high up it was when it came to rest, if I saw. */
  from: number;
  /** Just landed: give the game's own record until then to catch up. */
  until: number;
  lifted: boolean;
  /** Where it's meant to be, and since when that has been inside another die. */
  goal: THREE.Vector3;
  clashAt: number;
  /** I just let go of it. */
  mineAt: number;
}

/** Being pulled back like a slingshot, rather than carried. */
interface Sling {
  how: Shot;
  /** A lob's angle up from the table. */
  loft: number;
  /** How high a bounced one comes back up. */
  hop: number;
  /** How far the dial has been pushed past the end of one kind of shot. */
  past: number;
  /** Where it's held meanwhile. */
  at: THREE.Vector3;
}
/** What's left of its speed after a bounce: upward, and along. */
const REBOUND = 0.8;
const KEEP = 0.85;
/** How much further it goes than it's pulled. */
const REACHES = 3.5;

function hoop(dashed: boolean): THREE.BufferGeometry {
  const g = new THREE.RingGeometry(0.93, 1.07, 80);
  // Six corners to each of the eighty bits of it: leave out some of every eight.
  if (dashed) g.setIndex([...g.index!.array].filter((_, i) => Math.floor(i / 6) % 8 < 5));
  return g;
}

/** A ball, spritzer or coin with its control ring showing. */
interface Ringed {
  prop?: Prop;
  coin?: string;
}

interface Hold {
  cut?: { at: number; tip: THREE.Vector3; heel: THREE.Vector3; link?: Prop; entry?: THREE.Vector3 };
  shake?: Shake;
  yaw?: number;
  spraying?: boolean;
  sprayAim?: THREE.Vector3;
  sling?: Sling;
  /** Clear the lip before moving a freshly picked cube sideways. */
  liftPast?: number;
  /** A ball: how far up it's held. */
  raise: number;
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
  grease?: boolean;
  gin?: number;
  contents: Blend;
  /** Nozzle position at emission, even if the spritzer has since moved. */
  sprayFrom?: THREE.Vector3;
  source: string;
  mixer: number;
  previous: THREE.Vector3;
  p: THREE.Vector3;
  v: THREE.Vector3;
  amount: number;
  absorb: readonly [number, number, number];
  mine: boolean;
  proof: number;
  /** If it burns, how blue; and whether it's burning already. */
  spirit: number;
  lit: boolean;
  fizz: boolean;
}

/** Spirits burning on the tabletop, in table units. */
interface Flare { x: number; y: number; blue: number; until: number }

/** Crucible closes an open card menu on a document-level pointerdown, which the
 * presses we swallow would never become. */
const closeCardMenus = () => document.dispatchEvent(new PointerEvent('pointerdown'));

const tmpV = new THREE.Vector3();
const tmpV2 = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const tmpC = new THREE.Color();
const UP = new THREE.Vector3(0, 0, 1);
const BLACK = new THREE.Color('#0d0a08');
const GREY = new THREE.Color('#6b6864');
/** One hit, in and out. */
const HIT_MS = 4200;
/** How much of that is breathing in. */
const DRAW = 0.45;
/** How long a lit joint lasts if nobody touches it. */
const SMOULDER_MS = 300_000;
/** Where along itself a joint balances, and how far out an ashtray's notches are. */
const BALANCE = -1;
const NOTCH = 1.25;
/** A bong takes its time: three times as long to draw on, bubbling all the while. */
const slowDraw = (e: { rec: PropRec }): number => (PROPS[e.rec.kind].shape === 'bong' ? 2.4 : 1);
const hitLasts = (e: { rec: PropRec }): number => HIT_MS * (1 + DRAW * (slowDraw(e) - 1));
/** How far through a hit it is: 0 to DRAW breathing in, to 1 breathing out. */
function hitPhase(e: { rec: PropRec; hitAt: number }, now: number): number {
  const since = (now - e.hitAt) / HIT_MS;
  const draw = DRAW * slowDraw(e);
  return since < draw ? (since / draw) * DRAW : since - draw + DRAW;
}
// The folded flag travels with the prop. Only a fully extended blade can cut.
const bladeOpen = (e: Prop) => e.model.blade?.rotation.z === 0 && e.rec.wear < 0.5;

/** How high a die is carried: clear of the others. */
const LIFT = 1.6;

/** A cold drink leaves a mark after this long, and its best one after that. */
const RING_MS = 10_000;
const FULL_RING_MS = 90_000;

/** Left alone, a fizzy drink goes still after this long, and so can the loop. */
const FIZZ_MS = 45_000;
/** How long a gummy worm takes to soak up all it can. */
const SWELL_SECS = 40;
/** Spilled, sooner. */
const SPILL_FIZZ_MS = 8_000;

/** What it sounds like when it hits something. Snacks don't. */
const SOUNDS: Partial<Record<Shape, Noise>> = {
  bottle: 'glass', nip: 'glass', gin: 'glass', spritzer: 'glass', pint: 'glass', stein: 'glass', tumbler: 'glass', shot: 'glass', wine: 'wineglass', bong: 'glass', can: 'metal', grinder: 'metal',
  lighter: 'plastic', knife: 'metal', pong: 'pong', soda: 'plastic', solo: 'plastic', bowl: 'glass', ashtray: 'glass', d6: 'die', d10: 'die', d20: 'die', coin: 'coin', sausage: 'squish', medallion: 'squish', jello: 'squish', jelloshot: 'squish',
};
/** A cat would. (It can't get at what's still in a cup.) */
const edible = (kind: string): boolean => kind === 'medallion' || kind === 'jello' || (PROPS[kind].group === 'food' && kind !== 'queso');
/** Held, these don't push what they're being put in. */
const SMALL = new Set(['billiard', 'bud', 'ground', 'medallion']);
const CHEWY = new Set(['jello', 'worm', 'fish', 'marshmallow', 'sausage', 'medallion']);
/** Goes to pieces on the floor. */
const BREAKS = new Set<Shape>(['bottle', 'nip', 'gin', 'spritzer', 'pint', 'stein', 'tumbler', 'shot', 'wine', 'bong', 'bowl', 'ashtray']);

/** A lighter's plastic catches here, and from then on it's a fuse. */
const ALIGHT = 0.6;
/** Once it has gone soft it never quite goes back. */
const WARPED = 0.35;
/** Seconds in a good fire before it goes off; and alight, with no help. */
const COOK_SECS = 10;
const FUSE_SECS = 7;
/** An empty one just burns, slowly. Its `damage` says how far that's got: 4 and
 * a bit while it's burning, 5 and a bit if it's gone out. */
const PLASTIC_SECS = 40;
const SHRUNK = 0.99;
/** How much of what's packed in it has been smoked. */
const smoked = (r: PropRec): number => (PROPS[r.kind].pack ? r.damage ?? 0 : PROPS[r.kind].shape === 'bowl' ? r.wear : 0);
const spent = (r: PropRec): boolean => smoked(r) > 0.99;
const shrivelling = (r: PropRec): boolean => (r.damage ?? 0) >= 4 && r.damage! < 5;
/** A lighter whose case is on fire, full or empty. */
const ablaze = (e: Prop): boolean => !!e.model.swell && (e.rec.wear >= ALIGHT || shrivelling(e.rec));
const shrivelled = (r: PropRec): number => ((r.damage ?? 0) >= 4 ? r.damage! % 1 : 0);
/** How far a blast reaches, for this many lighters. */
const blastReach = (n: number): number => Math.min(13, 8 * n ** 0.3);
/** What it does to a lighter this far off. Next to a fresh one, it's not quite
 * enough: that gets blown away on fire, and goes off by itself. */
const singe = (d: number, n: number): number => Math.max(0, 0.85 * (1 - d / blastReach(n)));

/** A soft white blob, for smoke. */
function softDot(core = 0): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const fade = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  fade.addColorStop(0, 'rgba(255,255,255,1)');
  fade.addColorStop(core || 0.5, `rgba(255,255,255,${core ? 1 : 0.45})`);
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
  private readonly firelight = new THREE.PointLight('#ffab5c', 0, 14, 1.4);
  /** How long the lighter has been held to each thing. */
  private heating = new Map<string, number>();
  /** Spots on the table with a flame on them, by whose flame it is: how badly
   * each has burned, how badly I last said, and when it was last at it. */
  private readonly searing = new Map<string, { id: string; on?: string; x: number; y: number; heat: number; told: number; seen: number }>();
  private puddles: Puddle[] = [];
  /** When the worms were last looked at, and what they drink from last sent. */
  private lastSip = 0;
  private readonly sipped = new WeakMap<Prop, number>();
  /** What the knife is partway through, and where it went in. */
  /** Where the knife's point was last. */
  private blade: { x: number; y: number; at: number } | null = null;
  /** Napkins gone this very moment, and where the knife went into one. */
  private readonly snipped = new Map<string, Cloth>();
  private snipping: { id: string; from: [number, number]; to: [number, number] } | null = null;
  private slicing: { id: string; x: number; y: number; done: boolean } | null = null;
  /** Things in drinks. */
  private readonly wading = new WeakSet<Prop>();
  private flares: Flare[] = [];
  private lastBlaze = 0;
  /** My cards that have just been put somewhere new, and when. */
  private setDown = new Set<string>();
  private nextClack = 0;
  private setDownAt = 0;
  /** Lit joints, and when each last burned down a bit. */
  private smouldering = new WeakMap<Prop, number>();
  /** Fires I started, or that spread from them: mine to spread and put out. */
  private readonly myFires = new Set<string>();
  private lastSpread = 0;
  private lastSprite = 0;
  private lastDip = 0;
  /** Where a shot will go: dots along it, and a ring where it comes down. */
  private readonly arc = new THREE.Points(
    new THREE.BufferGeometry(),
    new THREE.PointsMaterial({ sizeAttenuation: false, transparent: true, vertexColors: true, depthWrite: false })
  );
  private readonly mark = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.56, 36), new THREE.MeshBasicMaterial({ color: '#ffe9ad', transparent: true, opacity: 0.9, depthWrite: false }));
  private readonly ring = new THREE.Mesh(hoop(false), new THREE.MeshBasicMaterial({ color: '#ffe9ad', transparent: true, depthWrite: false, depthTest: false }));
  /** Unbroken for a lob; a bounce comes down along the way. */
  private readonly hoops = { lob: this.ring.geometry, bounce: hoop(true) };
  private ringed: Ringed | null = null;
  private ringPointer = { x: 0, y: 0 };
  /** Cats that ought to have moved by now, and since when. */
  private readonly ignoring = new Map<Prop, number>();
  /** What shot each takes, until I switch it. */
  private readonly style: { pong: Shot; coin: Shot } = { pong: 'lob', coin: 'bounce' };
  /** Down on a ring, and not yet a pull or a click. */
  private press: { ringed: Ringed; ev: PointerEvent; at: { x: number; y: number } } | null = null;
  /** My pointer is on the ring itself. */
  private onRing = false;
  /** Fingers need more to aim at. */
  private finger = false;
  private drops: Drop[] = [];
  private readonly dropPoints: THREE.Points;
  private flying: { body: RAPIER.RigidBody; from: THREE.Vector3; d: THREE.Vector3; t0: number; ms: number }[] = [];
  private labels: { sprite: THREE.Sprite; until: number }[] = [];
  private hold: Hold | null = null;
  /** What my knife is in, and the cut so far that hasn't been sent. */
  private cutting: { on?: { guid: string; side: string }; pts: number[]; start: number[]; centered: boolean; since: number } | null = null;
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
  private puffs: { sprite: THREE.Sprite; born: number; life: number; v: THREE.Vector3; flame: boolean; size?: number }[] = [];
  private blasts: { x: number; y: number; t0: number; n: number }[] = [];
  private readonly haze = softDot();
  private readonly ground: RAPIER.Collider;
  private readonly tabletop: THREE.Object3D[];
  /** The table's in the air until then. 0: it's where it should be. */
  private flippedUntil = 0;
  private readonly contacts = new RAPIER.EventQueue(true);
  private readonly shards = new Shards(this.scene, GRAVITY, () => this.wake());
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
    // Heavy gravity magnifies contact compression, especially in stacks.
    this.world.integrationParameters.contact_natural_frequency = 50;
    this.r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.r.setClearColor(0, 0);
    // Highlights roll off like a photo's, rather than clipping to flat color.
    this.r.toneMapping = THREE.NeutralToneMapping;
    this.r.toneMappingExposure = 0.92;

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
    this.tabletop = [shade, slab];
    this.ground = this.world.createCollider(RAPIER.ColliderDesc.cuboid(11.4, 11.4, 4).setTranslation(12, -12, -4).setFriction(0.6).setRestitution(0.2));

    (this.arc.material as THREE.PointsMaterial).map = softDot(0.7);
    this.arc.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ARC * 3), 3));
    this.arc.geometry.setAttribute('size', new THREE.BufferAttribute(new Float32Array(ARC), 1));
    // Each dot as big as it says, rather than all the same.
    (this.arc.material as THREE.PointsMaterial).onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('uniform float size;', 'attribute float size;');
    };
    this.arc.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(ARC * 4), 4));
    this.arc.frustumCulled = false;
    this.arc.visible = this.mark.visible = this.ring.visible = false;
    this.arc.renderOrder = this.mark.renderOrder = this.ring.renderOrder = 9;
    this.scene.add(this.arc, this.mark, this.ring);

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
    engineHooks.ice = (id) => {
      const glass = this.entities.get(id);
      if (glass) this.addIce(glass);
    };
    engineHooks.gone = (ids) => ids.forEach((id) => this.drop(id));
    engineHooks.throwDie = (guid, vx, vy, sides) => this.setRolling(guid, { x: vx / 100, y: -vy / 100 }, sides);
    engineHooks.puff = (id) => {
      const e = this.entities.get(id);
      if (e && PROPS[e.rec.kind].puff) this.puff(e);
    };
    engineHooks.spills = async () => {
      if (!this.fluid) return null;
      const from = this.puddles.map((s) => [s.x, s.y, s.proof, s.much, s.spirit, s.gin].map((v) => Math.round(v * 100) / 100));
      return { wet: await this.fluid.pack(), from };
    };
    engineHooks.spilled = (s) => this.spilled(s);
    const waiting = takeWaiting();
    if (waiting) this.spilled(waiting);
    engineHooks.dry = () => {
      this.fluid?.clear();
      this.shards.clear();
      for (const e of this.entities.values()) e.stood = null;
      this.drops = [];
      this.wake();
    };
    engineHooks.clack = (id, power, rack) => {
      const e = this.entities.get(id);
      if (e) play(rack ? 'break' : 'clack', power, this.pan(e.shownP.x, e.shownP.y));
    };
    engineHooks.fling = (f, mine) => this.fling(f, mine);
    engineHooks.flip = (mine) => this.flip(mine);
    engineHooks.blast = (at, mine, cocktail) => this.blast(at.map((p) => new THREE.Vector3(...p)), mine, cocktail);
    const timer = setInterval(this.checkIdleProps, 1000);
    this.cleanup.push(() => clearInterval(timer));
    this.cleanup.push(() => {
      engineHooks.props = engineHooks.ice = engineHooks.gone = engineHooks.throwDie = engineHooks.puff = engineHooks.clack = engineHooks.dry = engineHooks.fling = engineHooks.flip = engineHooks.blast = engineHooks.spills = engineHooks.spilled = undefined;
    });
    this.cleanup.push(useRealism.subscribe((s, was) => {
      if (s.cuts !== was.cuts) {
        this.fluid?.setCuts(s.cuts.filter((c) => !c.on));
        if (s.cuts.length > was.cuts.length) play('scratch', 0.8);
      }
      if (s.fires !== was.fires) this.wake();
    }));
    // Orange fingers: whatever card I pick up next gets it.
    this.cleanup.push(useUI.subscribe((s, was) => {
      if (s.dragging && s.dragging !== was.dragging && performance.now() < this.dustyUntil) {
        const c = useGame.getState().cards[s.dragging];
        if (c && !c.die) {
          stain('dust', [s.dragging]);
          actions.unlock('dust');
        }
      }
    }));
    for (const id of props.keys()) this.take(id);
    // The dice follow the game.
    this.cleanup.push(useGame.subscribe((s, was) => {
      if (s.cards !== was.cards && this.fluid?.present) {
        for (const g in s.cards) {
          const [c, old] = [s.cards[g], was.cards[g]];
          if (c === old || c.die || c.zone !== 'battlefield' || c.controllerId !== s.session?.playerId) continue;
          if (old?.zone === c.zone && old.x === c.x && old.y === c.y) continue;
          this.setDown.add(g);
          this.setDownAt = performance.now();
        }
        if (this.setDown.size) this.wake(800);
      }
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
        this.fluid.onClear = () => { this.puddles = []; };
        this.fluid.setCuts(useRealism.getState().cuts.filter((c) => !c.on));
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
    if (this.entities.size || this.dice.size || this.fluid?.present || this.drops.length || this.shards.any) this.draw();
  }

  // --- props ----------------------------------------------------------------

  /** The shared record changed (or appeared): follow it. */
  private take(id: string): void {
    const rec = props.get(id);
    if (!rec) return;
    let e = this.entities.get(id);
    if (!e) {
      const model = buildModel(rec.kind, id, rec.wear);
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
      this.harden(body, model, model.hulls);
      if ((model.chipTip && rec.wear) || (model.blade && rec.wear >= 0.5)) body.collider(1).setEnabled(false);
      if (model.cloth) body.setGravityScale(0, false);
      if (rec.kind === 'billiard') {
        body.setLinearDamping(0.62);
        body.setAngularDamping(0.62);
        this.world.createCollider(RAPIER.ColliderDesc.ball(model.radius)
          .setDensity(model.density).setFriction(model.friction).setRestitution(model.bounce)
          .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min)
          .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS), body);
      }
      if (model.ball) {
        // Or it would roll for ever.
        body.setLinearDamping(0.25);
        body.setAngularDamping(1.2);
        this.world.createCollider(
          RAPIER.ColliderDesc.ball(model.ball).setDensity(model.density).setFriction(model.friction).setRestitution(model.bounce)
            .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max).setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS), body);
      }
      // A flat four-point contact patch avoids the changing support points
      // of a rounded foot. The surrounding hull still catches a tipping glass.
      if (model.vessel) {
        const r = model.vessel.base * 0.69;
        this.world.createCollider(RAPIER.ColliderDesc.cuboid(r, r, 0.04)
          .setTranslation(0, 0, 0.04 - model.half).setDensity(0).setFriction(model.friction), body);
      }
      if (model.ice) {
        const r = model.half;
        this.world.createCollider(RAPIER.ColliderDesc.cuboid(r, r, r)
          .setDensity(model.density).setFriction(model.friction).setRestitution(model.bounce), body);
      }
      if (model.ballast) {
        const { z, r } = model.ballast;
        this.world.createCollider(RAPIER.ColliderDesc.ball(Math.min(r, 0.34)).setTranslation(0, 0, z).setDensity(260), body);
      }
      e = {
        rec, model, body, heard: performance.now(), sent: 0, echoAt: 0, stillFor: 0, soakingUntil: 0,
        post: { p: new THREE.Vector3(...rec.p), for: 0 },
        rolling: false, nudges: 0, spun: Math.hypot(...rec.v) > 5,
        slosh: new Slosh(),
        pourDebt: 0, seenFill: rec.fill, hitAt: -Infinity, fizzAt: performance.now(), lit: false, soundAt: 0, stood: null, battedAt: -Infinity,
        whim: model.cat ? { mode: 'idle', until: performance.now() + 1500, since: performance.now(), yaw: 0, x: 0, y: 0, then: SIT, prey: null, bats: 0, batAt: 0, calmAt: 0, puddle: null, soberAt: performance.now() } : null,
        shownP: new THREE.Vector3(...rec.p), shownQ: new THREE.Quaternion(...rec.q), dripped: rec.wear,
      };
      // Things are set down, not dropped.
      if (mine && rec.n === 1) body.setTranslation(this.placeFor(rec.p, model), true);
      const set = body.translation();
      e.shownP.set(set.x, set.y, set.z);
      // Already in its place, should this frame be drawn before it's next moved:
      // halves of something just cut would flash up in the table's corner.
      model.object.position.copy(e.shownP);
      if (!model.cloth) model.object.quaternion.copy(e.shownQ);
      this.entities.set(id, e);
      this.scene.add(model.object);
      const whole = model.cloth && this.snipped.get(wholeOf(id) ?? '');
      if (whole) model.cloth!.from(whole, e.shownP);
      if (e.whim) this.face(e, 2 * Math.atan2(rec.q[2], rec.q[3]));
      if (e.whim && rec.state === MOVING) play('meow', 0.8, this.pan(rec.p[0], rec.p[1]), rec.id);
    } else {
      const was = e.rec;
      if (was.kind === 'molotov' && rec.kind === 'gin') {
        this.unseal(e);
        if (useRealism.getState().fires[id]) burnedOut([id], []);
      }
      e.rec = rec;
      e.heard = performance.now();
      if (rec.by !== TAB) {
        if (e.model.cookSausage && was.wear < COOKED && rec.wear >= COOKED) this.doneCooking(e, e.heard);
        if (rec.kind === 'medallion' && was.wear < SPLIT && rec.wear >= SPLIT) play('pop', 0.65, this.pan(e.shownP.x, e.shownP.y));
        // Heard from here: something stopped it, or turned it round. (Falling
        // faster is only gravity.)
        if (was.state === MOVING && rec.state !== HELD && was.by === rec.by) {
          const [a, b] = [was.v, rec.v];
          this.knock(e, Math.hypot(b[0] - a[0], b[1] - a[1], Math.max(0, b[2] - a[2])));
        }
        // Someone else has it now.
        if (this.hold?.prop === e) this.letGo(false);
        e.rolling = false;
        if (Math.hypot(...rec.v) > 5) e.spun = true;
        if (e.whim && rec.state === HELD && was.state !== HELD) play('meow', 1, this.pan(rec.p[0], rec.p[1]), rec.id);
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

  /** Only paper on the felt under the centre of the foot counts. A napkin
   * draped over a drink can cover the same spot from above. */
  private coasterAt(x: number, y: number): boolean {
    for (const e of this.entities.values()) {
      const cloth = e.model.cloth;
      if (cloth?.touching && e.rec.state !== HELD && cloth.under(x, y, 0.3)) return true;
    }
    return false;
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
    // Put the foot just above the wood. Dropping a tall glass gives even
    // small discrepancies in the first contact enough leverage to tip it.
    const z = model.half + (model.vessel ? 0.025 : 0.5);
    const [x, y] = at;
    const obstacles = under(x, y);
    if (!obstacles.length || (model.vessel && obstacles.every(o => o.e.model.cloth) && this.coasterAt(x, y))) return { x, y, z };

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
    // Project the collision hulls onto world up. Half-height alone is wrong
    // for a tipped knife, a bottle on its side or a die balanced on an edge.
    let top = 0;
    for (const o of under(px, py)) {
      const q = o.e.body.rotation();
      const up = UP.clone().applyQuaternion(tmpQ.set(q.x, q.y, q.z, q.w).invert());
      let height = o.e.model.hulls.length ? 0 : o.e.model.half;
      for (const hull of o.e.model.hulls) {
        if (o.e.model.blade && !bladeOpen(o.e) && hull === o.e.model.hulls[1]) continue;
        for (let i = 0; i < hull.length; i += 3) height = Math.max(height, up.x * hull[i] + up.y * hull[i + 1] + up.z * hull[i + 2]);
      }
      top = Math.max(top, o.p.z + height);
    }
    return { x: px, y: py, z: Math.max(z, top + model.half + 0.2) };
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
    for (const d of this.dice.values()) d.model.object.visible = !this.flippedUntil;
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
      const fresh = !d;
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
      if (d.lifted) {
        d.from = Infinity;
        d.cup = null;
      } else this.perch(d);
      if (fresh) d.p.copy(d.goal);
      // Lying in a glass, it goes by the glass, and doesn't push at it.
      for (let i = 0; i < d.body.numColliders(); i++) if (d.body.collider(i).isEnabled() === !!d.cup) d.body.collider(i).setEnabled(!d.cup);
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

  /** Over a glass, a die lies in it, or failing that on it; not in the table
   * underneath. (Unless it was there first, and the glass came down on it.) */
  private perch(d: Die): void {
    if (d.cup && this.entities.get(d.cup.rec.id) !== d.cup) d.cup = null;
    const all = [...this.entities.values()];
    if (d.cup) all.unshift(d.cup);
    for (const e of all) {
      const v = e.model.vessel;
      if (!v) continue;
      const { x, y, z } = e.shownP;
      const off = Math.hypot(d.goal.x - x, d.goal.y - y);
      // Already in it: it takes more than a knock to get it out.
      const still = d.cup === e && off < v.cup!.r + 1.5;
      if (!still && 1 - 2 * (e.shownQ.x ** 2 + e.shownQ.y ** 2) < 0.95) continue;
      const inside = still || (!!v.cup && d.model.radius * 0.9 < v.cup.r && off < v.cup.r);
      if (!still && (off > (inside ? v.cup!.r : v.lipR) || d.from < z + v.zBase + 0.15)) continue;
      d.goal.z = z + v.zLip + d.model.half + 0.02;
      d.cup = inside ? e : null;
      if (!inside) return;
      // As far down as it's wide enough.
      const { wall } = v.cup!;
      const [low, low1] = wall;
      const t = THREE.MathUtils.clamp((d.model.radius - low[0]) / (low1[0] - low[0]), 0, 1);
      d.goal.z = z + low[1] + t * (low1[1] - low[1]) + d.model.half + 0.02;
      const room = Math.max(0, low[0] - d.model.radius);
      if (off > room) d.goal.set(x + ((d.goal.x - x) * room) / off, y + ((d.goal.y - y) * room) / off, d.goal.z);
      return;
    }
    d.cup = null;
  }

  /** The glass something is in, if it's in one. */
  private glassAround(p: { x: number; y: number; z: number }, self: Prop): Prop | null {
    for (const o of this.entities.values()) {
      const v = o.model.vessel;
      if (!v?.cup || o === self || Math.hypot(p.x - o.shownP.x, p.y - o.shownP.y, p.z - o.shownP.z) > o.model.radius) continue;
      const q = tmpV.set(p.x, p.y, p.z).sub(o.shownP).applyQuaternion(tmpQ.copy(o.shownQ).invert());
      if (Math.hypot(q.x, q.y) < v.cup.r + 0.1 && q.z > v.cup.z - 0.1 && q.z < v.zLip) return o;
    }
    return null;
  }

  /** A worm in a glass leaves by the top. It's a small thing and the bottom is
   * thin: pick the glass up smartly, and it would be through it. */
  private keepIn(e: Prop): void {
    const p = e.body.translation();
    const g = (e.inside &&= this.entities.get(e.inside.rec.id) ?? null) ?? this.glassAround(p, e);
    if (!g) return;
    const { cup, zLip } = g.model.vessel!;
    const at = g.body.translation();
    const r = g.body.rotation();
    const turn = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const q = new THREE.Vector3(p.x - at.x, p.y - at.y, p.z - at.z).applyQuaternion(turn.clone().invert());
    e.inside = q.z < zLip && q.length() < 12 ? g : null;
    if (!e.inside) return;
    const { wall } = cup!;
    let k = 1;
    while (k < wall.length - 1 && q.z > wall[k][1]) k++;
    const [[r0, z0], [r1, z1]] = [wall[k - 1], wall[k]];
    const room = r0 + (r1 - r0) * THREE.MathUtils.clamp((q.z - z0) / (z1 - z0), 0, 1);
    const off = Math.hypot(q.x, q.y);
    const low = q.z < wall[0][1] + 0.1;
    if (!low && off < room) return;
    if (off > room - 0.2) q.multiply(new THREE.Vector3((room - 0.2) / off, (room - 0.2) / off, 1));
    if (low) q.z = wall[0][1] + 0.22;
    q.applyQuaternion(turn);
    e.body.setTranslation({ x: at.x + q.x, y: at.y + q.y, z: at.z + q.z }, true);
    e.body.setLinvel(g.body.linvel(), true);
  }

  /** Only the player pouring the drink creates cubes. Once in play they have
   * ordinary prop records, so an escaped cube survives a refill or a broken glass. */
  private addIce(glass: Prop): void {
    const { vessel } = glass.model;
    if (!vessel) return;
    const p = glass.body.translation();
    const q = glass.body.rotation();
    const turn = new THREE.Quaternion(q.x, q.y, q.z, q.w);
    const made = [];
    const level = vessel.zEmpty + glass.rec.fill * (vessel.zFull - vessel.zEmpty);
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI * 2 / 3;
      const at = new THREE.Vector3(0.71 * Math.cos(a), 0.71 * Math.sin(a), level - 0.16)
        .applyQuaternion(turn).add(new THREE.Vector3(p.x, p.y, p.z));
      const rotation = turn.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, a));
      made.push({ id: newId(), kind: 'ice', fill: 1, wear: 0, p: at.toArray(), q: rotation.toArray(), v: this.velocity(glass) });
    }
    place(made, glass.rec.id);
  }

  /** Buoyancy uses the same tilted surface as the liquid shader. No invisible
   * constraint to the vessel: the walls, lip and gravity decide where ice goes. */
  private floatIce(e: Prop, dt: number): void {
    const p = e.body.translation();
    const glass = this.glassAround(p, e);
    const vessel = glass?.model.vessel;
    const entered = e.inside !== glass;
    e.inside = glass;
    e.iceLevel = glass?.rec.fill;
    if (!glass || !vessel || glass.rec.fill < 0.01) return;
    if (entered) {
      if (glass.rec.kind === 'rum') actions.unlock('rocks');
      if (glass.rec.contents) for (const goal of icedGoals(glass.rec.contents)) actions.unlock(goal);
    }
    const axis = UP.clone().applyQuaternion(glass.shownQ);
    // As the glass tips, water flowing out carries surface ice toward
    // the lip. Past horizontal there is no surface to hold it up.
    const v = e.body.linvel();
    const flow = glass.body.linvel();
    if (axis.z < 0.45) {
      const speed = (v.x - flow.x) * axis.x + (v.y - flow.y) * axis.y + (v.z - flow.z) * axis.z;
      const surge = Math.max(0, 9 - speed) * Math.min(1, glass.rec.fill * 4)
        * (1 - THREE.MathUtils.smoothstep(axis.z, 0, 0.45)) * (1 - Math.exp(-18 * dt));
      v.x += axis.x * surge;
      v.y += axis.y * surge;
      v.z += axis.z * surge;
      e.body.setLinvel(v, false);
      if (axis.z <= 0) return;
    }
    const mid = (vessel.zEmpty + vessel.zFull) / 2;
    const height = vessel.zEmpty + glass.rec.fill * (vessel.zFull - vessel.zEmpty);
    const level = glass.shownP.z + axis.z * (mid + (height - mid) * Math.abs(axis.z))
      + (glass.rec.fill * 2 - 1) * vessel.r * 0.8 * Math.sqrt(Math.max(0, 1 - axis.z ** 2));
    const depth = THREE.MathUtils.clamp((level - p.z + e.model.half) / (2 * e.model.half), 0, 1);
    if (depth <= 0) return;
    this.buoy(e, glass, depth, dt);
  }

  private buoy(e: Prop, container: Prop, depth: number, dt: number): void {
    const v = e.body.linvel();
    const flow = container.body.linvel();
    const drag = 1 - Math.exp(-12 * depth * dt);
    const rise = GRAVITY * dt * depth / 0.72;
    e.body.setLinvel({
      x: v.x + (flow.x - v.x) * drag,
      y: v.y + (flow.y - v.y) * drag,
      z: v.z + (flow.z - v.z) * drag + rise,
    }, false);
  }

  /** What's in a drink sinks, or bobs. */
  private steep(e: Prop, dt: number): void {
    if (e.model.ice) return this.floatIce(e, dt);
    if (e.model.chipTip && e.rec.wear) {
      for (const cup of this.entities.values()) {
        if (!cup.model.queso || !cup.rec.fill || cup.shownQ.x ** 2 + cup.shownQ.y ** 2 > 0.12) continue;
        const center = this.spot(e, new THREE.Vector3(-0.5, 0, 0)).sub(cup.shownP);
        center.applyQuaternion(cup.shownQ.clone().invert());
        if (Math.hypot(center.x, center.y) > 1.3 || center.z < -0.56) continue;
        const depth = (quesoLevel(cup.rec.fill) + 0.17 - center.z) / 0.24;
        if (depth > 0) return this.buoy(e, cup, Math.min(1, depth), dt);
      }
    }
    const p = e.body.translation();
    const glass = this.glassAround(p, e);
    const { vessel } = glass?.model ?? {};
    if (e.poolShot) {
      const v = e.body.linvel();
      if (e.poolShot === 'indirect' && ballNumber(e.rec.wear) === 8 && glass?.rec.kind === 'rum'
        && glass.rec.fill <= 0.005 && glass.rec.state !== HELD && vessel) {
        const local = tmpV.set(p.x, p.y, p.z).sub(glass.shownP).applyQuaternion(tmpQ.copy(glass.shownQ).invert());
        if (local.z < vessel.zLip - 0.45 && Math.hypot(local.x, local.y) < vessel.lipR - 0.5) {
          actions.unlock('sidePocket');
          e.poolShot = undefined;
        }
      }
      if (Math.hypot(v.x, v.y, v.z) < 0.35) e.poolShot = undefined;
    }
    if (e.rec.kind === 'coin' && e.bounced && glass?.rec.kind === 'solo' && e.body.linvel().z < 0) {
      e.bounced = false;
      actions.unlock('quarters');
    }
    if (e.rec.kind === 'medallion') {
      if (!e.inCup && glass) {
        if (glass.rec.kind === 'solo' && e.bounced && e.body.linvel().z < 0) actions.unlock('foodFight');
        e.bounced = false;
      }
      e.inCup = !!glass;
    }
    if (e.model.ball) {
      if (!e.inCup && glass) {
        if (glass.rec.kind === 'solo' && e.body.linvel().z < 0) {
          actions.unlock('sink');
          if (e.bounced) actions.unlock('bank');
          if (e.burningBounce && useRealism.getState().fires[e.rec.id] === e.burningBounce) actions.unlock('fireball');
        }
        e.bounced = false;
        e.burningBounce = undefined;
      }
      e.inCup = !!glass;
    }
    const was = this.wading.has(e);
    const r = e.model.ball ?? e.model.half;
    const under = glass && vessel && glass.rec.fill > 0.02 ? glass.shownP.z + vessel.zEmpty + glass.rec.fill * (vessel.zFull - vessel.zEmpty) - (p.z - r) : 0;
    if (under <= 0) {
      if (under < -0.5 || !glass) this.wading.delete(e);
      return;
    }
    const v = e.body.linvel();
    if (!was) {
      this.wading.add(e);
      if (v.z < -4) play('bubble', Math.min(1, -v.z / 25), this.pan(p.x, p.y));
    }
    const deep = Math.min(1, under / (2 * r));
    const drag = Math.exp(-dt * 7 * deep);
    // A ball full of air floats with a third of it in the beer.
    const up = e.model.ball ? GRAVITY * 3 * deep : GRAVITY * 0.35;
    e.body.setLinvel({ x: v.x * drag, y: v.y * drag, z: (v.z + up * dt) * drag }, true);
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
      // Coins are flat: one lies on another however far off center it is.
      if (apart < 0.45 || (d.kind === 'coin' && o.kind === 'coin')) d.goal.z = o.goal.z + o.model.half + d.model.half;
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
      kind, value, model, body, p, q: flat.clone(), flat, until: 0, lifted: false, cup: null, from: Infinity, goal: p.clone(), clashAt: 0, mineAt: -Infinity,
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
    const shape = sides === 2 ? 'coin' : sides ? `d${sides}` : dieShape(c.die);
    const kind = shape === 'round' ? 'd20' : shape;
    const d = this.dice.get(guid);
    const p = d?.p ?? new THREE.Vector3(c.x / 100, -c.y / 100, 1);
    const q = d?.q ?? new THREE.Quaternion();
    const id = dieProp(guid);
    const speed = v ? Math.hypot(v.x, v.y) : 0;
    const k = speed > 60 ? 60 / speed : 1;
    // Thrown from over the top of whatever's there: one that starts inside a
    // glass is shot clean off the table.
    let over = p.z + 0.8;
    if (v) {
      for (const e of this.entities.values()) {
        if (Math.hypot(e.shownP.x - p.x, e.shownP.y - p.y) < e.model.radius + 1.2) over = Math.max(over, e.shownP.z + Math.max(e.model.half, e.model.radius) + 1.2);
      }
    }
    props.set(id, {
      id, kind, claim: 1, n: 2, by: TAB, state: MOVING, fill: 1, wear: 0,
      p: [p.x, p.y, above ? Math.max(p.z, above + 0.7) : v ? over : p.z + 0.01], q: [q.x, q.y, q.z, q.w], v: v ? [v.x * k, v.y * k, 9] : [0, 0, 0],
    });
    this.dropDie(guid);
    this.take(id);
    const e = this.entities.get(id)!;
    if (v) {
      e.rolling = true;
      e.body.setLinvel({ x: v.x * k, y: v.y * k, z: kind === 'coin' ? 46 : 9 }, true);
      this.tumble(e, 1);
      if (kind === 'coin') {
        // Off the thumb: end over end, from either side.
        const a = Math.random() * Math.PI * 2;
        const spin = 34 + Math.random() * 22;
        e.body.setRotation(new THREE.Quaternion().setFromAxisAngle(tmpV.set(1, 0, 0), Math.random() < 0.5 ? 0 : Math.PI), true);
        e.body.setAngvel({ x: Math.cos(a) * spin, y: Math.sin(a) * spin, z: 4 }, true);
      }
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
      if (e.rolling && sides === 20) {
        if (value === 20) actions.unlock('natural');
        if (value === 1) actions.unlock('fumble');
      }
      if (e.rolling || value !== c.die.value || Math.hypot(x - c.x, y - c.y) > 4) {
        actions.landDie(guid, { x, y }, value, sides, e.rolling ? 'thrown' : 'knocked');
      }
    }
  }

  private drop(id: string): void {
    const e = this.entities.get(id);
    if (!e) return;
    if (e.mount) this.mount(e, undefined);
    if (e.rec.kind === 'knife') {
      for (const o of this.onBlade(e)) {
        this.mount(o, undefined);
        if (this.mine(o) && props.has(o.rec.id)) this.thread(o, undefined);
      }
    }
    const die = dieOf(id);
    if (die && e.rec.state === RESTING && useGame.getState().cards[die]?.die) {
      // It stays lying just as it fell. On other screens the result may still
      // be on its way.
      const { value } = this.reading(e.model, e.shownQ);
      const f = e.model.faces!.find((x) => x.value === value)!;
      const flat = new THREE.Quaternion().setFromUnitVectors(f.normal.clone().applyQuaternion(e.shownQ), UP).multiply(e.shownQ);
      const d = this.layDie(die, e.rec.kind, value, e.shownP, flat);
      d.from = e.shownP.z;
      d.until = performance.now() + 1500;
      this.wake(1600);
    }
    if (this.hold?.prop === e) this.letGo(false);
    this.sweat(e, performance.now(), true);
    if (!die) this.overboard(e);
    this.entities.delete(id);
    if (e.model.cloth) {
      // In case this was a knife's doing, and here come the pieces.
      this.snipped.set(id, e.model.cloth);
      setTimeout(() => this.snipped.delete(id), 3000);
    }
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
    e.rec = { ...e.rec, by: TAB, claim: e.rec.claim + 1, n: 0, state: MOVING, splashAngle: undefined };
    props.set(e.rec.id, e.rec);
    e.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    e.stillFor = 0;
    e.sent = 0;
    if (e.whim) {
      this.face(e, 2 * Math.atan2(e.shownQ.z, e.shownQ.w));
      e.whim = { ...e.whim, mode: 'idle', until: performance.now() + 1000, since: performance.now(), prey: null, puddle: null, soberAt: performance.now() };
    }
  }

  /** Anything at rest near something of mine on the move becomes mine too,
   * so a pile-up is simulated in one place. */
  private claimAround(p: RAPIER.Vector, reach: number, self?: Prop, speed = Infinity): void {
    for (const e of this.entities.values()) {
      if (e === self || e.rec.skewer || this.mine(e) || e.rec.state !== RESTING) continue;
      const q = e.body.translation();
      if (Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) < reach + e.model.radius) this.claim(e);
    }
    // Dice only once they're about to be hit: a near miss shouldn't wake them.
    const near = (self ? this.footprint(self) : 1.6) + 0.95;
    if (this.flippedUntil) return;
    for (const [guid, d] of this.dice) {
      if (d.lifted || (p.z - (self ? self.model.half : 0) > 1.4 && d.cup !== self)) continue;
      // A coin sits through a nudge, or a handful of them keep each other awake for good.
      // Nor anything in a glass that only shivers.
      if ((d.kind === 'coin' || (d.cup && d.cup === self)) && speed < 3) continue;
      if (Math.hypot(p.x - d.p.x, p.y - d.p.y) < near) this.setRolling(guid);
    }
  }

  /**
   * At rest, by our own reckoning. (Don't force Rapier's hand with sleep():
   * a body put to sleep against one that's moving keeps falling, but stops
   * colliding, and sinks through the table.)
   */
  private still(e: Prop): boolean {
    if (e.whim) {
      const v = e.body.linvel();
      return e.whim.mode === 'idle' && performance.now() - e.whim.since > 500 && Math.hypot(v.x, v.y, v.z) < 1;
    }
    // In a glass that's going somewhere, it's going too.
    const glass = e.model.vessel ? null : this.glassAround(e.body.translation(), e);
    if (glass && glass.rec.state !== RESTING) return false;
    if (e.rec.state !== RESTING) return e.body.isSleeping() || e.stillFor >= 0.35 || ((!e.model.faces || e.rec.kind === 'coin') && e.post.for > (e.model.faces ? 0.6 : 1.2));
    // Once announced, it's at rest until it has visibly gone somewhere.
    const p = e.body.translation();
    if (Math.hypot(p.x - e.rec.p[0], p.y - e.rec.p[1], p.z - e.rec.p[2]) >= 0.15) return false;
    // A tipping bottle or spinning die can turn in place. Ignore quaternion
    // sign and tiny contact corrections, but publish visible rotation.
    const q = e.body.rotation();
    const [x, y, z, w] = e.rec.q;
    return Math.abs(q.x * x + q.y * y + q.z * z + q.w * w) > 0.9995;
  }

  private tumble(e: Prop, k: number): void {
    const s = () => (Math.random() - 0.5) * 50 * k;
    e.body.setRotation(new THREE.Quaternion().random(), true);
    e.body.setAngvel({ x: s(), y: s(), z: s() }, true);
  }

  private step(dt: number): void {
    const now = performance.now();
    if (this.hold) this.steerHeld(this.hold, dt);

    for (const e of this.entities.values()) if (e.whim && this.mine(e)) this.think(e, e.whim, dt, now);
    if (this.flippedUntil && now > this.flippedUntil) this.tableBack();

    for (const e of this.entities.values()) {
      if (e.model.blade) this.swingBlade(e, e.model.blade, dt);
      if (e.model.mallow || e.rec.kind === 'sausage') {
        const knife = e.rec.skewer && this.entities.get(e.rec.skewer[0]);
        this.mount(e, knife && bladeOpen(knife) ? knife : undefined, e.rec.skewer?.[1]);
        if (e.mount) continue;
      }
      if (this.mine(e)) {
        if (e.body.isSleeping()) {
          // A floating cube has no solid contact to wake it when its glass
          // moves or someone takes a sip.
          if (!e.model.ice || !e.inside || (e.inside.rec.state === RESTING && e.inside.rec.fill === e.iceLevel && this.entities.has(e.inside.rec.id))) continue;
          e.body.wakeUp();
        }
        if (e.model.worm) {
          if (this.hold?.prop === e) e.inside = null;
          else this.keepIn(e);
        }
        if (!e.model.vessel && !e.whim && !e.model.cloth && this.hold?.prop !== e) this.steep(e, dt);
        if (e.model.filled && e.rec.fill > 0.5) this.loosen(e, dt);
        const v = e.body.linvel();
        const speed = Math.hypot(v.x, v.y, v.z);
        if (speed > 0.4 || this.hold?.prop === e) this.claimAround(e.body.translation(), e.model.radius + speed * 0.05 + 0.1, e, this.hold?.prop === e ? Infinity : speed);
        const w = e.body.angvel();
        e.stillFor = speed < 0.6 && Math.hypot(w.x, w.y, w.z) < 0.5 && this.hold?.prop !== e ? e.stillFor + dt : 0;
        // A glass on its round foot quivers, and walks. Not once it's put down
        // and upright; anything that knocks it is quicker than this.
        if (e.model.vessel && e.rec.state === RESTING && e.stillFor > 0.5) {
          const r = e.body.rotation();
          if (r.x * r.x + r.y * r.y < 2e-4) {
            e.body.setLinvel({ x: 0, y: 0, z: v.z }, false);
            e.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
          }
        }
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

    const before: [Prop, RAPIER.Vector][] = [];
    for (const e of this.entities.values()) if (this.mine(e) && !e.mount && !e.body.isSleeping()) before.push([e, e.body.linvel()]);

    this.world.timestep = dt;
    this.world.step(this.contacts);

    // A soft contact in the same step shouldn't silence the main impact.
    let loudest = 0;
    let clackId = '';
    let rackHit = false;
    // Glass on glass, held or not.
    this.contacts.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const [a, b] = [h1, h2].map((h) => {
        const body = this.world.getCollider(h)?.parent();
        return body && this.bodyOf(body);
      });
      if (!a || !b || a === b) return;
      const speed = (e: Prop) => {
        const prior = before.find(([o]) => o === e)?.[1];
        return new THREE.Vector3(...(prior ? this.xyz(prior) : e.rec.v));
      };
      const va = speed(a), vb = speed(b);
      const relative = va.clone().sub(vb);
      const hit = relative.length();
      if (hit > 1 && a.rec.kind === 'billiard' && b.rec.kind === 'billiard') {
        const [striker, target] = va.lengthSq() > vb.lengthSq() ? [a, b] : [b, a];
        if (this.mine(striker) && striker.poolShot && Math.min(va.lengthSq(), vb.lengthSq()) < 1) target.poolShot = 'indirect';
        if (this.mine(striker) && now >= this.nextClack) {
          const normal = tmpV.copy(b.shownP).sub(a.shownP).normalize();
          const closing = relative.dot(normal);
          const gain = collisionGain(closing);
          if (gain > loudest) {
            loudest = gain;
            clackId = target.rec.id;
            rackHit = closing > 15 && [...this.entities.values()].filter(o => o.rec.kind === 'billiard'
              && o.shownP.distanceToSquared(target.shownP) < 4.3 ** 2).length >= 5;
          }
        }
        const [cue, one] = a.rec.wear === 0 ? [a, b] : [b, a];
        if (!cue.rec.wear && ballNumber(one.rec.wear) === 1 && this.mine(cue) && (cue === a ? va : vb).length() > 1) actions.unlock('breakShot');
      }
      this.knock(a, hit * 1.6);
      this.knock(b, hit * 1.6);
    });
    if (loudest) {
      sendClack(clackId, loudest, rackHit);
      this.nextClack = now + (rackHit ? 90 : 28);
    }
    // Anything that changed a body's speed but gravity was a knock.
    for (const [e, v] of before) {
      if (this.hold?.prop === e) continue;
      const w = e.body.linvel();
      const impact = Math.hypot(w.x - v.x, w.y - v.y, w.z - v.z + GRAVITY * dt);
      if (e.rec.kind === 'molotov' && e.rec.wear && impact > 1) e.shattered = true;
      else this.knock(e, impact, true);
    }

    for (const [e, v] of before) {
      if (e.bank != null) this.rebound(e, v);
      if ((!e.model.ball && e.rec.kind !== 'medallion' && e.rec.kind !== 'coin') || e === this.hold?.prop) continue;
      const p = e.body.translation();
      if (v.z < -4 && e.body.linvel().z > 0 && p.z <= e.model.half + 0.8 && this.overTable(p) && !this.glassAround(p, e)) {
        e.bounced = true;
        e.burningBounce = useRealism.getState().fires[e.rec.id];
      }
    }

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
      if (e.mount) {
        const { knife, x } = e.mount;
        const q = knife.body.rotation();
        e.shownQ.set(q.x, q.y, q.z, q.w);
        e.shownP.set(x, 0, 0).applyQuaternion(e.shownQ).add(knife.body.translation() as THREE.Vector3);
        if (e.model.mallow) e.shownQ.multiply(tmpQ.setFromAxisAngle(tmpV.set(0, 1, 0), Math.PI / 2));
        e.model.object.position.copy(e.shownP);
        e.model.object.quaternion.copy(e.shownQ);
        continue;
      }
      const p = e.body.translation();
      const q = e.body.rotation();
      e.shownP.set(p.x, p.y, p.z);
      e.shownQ.set(q.x, q.y, q.z, q.w);
      e.model.object.position.copy(e.shownP);
      e.model.object.quaternion.copy(e.shownQ);
      if (e.model.sealed) this.tickPaper(e, now);
      if (e.model.vessel || e.model.sealed) {
        this.pour(e, dt, now);
        if (e.model.vessel) this.sweat(e, now);
      }
      if (e.model.ashtray) {
        if (e.rec.wear && this.mine(e) && 1 - 2 * (q.x ** 2 + q.y ** 2) < 0.4) {
          const down = tmpV.copy(UP).applyQuaternion(e.shownQ).setZ(0).normalize();
          const x = p.x + down.x * 1.65, y = p.y + down.y * 1.65;
          if (!this.flippedUntil && this.overTable({ x, y })) scatterAsh(x * 100, -y * 100, e.rec.wear);
          this.setAsh(e, 0);
        }
        e.model.ashtray.count = Math.round(e.rec.wear * 128);
      }
      e.model.cat?.update(dt, {
        speed: this.mine(e) ? Math.hypot(...this.velocity(e).slice(0, 2)) : Math.hypot(e.rec.v[0], e.rec.v[1]),
        rise: this.mine(e) ? e.body.linvel().z : e.rec.v[2],
        pose: poseOf(e.rec.wear), held: e.rec.state === HELD, content: now - e.hitAt < HIT_MS, drunk: drunkOf(e.rec.fill), wired: wiredOf(e.rec.fill),
      });
      if (e.whim && poseOf(e.rec.wear) >= EAT && poseOf(e.rec.wear) < JUMP) this.munch(e, now);
      const { cloth } = e.model;
      if (cloth?.touching && e.rec.state !== RESTING && useRealism.getState().rings.length) {
        const touch = { x: cloth.touch.x * 100, y: -cloth.touch.y * 100 };
        const reach = 130 * Math.sqrt(cloth.touching);
        const cards = useRealism.getState().rings.some(r => r.on) ? this.nearbyCards(touch, reach) : [];
        const removed = wipeRings(r => touchesRing(r, touch, reach, cards));
        if (removed && this.mine(e)) actions.unlock('mop');
      }

      if (this.mine(e)) {
        if (e.whim?.mode === 'left') {
          landed.push(e.rec.id);
          continue;
        }
        if (p.z < (BREAKS.has(PROPS[e.rec.kind].shape) ? GROUND : FLOOR)) {
          fell.push(e);
          continue;
        }
        const state = this.hold?.prop === e ? HELD : this.still(e) ? RESTING : MOVING;
        if (e.rec.kind === 'molotov' && e.rec.wear && (e.shattered || state === RESTING)) {
          if (!useRealism.getState().fires[e.rec.id]) {
            e.shattered = false;
            e.rec = { ...e.rec, wear: 0 };
          } else {
            douse([e.rec.id]);
            if (this.overTable(p) && !this.flippedUntil && p.z > 0) {
              scorch({ id: newId(), kind: 'flash', x: p.x * 100, y: -p.y * 100, w: 340, h: 340, heat: 0.85 });
              sendBlast([e.rec.id], [e.shownP.toArray()], true);
              actions.logNote('threw a Molotov cocktail');
              actions.unlock('bombardment');
            } else removeProps([e.rec.id]);
            continue;
          }
        }
        if (state === RESTING && e.rec.state !== RESTING) {
          if (e.rec.kind === 'dollop' && p.z < 0.35) {
            // Adjacent spoonfuls spread into one pool instead of stacking.
            const pool = [...this.entities.values()].find(o => o !== e && o.rec.kind === 'dollop' && o.rec.state === RESTING
              && o.shownP.distanceTo(e.shownP) < 1.48 && o.rec.fill + e.rec.fill < 1.01);
            if (pool) {
              this.claim(pool);
              pool.rec = { ...pool.rec, fill: Math.min(1, pool.rec.fill + e.rec.fill) };
              this.publish(pool, RESTING, now);
              removeProps([e.rec.id]);
              continue;
            }
          }
          const die = dieOf(e.rec.id);
          if (die && e.nudges < 4 && !this.glassAround(e.shownP, e) && this.reading(e.model, e.shownQ).up < 0.985) {
            // Cocked: leaning on something. Give it a tap.
            e.nudges++;
            e.stillFor = 0;
            const s = (k: number) => (Math.random() - 0.5) * k;
            e.body.setLinvel({ x: s(16), y: s(16), z: 16 }, true);
            e.body.setAngvel({ x: s(24), y: s(24), z: s(24) }, true);
            continue;
          }
          this.publish(e, state, now);
          if (e.model.vessel && PROPS[e.rec.kind].group === 'drink' && e.rec.fill > 0
            && Math.abs(p.z - e.model.half) < 0.15 && 1 - 2 * (q.x ** 2 + q.y ** 2) > 0.97
            && this.coasterAt(p.x, p.y)) actions.unlock('coaster');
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
      const put: THREE.Vector3[] = [];
      for (const e of fell) {
        const it = PROPS[e.rec.kind].noun;
        const die = dieOf(e.rec.id);
        if (this.flippedUntil) continue;
        if (e.model.vessel && BREAKS.has(PROPS[e.rec.kind].shape)) actions.unlock('smash');
        if (e.model.vessel && now - e.battedAt < 3000) actions.unlock('paw');
        if (e.model.vessel) actions.logNote(`${now - e.battedAt < 3000 ? 'watched a cat push' : 'knocked'} ${it} off the table${BREAKS.has(PROPS[e.rec.kind].shape) ? ', and it smashed' : ''}`);
        else if (die) {
          if (e.rolling) actions.unlock('exile');
          if (e.rolling) actions.logNote(`threw ${it} clean off the table`);
          e.rolling = false;
          e.shownP.copy(this.pickUp(e, put));
          put.push(e.shownP);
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
        const moved = e.rec.state === MOVING || (e.rec.state === HELD && (now - e.sent > 900 || Math.hypot(...this.velocity(e)) > 0.15 || this.hold?.tipping || this.hold?.spraying));
        if (moved || e.splashAngle != null || (e.echoAt && now >= e.echoAt)) {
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
    this.showAim();
    this.showRing();
  }

  private velocity(e: Prop): [number, number, number] {
    const v = e.body.linvel();
    return [v.x, v.y, v.z];
  }

  private snapshot(e: Prop, state: number, now: number): PropRec {
    const p = e.mount ? e.shownP : e.body.translation();
    const q = e.mount ? e.shownQ : e.body.rotation();
    e.rec = { ...e.rec, n: e.rec.n + 1, state, p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: state === RESTING ? [0, 0, 0] : this.velocity(e) };
    props.set(e.rec.id, e.rec);
    e.sent = now;
    if (e.splashAngle != null) {
      const splashAngle = e.splashAngle;
      e.splashAngle = undefined;
      return { ...e.rec, splashAngle };
    }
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
    const coin = e.rec.kind === 'coin';
    g.font = `700 ${coin ? 42 : 84}px Georgia, serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 12;
    g.strokeStyle = 'rgba(0,0,0,.85)';
    g.fillStyle = '#f0c95c';
    const text = coin ? (value === 1 ? 'Heads' : 'Tails') : String(value);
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
   * The owner decides how much escapes. A brief splash can fall between
   * pose updates, so its direction travels with the next fill change.
   */
  private pour(e: Prop, dt: number, now: number): void {
    const vessel = e.model.vessel ?? e.model.sealed;
    if (!vessel) return;
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(e.shownQ);
    const up = axis.z;
    const lying = Math.sqrt(Math.max(0, 1 - up * up));
    const fill = e.rec.fill;

    // Slosh: the surface is a damped spring kicked by the glass's acceleration.
    const s = e.slosh;
    const v = new THREE.Vector3(...(this.mine(e) ? this.velocity(e) : e.rec.v));
    s.step(v.x, v.y, dt);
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

    if (e.model.sealed) return;
    const dilution = mixer(e);
    const name = PROPS[e.rec.kind].liquid!;
    const liquid: Liquid = LIQUIDS[name];
    const mat = e.model.liquid;
    let drink = mat?.userData.drink as ReturnType<typeof colorDrink> | undefined;
    if (mat && vessel.cup) {
      const contents = e.rec.contents ?? (mat.userData.original ??= { [name]: 1 });
      if (drink?.contents !== contents) drink = mat.userData.drink = colorDrink(mat, contents);
    }
    const fizz = drink?.fizz ?? !!liquid.fizz;
    if (e.model.liquid && fizz && fill > 0.005) {
      if (Math.hypot(v.x, v.y, v.z) > 2) e.fizzAt = now;
      const left = Math.max(0, 1 - (now - e.fizzAt) / FIZZ_MS);
      const u = e.model.liquid.uniforms;
      u.time.value += dt * Math.min(1, left * 1.5);
      // The last of them cling to the glass.
      u.fizz.value = 0.4 + 0.6 * left;
      e.model.liquid.userData.widen(vessel.zEmpty + fill * (vessel.zFull - vessel.zEmpty));
      if (left) this.busyUntil = Math.max(this.busyUntil, now + 100);
    }

    if (e.model.nozzle) return this.spray(e, dt, now);

    const mine = this.mine(e);
    const upright = up > 0.97;
    const owed = Math.max(0, e.seenFill - fill);
    // Without a splash direction an upright decrease is a sip.
    if (mine) {
      e.seenFill = fill;
      if (fill <= 0) return;
    } else if (!owed || (upright && e.rec.splashAngle == null)) {
      e.seenFill = fill;
      return;
    }
    if (upright && !vessel.cup) return;

    // Find the point on the rim furthest beneath the moving surface.
    const normal = upright ? new THREE.Vector3(s.x, s.y, 1).normalize() : UP;
    const down = axis.clone().multiplyScalar(normal.dot(axis)).sub(normal);
    if (upright && !mine) {
      const a = e.rec.splashAngle!;
      down.set(Math.cos(a), Math.sin(a), 0).projectOnPlane(axis).normalize();
    } else if (down.lengthSq() < 1e-6) {
      if (up > 0) return;
      down.set(1, 0, 0).applyQuaternion(e.shownQ);
    } else down.normalize();
    const lip = e.shownP.clone().addScaledVector(axis, vessel.zLip).addScaledVector(down, vessel.lipR);
    const slope = Math.hypot(s.x, s.y);
    const over = level(normal) - normal.dot(lip) + (upright ? 0 : slope * vessel.lipR * 0.6);
    let out: number;
    if (mine) {
      if (over <= 0.02) return;
      out = Math.min(fill, upright ? sloshLoss(slope, over, vessel.flow, dt) : Math.min(1, over * 1.4) * vessel.flow * dt);
      if (!out) return;
      if (upright) e.splashAngle = Math.atan2(down.y, down.x);
      if (e.rec.kind === 'water' && !this.flippedUntil) actions.unlock('spill');
      e.rec = { ...e.rec, fill: fill - out < 0.004 ? 0 : fill - out };
      props.set(e.rec.id, e.rec);
    } else {
      // Replay a splash at once, but spread a continuous pour over several frames.
      out = upright ? owed : Math.min(owed, Math.max(owed * dt * 9, 0.1 * vessel.flow * dt));
      e.seenFill = upright ? fill : e.seenFill - out;
    }
    this.busyUntil = now + 400;
    if (mine) this.spilledUntil = now + 8000;

    e.pourDebt += out * vessel.volume;
    const each = 520;
    const contents = drink?.contents ?? { [name]: 1 };
    const absorb = drink?.absorb ?? (e.rec.kind === 'bong'
      ? liquid.absorb.map((a, i) => a + (DIRTY.absorb[i] - a) * Math.sqrt(e.rec.wear)) as Liquid['absorb']
      : liquid.absorb);
    while (e.pourDebt >= each && this.drops.length < MAX_DROPS) {
      e.pourDebt -= each;
      const j = () => (Math.random() - 0.5) * 0.34;
      this.drops.push({
        gin: contents.gin, contents,
        source: e.rec.id, mixer: (contents.water ?? 0) + (contents.clubsoda ?? 0), previous: lip.clone(),
        p: lip.clone().add(tmpV.set(j(), j(), j())),
        v: v.clone().multiplyScalar(0.8).addScaledVector(axis, 2 + Math.max(0, over) * 2.5 * Math.max(0.2, lying))
          .addScaledVector(down, upright ? 6 : 0).add(tmpV.set(j() * 5, j() * 5, j() * 3)),
        amount: each, absorb, mine: this.mine(e), proof: (PROPS[e.rec.kind].proof ?? 0) * (1 - dilution),
        spirit: (PROPS[e.rec.kind].spirit ?? 0) * (1 - dilution), lit: !!useRealism.getState().fires[e.rec.id],
        fizz,
      });
    }
  }

  /** The siphon is sealed. Other screens replay the jet from the drop in fill. */
  private spray(e: Prop, dt: number, now: number): void {
    const { volume, flow } = e.model.vessel!;
    const mine = this.mine(e);
    const hand = this.hold?.prop === e ? this.hold : null;
    const aim = hand?.sprayAim;
    const active = hand?.spraying || now < (e.sprayUntil ?? 0);
    let elevation = e.rec.wear;
    if (mine && active) {
      elevation = 0;
      if (aim) {
        // Wait for the spout to turn. Solve the drop under gravity for the
        // pointed-at surface, encoding vertical speed in the siphon's wear.
        const dx = aim.x - e.shownP.x, dy = aim.y - e.shownP.y;
        const distance = Math.hypot(dx, dy);
        const facing = tmpV.set(1, 0, 0).applyQuaternion(e.shownQ);
        if (distance < 2.1 || dx * facing.x + dy * facing.y < distance * 0.988) return;
        const tip = this.spot(e, e.model.nozzle!);
        const time = Math.max(0.025, (distance - e.model.nozzle!.x) / 30);
        const vz = (aim.z - tip.z) / time + GRAVITY * 0.55 * time / 2;
        elevation = THREE.MathUtils.clamp((vz + 60) / 90, 0.001, 1);
      }
    }
    const fill = e.rec.fill;
    const out = mine ? (active ? Math.min(fill, flow * dt) : 0)
      : Math.min(Math.max(0, e.seenFill - fill), flow * dt * 1.2);
    e.seenFill = mine ? fill - out : Math.max(fill, e.seenFill - out);
    if (!out) return;
    if (mine) {
      e.rec = { ...e.rec, fill: fill - out, wear: elevation };
      props.set(e.rec.id, e.rec);
      e.echoAt = now;
      this.spilledUntil = now + 8000;
    }
    if (now - e.soundAt > 310) {
      play('hiss', 0.32, this.pan(e.shownP.x, e.shownP.y));
      e.soundAt = now;
    }
    this.busyUntil = now + 450;
    const tip = this.spot(e, e.model.nozzle!);
    const jet = new THREE.Vector3(30, 0, elevation ? elevation * 90 - 60 : -17).applyQuaternion(e.shownQ);
    const amount = 520;
    e.pourDebt = Math.min(e.pourDebt + out * volume, amount * 32);
    if (mine && active) actions.unlock('siphon');
    while (e.pourDebt >= amount && this.drops.length < MAX_DROPS) {
      e.pourDebt -= amount;
      const jitter = () => (Math.random() - 0.5) * 3.8;
      const v = jet.clone().add(tmpV.set(jitter(), jitter(), jitter()));
      // Stagger emission within a frame so the jet stays continuous.
      const age = e.pourDebt / (volume * flow);
      const p = tip.clone().addScaledVector(v, age);
      this.drops.push({ source: e.rec.id, mixer: 1, contents: { clubsoda: 1 }, sprayFrom: tip, previous: tip.clone(), p, v, amount, mine,
        absorb: LIQUIDS.clubsoda.absorb, proof: 0, spirit: 0, lit: false, fizz: true });
    }
  }

  /** I wasn't looking: this is what's on the table, says someone who was. */
  private spilled({ wet, from }: Spills): void {
    this.drops = [];
    for (const e of this.entities.values()) {
      e.seenFill = e.rec.fill;
      e.dripped = e.rec.wear;
    }
    if (!this.fluid) return;
    this.fluid.unpack(wet);
    this.puddles = from.slice(0, 60).filter((s) => Array.isArray(s) && (s.length === 5 || s.length === 6) && s.every((v) => Number.isFinite(v)))
      .map(([x, y, proof, much, spirit, gin = 0]) => ({ x, y, proof, much, spirit, gin: THREE.MathUtils.clamp(gin, 0, 1), lit: 0, spots: [], fizzAt: -Infinity }));
    this.wake();
  }

  private landDrops(now: number): void {
    if (!this.drops.length) return;
    // A fast jet can cross a whole cup between frames. Intersect each
    // segment with the mouth, once per frame, without rigid bodies for drops.
    const fires = useRealism.getState().fires;
    const targets: Prop[] = [];
    const links: Prop[] = [];
    const cats: Prop[] = [];
    const mouths: { e: Prop; up: THREE.Vector3; center: THREE.Vector3; r2: number; volume: number }[] = [];
    for (const e of this.entities.values()) {
      const v = e.model.vessel;
      if (e.rec.kind === 'sausage' && e.rec.wear < COOKED && e.rec.fill === 1) links.push(e);
      if (!v && fires[e.rec.id]) targets.push(e);
      if (e.whim && e.rec.state !== HELD && e.whim.mode !== 'leave' && e.whim.mode !== 'left') cats.push(e);
      if (!v?.cup || e.rec.fill >= 1) continue;
      const up = UP.clone().applyQuaternion(e.shownQ);
      if (up.z < 0.85) continue;
      mouths.push({ e, up, center: e.shownP.clone().addScaledVector(up, v.zLip), r2: v.lipR ** 2, volume: v.volume });
    }
    this.drops = this.drops.filter((d) => {
      if (d.grease) {
        if (d.p.z > 0) return true;
        if (this.overTable(d.p)) {
          this.fluid?.splat({ x: d.p.x * 100, y: -d.p.y * 100, amount: d.amount, vx: d.v.x / 25, vy: -d.v.y / 25, absorb: d.absorb });
        }
        return false;
      }
      for (const { e, up, center, r2, volume } of mouths) {
        if (e.rec.id === d.source || e.rec.fill >= 1 || (e.rec.state === HELD && !this.mine(e))) continue;
        const end = tmpV.copy(d.p).sub(center).dot(up);
        if (end > 0) continue;
        const start = tmpV.copy(d.previous).sub(center).dot(up);
        if (start <= 0 || tmpV.copy(d.previous).lerp(d.p, start / (start - end)).distanceToSquared(center) > r2) continue;
        if (!d.mine) return false;
        this.claim(e);
        if (d.sprayFrom) {
          if (e.rec.fill > 0) actions.unlock('mix');
        } else {
          actions.unlock('pour');
          if (e.rec.kind === 'wine' && !e.rec.fill && d.contents.wine && this.entities.get(d.source)?.rec.kind === 'wineBottle') actions.unlock('refillWine');
          if (e.rec.kind === 'solo' && this.entities.get(d.source)?.rec.kind === 'can') actions.unlock('toast');
        }
        const caught = Math.min(d.amount, (1 - e.rec.fill) * volume);
        const fill = Math.min(1, e.rec.fill + caught / volume);
        const ratio = caught / (fill * volume);
        const wear = THREE.MathUtils.lerp(e.rec.wear, d.mixer, ratio);
        const previous = e.rec.contents ?? { [PROPS[e.rec.kind].liquid!]: 1 };
        if (makesGinTonic({ ...previous, fill: e.rec.fill }, d.contents)) actions.unlock('ginTonic');
        const contents = blend(previous, d.contents, e.rec.fill ? ratio : 1);
        for (const goal of mixedGoals(PROPS[e.rec.kind].shape, contents)) actions.unlock(goal);
        const iced = icedGoals(contents).filter(canDiscover);
        if (iced.length && [...this.entities.values()].some(o => o.model.ice && this.glassAround(o.shownP, o) === e)) {
          for (const goal of iced) actions.unlock(goal);
        }
        e.rec = { ...e.rec, fill, wear, gin: contents.gin, contents };
        props.set(e.rec.id, e.rec);
        e.echoAt = now;
        if (d.fizz) e.fizzAt = now;
        if (!d.spirit && useRealism.getState().fires[e.rec.id]) {
          if (d.sprayFrom) actions.unlock('rescue');
          douse([e.rec.id]);
        }
        d.amount -= caught;
        if (d.amount < 0.001) return false;
        break;
      }
      // Only the person spraying decides the hit. One yowl and one escape
      // per scare, even when the whole stream lands on the same cat.
      if (d.mine && d.sprayFrom) {
        for (const cat of cats) {
          if (cat.whim!.mode === 'leave' || d.p.distanceToSquared(cat.shownP) > 25) continue;
          if (!cat.model.cat!.sprayHit(d.previous, d.p)) continue;
          this.claim(cat);
          this.shoo(cat, d.sprayFrom);
          actions.unlock('washAway');
          cat.body.wakeUp();
          this.wake();
        }
      }
      if (d.mine && links.length) {
        const blend = d.contents;
        const glaze = blend.wine ? WINE : blend.lager || blend.pils || blend.keg || blend.ipa || blend.red || blend.stout ? BEER : 0;
        if (glaze) for (const link of links) {
          if (link.rec.fill !== 1 || (link.rec.state === HELD && !this.mine(link))) continue;
          const segment = new THREE.Line3(d.previous, d.p);
          const local = segment.closestPointToPoint(link.shownP, true, new THREE.Vector3())
            .sub(link.shownP).applyQuaternion(link.shownQ.clone().invert());
          if (Math.hypot(local.x, Math.max(0, Math.abs(local.y) - 1.08), local.z) > 0.63) continue;
          this.claim(link);
          link.rec = { ...link.rec, fill: glaze };
          this.publish(link, link.rec.state, now);
        }
      }
      // Spray can hit a burning prop even when someone holds it in the air.
      if (d.mine && d.mixer > 0.5 && targets.length) {
        for (const e of targets) {
          if (d.p.distanceToSquared(e.shownP) < (e.model.radius + 0.12) ** 2 && useRealism.getState().fires[e.rec.id]) {
            if (d.sprayFrom) actions.unlock('rescue');
            douse([e.rec.id]);
          }
        }
      }
      d.previous.copy(d.p);
      const x = d.p.x * 100;
      const y = -d.p.y * 100;
      // With the table in the air there's nothing to land on.
      const on = !this.flippedUntil && x > 60 && y > 60 && x < TABLE - 60 && y < TABLE - 60;
      if (d.p.z > 0.02 || (!on && d.p.z > FLOOR)) return true;
      // Already past the table's edge and under it? Then it missed.
      if (!on || d.p.z < -2) return false;
      if (d.mine && ((d.contents.rum && canDiscover('marum')) || (d.contents.ginger && canDiscover('ginger')) ||
          (d.contents.stout && canDiscover('stout')) || (d.contents.wine && canDiscover('bloodMoon')))) {
        const hit = this.cardUnder({ x, y });
        const { cards, pool } = useGame.getState();
        if (hit && !cards[hit.guid].faceDown && pool[hit.guid]) {
          const card = pool[hit.guid];
          const face = card.sf?.faces.length ? faceAt(card, cards[hit.guid].rotIndex) : null;
          const name = face?.name ?? cardName(pool, hit.guid, false);
          const type = face?.type ?? String(card.custom?.typeLine ?? '');
          for (const goal of spillGoals(d.contents, name, type)) actions.unlock(goal);
        }
      }
      if (d.spirit && (d.lit || this.alight(d.p.x, d.p.y))) {
        this.flare(d, x, y, now);
        return false;
      }
      if (d.mine && !d.spirit) this.splashFires(d.p);
      if (d.mine && d.spirit <= BURNABLE) {
        for (const e of this.entities.values()) {
          if (!e.model.paperwork || e.rec.fill >= 0.5 || (e.rec.state === HELD && !this.mine(e)) || this.spot(e, e.model.tip!).distanceTo(d.p) > 0.7) continue;
          this.claim(e);
          this.setJoint(e, { fill: 1 });
        }
      }
      const c = THREE.MathUtils.clamp;
      this.fluid?.splat({ x, y, amount: d.amount, vx: c(d.v.x / 25, -1, 1), vy: c(-d.v.y / 25, -1, 1), absorb: d.absorb });
      this.pool(x, y, d, now);
      return false;
    });
    this.busyUntil = Math.max(this.busyUntil, now + 300);
  }

  /** Some of this is lying here now. */
  private pool(x: number, y: number, d: Pick<Drop, 'amount' | 'gin' | 'absorb' | 'proof' | 'spirit' | 'fizz' | 'mine'>, now: number): void {
    const old = this.puddles.find((s) => Math.hypot(s.x - x, s.y - y) < 120);
    if (old) {
      old.proof = Math.max(old.proof, d.proof);
      old.spirit = (old.spirit * old.much + d.spirit * d.amount) / (old.much + d.amount);
      old.gin = THREE.MathUtils.lerp(old.gin, d.gin ?? 0, d.amount / (old.much + d.amount));
      old.much += d.amount;
      if (d.fizz) old.fizzAt = now;
    } else if (this.puddles.push({ x, y, gin: d.gin ?? 0, proof: d.proof, much: d.amount, spirit: d.spirit, lit: 0, spots: [], fizzAt: d.fizz ? now : -Infinity }) > 60) this.puddles.shift();
    if (!this.fluid && d.mine) {
      const color = d.absorb.map((a) => Math.exp(-a));
      this.soak((a, b) => (Math.hypot(a - x, b - y) < 60 ? color : null));
    }
  }

  /** The nearest puddle that would burn. It runs some way from where it fell. */
  private burnable(x: number, y: number): Puddle | null {
    let best: Puddle | null = null;
    let near = 350;
    for (const s of this.puddles) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (!s.fire && s.spirit > BURNABLE && d < near) [best, near] = [s, d];
    }
    return best;
  }

  /** Flame, meet puddle. True if it took. */
  private touchOff(x: number, y: number): boolean {
    const p = this.burnable(x, y);
    if (!p) return false;
    actions.unlock('wildfire');
    this.light([spillFire(p.x, p.y)]);
    return true;
  }

  /** Burning puddles: it runs from one patch to the next, stands wherever it's
   * still wet, and burns the liquid off. False once it's all gone. */
  private burnSpill(id: string, from: { x: number; y: number }, now: number, out: Source[]): boolean {
    const mine = this.puddles.filter((s) => s.fire === id);
    for (const s of this.puddles) {
      if (s.fire || s.spirit <= BURNABLE) continue;
      const near = (o: { x: number; y: number }, d: number) => Math.hypot(o.x - s.x, o.y - s.y) < d;
      if (!(mine.length ? mine.some((o) => now - o.lit > 220 && near(o, 260)) : near(from, 160))) continue;
      s.fire = id;
      s.lit = now;
      s.scar = undefined;
      s.spots = [];
      for (let i = -4; i <= 4; i++) for (let j = -4; j <= 4; j++) if (Math.hypot(i, j) < 4.5) s.spots.push([s.x + i * 50, s.y + j * 50]);
      mine.push(s);
    }
    if (this.myFires.has(id)) {
      for (const s of mine) {
        // By then it has been looked at, and only where it's wet is left.
        if (now - s.lit < 900 || !s.spots.length) continue;
        s.scar ??= patchOf(s.spots);
        this.sear(`${id}/${s.x}/${s.y}`, s.scar, s.scar, 3, now, { kind: 'flash', most: 0.8 });
      }
    }
    const wet = mine.flatMap((s) => {
      const up = Math.min(1, (now - s.lit) / 500);
      return s.spots.map(([x, y]) => ({ x, y, up, blue: s.spirit }));
    });
    // A different few each time: the flames wander over it.
    for (let i = 0; i < Math.min(14, wet.length); i++) {
      const s = wet[Math.floor(Math.random() * wet.length)];
      out.push({ x: s.x + (Math.random() - 0.5) * 50, y: s.y + (Math.random() - 0.5) * 50, r: 34, heat: (0.45 + Math.random() * 0.35) * s.up, smoke: 0, blue: s.blue });
    }
    return wet.length > 0;
  }

  /** Somebody picks it up off the floor: where they put it. Well in from the
   * edge and clear of everything, or a heap of them pushes itself off again. */
  private pickUp(e: Prop, others: THREE.Vector3[]): THREE.Vector3 {
    const edge = TABLE / 100 - 2.5;
    const c = THREE.MathUtils.clamp;
    const x = c(e.shownP.x, 2.5, edge);
    const y = c(e.shownP.y, -edge, -2.5);
    const taken = [
      ...others.map((p) => ({ p, r: 1.1 })),
      ...[...this.dice.values()].map((d) => ({ p: d.goal, r: d.model.radius })),
      ...[...this.entities.values()].filter((o) => o !== e && o.shownP.z > -1).map((o) => ({ p: o.shownP, r: o.model.radius })),
    ];
    for (let ring = 0; ring < 14; ring++) {
      const n = Math.max(1, ring * 6);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const at = new THREE.Vector3(x + Math.cos(a) * ring * 0.9, y + Math.sin(a) * ring * 0.9, e.model.half);
        if (at.x < 2.5 || at.x > edge || at.y > -2.5 || at.y < -edge) continue;
        if (taken.every(({ p, r }) => Math.hypot(p.x - at.x, p.y - at.y) > r + e.model.radius + 0.5)) return at;
      }
    }
    return new THREE.Vector3(x, y, e.model.half);
  }

  /** Now and then: what's left of it, and what it has got hold of. */
  private tendSpills(now: number): void {
    const lit = this.puddles.filter((s) => s.fire);
    const { fires } = useRealism.getState();
    for (const s of lit) if (!fires[s.fire!]) s.fire = undefined;
    if (this.fluid) this.fluid.blaze = lit.filter((s) => s.fire).map((s) => [s.x, s.y, 250]);
    if (!lit.length || now - this.lastBlaze < 250) return;
    this.lastBlaze = now;
    const look = (at: ((x: number, y: number) => unknown) | null) => {
      if (this.dead) return;
      for (const s of lit) s.spots = s.spots.filter(([x, y]) => (at ? at(x, y) : now - s.lit < 5000));
      this.puddles = this.puddles.filter((s) => !s.fire || s.spots.length);
      const caught: string[] = [];
      const soaked: string[] = [];
      const { fires: going, stains } = useRealism.getState();
      for (const s of lit) {
        if (!s.fire || !this.myFires.has(s.fire) || now - s.lit < 700) continue;
        for (const o of this.entities.values()) {
          if (!o.model.cookSausage && PROPS[o.rec.kind].burns && !going[o.rec.id] && !o.model.vessel && o.shownP.z < 1 && s.spots.some(([x, y]) => Math.hypot(o.shownP.x * 100 - x, -o.shownP.y * 100 - y) < o.model.radius * 80)) caught.push(o.rec.id);
        }
        for (const c of Object.values(useGame.getState().cards)) {
          if (c.zone !== 'battlefield' || c.die || going[c.guid] || stains[c.guid]?.burnt) continue;
          const { w, h } = this.cardSize(c.guid);
          if (!s.spots.some(([x, y]) => Math.abs(c.x - x) < w / 2 && Math.abs(c.y - y) < h / 2)) continue;
          caught.push(c.guid);
          // Soaked, yes, but in this.
          if (fireproof(stains[c.guid])) soaked.push(c.guid);
        }
      }
      if (soaked.length) stain('clean', [...new Set(soaked)]);
      if (caught.length) this.light([...new Set(caught)]);
    };
    if (this.fluid?.present) void this.fluid.sample().then(look).catch(() => undefined);
    else look(this.fluid ? () => false : null);
  }

  /** Is there a flame right here? */
  private alight(x: number, y: number): boolean {
    const near = (at: { x: number; y: number }, d: number) => Math.hypot(at.x - x, at.y - y) < d;
    const fire = this.fireNear(x, y);
    return (!!fire && near(fire, 1.8)) || this.flares.some((f) => near({ x: f.x / 100, y: -f.y / 100 }, 0.8));
  }

  /** Burning drink lands: it burns off where it fell, with whatever's there. */
  private flare(d: Drop, x: number, y: number, now: number): void {
    const until = now + 2500 + Math.random() * 2000;
    const old = this.flares.find((f) => Math.hypot(f.x - x, f.y - y) < 35);
    if (old) old.until = until;
    else if (this.flares.push({ x, y, blue: d.spirit, until }) > 40) this.flares.shift();
    if (!d.mine) return;
    this.touchOff(x, y);
    const { fires, stains } = useRealism.getState();
    const caught: string[] = [];
    for (const o of this.entities.values()) {
      const { burns } = PROPS[o.rec.kind];
      if (!o.model.cookSausage && burns && !fires[o.rec.id] && !o.model.vessel && Math.hypot(o.shownP.x - d.p.x, o.shownP.y - d.p.y) < o.model.radius * 0.8) caught.push(o.rec.id);
    }
    for (const c of Object.values(useGame.getState().cards)) {
      if (c.zone !== 'battlefield' || c.die || fires[c.guid] || fireproof(stains[c.guid]) || stains[c.guid]?.burnt) continue;
      const { w, h } = this.cardSize(c.guid);
      if (Math.abs(c.x - x) < w / 2 && Math.abs(c.y - y) < h / 2) caught.push(c.guid);
    }
    if (caught.length) this.light(caught);
  }

  /** `wet`: the color of what's lying there, if anything is. */
  private soak(wet: (x: number, y: number) => readonly number[] | null, only?: Set<string>): void {
    const hit: string[] = [];
    const booze: number[] = [];
    const { fires, stains } = useRealism.getState();
    for (const c of Object.values(useGame.getState().cards)) {
      if (c.zone !== 'battlefield' || c.die || (only && !only.has(c.guid))) continue;
      // What it's burning with is being used up: that doesn't make it fireproof.
      if (fires[c.guid] && stains[c.guid]?.booze) continue;
      // All over it, and near the edges: a corner in a puddle is enough.
      const { w, h } = this.cardSize(c.guid);
      const spots = [-0.4, 0, 0.4].flatMap((i) => [-0.4, 0, 0.4].map((j) => [i * w, j * h]));
      const colors = spots.map(([dx, dy]) => wet(c.x + dx, c.y + dy));
      const at = colors.findIndex(Boolean);
      if (at < 0) continue;
      hit.push(c.guid);
      const spirit = this.spiritAt(c.x + spots[at][0], c.y + spots[at][1]);
      booze.push(spirit > BURNABLE ? Math.round(spirit * 100) / 100 : 0);
    }
    if (hit.length) actions.unlock('wet');
    if (hit.length) stain('wet', hit, booze);
  }

  /** Approximate a wet spot's composition by the nearest place liquid fell. */
  private nearestPuddle(x: number, y: number): Puddle | undefined {
    let near = Infinity;
    let puddle: Puddle | undefined;
    for (const s of this.puddles) {
      const d = Math.hypot(s.x - x, s.y - y);
      if (d < near) [near, puddle] = [d, s];
    }
    return puddle;
  }

  private spiritAt(x: number, y: number): number {
    return this.nearestPuddle(x, y)?.spirit ?? 0;
  }

  /** My spill, my call on which cards got wet (see sync.ts). */
  private checkCards(now: number): void {
    if (this.fluid?.present && now < this.spilledUntil && now - this.lastWetCheck > 600) {
      this.lastWetCheck = now;
      void this.fluid.sample().then((at) => !this.dead && this.soak(at)).catch(() => undefined);
    }
    // Put down in an old one? That's for whoever has the card to say.
    if (this.fluid?.present && this.setDown.size && now > this.setDownAt + 200) {
      const cards = new Set(this.setDown);
      this.setDown.clear();
      void this.fluid.sample().then((at) => !this.dead && this.soak(at, cards)).catch(() => undefined);
    }
    if (now - this.lastMop > 250) {
      this.lastMop = now;
      const { stains } = useRealism.getState();
      const cards = useGame.getState().cards;
      for (const e of this.entities.values()) {
        if (!e.model.cloth?.touching || !this.mine(e) || e.rec.state === RESTING) continue;
        const cloth = e.model.cloth;
        const { x, y } = cloth.touch;
        const cheese = [...this.entities.values()].filter(o => o.rec.kind === 'dollop' && o.rec.state !== HELD
          && o.shownP.z >= 0 && o.shownP.z < 0.3 && cloth.under(o.shownP.x, o.shownP.y, 0.5));
        if (cheese.length) {
          for (const o of cheese) cloth.smear(o.shownP.x, o.shownP.y);
          removeProps(cheese.map(o => o.rec.id));
          actions.unlock('wipeDip');
        }
        const wiped = Object.keys(stains).filter((g) => cards[g]?.zone === 'battlefield' && Math.hypot(cards[g].x - x * 100, cards[g].y + y * 100) < CARD_W * 0.7);
        if (wiped.some(g => stains[g]?.wet || stains[g]?.dust)) actions.unlock('clean');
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
    const napkins = [...this.entities.values()].filter((e) => e.model.cloth?.touching);
    if (!napkins.length) return;
    this.lastSoak = now;
    void this.fluid.sample().then((at) => {
      if (this.dead) return;
      for (const e of napkins) {
        if (!this.entities.has(e.rec.id)) continue;
        const { p, near, g, wet: damp } = e.model.cloth!;
        const was = damp.slice();
        const color = g.attributes.color as THREE.BufferAttribute;
        const c = color.array as Float32Array;
        const old = c.slice();
        for (let i = 0; i < near.length; i++) {
          const wet = Math.abs(p[i * 3 + 2]) < 0.4 ? at(p[i * 3] * 100, -p[i * 3 + 1] * 100) : null;
          if (wet) e.soakingUntil = now + 1000;
          if (wet) damp[i] += (1 - damp[i]) * 0.5;
          if (now < e.soakingUntil) damp[i] += (near[i].reduce((sum, j) => sum + was[j], 0) / near[i].length - was[i]) * 0.3;
          for (let k = 0; k < 3; k++) {
            let v = old[i * 3 + k];
            // Wicking only ever darkens: the wet spreads, the dry doesn't.
            if (wet) v += (Math.min(v, 0.2 + 0.68 * wet[k]) - v) * 0.5;
            const around = near[i].reduce((sum, j) => sum + old[j * 3 + k], 0) / near[i].length;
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
    if (e.whim) {
      play('purr', 1, this.pan(e.shownP.x, e.shownP.y));
      if (this.mine(e)) this.settleCat(e, Math.random() < 0.5 ? SIT : LOAF, 7000);
    }
    this.wake(e.whim ? undefined : hitLasts(e));
  }

  /** Light it, or have somebody light it: my hit, so my count. */
  private takeHit(e: Prop): void {
    const { hits, pack } = PROPS[e.rec.kind];
    if (hitPhase(e, performance.now()) < 1) return;
    if (spent(e.rec)) return;
    if (e.whim) actions.unlock('pet');
    if (e.rec.kind === 'joint') actions.unlock('joint');
    if (e.rec.kind === 'bowl') actions.unlock('bowl');
    sendPuff(e.rec.id);
    if (!hits) return;
    toke(e.rec.kind);
    this.claim(e);
    e.rec = { ...e.rec, wear: Math.min(1, e.rec.wear + 1 / hits), ...(e.model.paperwork && { fill: 0 }), ...(pack && { damage: Math.min(1, smoked(e.rec) + 1 / pack) }) };
    props.set(e.rec.id, e.rec);
    this.publish(e, e.rec.state === HELD ? HELD : MOVING, performance.now());
  }

  /** Bud over a grinder, or ground over a bowl that's been smoked from: what
   * it'd go in, if it were let go of here, and how high up that is. */
  private goesIn(e: Prop): { into: Prop; z: number } | null {
    const { kind } = e.rec;
    if (kind !== 'bud' && kind !== 'ground') return null;
    const at = this.against(e.shownP);
    let near = 95;
    let found: ReturnType<Engine['goesIn']> = null;
    for (const o of this.entities.values()) {
      if (o.rec.state === HELD || (kind === 'bud' ? o.rec.kind !== 'grinder' || o.grindUntil : !smoked(o.rec))) continue;
      const top = kind === 'bud' ? o.shownP : this.spot(o, o.model.tip!);
      const to = this.against(top);
      const d = Math.hypot(to.x - at.x, to.y - at.y);
      if (d < near) [near, found] = [d, { into: o, z: top.z + (kind === 'bud' ? o.model.half : 0) }];
    }
    return found;
  }

  private pack(e: Prop): void {
    e.rec = { ...e.rec, ...(PROPS[e.rec.kind].pack ? { damage: undefined } : { wear: 0 }) };
    props.set(e.rec.id, e.rec);
  }

  private putIn(e: Prop, into: Prop): void {
    this.claim(into);
    if (e.rec.kind === 'bud') into.grindUntil = performance.now() + 1500;
    else {
      actions.unlock('pack');
      this.pack(into);
      play('crunch', 0.35, this.pan(into.shownP.x, into.shownP.y));
    }
    this.publish(into, MOVING, performance.now());
    removeProps([e.rec.id]);
    this.wake(1600);
  }

  /** Back and forth a few times, and out it comes. */
  private grind(e: Prop, now: number): void {
    const left = e.grindUntil! - now;
    this.busyUntil = Math.max(this.busyUntil, now + 150);
    if (left > 0) {
      if (e.rec.state !== HELD) e.body.setAngvel({ x: 0, y: 0, z: 11 * Math.sin(left / 75) }, true);
      e.stillFor = 0;
      if (now - e.soundAt > 230) {
        e.soundAt = now;
        play('crunch', 0.4, this.pan(e.shownP.x, e.shownP.y));
      }
      return;
    }
    if (this.mine(e)) actions.unlock('grind');
    e.grindUntil = undefined;
    if (e.rec.state !== HELD) e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    const { x, y, z } = e.shownP;
    const d = this.right;
    // Not while everything's being gone through.
    setTimeout(() => !this.dead && place([{ id: newId(), kind: 'ground', fill: 1, wear: 0, q: [0, 0, 0, 1], p: [x + d.x * 1.9, y + d.y * 1.9, Math.max(0.3, z - 0.2)], v: [d.x, d.y, 0] }]));
  }

  /** Where a point on a prop is. */
  private spot(e: Prop, local: THREE.Vector3): THREE.Vector3 {
    const p = local.clone();
    if (e.model.paperwork) p.x = e.model.paperwork.end;
    return p.applyQuaternion(e.shownQ).add(e.shownP);
  }

  /** Where that appears against the tabletop, in table units. */
  private against(p: THREE.Vector3): { x: number; y: number } {
    const t = this.eye.z / (this.eye.z - p.z);
    return { x: (this.eye.x + (p.x - this.eye.x) * t) * 100, y: -(this.eye.y + (p.y - this.eye.y) * t) * 100 };
  }

  /** Where a card is on screen this instant: mid-drag, mid-slide or at rest.
   * (The game only hears where it ends up.) */
  private cardAt(guid: string): { x: number; y: number } | undefined {
    const el = this.host.ownerDocument.querySelector(`.tcard[data-guid="${CSS.escape(guid)}"]`);
    if (!el) return useGame.getState().cards[guid];
    const r = el.getBoundingClientRect();
    const h = this.host.getBoundingClientRect();
    return screenToWorld(this.view, r.left + r.width / 2 - h.left, r.top + r.height / 2 - h.top);
  }

  private cardSize(guid: string): { w: number; h: number } {
    const c = useGame.getState().cards[guid];
    const el = this.host.ownerDocument.querySelector<HTMLElement>(`.tcard[data-guid="${CSS.escape(guid)}"]`);
    const turned = /rotate\((-?[\d.]+)deg/.exec(el?.style.transform ?? '');
    const sideways = Math.abs((turned ? Number(turned[1]) : c?.tapped ? 90 : 0) % 180) === 90;
    return sideways ? { w: CARD_H, h: CARD_W } : { w: CARD_W, h: CARD_H };
  }

  private unseal(e: Prop): void {
    e.model.burnPaper?.(1);
    e.model.vessel = e.model.sealed;
    e.model.sealed = undefined;
    e.model.tip = undefined;
    e.shattered = false;
    e.body.setAngularDamping(1.8);
    if (this.ringed?.prop === e) this.setRing(null);
    if (this.press?.ringed.prop === e) this.press = null;
    if (this.hold?.prop === e && this.hold.sling) this.letGo(true, false);
  }

  /** Use the shared flame age so a late joiner sees the same remaining paper.
   * Resolve expiration before impact, even after a long pause between frames. */
  private tickPaper(e: Prop, now: number): void {
    const { id, damage = 0 } = e.rec;
    const since = useRealism.getState().fires[id];
    if (!since) {
      if (e.paperBurnt != null && this.mine(e) && e.paperBurnt > damage) {
        e.rec = { ...e.rec, damage: e.paperBurnt };
        this.publish(e, e.rec.state, now);
      }
      e.paperBurnt = undefined;
      e.model.burnPaper?.(e.rec.damage ?? 0);
      return;
    }
    const age = Math.max(0, Date.now() - since);
    const fraction = damage + age / (1000 * PROPS.molotov.burns!);
    e.paperBurnt = Math.min(1, fraction);
    e.model.burnPaper?.(e.paperBurnt);
    if (fraction < 1) return;
    if (!this.mine(e) && fraction > 1.2 && e.rec.state === RESTING) this.claim(e);
    if (!this.mine(e)) return;
    douse([id]);
    this.unseal(e);
    e.rec = { ...e.rec, kind: 'gin', damage: undefined, wear: 0 };
    this.publish(e, e.rec.state, now);
  }

  /** Everything lit, glowing or smoking, this frame. */
  private burn(dt: number, now: number): void {
    const out: Source[] = [];
    const { fires, stains } = useRealism.getState();
    const { cards } = useGame.getState();

    for (const e of this.entities.values()) {
      const { shape, puff } = PROPS[e.rec.kind];
      if (!puff || e.whim) continue;
      const t = hitPhase(e, now);
      const at = this.against(this.spot(e, e.model.tip!));
      if (shape === 'lighter') {
        const lit = e.rec.fill > 0 && (e.rec.state === HELD || now - e.hitAt < 1500);
        if (lit) out.push({ ...at, r: 15, heat: 1, smoke: 0, of: e.rec.id });
        if (lit && !e.lit) play('flick', 1, this.pan(e.shownP.x, e.shownP.y));
        e.lit = lit;
        if (lit && e.rec.state === HELD && this.hold?.prop === e) this.holdFlame(at, dt);
        continue;
      }
      this.smoulder(e, t, at, out, now, dt);
    }
    if (!this.hold) this.heating.clear();

    let flame: { x: number; y: number } | null = null;
    const done: string[] = [];
    const charred: string[] = [];
    this.tendSpills(now);
    for (const id in fires) {
      const spill = spillAt(id);
      if (spill) {
        if (!this.burnSpill(id, spill, now, out)) done.push(id);
        continue;
      }
      const e = this.entities.get(id);
      const c = cards[id];
      if (!e && c?.zone !== 'battlefield') {
        // Not here yet, perhaps; but not for long.
        if (Date.now() - fires[id] > 20_000 || (!c && !props.has(id))) done.push(id);
        continue;
      }
      if (c && fireproof(stains[id])) {
        done.push(id);
        continue;
      }
      if (e?.rec.kind === 'molotov') {
        const left = 1 - (e.paperBurnt ?? 0);
        if (left <= 0) continue;
        const tip = this.against(this.spot(e, e.model.tip!));
        out.push({ ...tip, r: 29 * Math.min(1, left * 4), heat: 1, smoke: 0.18, of: id });
        continue;
      }
      if (e?.model.vessel) {
        // It's the drink that burns, not the glass.
        if (!this.burnDrink(e, dt, now, out)) done.push(id);
        continue;
      }
      const secs = e ? PROPS[e.rec.kind].burns ?? 1 : CARD_BURNS;
      const t = (Date.now() - fires[id]) / 1000 / secs;
      if (t >= 1) {
        done.push(id);
        if (c) charred.push(id);
        else if (e?.rec.kind === 'jelloshot' && e.rec.fill > 0.5 && this.mine(e)) this.unwrap(e, false);
        else if (e && (this.mine(e) || t > 1.5)) removeProps([id]);
        continue;
      }
      // Catches, takes hold, dies down.
      const size = Math.min(1, t * 6) * Math.min(1, (1 - t) * 4);
      const here = c && !e ? this.cardAt(id)! : null;
      if (e) this.char(e, t, now);
      if (this.myFires.has(id)) {
        if (here) {
          const { w, h } = this.cardSize(id);
          this.sear(id, here, { w: w * 1.08, h: h * 1.08 }, secs * 0.6, now, { card: id });
        } else if (e && !e.mount && e.rec.state !== HELD && e.shownP.z < 1.3) {
          const wide = THREE.MathUtils.clamp(e.model.radius * 130, 50, 280);
          this.sear(id, { x: e.shownP.x * 100, y: -e.shownP.y * 100 }, { w: wide, h: wide }, secs * 0.6, now, { most: 0.9 });
        }
      }
      const n = e?.model.mallow ? 1 : e ? 2 : 4;
      // The drink goes first, then the card.
      const blue = e ? 0 : (stains[id]?.booze ?? 0) * Math.max(0, 1 - t * 3);
      for (let i = 0; i < n; i++) {
        let at: { x: number; y: number };
        let r = e?.model.mallow ? 17 : 34;
        if (e) {
          const reach = e.model.radius * (e.model.mallow ? 16 : 45) * (1 - t * 0.5);
          at = this.against(e.shownP);
          at.x += (Math.random() - 0.5) * reach * 1.6;
          at.y += (Math.random() - 0.5) * reach;
        } else {
          const { w, h } = this.cardSize(id);
          at = { x: here!.x + (Math.random() - 0.5) * w * 0.9 * size, y: here!.y + (Math.random() - 0.5) * h * 0.9 * size };
          r = 42;
        }
        out.push({ ...at, r: r * (0.5 + size * 0.5), heat: 0.35 + size * 0.75, smoke: 0.35 + t * 0.6, blue });
        flame = at;
      }
    }
    this.flares = this.flares.filter((f) => now < f.until);
    for (const f of this.flares.slice(-14)) {
      out.push({ x: f.x + (Math.random() - 0.5) * 30, y: f.y + (Math.random() - 0.5) * 30, r: 26, heat: 0.75 * Math.min(1, (f.until - now) / 1500), smoke: 0, blue: f.blue });
    }
    if (done.length) {
      done.forEach((id) => this.myFires.delete(id));
      burnedOut(done, charred);
    }
    // Every flame there is, and only then what they do to things.
    for (const e of this.entities.values()) if (e.model.swell) this.caseFire(e, dt, now, out);
    for (const e of this.entities.values()) if (e.model.leak) this.vent(e, now, dt, out);
    for (const e of this.entities.values()) {
      if (e.model.paperwork) this.mindJoint(e, dt, now, out);
      if (e.grindUntil) this.grind(e, now);
    }
    this.cook(dt, now, out);
    for (const e of this.entities.values()) {
      if (!e.mount && !e.model.cookSausage) continue;
      if (fires[e.rec.id]) e.roastSince = undefined;
      else this.roast(e, dt, now, out);
    }
    for (const e of this.entities.values()) if (e.model.ice) this.melt(e, now, dt, out);
    if (now - this.lastSpread > 600) {
      this.lastSpread = now;
      this.spread();
    }

    const blast = this.fireballs(now, out);
    const light = flame ?? out.find((s) => s.heat > 0.5);
    this.firelight.intensity = light ? (flame ? 60 : 14) * (0.8 + Math.random() * 0.4) : 0;
    if (light) this.firelight.position.set(light.x / 100, -light.y / 100, 2.5);
    if (blast) {
      this.firelight.intensity = 900 * blast.much;
      this.firelight.position.set(blast.x / 100, -blast.y / 100, 4);
    }
    if (out.length) this.busyUntil = Math.max(this.busyUntil, now + 200);
    if (this.fire) this.fire.step(now, dt, out.slice(0, 32), this.away);
    else if (now - this.lastSprite > 60) {
      this.lastSprite = now;
      for (const s of out) if (Math.random() < 0.5) this.wisp(s);
    }
  }

  /** There's a flame on the table here, and has been for a bit: it marks. It
   * takes `secs` to get as bad as it gets; move off `slack` and it starts over
   * somewhere new. Only whoever's fire it is calls this, and tells the rest. */
  private sear(
    key: string, at: { x: number; y: number }, size: { w: number; h: number }, secs: number, now: number,
    { kind = 'burn', most = 1, first = 0.2, slack = 60, card, cardsToo }: { kind?: 'burn' | 'flash'; most?: number; first?: number; slack?: number; card?: string; cardsToo?: boolean } = {},
  ): void {
    if (this.flippedUntil || onFloor(at)) return;
    let s = this.searing.get(key);
    if (!s || now - s.seen > 3000 || Math.hypot(s.x - at.x, s.y - at.y) > slack) {
      for (const [k, o] of this.searing) if (now - o.seen > 3000) this.searing.delete(k);
      this.searing.set(key, (s = { id: newId(), x: at.x, y: at.y, heat: 0, told: 0, seen: now }));
    }
    s.heat = Math.min(most, s.heat + Math.min(1, (now - s.seen) / 1000) / secs);
    s.seen = now;
    if (s.heat < first || s.heat === s.told || (s.heat < most && s.heat - s.told < 0.2)) return;
    s.told = s.heat;
    const under = cardsToo ? this.cardUnder(s) : null;
    if (s.on !== under?.guid) Object.assign(s, { id: newId(), on: under?.guid });
    if (under) {
      const { fires, stains } = useRealism.getState();
      const { guid, side, at: on } = under;
      if (fires[guid] || fireproof(stains[guid])) {
        // It only starts on it once it's dry.
        s.heat = s.told = 0;
        return;
      }
      if (stains[guid]?.booze) {
        this.light([guid]);
        actions.logNote(`set ${cardName(useGame.getState().pool, guid, useGame.getState().cards[guid].faceDown)} on fire`);
      } else scorch({ id: s.id, on: guid, side, kind, x: on.x, y: on.y, w: size.w, h: size.h, heat: s.heat });
    } else if (!this.covered(s.x, s.y, card)) scorch({ id: s.id, kind, x: s.x, y: s.y, w: size.w, h: size.h, heat: s.heat });
  }

  /** Is there a card here (or, given one, another under it) to take it instead? */
  private covered(x: number, y: number, over?: string): boolean {
    const { cards } = useGame.getState();
    const top = over ? cards[over]?.z ?? 0 : Infinity;
    return Object.values(cards).some((c) => {
      if (c.zone !== 'battlefield' || c.die || c.guid === over || (c.z ?? 0) >= top) return false;
      const { w, h } = this.cardSize(c.guid);
      return Math.abs(c.x - x) < w / 2 && Math.abs(c.y - y) < h / 2;
    });
  }

  /** What has melted off it since I last looked runs out from under it. Every
   * screen goes by how far gone it is, so there's nothing to send. */
  private drip(e: Prop, now: number): void {
    const { x, y } = { x: e.shownP.x * 100, y: -e.shownP.y * 100 };
    const gone = e.rec.wear - (e.dripped ?? 0);
    // In a glass it stays in the glass.
    if (gone < 0 || this.flippedUntil || e.shownP.z < 0 || onFloor({ x, y }) || this.glassAround(e.shownP, e)) {
      e.dripped = e.rec.wear;
      return;
    }
    // A bit at a time: the fluid can go back to sleep in between.
    if (gone < 0.08) return;
    e.dripped = e.rec.wear;
    const mine = this.mine(e);
    const n = 6;
    const turn = e.rec.wear * 40;
    for (let i = 0; i < n; i++) {
      const a = turn + (i / n) * Math.PI * 2;
      const r = e.model.half * 105;
      const amount = (gone * ICE_WATER) / n;
      const [px, py] = [x + Math.cos(a) * r, y + Math.sin(a) * r];
      this.fluid?.splat({ x: px, y: py, amount, vx: 0, vy: 0, absorb: LIQUIDS.water.absorb });
      this.pool(px, py, { amount, absorb: LIQUIDS.water.absorb, proof: 0, spirit: 0, fizz: false, mine }, now);
    }
    // Whatever card it's on, or runs under, is wet.
    if (mine) this.spilledUntil = Math.max(this.spilledUntil, now + 3000);
    this.wake(1000);
  }

  // Melt by elapsed time, including idle spells. Only the owner advances it.
  private melt(e: Prop, now: number, dt: number, sources: Source[]): void {
    const scale = Math.max(0.18, Math.cbrt(1 - e.rec.wear));
    e.model.object.scale.setScalar(scale);
    // Resize the collider in small steps, keeping resting contacts intact.
    const half = 0.43 * scale;
    if (e.model.half - half > 0.015) {
      e.model.half = half;
      e.model.radius = 0.75 * scale;
      e.body.collider(0).setHalfExtents({ x: half, y: half, z: half });
      e.body.wakeUp();
    }
    this.drip(e, now);
    if (!this.mine(e)) {
      if (now - e.heard > 18000 && e.rec.state === RESTING) this.claim(e);
      e.meltAt = now;
      return;
    }
    const at = this.against(e.shownP);
    const heat = sources.some(s => s.heat > 0.3 && Math.hypot(s.x - at.x, s.y - at.y) < 175 + s.r);
    const elapsed = Math.max(0, now - (e.meltAt ?? now));
    e.meltAt = now;
    const wear = Math.min(1, e.rec.wear + elapsed / 180000 + (heat ? dt / 5 : 0) + (now < (e.lickedUntil ?? 0) ? dt / 9 : 0));
    if (wear >= 1) {
      if (sources.some(s => s.of && this.entities.get(s.of)?.lit && props.get(s.of)?.kind === 'lighter'
        && Math.hypot(s.x - at.x, s.y - at.y) < 175 + s.r)) actions.unlock('ice');
      removeProps([e.rec.id]);
      return;
    }
    if (wear === e.rec.wear) return;
    e.rec = { ...e.rec, wear };
    props.set(e.rec.id, e.rec);
    if (Math.abs(wear - (e.told ?? 0)) >= 0.04) {
      e.told = wear;
      this.publish(e, e.rec.state, now);
    }
  }

  // The plume is local to the spinning body. Test the whole stream against
  // the same projected flames that cook the case, including another jet.
  private vent(e: Prop, now: number, dt: number, out: Source[]): void {
    const { damage = 0, fill, id } = e.rec;
    const length = damage >= 2 ? 3.4 * Math.sqrt(fill) : 0;
    e.model.leak!(damage, length, fill, shrivelled(e.rec));
    if (shrivelling(e.rec)) this.busyUntil = Math.max(this.busyUntil, now + 150);
    if (!length) return;
    this.busyUntil = Math.max(this.busyUntil, now + 150);
    const axis = new THREE.Vector3(-1, 0, 0).applyQuaternion(e.shownQ);
    const point = (t: number) => this.against(e.shownP.clone().addScaledVector(axis, 1.32 + length * t));
    const a = point(0), b = point(1);
    const dx = b.x - a.x, dy = b.y - a.y;
    let burning = damage === 3;
    if (this.mine(e)) {
      burning ||= e.rec.wear >= ALIGHT || out.some(s => {
        if (s.of === id || s.heat < 0.3) return false;
        const t = THREE.MathUtils.clamp(((s.x - a.x) * dx + (s.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
        return Math.hypot(a.x + dx * t - s.x, a.y + dy * t - s.y) < 42 + s.r;
      });
      const left = Math.max(0, fill - dt / (burning ? 4 : 7));
      if (burning && damage !== 3) actions.unlock('jet');
      const next = burning && left ? 3 : 2;
      e.rec = { ...e.rec, damage: next, fill: left, wear: left ? e.rec.wear : Math.min(e.rec.wear, WARPED) };
      props.set(id, e.rec);
      if (next !== damage || !left || now - e.sent > 350) this.publish(e, e.rec.state, now);
      // Short sputters overcome static friction without sending the prop
      // straight off the table. A hand restrains it, even as it drains.
      if (e.rec.state !== HELD && now >= (e.kickAt ?? 0)) {
        e.kickAt = now + 380;
        const v = e.body.linvel();
        const kick = (burning ? 11 : 8) * left;
        e.body.setLinvel({ x: v.x - axis.x * kick, y: v.y - axis.y * kick, z: v.z - axis.z * kick + kick * 0.25 }, true);
        e.body.setAngvel({ x: 0, y: 0, z: 6 * left }, true);
        e.stillFor = 0;
      }
    }
    if (now - e.soundAt > 330) {
      play('hiss', 0.55 * fill, this.pan(e.shownP.x, e.shownP.y));
      e.soundAt = now;
    }
    if (burning) {
      // Overlap along the plume, reducing the sample count as it dwindles.
      const count = Math.ceil(length / 0.56);
      for (let i = 0; i < count; i++) {
        const t = (i + 0.5) / count;
        out.push({ ...point(t), r: 34 + 14 * t, heat: 0.68, smoke: 0, blue: 1, of: id });
      }
      if (this.mine(e)) this.sear(`jet:${id}`, point(0.6), { w: 130, h: 130 }, 2.5, now, { slack: 70 });
    }
  }

  /** A lighter's case: how swollen it looks, and the flames if it's alight. */
  private caseFire(e: Prop, dt: number, now: number, out: Source[]): void {
    const { wear } = e.rec;
    e.swollen ??= 0;
    if (Math.abs(wear - e.swollen) > 0.003 || (e.swollen !== wear && wear === 0)) {
      e.swollen += (wear - e.swollen) * (1 - Math.exp(-dt * 6));
      if (Math.abs(wear - e.swollen) <= 0.003) e.swollen = wear;
      e.model.swell!(e.swollen);
    }
    if (shrivelling(e.rec)) {
      const gone = shrivelled(e.rec);
      const size = Math.min(1, 0.45 + gone * 3) * Math.min(1, 0.35 + (1 - gone) * 2);
      const at = this.against(e.shownP);
      for (let i = 0; i < 2; i++) {
        out.push({ x: at.x + (Math.random() - 0.5) * 110 * (1 - gone * 0.6), y: at.y + (Math.random() - 0.5) * 40, r: 17 + 14 * size, heat: 0.42 + 0.33 * size, smoke: 1, of: e.rec.id });
      }
    }
    if (wear < ALIGHT) return;
    const near = (wear - ALIGHT) / (1 - ALIGHT);
    // It rattles.
    const s = 0.07 * near ** 2;
    e.model.object.position.x += (Math.random() - 0.5) * s;
    e.model.object.position.y += (Math.random() - 0.5) * s;
    const at = this.against(e.shownP);
    for (let i = 0; i < 2; i++) {
      out.push({ x: at.x + (Math.random() - 0.5) * 120, y: at.y + (Math.random() - 0.5) * 60, r: 18 + 16 * near, heat: 0.5 + 0.5 * near, smoke: 0.9, of: e.rec.id });
    }
    if (now - e.soundAt > 240 - 90 * near) {
      e.soundAt = now;
      play('hiss', 0.35 + 0.65 * near, this.pan(e.shownP.x, e.shownP.y));
    }
  }

  /**
   * Lighters don't care for heat. `wear` is how far gone one is: it swells and
   * browns, then the case catches, and then it's only a matter of time. Whoever
   * had it last works that out; everyone sees it.
   */
  private cook(dt: number, now: number, out: Source[]): void {
    const lighters = [...this.entities.values()].filter((e) => e.model.swell);
    for (const e of lighters) {
      const { wear } = e.rec;
      if (!e.rec.fill) {
        this.shrivel(e, dt, now, out);
        continue;
      }
      // Somebody's fuse, and they've left? I'll mind it.
      if (!this.mine(e)) {
        if ((wear >= ALIGHT || (e.rec.damage ?? 0) >= 2) && now - e.heard > 4000 + (TAB.charCodeAt(0) % 9) * 400) this.claim(e);
        e.heatAt = now;
        continue;
      }
      const at = this.against(e.shownP);
      let on = 0;
      for (const s of out) {
        if (s.of !== e.rec.id && s.heat > 0.3) on += s.heat * Math.max(0, 1 - Math.hypot(s.x - at.x, s.y - at.y) / (s.r * 1.5 + 130));
      }
      // Flames dance; what they heat doesn't.
      e.heat = (e.heat ?? 0) + (Math.min(1.25, on) - (e.heat ?? 0)) * (1 - Math.exp(-dt * 3));
      const passed = Math.min(60, (now - (e.heatAt ?? now)) / 1000);
      e.heatAt = now;
      let to = wear;
      if (e.heat > 0.12) to += (e.heat * dt) / COOK_SECS;
      else if (wear < ALIGHT) to = Math.max(Math.min(wear, WARPED), wear - passed / 25);
      if (wear < WARPED && e.heat <= 0.12) to = Math.max(0, wear - passed / 25);
      if (wear >= ALIGHT) {
        to += ((1 - ALIGHT) * dt) / FUSE_SECS;
        const glass = this.glassAround(e.shownP, e);
        if (glass && glass.rec.fill > 0.05 && !PROPS[glass.rec.kind].spirit) {
          this.quench(e);
          continue;
        }
      }
      if (to === wear) continue;
      e.rec = { ...e.rec, wear: Math.min(1, to) };
      props.set(e.rec.id, e.rec);
      if (to >= 1) {
        this.goOff(e);
        return;
      }
      if (Math.abs(to - (e.told ?? 0)) < 0.04 && !(wear < ALIGHT && to >= ALIGHT) && !(to === 0 && e.told)) continue;
      e.told = to;
      this.publish(e, e.rec.state, now);
    }
  }

  /** An empty one can't go off, but it's still plastic: it catches slowly,
   * and shrivels up with a lot of black smoke. */
  private shrivel(e: Prop, dt: number, now: number, out: Source[]): void {
    const alight = shrivelling(e.rec);
    const gone = shrivelled(e.rec);
    const at = this.against(e.shownP);
    if (!this.mine(e)) {
      if (alight && now - e.heard > 4000 + (TAB.charCodeAt(0) % 9) * 400) this.claim(e);
      return;
    }
    const become = (damage: number) => {
      e.rec = { ...e.rec, damage: Math.round(damage * 1000) / 1000 };
      props.set(e.rec.id, e.rec);
    };
    if (alight) {
      const to = Math.min(SHRUNK, gone + dt / PLASTIC_SECS);
      const glass = this.glassAround(e.shownP, e);
      if (glass && glass.rec.fill > 0.05 && !PROPS[glass.rec.kind].spirit) return this.quench(e);
      e.shrunk = (e.shrunk ?? gone) + dt / PLASTIC_SECS;
      if (to >= SHRUNK) actions.unlock('husk');
      become(to >= SHRUNK ? 5 + SHRUNK : 4 + Math.min(SHRUNK, Math.max(gone, e.shrunk)));
      if (e.rec.state === RESTING) this.sear(`case:${e.rec.id}`, { x: e.shownP.x * 100, y: -e.shownP.y * 100 }, { w: 120, h: 90 }, PLASTIC_SECS * 0.7, now, { most: 0.8 });
      if (Math.floor(shrivelled(e.rec) * 30) !== Math.floor(gone * 30) || !shrivelling(e.rec)) this.publish(e, e.rec.state, now);
      return;
    }
    if (gone >= SHRUNK) return;
    let on = 0;
    for (const s of out) if (s.of !== e.rec.id && s.heat > 0.3) on += s.heat * Math.max(0, 1 - Math.hypot(s.x - at.x, s.y - at.y) / (s.r * 1.5 + 130));
    e.heat = Math.max(0, (e.heat ?? 0) + (on > 0.12 ? Math.min(1.25, on) : -0.5) * dt);
    if (e.heat < 4) return;
    e.heat = 0;
    e.shrunk = gone;
    become(4 + gone);
    this.publish(e, e.rec.state, now);
  }

  /** A drink over it, in time. */
  private quench(e: Prop): void {
    if (shrivelling(e.rec)) {
      this.claim(e);
      play('fizzle', 1, this.pan(e.shownP.x, e.shownP.y));
      e.heat = 0;
      e.rec = { ...e.rec, damage: e.rec.damage! + 1 };
      props.set(e.rec.id, e.rec);
      this.publish(e, e.rec.state, performance.now());
      this.wake();
      return;
    }
    if (e.rec.wear <= WARPED) return;
    this.claim(e);
    if (e.rec.wear >= ALIGHT) play('fizzle', 1, this.pan(e.shownP.x, e.shownP.y));
    e.heat = 0;
    e.rec = { ...e.rec, wear: WARPED };
    e.told = WARPED;
    this.publish(e, e.rec.state, performance.now());
    this.wake();
  }

  /** Bang. And with it any others that were nearly there themselves. */
  private goOff(first: Prop): void {
    const going = [first];
    const rest = new Set([...this.entities.values()].filter((e) => e !== first && e.model.swell && e.rec.fill > 0));
    for (let more = true; more; ) {
      more = false;
      for (const e of rest) {
        const d = Math.min(...going.map((o) => o.shownP.distanceTo(e.shownP)));
        if (e.rec.wear + singe(d, going.length) < 1) continue;
        rest.delete(e);
        going.push(e);
        more = true;
      }
    }
    const reach = blastReach(going.length);
    // One of us has to see to what nobody is touching.
    for (const e of this.entities.values()) {
      if (e.rec.state === RESTING && going.some((o) => o.shownP.distanceTo(e.shownP) < reach)) this.claim(e);
    }
    actions.unlock('blast');
    if (going.length > 1) actions.unlock('chain');
    actions.logNote(going.length > 1 ? `blew up ${going.length} lighters` : 'blew up a lighter');
    // Up in the air, it does the table less harm.
    const down = going.filter((e) => e.shownP.z > 0 && e.shownP.z < 3 && !onFloor({ x: e.shownP.x * 100, y: -e.shownP.y * 100 }));
    const wide = 400 + 35 * Math.min(6, going.length);
    if (!this.flippedUntil) {
      for (const e of down.slice(0, 6)) scorch({ id: newId(), kind: 'blast', x: e.shownP.x * 100, y: -e.shownP.y * 100, w: wide, h: wide, heat: 1 - e.shownP.z / 5 });
    }
    sendBlast(going.map((e) => e.rec.id), going.map((e) => e.shownP.toArray()));
  }

  private blast(at: THREE.Vector3[], mine: boolean, cocktail = false): void {
    const now = performance.now();
    const n = at.length;
    const reach = blastReach(n);
    const mid = at.reduce((m, p) => m.add(p), new THREE.Vector3()).divideScalar(n);
    if (cocktail) {
      play('shatter', 1, this.pan(mid.x, mid.y));
      this.shards.smash(mid, new THREE.Vector3(), PROPS.molotov.glass!, 0.65, null);
      this.blasts.push({ x: mid.x * 100, y: -mid.y * 100, t0: now, n: 1 });
      if (mine) this.setOff(at, false);
      this.wake(1500);
      return;
    }
    play('blast', Math.min(1, 0.75 + n * 0.08), this.pan(mid.x, mid.y));
    at.forEach((p, i) => {
      // So close together it's all one bang, but not quite.
      this.blasts.push({ x: p.x * 100, y: -p.y * 100, t0: now + Math.min(i * 45, 300), n });
      if (i < 5) this.shards.scatter(p, i % 2 ? '#8d1a1d' : '#d8262c');
      for (let k = 0; k < (i < 6 ? 5 : 1); k++) {
        const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.haze, color: k ? '#ffb347' : '#fff3d0', transparent: true, depthWrite: false, depthTest: false, opacity: 0, blending: THREE.AdditiveBlending }));
        sprite.position.copy(p).setZ(p.z + 0.6);
        sprite.renderOrder = 11;
        this.scene.add(sprite);
        this.puffs.push({ sprite, born: now + Math.min(i * 45, 300), life: k ? 380 : 190, flame: true, size: k ? 3.5 : 9 + Math.min(6, n), v: new THREE.Vector3().randomDirection().multiplyScalar(k ? 9 : 0) });
      }
    });

    const held = this.hold?.prop;
    if (held && at.some((p) => p.distanceTo(held.shownP) < reach * 0.6)) this.letGo(false);
    for (const e of this.entities.values()) {
      const near = Math.min(...at.map((p) => p.distanceTo(e.shownP)));
      if (e.whim && this.mine(e) && near < reach + 7) {
        const p = at.reduce((a, b) => (b.distanceTo(e.shownP) < a.distanceTo(e.shownP) ? b : a));
        e.whim.calmAt = 0;
        this.bolt(e, e.whim, { x: p.x, y: p.y }, now);
        e.whim.calmAt = now + 3500;
      } else if (e.whim && e.rec.state === RESTING && near < reach + 7) {
        // Not so much as a twitch? Nobody's minding it.
        const from = at.reduce((a, b) => (b.distanceTo(e.shownP) < a.distanceTo(e.shownP) ? b : a));
        setTimeout(() => {
          const t = performance.now();
          if (this.dead || document.hidden || this.mine(e) || this.entities.get(e.rec.id) !== e || e.rec.state !== RESTING || t - e.heard < 1200) return;
          this.claim(e);
          e.whim!.calmAt = 0;
          this.bolt(e, e.whim!, { x: from.x, y: from.y }, t);
          e.whim!.calmAt = t + 3500;
          this.wake();
        }, 1200);
      }
      if (near >= reach || !this.mine(e) || e === this.hold?.prop) continue;
      const push = new THREE.Vector3();
      for (const p of at) {
        const away = e.shownP.clone().sub(p).setZ(0);
        const d = away.length();
        if (d < 0.05) away.randomDirection().setZ(0).normalize();
        else away.divideScalar(d);
        push.addScaledVector(away, Math.max(0, 1 - d / reach));
      }
      // Together they're stronger, but not by as much as there are of them.
      // A full glass takes more shifting than a Cheeto.
      const f = 1 - near / reach;
      const light = THREE.MathUtils.clamp((2.2 / e.body.mass()) ** 0.18, 0.55, 1.4);
      // Lighters not so far that nobody sees them go off in their turn.
      const hard = (e.model.swell ? 17 : 50) * f * n ** 0.25 * light;
      push.setLength(push.length() > 1e-3 ? hard : 0);
      const v = e.body.linvel();
      e.body.wakeUp();
      e.body.setLinvel({ x: v.x + push.x, y: v.y + push.y, z: Math.max(v.z, 0) + hard * 0.55 }, true);
      const s = () => (Math.random() - 0.5) * hard * 0.45;
      if (!e.whim) e.body.setAngvel({ x: -push.y * 0.16 + s(), y: push.x * 0.16 + s(), z: s() }, true);
      e.stillFor = 0;
      if (e.model.swell && e.rec.fill > 0) {
        e.rec = { ...e.rec, wear: Math.min(0.94, e.rec.wear + singe(near, n)) };
        e.told = e.rec.wear;
      }
      this.publish(e, MOVING, now);
    }
    this.jolt(at, reach);
    if (mine) this.setOff(at);
    this.wake(1500);
  }

  /** Whatever is right there catches. */
  private setOff(at: THREE.Vector3[], lighter = true): void {
    const { fires, stains } = useRealism.getState();
    const caught: string[] = [];
    const near = (x: number, y: number) => Math.min(...at.map((p) => Math.hypot(p.x - x, p.y - y)));
    for (const e of this.entities.values()) {
      const { burns } = PROPS[e.rec.kind];
      if (!burns || fires[e.rec.id] || (e.model.vessel && weakDrink(e))) continue;
      if (near(e.shownP.x, e.shownP.y) < 3.2) caught.push(e.rec.id);
    }
    const { cards, pool } = useGame.getState();
    for (const c of Object.values(cards)) {
      if (c.zone !== 'battlefield' || c.die || fires[c.guid] || fireproof(stains[c.guid]) || stains[c.guid]?.burnt) continue;
      if (near(c.x / 100, -c.y / 100) < 2) caught.push(c.guid);
    }
    if (lighter && caught.some(id => cards[id] && cardName(pool, id, cards[id].faceDown) === 'Seize the Day')) {
      actions.unlock('flashback');
    }
    for (const s of this.puddles) if (!s.fire && near(s.x / 100, -s.y / 100) < 3.5) this.touchOff(s.x, s.y);
    if (caught.length) this.light(caught);
  }

  /** The cards jump, and come down where they were: it's still a game. */
  private jolt(at: THREE.Vector3[], reach: number): void {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const { cards } = useGame.getState();
    for (const el of this.host.querySelectorAll<HTMLElement>('.tcard[data-guid]')) {
      const c = cards[el.dataset.guid!];
      if (!c || c.zone !== 'battlefield') continue;
      let [near, dx, dy] = [Infinity, 0, 0];
      for (const p of at) {
        const [x, y] = [c.x - p.x * 100, c.y + p.y * 100];
        const d = Math.hypot(x, y);
        if (d < near) [near, dx, dy] = [d, x / (d || 1), y / (d || 1)];
      }
      const f = Math.max(0, 1 - near / (reach * 130));
      if (!f) continue;
      const still = el.style.transform;
      el.animate(
        [
          { transform: still, easing: 'cubic-bezier(0.1, 0.8, 0.4, 1)' },
          { offset: 0.35, transform: `translate(${dx * f * 90}px, ${dy * f * 90}px) ${still} scale(${1 + f * 0.16}) rotate(${(Math.random() - 0.5) * 34 * f}deg)`, easing: 'cubic-bezier(0.5, 0, 0.8, 0.5)' },
          { offset: 0.8, transform: still },
          { offset: 0.88, transform: `${still} scale(${1 + f * 0.03})` },
          { transform: still },
        ],
        { duration: 420 + f * 260 }
      );
    }
    const k = 5 + at.length * 1.5;
    this.host.animate(Array.from({ length: 9 }, (_, i) => {
      const left = Math.min(14, k) * (1 - i / 8) ** 1.5;
      return { transform: `translate(${(Math.random() - 0.5) * 2 * left}px, ${(Math.random() - 0.5) * 2 * left}px)` };
    }), { duration: 380 });
  }

  /** What's still going up from the last bang. Its light, if there's any. */
  private fireballs(now: number, out: Source[]): { x: number; y: number; much: number } | null {
    this.blasts = this.blasts.filter((b) => now - b.t0 < 1300);
    let light: { x: number; y: number; much: number } | null = null;
    for (const b of this.blasts) {
      const t = (now - b.t0) / 1000;
      if (t < 0) continue;
      const hot = Math.max(0, 1 - t / 0.6);
      // In front of the rest: there's only room for so many.
      for (let i = 0; i < (this.blasts.length > 5 ? 2 : 5); i++) {
        const a = Math.random() * Math.PI * 2;
        const r = (30 + 300 * Math.min(1, t * 4)) * Math.sqrt(Math.random());
        out.unshift({ x: b.x + Math.cos(a) * r, y: b.y + Math.sin(a) * r, r: 80 + 70 * hot, heat: hot * 1.5, smoke: 0.5 + 0.5 * (1 - hot), push: 0.3 * hot });
      }
      if (hot > (light?.much ?? 0)) light = { x: b.x, y: b.y, much: hot };
    }
    return light;
  }

  /** A smokeable being smoked: t runs 0…1 over the hit. */
  private smoulder(e: Prop, t: number, at: { x: number; y: number }, out: Source[], now: number, dt: number): void {
    const { model, rec } = e;
    const hit = t < 1;
    const drawing = hit && t < DRAW;
    const { shape } = PROPS[rec.kind];
    if (model.ember) {
      model.ember.emissiveIntensity = drawing ? (model.paperwork ? 1.4 : 2.2) + Math.random() : hit ? 0.8 * (1 - t) : 0;
      if (shape !== 'joint') model.ember.color.set('#5d7a2c').lerp(GREY, smoked(rec));
    }
    // A joint stays lit (`fill` 0) between hits, and burns down by itself.
    const lit = !!model.paperwork && rec.fill < 0.5;
    if (model.paperwork && rec.wear > 0) {
      // It creeps along, however hard the pull. (Unless I've only just got
      // here, and it was well along already.)
      const { end } = model.paperwork;
      const to = THREE.MathUtils.lerp(TWIST, -1.1, rec.wear);
      const late = end > 1.8 && end - to > 1;
      if (late || lit) model.paperwork.burn(late ? to : Math.max(to, end - dt * (end > TWIST ? 0.28 : 0.09)));
      // The end sheds a flake each time the little ash cylinder resets.
      if (!late && lit && this.mine(e) && Math.floor((TWIST - end) / 0.34) < Math.floor((TWIST - model.paperwork.end) / 0.34)) {
        this.catchAsh(e);
      }
    }
    if (lit) {
      if (model.paperwork!.end > TWIST) {
        for (let i = 0; i < 2; i++) out.push({ x: at.x + (Math.random() - 0.5) * 12, y: at.y - Math.random() * 14, r: 17, heat: 0.75 + Math.random() * 0.3, smoke: 0.15 });
        model.ember!.emissiveIntensity = 1.6;
      } else if (!drawing) {
        model.ember!.emissiveIntensity = 0.95 + 0.25 * Math.sin(now / 310) + Math.random() * 0.15;
        out.push({ ...at, r: 13, heat: 0, smoke: 0.6 });
      }
      // Left lying on the table instead of in an ashtray.
      if (this.mine(e) && rec.state === RESTING) {
        const end = this.spot(e, model.tip!);
        if (end.z > 0 && end.z < 0.45) this.sear(`joint:${rec.id}`, { x: end.x * 100, y: -end.y * 100 }, { w: 34, h: 34 }, 35, now, { slack: 30, cardsToo: true });
      }
      const since = now - (this.smouldering.get(e) ?? now);
      if (!this.smouldering.has(e) || since > 4000) this.smouldering.set(e, now);
      if (since > 4000 && this.mine(e)) {
        e.rec = { ...rec, wear: Math.min(1, rec.wear + since / SMOULDER_MS) };
        props.set(rec.id, e.rec);
        this.publish(e, rec.state, now);
      }
    } else {
      if (this.smouldering.delete(e)) {
        e.outAt = now;
        play('fizzle', 0.7, this.pan(e.shownP.x, e.shownP.y));
      }
      if (model.paperwork && now - (e.outAt ?? -Infinity) < 1100) out.push({ ...at, r: 16, heat: 0, smoke: 0.9 });
    }
    if (model.liquid) {
      const u = model.liquid.uniforms;
      // It seeps in while you draw. One hit turns it; after that it only gets worse.
      const was: number = model.liquid.userData.murk ?? rec.wear;
      const murk = (model.liquid.userData.murk = was + (rec.wear - was) * Math.min(1, dt * 0.8));
      if (Math.abs(rec.wear - murk) > 0.004) this.busyUntil = Math.max(this.busyUntil, now + 100);
      const w = Math.sqrt(murk);
      if (w < 0.4) u.body.value.set(LIQUIDS.bongwater.body).lerp(tmpC.set(STALE), w / 0.4);
      else u.body.value.set(STALE).lerp(tmpC.set(DIRTY.body), (w - 0.4) / 0.6);
      u.foam.value.copy(u.body.value).multiplyScalar(1.35);
      u.solid.value = 0.55 + w * 0.4;
      u.boil.value = drawing && rec.fill > 0.1 ? 1 : 0;
      if (u.boil.value && Math.random() < 0.4) play('bubble', 0.5 + Math.random() * 0.5, this.pan(e.shownP.x, e.shownP.y));
      u.time.value = (now / 1000) % 100;
    }
    if (model.chamber) model.chamber.opacity = !hit ? 0 : drawing ? (t / DRAW) * 0.72 : Math.max(0, 0.72 * (1 - (t - DRAW) / 0.2));
    if (!hit) {
      // Smoked right down.
      if (lit && rec.wear >= 1 && model.paperwork!.end < -1.05 && this.mine(e)) removeProps([rec.id]);
      return;
    }
    if (drawing) out.push({ ...at, r: 14, heat: 0.12, smoke: 0.25 });
    // …and breathe out.
    else if (t < 0.8) {
      const from = shape === 'bong' ? this.against(this.spot(e, new THREE.Vector3(0, 0, model.half))) : at;
      out.push({ ...from, r: 40, heat: 0, smoke: 1, push: 1 });
    }
  }

  private trayUnder(point: THREE.Vector3, radius: number): Prop | undefined {
    for (const tray of this.entities.values()) {
      if (!tray.model.ashtray || tray.rec.state === HELD || tray.shownQ.x ** 2 + tray.shownQ.y ** 2 > 0.015) continue;
      const dz = point.z - tray.shownP.z;
      if (dz > -0.3 && dz < 1.35 && Math.hypot(point.x - tray.shownP.x, point.y - tray.shownP.y) < radius) return tray;
    }
  }

  private setAsh(tray: Prop, amount: number): void {
    if (amount > tray.rec.wear) actions.unlock('ash');
    this.claim(tray);
    tray.rec = { ...tray.rec, wear: Math.min(1, amount) };
    this.publish(tray, tray.rec.state, performance.now());
    this.wake();
  }

  private catchAsh(joint: Prop): void {
    const tray = this.trayUnder(this.spot(joint, joint.model.tip!), 1.5);
    if (tray) this.setAsh(tray, tray.rec.wear + 0.125);
  }

  // Ease a gently placed joint into the nearest notch, lit end over the well.
  // It balances there (see `trim`), however short it gets.
  private restJoint(joint: Prop): boolean {
    const tray = this.trayUnder(joint.shownP, 1.35);
    if (!tray) return false;
    const center = tray.shownP;
    for (const other of this.entities.values()) {
      if (other !== joint && other.model.paperwork && other.shownP.distanceTo(center) < 1.2) return false;
    }
    const axis = tmpV.set(1, 0, 0).applyQuaternion(joint.shownQ).applyQuaternion(tmpQ.copy(tray.shownQ).invert());
    const step = Math.PI / 2;
    const yaw = Math.round(Math.atan2(axis.y, axis.x) / step) * step;
    const q = tmpQ.setFromAxisAngle(UP, yaw).premultiply(tray.shownQ);
    this.trim(joint);
    const pos = tmpV.set(-NOTCH - BALANCE, 0, 0.44).applyQuaternion(q).add(center);
    joint.body.setTranslation(pos, true);
    joint.body.setRotation(q, true);
    joint.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    joint.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    actions.unlock('rest');
    joint.stillFor = 0;
    if (joint.rec.fill < 0.5 && joint.rec.wear > (joint.ashedAt ?? 0)) {
      joint.ashedAt = joint.rec.wear;
      this.setAsh(tray, tray.rec.wear + 0.06);
    }
    return true;
  }

  /** What puts a joint out, what it sets off, and what lights it. */
  private mindJoint(e: Prop, dt: number, now: number, out: Source[]): void {
    const tip = this.spot(e, e.model.tip!);
    const at = this.against(tip);
    const held = this.hold?.prop === e;
    if (this.mine(e)) this.trim(e);
    if (e.rec.fill >= 0.5) {
      // Not if it has only just been put out.
      const flame = now - (e.outAt ?? -Infinity) > 2500 && out.some((s) => s.heat > 0.35 && Math.hypot(s.x - at.x, s.y - at.y) < s.r + 60);
      // Flames dance about: one near it a moment ago is near it.
      if (flame) e.flameAt = now;
      e.warm = now - (e.flameAt ?? -Infinity) < 500 ? (e.warm ?? 0) + dt : 0;
      // Whoever had it last sees to it; if they've gone, somebody else does.
      if (e.warm < (this.mine(e) ? 0.6 : 2 + (TAB.charCodeAt(0) % 9) * 0.3) || (e.rec.state === HELD && !held)) return;
      e.warm = 0;
      this.claim(e);
      this.setJoint(e, { fill: 0, wear: Math.max(e.rec.wear, 0.02) });
      return;
    }
    if (!this.mine(e)) return;

    // Into a drink.
    const glass = this.glassAround(tip, e);
    const { vessel } = glass?.model ?? {};
    if (glass && vessel && glass.rec.fill > 0.02 && tip.z < glass.shownP.z + vessel.zEmpty + glass.rec.fill * (vessel.zFull - vessel.zEmpty)) {
      const { burns, spirit, noun } = PROPS[glass.rec.kind];
      if (!burns || !spirit || weakDrink(glass)) return this.setJoint(e, { fill: 1 });
      if (!useRealism.getState().fires[glass.rec.id]) {
        this.light([glass.rec.id]);
        actions.logNote(`set ${noun} on fire`);
      }
      return;
    }
    if (held) {
      this.holdFlame(at, dt, e);
      e.pressed = this.pressing(e, tip) ? (e.pressed ?? 0) + dt : 0;
      if (e.pressed > 0.22 || this.grinding(e, now)) this.setJoint(e, { fill: 1 });
      return;
    }
    // Lying in something somebody spilled.
    if (tip.z > 0.6 || now - this.lastDip < 500 || !this.puddles.some((s) => Math.hypot(s.x - tip.x * 100, s.y + tip.y * 100) < 400)) return;
    this.lastDip = now;
    const [x, y] = [tip.x * 100, -tip.y * 100];
    const wet = () => {
      if (this.dead || e.rec.fill >= 0.5 || !this.mine(e) || this.alight(tip.x, tip.y)) return;
      if (this.spiritAt(x, y) <= BURNABLE) this.setJoint(e, { fill: 1 });
      else if (this.touchOff(x, y)) actions.logNote('set the spill on fire');
    };
    if (this.fluid?.present) void this.fluid.sample().then((is) => is(x, y) && wet()).catch(() => undefined);
    else if (!this.fluid && this.puddles.some((s) => Math.hypot(s.x - x, s.y - y) < 60)) wet();
  }

  /** Rubbed back and forth over an ashtray: that's grinding it out. (Simply
   * let go of there, it rests.) */
  private grinding(e: Prop, now: number): boolean {
    const { x, y } = this.hold!.v;
    const fast = Math.hypot(x, y);
    if (!this.trayUnder(e.shownP, 1.7) || (e.rub && now - e.rub.at > 600)) e.rub = undefined;
    if (fast < 2.5 || !this.trayUnder(e.shownP, 1.7)) return false;
    if (!e.rub) e.rub = { x: x / fast, y: y / fast, turns: 0, at: now };
    else if ((e.rub.x * x + e.rub.y * y) / fast < -0.3) e.rub = { x: x / fast, y: y / fast, turns: e.rub.turns + 1, at: now };
    if (e.rub.turns < 3) return false;
    e.rub = undefined;
    return true;
  }

  private setJoint(e: Prop, to: { fill: number; wear?: number }): void {
    if (to.fill === 1 && e.rec.fill < 0.5) this.catchAsh(e);
    e.pressed = 0;
    e.rec = { ...e.rec, ...to };
    props.set(e.rec.id, e.rec);
    this.publish(e, e.rec.state, performance.now());
    this.wake();
  }

  /** Is the lit end up against something? */
  private pressing(e: Prop, tip: THREE.Vector3): boolean {
    if (tip.z < 0.3 && this.overTable(tip)) return true;
    for (const o of this.entities.values()) {
      if (o === e || o.whim || o.model.paperwork || tip.distanceTo(o.shownP) > o.model.radius + 0.6) continue;
      // Resting across the rim leaves it lit. Dip the tip into the well.
      if (o.model.ashtray) {
        if (tip.z < o.shownP.z + 0.38 && this.trayUnder(tip, 0.93) === o) return true;
        continue;
      }
      // That lights, rather.
      const { burns, spirit } = PROPS[o.rec.kind];
      if (burns && spirit && !weakDrink(o)) continue;
      for (let i = 0; i < o.body.numColliders(); i++) {
        const to = o.body.collider(i).projectPoint(tip, true);
        if (to && Math.hypot(to.point.x - tip.x, to.point.y - tip.y, to.point.z - tip.z) < 0.22) return true;
      }
    }
    return false;
  }

  /** It's only as long as what hasn't burned. */
  private trim(e: Prop): void {
    const end = Math.min(1.5, e.model.paperwork!.end);
    if ((e.cutAt ?? 1.5) - end < 0.15) return;
    e.cutAt = end;
    while (e.body.numColliders()) this.world.removeCollider(e.body.collider(0), true);
    const half = Math.max(0.12, (end + 1.4) / 2);
    const long = half * half / 3;
    // Heavy at the mouth, or it would tip out of an ashtray as it burned down.
    this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(half, 0.17, 0.17).setTranslation(end - half, 0, 0).setMassProperties(0.1, { x: BALANCE - (end - half), y: 0, z: 0 }, { x: 0.002, y: 0.1 * long + 0.001, z: 0.1 * long + 0.001 }, { x: 0, y: 0, z: 0, w: 1 }).setFriction(e.model.friction).setRestitution(e.model.bounce)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS), e.body);
  }

  /** A flaming shot: false once there's nothing left of it. */
  private burnDrink(e: Prop, dt: number, now: number, out: Source[]): boolean {
    const { vessel } = e.model;
    const { burns, spirit } = PROPS[e.rec.kind];
    if (!vessel || !spirit || e.rec.fill <= 0.01 || spirit * (1 - mixer(e)) <= BURNABLE) return false;
    if (this.mine(e)) {
      e.rec = { ...e.rec, fill: Math.max(0, e.rec.fill - dt / burns!) };
      props.set(e.rec.id, e.rec);
      const last = this.smouldering.get(e) ?? 0;
      if (now - last > 2000 || e.rec.fill <= 0.01) {
        this.smouldering.set(e, now);
        this.publish(e, e.rec.state, now);
      }
    }
    const top = new THREE.Vector3(0, 0, vessel.zEmpty + e.rec.fill * (vessel.zFull - vessel.zEmpty));
    const at = this.against(top.applyQuaternion(e.shownQ).add(e.shownP));
    const wide = vessel.r * 100;
    for (let i = 0; i < 2; i++) {
      out.push({ x: at.x + (Math.random() - 0.5) * wide, y: at.y + (Math.random() - 0.5) * wide * 0.6, r: wide * 0.42, heat: 0.45 + 0.35 * Math.min(1, e.rec.fill * 3), smoke: 0, blue: spirit });
    }
    return true;
  }

  /** The lighter's flame is at `tip`: whatever it's held to heats up. Or it's
   * the end of a `joint`, which only does for drink, and other joints. */
  private holdFlame(tip: { x: number; y: number }, dt: number, joint?: Prop): void {
    const { fires, stains } = useRealism.getState();
    let target: { id: string; need: number; go: () => void } | null = null;
    let near = Infinity;
    for (const e of this.entities.values()) {
      const { burns, hits, noun } = PROPS[e.rec.kind];
      if (joint && (e === joint || (e.model.paperwork ? e.rec.fill < 0.5 : !PROPS[e.rec.kind].spirit))) continue;
      if ((!burns && !hits) || fires[e.rec.id] || (burns && e.model.vessel && weakDrink(e))) continue;
      const at = this.against(hits || e.rec.kind === 'molotov' ? this.spot(e, e.model.tip!) : e.shownP);
      const d = Math.hypot(at.x - tip.x, at.y - tip.y) - (hits ? 70 : e.model.radius * 75 + 30);
      if (d > 0 || d > near) continue;
      near = d;
      target = {
        id: e.rec.id, need: e.mount || e.model.cookSausage ? Infinity : 0.35,
        go: () => {
          // Sitting in an ashtray it's only lit: nobody's drawing on it.
          if (e.model.paperwork && this.trayUnder(e.shownP, 1.35)) {
            if (e.rec.fill >= 0.5) this.setJoint(e, { fill: 0, wear: Math.max(e.rec.wear, 0.02) });
            return;
          }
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
        if (c.zone !== 'battlefield' || c.die || fires[g] || stains[g]?.burnt || (c.z ?? 0) < top || (joint && !stains[g]?.booze)) continue;
        const { w, h } = this.cardSize(g);
        if (Math.abs(c.x - tip.x) > w / 2 || Math.abs(c.y - tip.y) > h / 2) continue;
        top = c.z ?? 0;
        // A soggy one has to dry out first. It's never quite the same again.
        if (fireproof(stains[g])) {
          target = { id: g, need: 3, go: () => { stain('parch', [g]); actions.unlock('parch'); } };
          continue;
        }
        // Cards take a moment: carrying a lighter past shouldn't do it.
        target = {
          id: g, need: stains[g]?.booze ? 0.35 : 1,
          go: () => {
            actions.unlock('burn');
            this.light([g]);
            actions.logNote(`set ${cardName(pool, g, c.faceDown)} on fire`);
          },
        };
      }
    }
    const { x, y } = tip;
    const now = performance.now();
    if (!target && this.burnable(x, y)) {
      target = {
        id: 'spill', need: 0.35,
        go: () => {
          const ok = () => !this.dead && this.touchOff(x, y) && actions.logNote('set the spill on fire');
          // Near it isn't in it.
          if (this.fluid) void this.fluid.sample().then((at) => at(x, y) && ok()).catch(() => undefined);
          else ok();
        },
      };
    }
    const was = target ? this.heating.get(target.id) ?? 0 : 0;
    this.heating.clear();
    if (!target) {
      // Nothing there but the table. That takes longer: it's a lot of wood.
      const clear = [...this.entities.values()].every((e) => e.lit || Math.hypot(e.shownP.x * 100 - x, -e.shownP.y * 100 - y) > e.model.radius * 100);
      if (!joint && clear) this.sear('flame', tip, { w: 62, h: 62 }, 10, now, { first: 0.25, slack: 25 });
      return;
    }
    this.heating.set(target.id, was + dt);
    if (was + dt >= target.need * (joint ? 2 : 1)) {
      this.heating.clear();
      target.go();
    }
  }

  private light(ids: string[]): void {
    if (ids.some(id => this.entities.get(id)?.rec.kind === 'sausage')) actions.unlock('charred');
    ids.forEach((id) => this.myFires.add(id));
    ignite(ids);
  }

  private spread(): void {
    const { fires, stains } = useRealism.getState();
    const { cards } = useGame.getState();
    const caught: string[] = [];
    const going: string[] = [];
    for (const id of this.myFires) {
      if (!fires[id]) this.myFires.delete(id);
      // Only once it's going properly.
      else if (Date.now() - fires[id] >= 2500) going.push(id);
    }
    for (const e of this.entities.values()) if (ablaze(e) && this.mine(e)) going.push(e.rec.id);
    for (const id of going) {
      const e = this.entities.get(id);
      // A glass keeps it to itself, until it's tipped over.
      if (e?.model.vessel || e?.rec.kind === 'molotov') continue;
      if (spillAt(id)) continue;
      const at = e || !cards[id] ? null : this.cardAt(id);
      const x = e ? e.shownP.x * 100 : at?.x;
      const y = e ? -e.shownP.y * 100 : at?.y;
      if (x == null || y == null) continue;
      const r = e ? { w: e.model.radius * 120, h: e.model.radius * 120 } : this.cardSize(id);
      for (const s of this.puddles) if (!s.fire && Math.abs(s.x - x) < r.w / 2 + 90 && Math.abs(s.y - y) < r.h / 2 + 90 && this.touchOff(s.x, s.y)) break;
      for (const o of this.entities.values()) {
        if ((o.model.cookSausage && o.rec.wear < BURNT) || !PROPS[o.rec.kind].burns || fires[o.rec.id] || (o.model.vessel && weakDrink(o)) || Math.random() > 0.3) continue;
        const reach = o.model.radius * 60;
        if (Math.abs(o.shownP.x * 100 - x) < r.w / 2 + reach && Math.abs(-o.shownP.y * 100 - y) < r.h / 2 + reach) caught.push(o.rec.id);
      }
      for (const g in cards) {
        const c = cards[g];
        if (c.zone !== 'battlefield' || c.die || fires[g] || fireproof(stains[g]) || stains[g]?.burnt || Math.random() > (stains[g]?.booze ? 0.4 : 0.08)) continue;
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
    for (const e of this.entities.values()) if (e.model.swell && (e.rec.wear > WARPED || shrivelling(e.rec)) && p.distanceTo(e.shownP) < e.model.radius + 0.5) this.quench(e);
    for (const id in fires) {
      const e = this.entities.get(id);
      const c = e || !cards[id] ? null : this.cardAt(id);
      const x = e ? e.shownP.x : c ? c.x / 100 : Infinity;
      const y = e ? e.shownP.y : c ? -c.y / 100 : Infinity;
      const spill = this.puddles.some((s) => s.fire === id && Math.hypot(s.x / 100 - p.x, -s.y / 100 - p.y) < 1);
      if (spill || Math.hypot(p.x - x, p.y - y) < (e ? e.model.radius + 0.4 : 1.7)) wet.push(id);
    }
    douse(wet);
  }

  /** Blacken as it burns, and shrivel. */
  private char(e: Prop, t: number, now: number): void {
    // Keep the browned crust and slump after dousing, including for late joiners.
    if (e.model.mallow || e.model.cookSausage) {
      if (this.mine(e) && t - e.rec.wear >= 0.05) {
        e.rec = { ...e.rec, wear: t };
        this.publish(e, e.rec.state, now);
      }
      return;
    }
    e.model.object.scale.setScalar(1 - 0.4 * t * t);
    e.model.object.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m?.color || m.userData.fireproof) return;
      m.userData.was ??= m.color.clone();
      m.color.copy(m.userData.was).lerp(BLACK, Math.min(1, t * 1.5));
    });
  }

  /** Fire without the simulation, for machines that can't run it. */
  private wisp(s: Source): void {
    if (this.puffs.length > 150) return;
    const flame = s.heat > 0.3;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.haze, color: flame ? s.blue ? '#4f86ff' : (Math.random() < 0.6 ? '#ff9a2e' : '#ffe27a') : '#cfd3d2', transparent: true, depthWrite: false, depthTest: false, opacity: 0,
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
      p.sprite.scale.setScalar(p.flame ? (p.size ?? 0.75) * (p.size ? 0.45 + 0.55 * Math.sqrt(t) : 1 - t * 0.7) : 0.6 + t * 4);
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
    const inside: { prop: Prop; point: THREE.Vector3 }[] = [];
    let near = Infinity;
    for (const e of this.entities.values()) {
      if (dieOf(e.rec.id)) continue;
      if (caster.ray.distanceToPoint(e.shownP) > e.model.radius + 0.4) continue;
      e.model.object.updateMatrixWorld();
      const on = caster.intersectObject(e.model.object, true)[0];
      let hit = on?.distance ?? Infinity;
      // Small things get a forgiving grab area.
      if (hit === Infinity && !e.model.ice && e.model.radius < 1.3 && caster.ray.distanceToPoint(e.shownP) < 0.75) hit = this.eye.distanceTo(e.shownP) + 1;
      const found = { prop: e, point: this.mouth(e, caster.ray) ?? on?.point ?? e.shownP.clone() };
      // Fishing about in a glass needn't be exact.
      if (!e.model.vessel && (on || (!e.model.ice && caster.ray.distanceToPoint(e.shownP) < 1)) && this.glassAround(e.shownP, e)) inside.push(found);
      if (hit === Infinity) continue;
      if (hit < near) {
        near = hit;
        best = found;
      }
    }
    // Reaching for what's in a glass isn't reaching for the glass.
    return inside.find((i) => best && this.glassAround(i.prop.shownP, i.prop) === best.prop) ?? best;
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
    return (e.model.vessel ? 1.1 : e.model.worm ? 1.5 : 1);
  }

  private grab(e: Prop, point: THREE.Vector3, ev: PointerEvent, at: { x: number; y: number }, how?: Shot): Hold {
    if (e.rec.kind === 'molotov') {
      e.rec = { ...e.rec, wear: 0 };
      e.shattered = false;
    }
    e.poolShot = undefined;
    e.bounced = false;
    e.burningBounce = undefined;
    if (e.rec.skewer) this.thread(e, undefined);
    this.claim(e);
    const hand = point;
    const grip = hand.clone().sub(e.shownP).applyQuaternion(e.shownQ.clone().invert());
    this.hold = {
      prop: e, pointerId: ev.pointerId, at, start: at, grip, z: hand.z,
      low: e.model.vessel ? 1 - THREE.MathUtils.smoothstep(grip.z / e.model.half, -0.5, -0.2) : 0,
      offset: hand.clone().sub(this.onPlane(this.rayFrom(at), hand.z)).setZ(0),
      v: new THREE.Vector3(), a: new THREE.Vector3(),
      tilt: 0, raise: e.model.cloth ? 0.22 : e.model.worm ? 1.9 : e.model.ice ? 1.25 : 5, tipping: 0, moved: false, menuTimer: null,
    };
    if (e.model.nozzle) {
      const facing = new THREE.Vector3(1, 0, 0).applyQuaternion(e.shownQ);
      this.hold.yaw = Math.atan2(facing.y, facing.x);
      this.hold.low = 0;
    }
    if (e.model.mallow || e.rec.kind === 'sausage' || bladeOpen(e)) this.hold.shake = new Shake(at.x, at.y, ev.timeStamp);
    if (e.model.ice || e.rec.kind === 'medallion') {
      const glass = this.glassAround(e.shownP, e);
      if (glass) this.hold.liftPast = glass.shownP.z + glass.model.vessel!.zLip + e.model.radius;
    }
    if (how) {
      // Up where a hand would have it, or clear of whatever it's in.
      const cup = this.glassAround(e.shownP, e);
      const up = e.rec.kind === 'billiard' ? e.model.radius : Math.max(e.model.ball ? 4.6 : e.model.sealed ? e.model.radius + 0.6 : 3.2, cup ? cup.shownP.z + cup.model.vessel!.zLip + e.model.radius + 0.5 : 0);
      this.hold.sling = { how, loft: 0.92, hop: e.model.ball ? 8.5 : 5.5, past: 0, at: e.shownP.clone().setZ(up) };
    }
    const die = dieOf(e.rec.id);
    if (ev.pointerType !== 'mouse') {
      this.hold.menuTimer = setTimeout(() => {
        if (!this.hold || this.hold.moved) return;
        this.letGo(true);
        if (die) {
          // It's the game's, and so is its menu.
          const menu = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY });
          (menu as unknown as { __synthetic?: boolean }).__synthetic = true;
          this.host.ownerDocument.querySelector(`[data-die][data-guid="${CSS.escape(die)}"]`)?.dispatchEvent(menu);
          return;
        }
        this.openMenu(e, ev.clientX, ev.clientY);
      }, 500);
    }
    e.body.setGravityScale(0, true);
    if (e.model.cloth) {
      // By the bit between my fingers, which is as much of it as there is to
      // say anything about.
      e.body.setTranslation(hand, true);
      e.shownP.copy(hand);
      this.hold.grip.set(0, 0, 0);
    }
    // Held up by hand, these come out of a glass without taking it along.
    if (how || e.model.ball || e.model.worm || e.model.dip || SMALL.has(e.rec.kind)) {
      for (let i = 0; i < e.body.numColliders(); i++) e.body.collider(i).setCollisionGroups(e.model.dip ? heldSnackLayer : 0);
    }
    e.body.wakeUp();
    if (e.whim) play('meow', 1, this.pan(e.shownP.x, e.shownP.y), e.rec.id);
    const shape = PROPS[e.rec.kind].shape;
    if (shape === 'cheeto') this.dustyUntil = performance.now() + 60_000;
    if (shape === 'napkin') this.dustyUntil = 0;
    this.wake();
    return this.hold;
  }

  /**
   * The hand pulls on the point it's holding, and the rest of the prop follows
   * as its weight dictates. Held anywhere sensible, the wrist keeps it level
   * (or as tipped as I ask). Held by the bottom, nothing does: pull the base
   * out from under a bottle and over it goes.
   */
  private steerHeld(h: Hold, dt: number): void {
    const { body, model } = h.prop;
    if (h.sling) return this.steerSling(h, h.sling, dt);
    if (bladeOpen(h.prop)) return this.steerKnife(h, dt);
    if (h.prop.rec.kind === 'billiard' || model.ball || model.ice || model.worm || model.cloth || h.prop.rec.kind === 'medallion') return this.steerBall(h);
    if (model.dip && !(model.chipTip && h.prop.rec.wear) && h.moved && this.steerDip(h)) return;
    if (h.yaw != null) h.yaw += h.tipping * dt * 2.6;
    else h.tilt = THREE.MathUtils.clamp(h.tilt + h.tipping * dt * 2.2, -2.6, 2.6);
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
    // Bring a tipped bottle up over a nearby rim, so the neck can actually
    // reach a tall cup without knocking it over.
    let lift = this.lift(h.prop);
    const over = this.goesIn(h.prop);
    if (over) lift = Math.max(lift, over.z + 0.15);
    if (model.vessel && !model.vessel.cup && !model.nozzle && Math.abs(h.tilt) > 0.3) {
      const lip = tmpV.set(0, 0, model.vessel.zLip).applyAxisAngle(this.away, h.tilt).add(p as THREE.Vector3);
      for (const o of this.entities.values()) {
        const v = o.model.vessel;
        if (!v?.cup || o.shownP.z > o.model.half + 0.5 || o.shownQ.x ** 2 + o.shownQ.y ** 2 > 0.02) continue;
        const d = Math.hypot(lip.x - o.shownP.x, lip.y - o.shownP.y);
        const near = 1 - THREE.MathUtils.smoothstep(d, v.lipR + 0.8, v.lipR + 3.5);
        const tipped = THREE.MathUtils.smoothstep(Math.abs(h.tilt), 0.3, 1.2);
        lift = Math.max(lift, 1.1 + (o.shownP.z + v.zLip - 0.8) * near * tipped);
      }
    }
    const carried = clear + lift + arm.z;
    const lean = UP.clone().applyQuaternion(turn).z;
    const wide = model.vessel ? model.vessel.foot ?? model.vessel.r * 1.1 : 0;
    const rolling = Math.abs(lean) * model.half + Math.sqrt(Math.max(0, 1 - lean * lean)) * wide + arm.z + 0.15;
    const height = THREE.MathUtils.lerp(carried, free ? rolling : h.z, low);
    const want = h.sprayAim
      ? this.onPlane(this.rayFrom(h.start), h.z).add(h.offset)
      : this.onPlane(this.rayFrom(h.at), height).add(h.offset);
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
    let trail = out.clone().cross(tmpV.copy(pull).multiplyScalar(-6).setZ(0)).z / inertia;
    // A joint goes lit end first: that's the end you'd hold to something.
    if (model.paperwork) trail = new THREE.Vector3(1, 0, 0).applyQuaternion(turn).cross(tmpV.copy(pull).setZ(0)).z * 12 - w.z * 6;
    const loose = free + held * 0.04;
    w.x += swing.x * loose * dt;
    w.y += swing.y * loose * dt;
    w.z += (swing.z * 0.3 + trail) * dt;
    if (h.yaw != null) {
      const facing = tmpV.set(1, 0, 0).applyQuaternion(turn);
      if (h.sprayAim && h.spraying) h.yaw = Math.atan2(h.sprayAim.y - p.y, h.sprayAim.x - p.x);
      const angle = h.yaw - Math.atan2(facing.y, facing.x);
      w.z = 16 * Math.atan2(Math.sin(angle), Math.cos(angle));
    }
    w.clampLength(0, 25);
    body.setAngvel(w, true);
    // Move the center of mass so that it's the hand that goes where it should.
    const com = body.localCom();
    const reach = tmpV.set(com.x, com.y, com.z).sub(h.grip).applyQuaternion(turn);
    body.setLinvel(w.clone().cross(reach).add(pull), true);
  }

  /** Fold into the slot between the scales. Disable the extended collision
   * shape throughout the swing so the tip can't knock things off the table. */
  private swingBlade(e: Prop, blade: THREE.Group, dt: number): void {
    const target = e.rec.wear >= 0.5 ? -Math.PI : 0;
    if (blade.rotation.z === target) return;
    const step = Math.PI * dt / 0.28;
    const remaining = target - blade.rotation.z;
    blade.rotation.z = Math.abs(remaining) <= step ? target : blade.rotation.z + Math.sign(remaining) * step;
    const edge = e.body.collider(1);
    if (edge.isEnabled() !== bladeOpen(e)) edge.setEnabled(bladeOpen(e));
    if (blade.rotation.z === target) play('metal', 0.32, this.pan(e.shownP.x, e.shownP.y));
    else this.busyUntil = Math.max(this.busyUntil, performance.now() + 100);
  }

  /** A knife is held firmly, at one angle, with its point just in the table. */
  private steerKnife(h: Hold, dt: number): void {
    const { body, model } = h.prop;
    const p = body.translation();
    const want = this.knifeGrip();
    const loaded = body.numColliders() > model.hulls.length;
    const reach = h.grip.clone().sub(model.tip!).applyQuaternion(want).z + (loaded ? 0.86 : 0.04);
    const hand = this.onPlane(this.rayFrom(h.at), reach).add(h.offset);
    const to = hand.sub(h.grip.clone().applyQuaternion(want)).sub(tmpV.set(p.x, p.y, p.z));
    this.steerPose(body, to, want);
  }

  private steerPose(body: RAPIER.RigidBody, to: THREE.Vector3, want: THREE.Quaternion): void {
    const r = body.rotation();
    const turn = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    body.setLinvel(to.multiplyScalar(22).clampLength(0, 120), true);
    const off = want.multiply(turn.invert());
    if (off.w < 0) off.set(-off.x, -off.y, -off.z, -off.w);
    const angle = 2 * Math.acos(Math.min(1, off.w));
    const spin = tmpV.set(off.x, off.y, off.z).normalize().multiplyScalar(Math.min(25, angle * 18));
    body.setAngvel(angle < 1e-3 ? { x: 0, y: 0, z: 0 } : { x: spin.x, y: spin.y, z: spin.z }, true);
  }

  /** Pulled back, it stays where it is, and the pull says where it'll go. */
  private steerSling(h: Hold, s: Sling, dt: number): void {
    const { body } = h.prop;
    if (h.tipping) this.dial(s, h.tipping * dt * 0.7);
    h.v.copy(s.at).sub(body.translation() as THREE.Vector3).multiplyScalar(16).clampLength(0, 90);
    body.setLinvel(h.v, true);
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  /** Higher or lower, all on the one dial: from a high lob down to a low one,
   * and on down through a high bounce to a low one. */
  private dial(s: Sling, by: number): void {
    if (this.hold?.prop.rec.kind === 'billiard') return;
    const lob = s.how === 'lob';
    const to = lob ? s.loft + by : s.hop + by * 10;
    if (lob) s.loft = THREE.MathUtils.clamp(to, 0.35, 1.4);
    else s.hop = THREE.MathUtils.clamp(to, 2, 18);
    // It takes a bit of a push to get from one to the other.
    s.past = (lob ? to < 0.35 : to > 18) ? s.past + Math.abs(by) : 0;
    if (s.past < 0.12 || this.hold?.prop.rec.kind === 'molotov') return;
    s.how = lob ? 'bounce' : 'lob';
    s.past = 0;
    if (this.hold) this.setStyle(this.hold.prop.model.ball ? 'pong' : 'coin', s.how);
    if (lob) s.hop = 18;
    else s.loft = 0.35;
  }

  /** Pull back from the point grabbed on the ring, in tabletop coordinates. */
  private pullBack(h: Hold, at: Hold['at']): THREE.Vector3 {
    return this.onPlane(this.rayFrom(h.start), 0).sub(this.onPlane(this.rayFrom(at), 0)).setZ(0);
  }

  /** How fast it would leave my hand; null if it's hardly been pulled. */
  private shot(h: Hold, s: Sling): THREE.Vector3 | null {
    const pull = this.pullBack(h, h.at);
    if (h.prop.rec.kind === 'billiard') {
      const power = Math.min(1, pull.length() / 5);
      return power < 0.05 ? null : pull.setLength(52 * power);
    }
    const far = Math.min(pull.length(), 14) * REACHES;
    if (far < 1.5) return null;
    pull.normalize();
    if (s.how === 'lob') {
      const v = Math.sqrt((GRAVITY * far) / Math.sin(2 * Math.min(s.loft, 1.2)));
      return pull.multiplyScalar(v * Math.cos(s.loft)).setZ(v * Math.sin(s.loft));
    }
    // Down hard enough to come up as high as that, and along at whatever gets
    // it there by the time it's down again.
    const up = Math.sqrt(2 * GRAVITY * s.hop);
    const hit = up / REBOUND;
    const down = Math.sqrt(Math.max(0, hit * hit - 2 * GRAVITY * (h.prop.body.translation().z - h.prop.model.half)));
    return pull.multiplyScalar(far / ((hit - down) / GRAVITY + (KEEP * 2 * up) / GRAVITY)).setZ(-down);
  }

  /** End over end, more or less the way it's going. */
  private spinOff(body: RAPIER.RigidBody, v: { x: number; y: number }, rate: number): void {
    const a = Math.atan2(v.y, v.x) + (Math.random() - 0.5) * 1.6;
    body.setAngvel({ x: -Math.sin(a) * rate, y: Math.cos(a) * rate, z: 14 * (Math.random() - 0.5) }, true);
  }

  /** Off the table it comes, as a ball does cleanly, just as it was shown: the
   * one thing about a shot that isn't left to the physics. A coin is another
   * matter. It depends how it lands, and nobody can tell how it'll land. */
  private rebound(e: Prop, was: RAPIER.Vector): void {
    const v = e.body.linvel();
    if (v.z - was.z < 6) {
      e.bank = v.z;
      return;
    }
    const p = e.body.translation();
    const hit = -e.bank!;
    e.bank = undefined;
    // Met something else first? Then it's on its own.
    if (p.z > e.model.half + 0.8 || hit < 8 || this.glassAround(p, e)) return;
    const [x, y] = [was.x * KEEP, was.y * KEEP];
    const r = e.model.ball;
    if (r) {
      e.body.setLinvel({ x, y, z: hit * REBOUND }, true);
      e.body.setAngvel({ x: -y / r, y: x / r, z: 0 }, true);
      return;
    }
    // Mostly a bit off; and now and then it catches its edge, and that's that.
    const bit = () => Math.random() + Math.random() + Math.random() - 1.5;
    const edge = Math.random() < 0.15;
    const a = bit() * (edge ? 1.6 : 0.27);
    const k = edge ? 0.6 : 1 + bit() * 0.3;
    const out = { x: (x * Math.cos(a) - y * Math.sin(a)) * k, y: (x * Math.sin(a) + y * Math.cos(a)) * k };
    e.body.setLinvel({ ...out, z: hit * REBOUND * (edge ? 0.55 : 1 + bit() * 0.2) }, true);
    this.spinOff(e.body, out, edge ? 25 : 5 + Math.random() * 11);
  }

  /** Where it'll go if I let go now, as far as the table has a say in it: a
   * point for every so often, and which of them comes after the bounce. */
  private path(h: Hold, s: Sling): { pts: THREE.Vector3[]; bounce: number; down: THREE.Vector3 | null } | null {
    const v = this.shot(h, s);
    if (!v) return null;
    const { body, model } = h.prop;
    const p = new THREE.Vector3().copy(body.translation() as THREE.Vector3);
    if (h.prop.rec.kind === 'billiard') {
      // A compact power gauge, independent of contacts and rolling distance.
      const distance = 1 + 10 * v.length() / 52;
      const dir = v.clone().normalize();
      const count = Math.ceil(distance / 0.48);
      const pts = Array.from({ length: count }, (_, i) => p.clone().addScaledVector(dir, distance * i / count));
      return { pts, bounce: Infinity, down: p.addScaledVector(dir, distance) };
    }
    const slow = 1 / (1 + STEP * body.linearDamping());
    const pts: THREE.Vector3[] = [];
    let bounce = Infinity;
    let down: THREE.Vector3 | null = null;
    for (let i = 1; i < 400 && pts.length < ARC; i++) {
      v.z -= GRAVITY * STEP;
      v.multiplyScalar(slow);
      p.addScaledVector(v, STEP);
      if (p.z < model.half && v.z < 0) {
        down ??= p.clone();
        if (bounce < Infinity || s.how === 'lob' || !this.overTable(p)) break;
        bounce = pts.length;
        p.z = model.half;
        v.set(v.x * KEEP, v.y * KEEP, -v.z * REBOUND);
      }
      if (i % 4 === 0) pts.push(p.clone());
    }
    return { pts, bounce, down };
  }

  /** Whether there's a cup in the way is for me to judge. So, with a ball, is
   * most of where it comes down: that always does just as it's shown, and
   * there'd be nothing to it. A coin has luck to reckon with as it is. */
  private showAim(): void {
    const h = this.hold;
    const path = h?.sling && this.path(h, h.sling);
    this.arc.visible = this.mark.visible = !!path;
    if (h?.sprayAim && h.spraying && h.prop.rec.fill > 0) {
      this.mark.visible = true;
      this.mark.position.copy(h.sprayAim);
      this.mark.position.z += 0.04;
    }
    if (!h?.sling || !path) return;
    const pool = h.prop.rec.kind === 'billiard';
    this.arc.material.depthTest = !pool;
    this.mark.material.depthTest = !pool;
    const { pts, bounce, down } = path;
    const ball = !!h.prop.model.ball;
    const banked = h.sling.how === 'bounce';
    let end = pts.length;
    if (ball) {
      let top = 0;
      while (top < pts.length - 1 && pts[top + 1].z > pts[top].z) top++;
      end = Math.min(end, banked ? bounce + 5 : top + 4);
    }
    this.mark.visible = !!down && (banked || !ball);
    if (down) this.mark.position.set(down.x, down.y, pool ? down.z : 0.04);
    const at = this.arc.geometry.attributes.position as THREE.BufferAttribute;
    const color = this.arc.geometry.attributes.color as THREE.BufferAttribute;
    const size = this.arc.geometry.attributes.size as THREE.BufferAttribute;
    const dot = THREE.MathUtils.clamp(this.view.k * 34, 7, 16) * this.r.getPixelRatio();
    for (let i = 0; i < end; i++) {
      const p = pts[i];
      at.setXYZ(i, p.x, p.y, p.z);
      color.setXYZW(i, 1, 0.93, 0.72, (ball ? Math.min(1, (end - i) / 4) : 1) * (i >= bounce ? 0.8 : 1));
      // Nearer my eye the higher it is, and rather more so than it would be.
      size.setX(i, dot * THREE.MathUtils.clamp(0.45 + p.z / 8, 0.45, 2.6));
    }
    this.arc.geometry.setDrawRange(0, end);
    at.needsUpdate = color.needsUpdate = size.needsUpdate = true;
  }

  /** From where to where the ring can be taken hold of:
   * clear of the thing itself, and never too thin to hit. */
  private ringBand(ringed?: Ringed): [number, number] {
    const px = 1 / (this.view.k * 100);
    if (ringed?.prop?.rec.kind === 'billiard') {
      const from = Math.max(1.13, (this.finger ? 20 : 14) * px);
      return [from, from + Math.max(0.4, (this.finger ? 24 : 13) * px)];
    }
    // Bottle rings sit just outside the glass foot at every zoom.
    const model = ringed?.prop?.model;
    if (model && (model.nozzle || model.sealed)) {
      const from = model.sealed ? model.sealed.base + 0.35 : model.vessel!.r + 0.15;
      return [from, from + Math.max(0.34, (this.finger ? 24 : 13) * px)];
    }
    const from = Math.max(0.92, (this.finger ? 20 : 14) * px);
    return [from, from + Math.max(0.36, (this.finger ? 24 : 13) * px)];
  }

  /** Where it is, if it's there to be shot. */
  private ringSpot({ prop, coin }: Ringed): THREE.Vector3 | null {
    if (prop) {
      if (this.entities.get(prop.rec.id) !== prop || prop.rec.state === HELD) return null;
      if (prop.model.nozzle || prop.model.sealed) {
        if (prop.rec.fill <= 0 || prop.shownQ.x ** 2 + prop.shownQ.y ** 2 > 0.02) return null;
        return prop.shownP.clone().addScaledVector(UP, 0.18 - prop.model.half);
      }
      return !this.glassAround(prop.shownP, prop) ? prop.shownP : null;
    }
    const d = this.dice.get(coin!);
    return d && !d.cup && !d.lifted ? d.p : null;
  }

  /** The nearest control ring under the pointer. */
  private ringAt(at: { x: number; y: number }, hit?: Prop): { ringed: Ringed; on: boolean } | null {
    // The bottle can obscure the far side of its ring. A grab on the glass
    // still carries it, including when the spout projects beyond the ring.
    if (hit?.model.nozzle || hit?.model.sealed) {
      const ringed = { prop: hit };
      return this.ringSpot(ringed) ? { ringed, on: false } : null;
    }
    const ray = this.rayFrom(at);
    let best: { ringed: Ringed; on: boolean } | null = null;
    let near = Infinity;
    const look = (ringed: Ringed) => {
      const p = this.ringSpot(ringed);
      if (!p) return;
      const off = this.onPlane(ray, p.z).distanceTo(p);
      const [from, to] = this.ringBand(ringed);
      if (off >= near || off >= to) return;
      near = off;
      best = { ringed, on: off > from };
    };
    for (const e of this.entities.values()) if (e.model.ball || e.rec.kind === 'medallion' || e.rec.kind === 'molotov' || e.rec.kind === 'billiard' || e.model.nozzle) look({ prop: e });
    for (const [guid, d] of this.dice) if (d.kind === 'coin') look({ coin: guid });
    if (!best) return null;
    // Something else is there to be picked up.
    return hit && hit !== (best as { ringed: Ringed }).ringed.prop ? null : best;
  }

  private setRing(to: { ringed: Ringed; on: boolean } | null): void {
    const was = this.ringed;
    const same = was?.prop === to?.ringed.prop && was?.coin === to?.ringed.coin;
    if (same && this.onRing === !!to?.on) return;
    this.ringed = to?.ringed ?? null;
    this.onRing = !!to?.on;
    this.wake();
  }

  private showRing(): void {
    this.ring.visible = false;
    if (this.hold || !this.ringed) return;
    // A throw or camera move can end a hover without a pointermove.
    const p = this.ringSpot(this.ringed);
    const [from, to] = this.ringBand(this.ringed);
    const off = p ? this.onPlane(this.rayFrom(this.ringPointer), p.z).distanceTo(p) : Infinity;
    const spray = !!this.ringed.prop?.model.nozzle;
    const bottle = spray || !!this.ringed.prop?.model.sealed;
    const onBottle = bottle && !this.onRing && this.rayFrom(this.ringPointer).distanceToPoint(this.ringed.prop!.shownP) <= this.ringed.prop!.model.radius;
    if (!p || (!onBottle && off >= to)) {
      this.setRing(null);
      this.host.classList.toggle('over-prop', !!this.pick(this.ringPointer));
      return;
    }
    this.onRing = !onBottle && off > from;
    this.ring.visible = true;
    this.ring.material.depthTest = bottle;
    this.ring.renderOrder = bottle ? -1 : 9;
    this.ring.geometry = bottle || this.ringed.prop?.rec.kind === 'billiard' ? this.hoops.lob : this.hoops[this.styleOf(this.ringed.prop?.model.ball ? 'pong' : 'coin')];
    this.ring.material.color.setHex(spray ? 0x86edff : 0xffe9ad);
    this.ring.position.copy(p);
    this.ring.scale.setScalar(bottle ? from + 0.17 : (from + to) / 2);
    (this.ring.material as THREE.MeshBasicMaterial).opacity = this.onRing ? 0.95 : 0.5;
  }

  /** The shot it'll take: what the menu says, or else what it did last. */
  private styleOf(kind: 'pong' | 'coin'): Shot {
    return useRealism.getState().aim[kind] ?? this.style[kind];
  }

  private setStyle(kind: 'pong' | 'coin', how: Shot): void {
    this.style[kind] = how;
    useRealism.setState((s) => (s.aim[kind] ? { aim: { ...s.aim, [kind]: how } } : s));
    this.wake();
  }

  private overTable(p: { x: number; y: number }): boolean {
    return p.x > 0.6 && p.y < -0.6 && p.x < TABLE / 100 - 0.6 && p.y > -TABLE / 100 + 0.6;
  }

  /** A coin of the game's, under the pointer. */
  private coinAt(at: { x: number; y: number }): { guid: string; die: Die } | null {
    const ray = this.rayFrom(at);
    let best: { guid: string; die: Die } | null = null;
    for (const [guid, die] of this.dice) {
      if (die.kind === 'coin' && ray.distanceToPoint(die.p) < 0.85 && (!best || die.p.z > best.die.p.z)) best = { guid, die };
    }
    return best;
  }

  /** A ball is for dropping and throwing: it's held up over the very spot the
   * pointer is on, be that the table or the mouth of a glass. */
  private steerBall(h: Hold): void {
    const { body } = h.prop;
    if (h.liftPast != null) {
      const remaining = h.liftPast - body.translation().z;
      if (remaining > 0) {
        body.setLinvel({ x: 0, y: 0, z: Math.min(36, 8 + remaining * 12) }, true);
        return;
      }
      h.liftPast = undefined;
    }
    const ray = this.rayFrom(h.at);
    let spot = this.onPlane(ray, 0);
    const p = body.translation();
    let clearance = 0;
    let top = 0;
    for (const e of this.entities.values()) {
      const v = e.model.vessel;
      if (!v || e === h.prop) continue;
      const rim = e.shownP.z + v.zLip;
      const at = this.onPlane(ray, rim);
      if ((h.prop.model.ice || h.prop.rec.kind === 'medallion') && Math.hypot(p.x - e.shownP.x, p.y - e.shownP.y) < v.lipR + h.prop.model.radius + 0.2) {
        clearance = Math.max(clearance, rim + h.prop.model.radius + 0.2);
      }
      if (rim < top || Math.hypot(at.x - e.shownP.x, at.y - e.shownP.y) > v.lipR) continue;
      top = rim;
      // Clear of the rim, if it fits: nobody means to balance it there.
      // But a napkin goes over it.
      if (h.prop.model.cloth) {
        top = rim + 0.9;
        spot = at;
        continue;
      }
      const room = v.cup ? Math.max(0, v.cup.r - h.prop.model.radius) * 0.6 : 0;
      spot = at.sub(e.shownP).setZ(0).clampLength(0, room).add(e.shownP);
    }
    const target = this.cocktailTarget(h);
    if (target) {
      spot = target.lip;
      top = spot.z + 1;
    }
    // Until it's been moved, it only comes up off the table.
    const to = tmpV.set(h.moved ? spot.x : p.x, h.moved ? spot.y : p.y, Math.max(clearance, top + h.raise)).sub(p as THREE.Vector3);
    if (h.prop.model.worm) {
      // By wherever it was picked up.
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (h.moved) to.sub(h.grip.clone().applyQuaternion(h.prop.shownQ).setZ(0));
    }
    h.v.copy(to.multiplyScalar(16).clampLength(0, 90));
    body.setLinvel(h.v, true);
  }

  /** Lift and release all use the same projected bottle silhouette. */
  private cocktailTarget(h: Hold) {
    if (!h.moved || h.prop.rec.kind !== 'napkin') return null;
    const { fires } = useRealism.getState();
    if (fires[h.prop.rec.id] || useGame.getState().session?.seat == null) return null;
    const ray = this.rayFrom(h.at);
    let best = Infinity;
    let target = null;
    for (const e of this.entities.values()) {
      if (e.rec.kind !== 'gin' || !e.rec.fill || fires[e.rec.id] || e.rec.state === HELD) continue;
      if (e.shownQ.x ** 2 + e.shownQ.y ** 2 > 0.02 || e.shownP.z < 0 || Math.hypot(...this.velocity(e)) > 1) continue;
      const lip = this.spot(e, new THREE.Vector3(0, 0, e.model.vessel!.zLip));
      const base = this.spot(e, new THREE.Vector3(0, 0, 1 - e.model.half));
      const d = ray.distanceSqToSegment(base, lip);
      if (d > 1.6 ** 2 || d >= best) continue;
      best = d;
      target = { bottle: e, lip };
    }
    return target;
  }

  private letGo(release: boolean, shoot = release): void {
    const h = this.hold;
    if (!h) return;
    const shot = h.sling && shoot ? this.shot(h, h.sling) : null;
    this.arc.visible = this.mark.visible = false;
    this.hold = null;
    if (h.menuTimer) clearTimeout(h.menuTimer);
    if (this.host.hasPointerCapture(h.pointerId)) this.host.releasePointerCapture(h.pointerId);
    const { body, model } = h.prop;
    body.setGravityScale(model.cloth ? 0 : 1, true);
    if (h.sling || model.ball || model.worm || model.dip || SMALL.has(h.prop.rec.kind)) for (let i = 0; i < body.numColliders(); i++) body.collider(i).setCollisionGroups(model.layer ?? 0xffffffff);
    if (!release) return;
    if (h.sprayAim) {
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return;
    }
    if (h.sling) {
      body.setLinvel(shot ?? { x: 0, y: 0, z: 0 }, true);
      // A coin turns over as it goes; off the table, it only wobbles on the way down.
      if (shot && h.prop.rec.kind === 'billiard') {
        h.prop.poolShot = 'direct';
        // A center hit starts sliding. Felt friction supplies the forward roll.
        body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      } else if (shot && model.sealed) {
        // End-over-end rotation of the tall, weighted bottle can miss the marked landing.
        body.setAngvel({ x: 0, y: 0, z: 7 }, true);
      } else if (shot && !model.ball) this.spinOff(body, shot, h.sling.how === 'lob' ? 6 + Math.random() * 8 : 2 + Math.random() * 5);
      else body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      if (shot && h.prop.rec.kind === 'molotov') h.prop.rec = { ...h.prop.rec, wear: 1 };
      h.prop.bank = shot && h.sling.how === 'bounce' ? shot.z : undefined;
      return;
    }
    const v = body.linvel();
    const speed = Math.hypot(v.x, v.y);
    if (model.cloth) {
      const target = shoot && this.cocktailTarget(h);
      if (target) {
        const { rec, shownP, shownQ } = target.bottle;
        removeProps([h.prop.rec.id, rec.id]);
        place([{ id: newId(), kind: 'molotov', fill: rec.fill, wear: 0, p: shownP.toArray(), q: shownQ.toArray(), v: [0, 0, 0] }]);
        actions.logNote('crafted a Molotov cocktail');
        actions.unlock('engineer');
        return;
      }
      // The rest of it was coming along behind.
      const { mid } = model.cloth;
      const c = Math.min(1, 45 / Math.max(1, speed));
      body.setTranslation(mid, true);
      body.setLinvel({ x: v.x * c, y: v.y * c, z: speed < 7 ? 0 : 8 }, true);
      h.prop.drift = new THREE.Vector3(speed < 7 ? v.x : v.x * c * 0.4, speed < 7 ? v.y : v.y * c * 0.4, 0);
      return;
    }
    if (model.worm) {
      const { at, yaw, v } = model.worm.fit();
      const fast = Math.hypot(v.x, v.y);
      body.setTranslation({ x: at.x, y: at.y, z: Math.max(at.z, model.half + 0.05) }, true);
      body.setRotation({ x: 0, y: 0, z: Math.sin(yaw / 2), w: Math.cos(yaw / 2) }, true);
      const c = Math.min(1, 45 / Math.max(1, fast));
      body.setLinvel({ x: v.x * c, y: v.y * c, z: fast < 7 ? Math.min(0, v.z) : 6 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return;
    }
    if (h.prop.rec.kind === 'billiard') {
      body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      return;
    }
    if (model.ball) {
      // Dropped, it bounces; thrown, it goes up and over.
      const c = speed < 7 ? 0 : Math.min(1, 38 / speed);
      body.setLinvel({ x: v.x * c, y: v.y * c, z: c && 20 }, true);
      body.setAngvel({ x: -v.y * c, y: v.x * c, z: 0 }, true);
      return;
    }
    const over = speed < 7 && this.goesIn(h.prop);
    if (over) {
      const e = h.prop;
      setTimeout(() => this.entities.get(e.rec.id) === e && this.entities.has(over.into.rec.id) && this.putIn(e, over.into));
      return;
    }
    if (speed < 7 && model.paperwork && Math.abs(h.tilt) < 0.35 && this.restJoint(h.prop)) return;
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
    // Down the hatch, and some of it to the head.
    const swig = (much: number) => () => {
      const left = this.entities.get(id)?.rec.fill ?? 0;
      if (!(left > 0)) return;
      if (much < 1) {
        switch (e.rec.kind) {
          case 'water': actions.unlock('sip'); break;
          case 'cola': actions.unlock('cola'); break;
          case 'moxe': actions.unlock('maine'); break;
          case 'solo': actions.unlock('solo'); break;
          case 'lager': actions.unlock('lager'); break;
        }
      }
      if (much === 1 && e.rec.kind === 'everclear' && useRealism.getState().fires[id]) actions.unlock('shot');
      const serving = servingFill(e.rec.kind);
      const taken = much === 1 ? left : Math.min(left, much * serving);
      drink(e.rec.kind, taken / serving * (1 - mixer(e)));
      refill(left - taken)();
    };
    const worn = (wear: number) => change(() => {
      e.rec = { ...e.rec, wear, fill: servingFill(e.rec.kind), gin: undefined, contents: undefined };
      props.set(id, e.rec);
    });
    const { puff } = PROPS[e.rec.kind];
    const resting = e.model.ashtray && [...this.entities.values()].find(o => o.model.paperwork && o.rec.fill < 0.5 &&
      o.rec.state !== HELD && o.shownP.distanceTo(e.shownP) < 1.2);
    const stub = (joint: Prop) => () => {
      if (!this.entities.has(joint.rec.id) || joint.rec.state === HELD || joint.rec.fill >= 0.5) return;
      this.claim(joint);
      this.setJoint(joint, { fill: 1 });
    };
    const folded = e.rec.wear >= 0.5;
    const bong = PROPS[e.rec.kind].shape === 'bong';
    useUI.getState().openCtxMenu({
      x, y,
      items: [
        ...(e.rec.kind === 'billiard' ? [{ label: (e.rec.wear ? ballNumber(e.rec.wear) + ' ball' : 'Cue ball'), head: true }] : []),
        ...(e.model.blade ? [{
          label: folded ? 'Unfold blade' : 'Fold Blade',
          action: change(() => {
            if (!folded) {
              for (const m of this.onBlade(e)) this.thread(m, undefined);
              actions.unlock('disarm');
            }
            e.rec = { ...e.rec, wear: folded ? 0 : 1 };
          }),
        }] : []),
        ...(e.model.queso && e.rec.fill < 1 ? [{ label: 'Refill queso', action: worn(0) }] : []),
        ...(e.model.blade && this.onBlade(e).length ? [{ label: 'Slide food off', action: () => {
          const forward = new THREE.Vector3(1, 0, 0).applyQuaternion(e.shownQ).setZ(0).normalize();
          for (const snack of this.onBlade(e)) {
            const speed = snack.mount?.slot ? 15 : 13;
            this.thread(snack, undefined);
            snack.body.setLinvel(forward.clone().multiplyScalar(speed).setZ(6), true);
          }
        } }] : []),
        ...(e.model.ball ? aimItems('pong') : []),
        ...(e.rec.kind === 'medallion' ? [...aimItems('coin'), {
          label: 'Flip it', action: change(() => {
            e.bounced = false;
            e.body.setLinvel({ x: 0, y: 0, z: 40 }, true);
            e.body.setAngvel({ x: 32 + Math.random() * 13, y: 4, z: 1 }, true);
          }),
        }] : []),
        ...(e.model.ball ? [{ label: 'Bounce it', keepOpen: true, action: change(() => {
          e.body.setLinvel({ x: 0, y: 0, z: 48 }, true);
          actions.unlock('bounce');
        }) }] : []),
        ...(e.rec.kind === 'jelloshot' ? [{ label: 'Crush the cup', action: () => this.entities.has(id) && this.unwrap(e, true) }] : []),
        ...(e.model.bite ? [{ label: 'Take a bite', keepOpen: true, action: () => {
          if (!this.entities.has(id)) return;
          drink(e.rec.kind, 1 / 3);
          if (e.rec.kind === 'pizza' && e.rec.fill === 1) actions.unlock('slice');
          if (e.rec.kind === 'pizza' && e.rec.fill <= 1 / e.model.bites!) actions.unlock('crust');
          if (e.rec.kind === 'pizza' && Math.round((1 - e.rec.fill) * e.model.bites!) + 1 === SLICE) actions.unlock('pizza');
          if (e.rec.kind === 'jello' && cutsOf(e.rec.wear) === 3 && e.rec.fill < 0.5) actions.unlock('lightweight');
          this.nibble(e);
        } }] : []),
        ...(puff && !spent(e.rec) && (!e.model.leak || e.rec.fill > 0) ? [{ label: puff, keepOpen: true, action: () => {
          if (!this.entities.has(id)) return;
          if (e.rec.kind === 'lighter') actions.unlock('flick');
          this.takeHit(e);
        } }] : []),
        // (Or grind some bud and drop it in. Nothing says so: it's there to be found.)
        ...(smoked(e.rec) ? [{ label: 'Pack it again', action: change(() => this.pack(e)) }] : []),
        ...(e.model.paperwork && e.rec.fill < 0.5 ? [{ label: 'Stub it out', action: stub(e) }] : []),
        ...(resting ? [{ label: 'Stub out the joint', action: stub(resting) }] : []),
        ...(e.model.ashtray && e.rec.wear > 0 ? [{ label: 'Empty ashtray', action: worn(0) }] : []),
        ...(e.rec.kind === 'molotov' && !useRealism.getState().fires[id] ? [{
          label: '🔥 Light fuse', action: () => {
            if (this.entities.get(id) !== e || !e.model.sealed || useRealism.getState().fires[id]) return;
            this.light([id]);
            actions.logNote('lit the fuse');
            this.wake();
          },
        }] : []),
        ...(PROPS[e.rec.kind].burns && useRealism.getState().fires[id] ? [{ label: 'Put it out', action: () => douse([id]) }] : []),
        ...(vessel
          ? [
              ...(e.model.nozzle ? [
                { label: 'Spray a burst · pull back blue ring to aim', action: change(() => { e.sprayUntil = performance.now() + 600; }) },
                { label: 'Turn spout', action: change(() => {
                  e.body.setRotation(tmpQ.setFromAxisAngle(UP, Math.PI / 4).multiply(e.shownQ), true);
                }) },
              ] : [
                { label: bong ? 'Drink the bong water' : 'Take a sip', action: swig(0.15) },
                ...(bong ? [] : [{ label: 'Chug it', action: swig(1) }]),
              ]),
              bong ? { label: 'Fresh water', action: () => {
                if (this.entities.has(id) && e.rec.wear > 0) actions.unlock('fresh');
                worn(0)();
              } } : e.rec.kind === 'water' ? { label: 'Refill with ice', action: change(() => {
                if (!e.rec.fill) actions.unlock('refill');
                const inside = [...this.entities.values()].filter(o => o.model.ice && this.glassAround(o.shownP, o) === e);
                removeProps(inside.map(o => o.rec.id));
                e.rec = { ...e.rec, fill: servingFill(e.rec.kind), wear: 0, gin: undefined, contents: undefined };
                this.addIce(e);
              }) } : { label: 'Refill', action: worn(0) },
              ...(e.rec.kind === 'rum' && e.rec.fill <= 0.005 ? [{
                label: 'Lay on its side', action: change(() => {
                  const p = e.body.translation();
                  e.body.setRotation(tmpQ.setFromUnitVectors(UP, this.away.clone().negate()), true);
                  e.body.setTranslation({ x: p.x, y: p.y, z: 1.54 }, true);
                  e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
                  e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
                }),
              }] : []),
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
                  // Squat ones take more of a shove, and so does a stout bottle.
                  const k = Math.max(PROPS[e.rec.kind].shape === 'gin' ? 12 : 9, 27 / e.model.half);
                  e.body.setLinvel({ x: Math.cos(a) * 3, y: Math.sin(a) * 3, z: k > 9 ? 12 : 2 }, true);
                  e.body.setAngvel({ x: -Math.sin(a) * k, y: Math.cos(a) * k, z: 0 }, true);
                }),
              },
            ]
          : []),
        e.whim
          ? { label: 'Shoo!', action: change(() => this.shoo(e)) }
          : e.model.filled && e.rec.fill > 0.5
            ? { label: 'Slurp it down', action: swig(1) }
            : { label: edible(e.rec.kind) ? 'Eat it' : 'Take it away', action: () => {
                const now = this.entities.get(id);
                if (now?.rec.kind === 'pretzel') actions.unlock('pretzel');
                if (now?.rec.kind === 'chip') actions.unlock('chip');
                if (now?.rec.kind === 'tortilla') {
                  play('crunch', 0.55, this.pan(now.shownP.x, now.shownP.y));
                  actions.unlock('corn');
                }
                if (now?.rec.kind === 'cheeto') {
                  this.dustyUntil = performance.now() + 60_000;
                  actions.unlock('cheese');
                }
                if (now?.rec.kind === 'jello' && cutsOf(now.rec.wear) === 3) actions.unlock('lightweight');
                if (now?.model.bite) drink(now.rec.kind, now.rec.fill);
                removeProps([id]);
              } },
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

    const grabCoin = (guid: string, e: PointerEvent, at: { x: number; y: number }) => {
      this.setRolling(guid);
      const prop = [...this.entities.values()].find((o) => dieOf(o.rec.id) === guid);
      if (prop) this.grab(prop, prop.shownP.clone(), e, at, this.styleOf('coin'));
    };
    const pointSpray = (h: Hold, at: { x: number; y: number }) => {
      const pull = this.pullBack(h, at).multiplyScalar(REACHES).clampLength(0, 18);
      h.spraying = pull.lengthSq() >= 2.1 ** 2;
      const aim = pull.add(h.prop.shownP).setZ(0);
      h.sprayAim = aim;
      if (!h.spraying) return;
      // Aim at the height of a cup opening or a cat's back.
      for (const e of this.entities.values()) {
        const v = e.model.vessel;
        if (!v?.cup && !e.whim) continue;
        const d = Math.hypot(e.shownP.x - aim.x, e.shownP.y - aim.y);
        if (v?.cup && d < v.lipR) aim.z = e.shownP.z + v.zLip;
        if (e.whim && d < 1.6) aim.z = e.shownP.z;
      }
    };
    on('pointerdown', (e) => {
      wakeSound();
      if (this.hold || this.press) return mine(e);
      if (inMenu(e) || e.button !== 0 || e.altKey || host.classList.contains('space-pan')) return;
      const at = local(e);
      const { aim } = useRealism.getState();
      this.finger = e.pointerType === 'touch';
      this.ringPointer = at;
      const picked = this.pick(at);
      const ring = this.ringAt(at, picked?.prop);
      const showing = !!ring && ring.ringed.prop === this.ringed?.prop && ring.ringed.coin === this.ringed?.coin;
      const pull = ring?.on && showing ? ring.ringed : null;
      // A finger doesn't hover: a tap brings the ring up.
      this.setRing(ring);
      const coin = !pull && (e.shiftKey || aim.coin) ? this.coinAt(at) : null;
      const hit = coin || pull ? null : picked;
      if (!hit && !coin && !pull) return;
      mine(e);
      closeCardMenus();
      useUI.getState().openCtxMenu(null);
      useUI.getState().setHover(null);
      host.setPointerCapture(e.pointerId);
      if (pull?.prop?.model.nozzle) {
        const bottle = pull.prop;
        const hand = this.grab(bottle, bottle.shownP.clone(), e, at);
        hand.moved = true;
        pointSpray(hand, at);
      } else if (pull) this.press = { ringed: pull, ev: e, at };
      else if (coin) grabCoin(coin.guid, e, at);
      else if (hit) {
        const kind = hit.prop.model.ball ? 'pong' : hit.prop.rec.kind === 'medallion' ? 'coin' : undefined;
        this.grab(hit.prop, hit.point, e, at, kind && (e.shiftKey || aim[kind]) ? this.styleOf(kind) : undefined);
      }
    });
    on('pointermove', (e) => {
      const at = local(e);
      if (e.isPrimary) this.ringPointer = at;
      const { press } = this;
      if (press) {
        if (press.ev.pointerId !== e.pointerId || Math.hypot(at.x - press.at.x, at.y - press.at.y) < 6) return;
        this.press = null;
        const { prop: ball, coin } = press.ringed;
        // It may have gone, or been taken, since.
        if (!this.ringSpot(press.ringed)) return;
        if (ball) this.grab(ball, ball.shownP.clone(), press.ev, press.at, ball.rec.kind === 'molotov' || ball.rec.kind === 'billiard' ? 'lob' : this.styleOf(ball.model.ball ? 'pong' : 'coin'));
        else grabCoin(coin!, press.ev, press.at);
        if (this.hold) this.hold.moved = true;
      }
      const h = this.hold;
      if (h?.pointerId === e.pointerId) {
        if (h.shake?.move(at.x, at.y, e.timeStamp)) {
          const { fires } = useRealism.getState();
          const snacks = h.prop.model.mallow || h.prop.rec.kind === 'sausage' ? [h.prop] : this.onBlade(h.prop);
          const lit = snacks.filter(o => fires[o.rec.id]);
          if (lit.length) {
            if (lit.some(o => o.model.mallow)) actions.unlock('shake');
            douse(lit.map(o => o.rec.id));
            play('fizzle', 0.6, this.pan(h.prop.shownP.x, h.prop.shownP.y));
          }
        }
        if (h.sprayAim) pointSpray(h, at);
        h.at = at;
        if (Math.hypot(at.x - h.start.x, at.y - h.start.y) > 8) h.moved = true;
        this.wake();
      } else if (!e.buttons) {
        this.finger = e.pointerType === 'touch';
        const hit = this.pick(at);
        const ring = this.ringAt(at, hit?.prop);
        this.setRing(ring);
        host.classList.toggle('over-prop', !!ring?.on || !!hit);
      }
    });
    on('pointerleave', (e) => {
      if (e.target === host && e.pointerType !== 'touch') this.setRing(null);
    });
    const up = (e: PointerEvent) => {
      if (e.type === 'pointercancel') this.setRing(null);
      else if (e.type === 'pointerup' && e.isPrimary) this.ringPointer = local(e);
      if (this.press?.ev.pointerId === e.pointerId) {
        const prop = this.press.ringed.prop;
        const kind = this.press.ringed.prop?.model.ball ? 'pong' : 'coin';
        this.press = null;
        if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId);
        // Only clicked: the other sort of shot, then.
        if (prop?.rec.kind !== 'molotov' && prop?.rec.kind !== 'billiard' && e.type === 'pointerup') this.setStyle(kind, this.styleOf(kind) === 'lob' ? 'bounce' : 'lob');
        return;
      }
      // Taken away from me isn't let fly.
      if (this.hold?.pointerId === e.pointerId) this.letGo(true, e.type !== 'pointercancel');
    };
    on('pointerup', up);
    on('pointercancel', up);
    on('lostpointercapture', up);
    // Wherever the pointer has got to: pulling back may take it over my hand.
    const wheel = (e: WheelEvent) => {
      if (!this.hold) return;
      mine(e);
      const { sling } = this.hold;
      if (this.hold.sprayAim) return;
      if (sling) this.dial(sling, -e.deltaY * 0.0012);
      else if (this.hold.yaw != null) this.hold.yaw -= e.deltaY * 0.005;
      else if (this.hold.prop.model.ball || this.hold.prop.model.worm) this.hold.raise = THREE.MathUtils.clamp(this.hold.raise - e.deltaY * 0.02, 1, 14);
      else this.hold.tilt = THREE.MathUtils.clamp(this.hold.tilt + e.deltaY * 0.004, -2.6, 2.6);
      this.wake();
    };
    window.addEventListener('wheel', wheel, { capture: true, passive: false });
    this.cleanup.push(() => window.removeEventListener('wheel', wheel, { capture: true }));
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
      if (this.hold?.sprayAim) return;
      if (this.hold?.prop.model.nozzle && e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey) {
        this.hold.spraying = e.type === 'keydown';
        this.wake();
        return mine(e);
      }
      const dir = { q: -1, e: 1 }[e.key.toLowerCase()];
      if (this.hold && dir) {
        this.hold.tipping = e.type === 'keydown' ? dir : 0;
        this.wake();
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const stopSpray = () => {
      if (this.hold?.prop.model.nozzle) {
        this.hold.spraying = false;
        this.hold.tipping = 0;
      }
    };
    window.addEventListener('blur', stopSpray);
    const opts = { capture: true };
    window.addEventListener('keydown', key, opts);
    window.addEventListener('keyup', key, opts);
    this.cleanup.push(() => {
      window.removeEventListener('blur', stopSpray);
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

  // A loaded knife is one rigid body. Each snack keeps its own id, fire
  // and cooking history, but rides on a light collider on the blade.
  private mount(e: Prop, knife: Prop | undefined, slot = 0): void {
    if (e.mount?.knife === knife && (!knife || e.mount?.slot === slot)) return;
    if (e.mount) {
      this.world.removeCollider(e.mount.collider, true);
      e.mount = undefined;
    }
    e.body.setEnabled(!knife);
    if (knife) {
      // Links run crosswise on the blade, leaving room for a second snack.
      const x = knife.model.tip!.x - 0.14 - (slot ? 0 : 1.28);
      const collider = this.world.createCollider(
        RAPIER.ColliderDesc.ball(0.61).setTranslation(x, 0, 0).setCollisionGroups(knife.model.layer!).setDensity(0.08).setFriction(0.65), knife.body);
      e.mount = { knife, slot, collider, x };
    } else {
      e.body.setTranslation(e.shownP, true);
      e.body.setRotation(e.shownQ, true);
      e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
      e.stillFor = 0;
    }
  }

  private onBlade(knife: Prop): Prop[] {
    return [...this.entities.values()].filter(o => o.rec.skewer?.[0] === knife.rec.id);
  }

  private thread(e: Prop, knife: Prop | undefined, slot = 0): void {
    this.claim(e);
    e.rec = { ...e.rec, skewer: knife ? [knife.rec.id, slot] : undefined };
    this.mount(e, knife, slot);
    this.publish(e, knife ? RESTING : MOVING, performance.now());
    this.wake();
  }

  private skewer(knife: Prop, point: THREE.Vector3, swift = false): boolean {
    const loaded = this.onBlade(knife);
    if (loaded.length < 2) {
      for (const e of this.entities.values()) {
        const link = e.rec.kind === 'sausage' && (!swift || loaded.length > 0);
        if ((!e.model.mallow && !link) || e.rec.skewer || e.rec.state === HELD) continue;
        if (link) {
          if (!this.onLink(e, point)) continue;
        } else if (Math.abs(point.z - e.shownP.z) > 0.9 || Math.hypot(point.x - e.shownP.x, point.y - e.shownP.y) > 0.88) continue;
        if (loaded.length) this.thread(loaded[0], knife, 0);
        this.thread(e, knife, 1);
        actions.unlock(link ? 'brat' : 'skewer');
        if (loaded.length && loaded[0].rec.kind !== e.rec.kind) actions.unlock('mixedGrill');
        else if (loaded.length && !link) actions.unlock('double');
        actions.logNote(`skewered ${PROPS[e.rec.kind].noun}`);
        return true;
      }
    }
    // Carry loaded blades above the table, without carving through the food.
    return loaded.length > 0;
  }

  private onLink(e: Prop, point: THREE.Vector3): boolean {
    // Project the long axis onto the table so rolling the link doesn't change the cut.
    const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(e.shownQ).setZ(0).normalize();
    const offset = point.clone().sub(e.shownP);
    if (Math.abs(offset.z) > 0.9) return false;
    const along = THREE.MathUtils.clamp(offset.dot(axis), -1.08, 1.08);
    return offset.setZ(0).addScaledVector(axis, -along).lengthSq() < 0.68 ** 2;
  }

  private roast(e: Prop, dt: number, now: number, flames: Source[]): void {
    if (!this.mine(e)) return;
    const at = this.against(e.shownP);
    if (!flames.some(f => f.heat > 0.3 && Math.hypot(f.x - at.x, f.y - at.y) < 115 + f.r)) {
      e.roastSince = undefined;
      return;
    }
    // Give a freshly extinguished snack time to get clear of the flame.
    e.roastSince ??= now;
    const sausage = !!e.model.cookSausage;
    const coin = e.rec.kind === 'medallion';
    const wear = Math.min(1, e.rec.wear + dt * (coin ? 0.16 : sausage ? 0.104 : 0.085));
    if (sausage) {
      const pan = this.pan(e.shownP.x, e.shownP.y);
      if (now - e.soundAt > 410) {
        play('fizzle', 0.32, pan);
        e.soundAt = now;
      }
      if (e.rec.wear < COOKED && wear >= COOKED) {
        this.doneCooking(e, now);
        actions.unlock('sear');
        if (e.rec.fill === WINE) actions.unlock('glaze');
        if (e.rec.fill === BEER) actions.unlock('beerBrat');
      }
      if (e.rec.wear < SPLIT && wear >= SPLIT) {
        if (coin) play('pop', 0.65, pan);
        else {
          play('crunch', 0.48, pan);
          this.spatter(e);
        }
      }
    } else if (e.rec.wear < 0.3 && wear >= 0.3) actions.unlock('roast');
    e.rec = { ...e.rec, wear };
    props.set(e.rec.id, e.rec);
    const told = e.told ?? 0;
    if (wear - told > 0.025 || (sausage && told < COOKED && wear >= COOKED) || (coin && told < SPLIT && wear >= SPLIT)) {
      e.told = wear;
      this.publish(e, e.rec.state, now);
    }
    if (wear >= (sausage ? BURNT : 0.42) && now - e.roastSince > 900) this.light([e.rec.id]);
  }

  private doneCooking(e: Prop, now: number): void {
    play('pop', 0.85, this.pan(e.shownP.x, e.shownP.y));
    for (let i = -2; i <= 2; i++) {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({
        map: this.haze, color: '#fffdf4', transparent: true, depthWrite: false, depthTest: false, opacity: 0,
      }));
      sprite.position.copy(e.shownP).addScaledVector(UP, e.model.half).addScaledVector(this.right, i * 0.1);
      sprite.renderOrder = 10;
      this.scene.add(sprite);
      this.puffs.push({ sprite, born: now + Math.abs(i) * 30, life: 650, flame: false,
        v: UP.clone().multiplyScalar(2).addScaledVector(this.away, 4 - Math.abs(i)).addScaledVector(this.right, i * 1.5) });
    }
  }

  private spatter(e: Prop): void {
    for (let i = 0; i < 7 && this.drops.length < MAX_DROPS; i++) {
      const angle = i * 2.4;
      const p = e.shownP.clone();
      this.drops.push({ grease: true, source: e.rec.id, contents: {}, mixer: 0, p, previous: p.clone(),
        v: new THREE.Vector3(Math.cos(angle) * 6, Math.sin(angle) * 6, 6 + i), amount: 210,
        absorb: [0.08, 0.24, 0.73], mine: true, proof: 0, spirit: 0, lit: false, fizz: false });
    }
  }

  // Count passes, not frames. Grazing the edge scores the shell. A cut
  // closer to the middle, or a return through a score, can breach it.
  private score(point: THREE.Vector3, now: number): boolean {
    let touched = false;
    for (const e of this.entities.values()) {
      if (!e.model.leak || !e.rec.fill || e.rec.state === HELD) continue;
      const p = point.clone().sub(e.shownP).applyQuaternion(e.shownQ.clone().invert());
      if (p.x < -1.49 || p.x > 0.77 || Math.abs(p.y) > 0.57 || Math.abs(p.z) > 0.48) {
        e.scoring = false;
        continue;
      }
      touched = true;
      const deep = p.x > -1.15 && p.x < 0.55 && Math.abs(p.y) < 0.32;
      const damage = e.rec.damage ?? 0;
      if (e.scoring && (!deep || damage !== 1)) continue;
      const breach = deep || (!e.scoring && damage > 0) || e.rec.wear >= WARPED;
      e.scoring = true;
      this.claim(e);
      this.wake();
      const wear = e.rec.wear + (breach && e.rec.wear >= WARPED ? 0.32 : 0);
      e.rec = { ...e.rec, damage: Math.max(damage, breach ? 2 : 1), wear: Math.min(1, wear) };
      if (wear >= 1) {
        this.goOff(e);
        return true;
      }
      if (damage < 2 && breach) actions.unlock('pierce');
      if (damage < 2) actions.logNote(breach ? 'pierced a lighter' : 'scratched a lighter');
      this.publish(e, e.rec.state, now);
    }
    return touched;
  }

  private scoringKnife = false;

  /** The knife in my hand cuts whatever its point is in. */
  private whittle(now: number): void {
    const e = this.hold?.prop;
    const out = !!e && bladeOpen(e);
    if (out !== useRealism.getState().knifeOut) useRealism.setState({ knifeOut: out });
    if (!out && this.scoringKnife) {
      this.snipping = this.slicing = this.blade = null;
      for (const o of this.entities.values()) o.scoring = false;
    }
    this.scoringKnife = out;
    if (!out || !this.hold!.moved || e.shownQ.angleTo(this.knifeGrip()) > 0.35) {
      if (this.hold) this.hold.cut = undefined;
      return this.liftKnife();
    }
    const point = this.spot(e, e.model.tip!);
    // About one link-width in 160 ms. Measure in table units so zoom and
    // rendering speed don't change the gesture.
    const last = this.hold!.cut;
    const swift = !!last && Math.hypot(point.x - last.tip.x, point.y - last.tip.y) * 1000 >= 7 * Math.max(1, now - last.at);
    if (this.skewer(e, point, swift) || this.score(point, now)) {
      this.hold!.cut = undefined;
      return this.liftKnife();
    }
    if (this.sliceLink(this.hold!, point, now, swift)) {
      this.slicing = this.blade = this.snipping = null;
      return this.liftKnife();
    }
    this.sever(point, now);
    if (this.slice(point) || this.snip(point)) return this.liftKnife();
    const p = this.against(point);
    const card = this.cardUnder(p);
    if (!card && !(p.x > 62 && p.y > 62 && p.x < TABLE - 62 && p.y < TABLE - 62)) return this.liftKnife();
    const at = card ? card.at : p;
    if (this.cutting?.on?.guid !== card?.guid || this.cutting?.on?.side !== card?.side) this.liftKnife();
    const c = (this.cutting ??= { on: card ? { guid: card.guid, side: card.side } : undefined, pts: [at.x, at.y], start: [at.x, at.y], centered: false, since: now });
    const n = c.pts.length;
    if (Math.hypot(at.x - c.pts[n - 2], at.y - c.pts[n - 1]) < (c.on ? 2.5 : 5)) return;
    if (!c.on) carveLive([c.pts[n - 2], c.pts[n - 1], at.x, at.y]);
    c.pts.push(at.x, at.y);
    if (c.on) {
      c.centered ||= Math.hypot(at.x / CARD_W - 0.5, at.y / CARD_H - 0.5) < 0.14;
      if (bisects(c.start, [at.x, at.y], c.centered, CARD_W, CARD_H)) {
        const { cards, pool } = useGame.getState();
        const card = cards[c.on.guid];
        if (card && cardName(pool, c.on.guid, card.faceDown) === 'Black Lotus') actions.unlock('lotus');
      }
    }
    // Sent in pieces as it goes, so the table watches you do it.
    if (now - c.since > 250 || c.pts.length > 400) {
      carve(c.pts, c.on);
      c.pts = [at.x, at.y];
      c.since = now;
    }
    if (c.on) carveCardLive(c.on.guid, c.pts);
  }

  private liftKnife(): void {
    const c = this.cutting;
    this.cutting = null;
    if (!c) return;
    carve(c.pts, c.on);
    if (c.on) carveCardLive(c.on.guid, []);
  }

  private nearbyCards(p: { x: number; y: number }, radius: number) {
    const nearby = [];
    const { cards } = useGame.getState();
    for (const guid in cards) {
      const c = cards[guid];
      if (c.zone !== 'battlefield' || c.die || Math.hypot(c.x - p.x, c.y - p.y) > CARD_H + radius) continue;
      const el = this.host.ownerDocument.querySelector<HTMLElement>(`.tcard[data-guid="${CSS.escape(guid)}"]`);
      const a = (-Number(/rotate\((-?[\d.e-]+)deg/.exec(el?.style.transform ?? '')?.[1] ?? 0) * Math.PI) / 180;
      const [dx, dy] = [p.x - c.x, p.y - c.y];
      const at = { x: dx * Math.cos(a) - dy * Math.sin(a) + CARD_W / 2, y: dx * Math.sin(a) + dy * Math.cos(a) + CARD_H / 2 };
      nearby.push({ guid, side: el?.dataset.side ?? 'front', at, angle: a, z: c.z ?? 0 });
    }
    return nearby.reverse().sort((a, b) => b.z - a.z);
  }

  /** The top card at a spot on the table, and where on it that is. */
  private cardUnder(p: { x: number; y: number }) {
    return this.nearbyCards(p, 0).find(({ at }) => at.x >= 0 && at.y >= 0 && at.x <= CARD_W && at.y <= CARD_H) ?? null;
  }

  /** How a knife is held: pointing away from me and down, edge first. */
  private knifeGrip(): THREE.Quaternion {
    const yaw = Math.atan2(this.away.y, this.away.x) + 0.6;
    return new THREE.Quaternion().setFromAxisAngle(UP, yaw)
      .multiply(tmpQ.setFromAxisAngle(tmpV.set(0, 1, 0), 0.42))
      .multiply(tmpQ.setFromAxisAngle(tmpV.set(1, 0, 0), 0.6));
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
    if (now < this.busyUntil || this.hold || this.drops.length || this.flying.length || this.labels.length || this.puffs.length || this.fire?.lively(now) || this.shards.lively(now)) return true;
    if (this.fluid?.present && this.fluid.lively(now)) return true;
    for (const e of this.entities.values()) if (e.rec.state !== RESTING || e.echoAt) return true;
    if (this.flippedUntil) return true;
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
      this.squirm(dt, now);
      this.followDice(dt, now);
      this.stepFluid(now);
      this.checkCards(now);
      this.soakNapkins(now);
      this.burn(dt, now);
      this.whittle(now);
      this.driftPuffs(dt, now);
      this.shards.step(dt, now);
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
        // Something in this very frame may have called wake(): a second request
        // would double the loop, and the next would double it again.
        this.raf ||= requestAnimationFrame(this.frame);
      }
      else if (!this.raf && this.fluid?.present) this.idleTimer = setTimeout(this.frame, Fluid.IDLE_MS);
    } catch (err) {
      // A toy must never take the game down with it.
      console.error('[realism]', err);
      useRealism.setState({ unavailable: 'it crashed' });
    }
  };

  private xyz(v: RAPIER.Vector): [number, number, number] {
    return [v.x, v.y, v.z];
  }

  private bodyOf(body: RAPIER.RigidBody): Prop | undefined {
    for (const e of this.entities.values()) if (e.body.handle === body.handle) return e;
    return undefined;
  }

  private pan(x: number, y: number): number {
    return tmpV.set(x - TABLE / 200, y + TABLE / 200, 0).dot(this.right) / (TABLE / 200);
  }

  /** It was knocked, hard enough to change its speed by this much. */
  private knock(e: Prop, by: number, table = false): void {
    if (by > 3) e.model.mallow?.press(by);
    // Jello feels it.
    if (by > 9 && !e.model.wobble) {
      for (const o of this.entities.values()) {
        const d = o.model.wobble ? o.shownP.distanceTo(e.shownP) : Infinity;
        if (d < 7) o.model.wobble!.kick((Math.random() - 0.5) * by * 0.08, (Math.random() - 0.5) * by * 0.08, -by * 0.04 * (1 - d / 7));
      }
    }
    const sound = SOUNDS[PROPS[e.rec.kind].shape];
    const now = performance.now();
    if (!sound || by < 3 || now - e.soundAt < 45) return;
    e.soundAt = now;
    const power = Math.min(1, by / 38) ** 1.3;
    const pan = this.pan(e.shownP.x, e.shownP.y);
    play(sound, power, pan);
    if (table && e.model.vessel) play('thunk', power, pan);
  }

  /** Cold glasses sweat. When one moves on, what's left is a ring. */
  private sweat(e: Prop, now: number, leaving = false): void {
    const { vessel, half } = e.model;
    if (!vessel || PROPS[e.rec.kind].group !== 'drink' || ['wine', 'wineBottle', 'everclear', 'gin'].includes(e.rec.kind)) return;
    const [x, y, z] = e.rec.p;
    const at = e.stood;
    if (at && (leaving || e.rec.state !== RESTING) && (leaving || Math.hypot(e.shownP.x - at.x, e.shownP.y - at.y) > 0.25 || e.shownP.z - half > 0.4)) {
      e.stood = null;
      const ms = now - at.since;
      const px = at.x * 100;
      const py = -at.y * 100;
      if (ms > RING_MS && !this.coasterAt(at.x, at.y)) {
        if (this.mine(e) && !leaving) actions.unlock('ring');
        const ring = { x: Math.round(px), y: Math.round(py), r: Math.round(vessel.base * 100), wet: Math.min(1, ms / FULL_RING_MS) };
        splitRing(ring, this.nearbyCards(ring, ring.r)).forEach(addRing);
      }
    } else if (!at && !leaving && e.rec.state === RESTING && e.rec.fill > 0.05) {
      const upright = 1 - 2 * (e.rec.q[0] ** 2 + e.rec.q[1] ** 2) > 0.97;
      if (upright && Math.abs(z - half) < 0.15) e.stood = { x, y, since: now };
    }
  }

  /** It's gone, and it went over the edge: what becomes of it down there. */
  private overboard(e: Prop): void {
    const { shape, glass, liquid } = PROPS[e.rec.kind];
    const p = e.shownP;
    const c = TABLE / 200;
    const past = Math.max(Math.abs(p.x - c), Math.abs(p.y + c)) - 11.4;
    if (past < 0 && p.z > -0.5) return;
    const sound = SOUNDS[shape];
    if (!BREAKS.has(shape)) {
      if (sound) play(sound, 0.4, this.pan(p.x, p.y));
      return;
    }
    // The floor by the table's edge is out of sight behind it: land it where
    // it can be seen.
    const side = Math.abs(p.x - c) > Math.abs(p.y + c) ? 'x' : 'y';
    const at = p.clone().setZ(GROUND);
    const edge = 11.4 + 1.1;
    const k = (this.eye.z - GROUND) / this.eye.z;
    const middle = side === 'x' ? c : -c;
    const sign = Math.sign(p[side] - middle) || 1;
    const seen = this.eye[side] + (middle + sign * edge - this.eye[side]) * k;
    at[side] = sign > 0 ? Math.max(at[side], seen) : Math.min(at[side], seen);
    const clear = shape === 'bowl' || shape === 'bong' ? '#bfe3d2' : '#e4eef2';
    const inside = liquid ? { color: LIQUIDS[liquid].body, amount: e.rec.fill } : null;
    this.shards.smash(at, tmpV.set(...e.rec.v).clone(), glass ?? clear, shape === 'bowl' ? 0.6 : 1, inside);
    play('shatter', 1, this.pan(at.x, at.y));
  }

  // --- cats -----------------------------------------------------------------

  private face(e: Prop, yaw: number): void {
    if (e.whim) e.whim.yaw = yaw;
  }

  private pose(e: Prop, pose: number): void {
    if (poseOf(e.rec.wear) === pose) return;
    e.rec = { ...e.rec, wear: wearOf(pose) };
    props.set(e.rec.id, e.rec);
  }

  private settleCat(e: Prop, pose: number, ms: number): void {
    const now = performance.now();
    const wired = wiredOf(e.rec.fill);
    if (wired > 0.3) {
      // Sleep? Wash? There's no time.
      if (pose === LOAF || washing(pose)) pose = SIT;
      ms = 400 + ms * (1 - wired) * 0.4;
    }
    Object.assign(e.whim!, { mode: 'idle', since: now, until: now + ms, prey: null, puddle: null });
    this.pose(e, pose);
    // Said again even if it was already sitting there.
    if (e.rec.state === RESTING) e.rec = { ...e.rec, state: MOVING };
    this.wake();
  }

  private shoo(e: Prop, spray?: THREE.Vector3): void {
    const p = e.shownP;
    const c = TABLE / 200;
    const now = performance.now();
    // Run away from the nozzle. A shoo without a direction uses the nearest edge.
    const exit = spray ? p.clone().sub(spray).setZ(0) : this.outward(e);
    if (exit.lengthSq() < 0.01) exit.copy(this.outward(e));
    exit.normalize();
    Object.assign(e.whim!, {
      mode: 'leave', since: now, until: now + 2200, prey: null, puddle: null, calmAt: now + 2500,
      x: p.x + exit.x * c * 4, y: p.y + exit.y * c * 4,
    });
    this.pose(e, STAND);
    play('meow', 0.9, this.pan(p.x, p.y), e.rec.id);
  }

  /** Launch once. Rapier carries the cat through the arc, including past
   * the apex where the usual low vertical speed would restart its walk. */
  private leap(e: Prop, velocity: THREE.Vector3, now: number): void {
    this.pose(e, JUMP);
    e.body.setLinvel(velocity, true);
    e.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.publish(e, MOVING, now);
  }

  /** The nearest fire too close for a cat's liking. */
  private fireNear(x: number, y: number): { x: number; y: number } | null {
    let near = 5;
    let found: { x: number; y: number } | null = null;
    const consider = (at: { x: number; y: number }) => {
      const d = Math.hypot(at.x - x, at.y - y);
      if (d >= near) return;
      near = d;
      found = at;
    };
    for (const id in useRealism.getState().fires) {
      const o = this.entities.get(id);
      const c = o || spillAt(id) ? null : this.cardAt(id);
      if (o) consider({ x: o.shownP.x, y: o.shownP.y });
      else if (c) consider({ x: c.x / 100, y: -c.y / 100 });
    }
    for (const s of this.puddles) if (s.fire) consider({ x: s.x / 100, y: -s.y / 100 });
    // A lighter counts for as long as it's lit, whoever is holding it.
    for (const o of this.entities.values()) {
      if (ablaze(o)) consider({ x: o.shownP.x, y: o.shownP.y });
      if (!o.lit) continue;
      const tip = this.spot(o, o.model.tip!);
      consider({ x: tip.x, y: tip.y });
    }
    return found;
  }

  private hot(x: number, y: number): boolean {
    return !!this.fireNear(x, y);
  }

  /** Whatever it was doing can wait: directly away, or failing that anywhere. */
  private bolt(e: Prop, w: Whim, threat: { x: number; y: number }, now: number): void {
    const p = e.body.translation();
    const inside = (v: number) => THREE.MathUtils.clamp(v, 2.5, TABLE / 100 - 2.5);
    const a = Math.atan2(p.y - threat.y, p.x - threat.x);
    let x = inside(p.x + Math.cos(a) * 9);
    let y = -inside(-(p.y + Math.sin(a) * 9));
    // Cornered against a rail, dart along it instead of running in place.
    if (Math.hypot(x - p.x, y - p.y) < 3) {
      const middle = TABLE / 200;
      if (Math.abs(Math.cos(a)) > Math.abs(Math.sin(a))) y = -inside(-p.y + (p.y > -middle ? 8 : -8));
      else x = inside(p.x + (p.x < middle ? 8 : -8));
    }
    for (let i = 0; i < 12 && this.hot(x, y); i++) {
      x = inside(Math.random() * 24);
      y = -inside(Math.random() * 24);
    }
    if (now > w.calmAt) play('meow', 1, this.pan(p.x, p.y), e.rec.id);
    Object.assign(w, { mode: 'walk', since: now, until: now + 4000, x, y, then: SIT, prey: null, puddle: null, bats: 0, calmAt: now + 1500 });
    this.pose(e, STAND);
  }

  /** After a meal, or just because. */
  private wash(e: Prop): void {
    this.settleCat(e, [PAW, PAW, LEG_UP, BACK][Math.floor(Math.random() * 4)], 6000 + Math.random() * 5000);
  }

  /** Off to the nearest spill that's still wet, if there is one. */
  private seekPuddle(e: Prop, w: Whim, now: number): void {
    w.until = now + 1500;
    void this.fluid!.sample().then((at) => {
      if (this.dead || e.whim !== w || w.mode !== 'idle' || !this.mine(e) || this.hold?.prop === e) return;
      this.puddles = this.puddles.filter((s) => at(s.x, s.y));
      const p = e.shownP;
      const d = (s: Puddle) => Math.hypot(s.x / 100 - p.x, -s.y / 100 - p.y);
      const wet = this.puddles.filter((s) => !this.hot(s.x / 100, -s.y / 100)).sort((a, b) => d(a) - d(b))[0];
      if (!wet) return;
      const a = Math.atan2(p.y + wet.y / 100, p.x - wet.x / 100);
      const inside = (v: number) => THREE.MathUtils.clamp(v, 1.5, TABLE / 100 - 1.5);
      const t = performance.now();
      Object.assign(w, {
        mode: 'walk', since: t, until: t + 9000, then: SIT, prey: null, bats: 0, puddle: { ...wet },
        x: inside(wet.x / 100 + Math.cos(a) * REACH), y: -inside(wet.y / 100 - Math.sin(a) * REACH),
      });
      this.pose(e, STAND);
      this.wake();
    }).catch(() => undefined);
  }

  private muzzle(e: Prop): { x: number; y: number } {
    const yaw = 2 * Math.atan2(e.shownQ.z, e.shownQ.w);
    return { x: e.shownP.x + Math.cos(yaw) * REACH, y: e.shownP.y + Math.sin(yaw) * REACH };
  }

  /** Has it got its face in food, rather than a drink? */
  private eating(e: Prop): Prop | undefined {
    const m = this.muzzle(e);
    return [...this.entities.values()].find((o) => edible(o.rec.kind) && Math.hypot(o.shownP.x - m.x, o.shownP.y - m.y) < o.model.radius + 1);
  }

  private tipple(e: Prop, w: Whim, proof: number, now: number): void {
    const was = e.rec.fill;
    e.rec = { ...e.rec, fill: THREE.MathUtils.clamp(was - proof / 2, 0, 1) };
    props.set(e.rec.id, e.rec);
    w.soberAt = now;
    // A strong spill can take two laps of energy drink to undo.
    if (was <= 0.25 || e.rec.fill <= 0.25) w.recovering = true;
    if (w.recovering && was < SOBER && proof < 0 && e.rec.fill >= SOBER) actions.unlock('recovery');
    if (e.rec.fill >= SOBER) w.recovering = false;
    if (was > 0.25 && e.rec.fill <= 0.25) actions.logNote('watched a cat get drunk');
    if (was < 0.75 && e.rec.fill >= 0.75) actions.unlock('wired');
    if (was < 0.75 && e.rec.fill >= 0.75) actions.logNote('watched a cat get wired on energy drink');
  }

  // --- soft things ----------------------------------------------------------

  /** Something to bump into. */
  private harden(body: RAPIER.RigidBody, model: Model, hulls: Float32Array[]): void {
    for (const hull of hulls) {
      const c = RAPIER.ColliderDesc.convexHull(model.vessel
        ? hull.map((v, i) => i % 3 === 2 ? Math.max(v, 0.035 - model.half) : v)
        : hull);
      // Cats slip past each other: none would ever give way.
      if (model.cat) c?.setCollisionGroups(0x0002fffd);
      else if (model.layer) c?.setCollisionGroups(model.layer);
      if (model.mass) c?.setMass(model.mass / hulls.length);
      else c?.setDensity(model.density);
      // A napkin sees to itself (see cloth.ts).
      if (model.cloth) c?.setSensor(true);
      if (c) this.world.createCollider(c.setFriction(model.friction).setRestitution(model.bounce).setActiveEvents(model.cloth ? 0 : RAPIER.ActiveEvents.COLLISION_EVENTS), body);
    }
  }

  /** Guide a held snack point-first when its pointer is over the dip. The
   * actual point still has to reach the surface before it picks up cheese. */
  private steerDip(h: Hold): boolean {
    const { body, model } = h.prop;
    const ray = this.rayFrom(h.at);
    for (const cup of this.entities.values()) {
      if (!cup.model.queso || !cup.rec.fill || cup.rec.state === HELD || cup.shownQ.x ** 2 + cup.shownQ.y ** 2 > 0.015) continue;
      const at = this.onPlane(ray, cup.shownP.z + cup.model.half);
      if (Math.hypot(at.x - cup.shownP.x, at.y - cup.shownP.y) > 1.4) continue;
      const want = new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(this.away.y, this.away.x) + 2.5)
        .multiply(tmpQ.setFromAxisAngle(tmpV.set(0, 1, 0), 0.92));
      const point = at.lerp(cup.shownP, 0.73).setZ(cup.shownP.z + quesoLevel(cup.rec.fill) - 0.11);
      const to = point.sub(model.dip!.tip.clone().applyQuaternion(want)).sub(body.translation() as THREE.Vector3);
      this.steerPose(body, to, want);
      return true;
    }
    return false;
  }

  private coat(e: Prop, now: number): void {
    const dip = e.model.dip!;
    if (e.model.chipTip && e.rec.wear) {
      if (e.body.collider(1).isEnabled()) {
        e.model.chipTip.geometry.setDrawRange(0, 0);
        e.body.collider(1).setEnabled(false);
      }
      return;
    }
    const held = this.hold?.prop === e || e.rec.state === HELD;
    dip.coating.visible = e.rec.wear > 0;
    if (!held) return dip.stretch();
    const tip = this.spot(e, dip.tip);
    if (!dip.from) {
      for (const cup of this.entities.values()) {
        if (!cup.model.queso || !cup.rec.fill || cup.rec.state === HELD || tip.distanceToSquared(cup.shownP) > 3) continue;
        const local = tip.clone().sub(cup.shownP).applyQuaternion(cup.shownQ.clone().invert());
        if (local.z < -0.64 || local.z > quesoLevel(cup.rec.fill) + 0.04 || Math.hypot(local.x, local.y) > 1.18) continue;
        dip.from = cup.rec.id;
        if (!this.mine(e) || e.rec.wear > 0) break;
        this.claim(cup);
        this.scoop(cup, now);
        e.rec = { ...e.rec, wear: 1 };
        this.publish(e, HELD, now);
        if (e.model.chipTip) {
          // The tip is a loose half-chip. Turn its intact edge away from the hand.
          e.model.chipTip.geometry.setDrawRange(0, 0);
          e.body.collider(1).setEnabled(false);
          const q = e.shownQ.clone().multiply(new THREE.Quaternion().setFromAxisAngle(UP, Math.PI));
          const p = this.spot(e, new THREE.Vector3(0.08, 0, 0));
          place([{ id: newId(), kind: 'chip', wear: 1, fill: 1, p: p.toArray(), q: q.toArray(), v: this.velocity(cup) }], cup.rec.id);
          play('crunch', 0.7, this.pan(tip.x, tip.y));
          actions.unlock('crumble');
          return;
        }
        dip.coating.visible = true;
        if (e.rec.kind === 'tortilla') actions.unlock('dip');
        if (e.rec.kind === 'cheeto') actions.unlock('doubleCheese');
        play('squish', 0.4, this.pan(tip.x, tip.y));
        break;
      }
    }
    if (!dip.from) return;
    const cup = this.entities.get(dip.from);
    if (!cup || !cup.rec.fill) return dip.stretch();
    const local = tip.sub(cup.shownP).applyQuaternion(cup.shownQ.clone().invert());
    const at = local.clone().setZ(0).clampLength(0, 0.85).setZ(quesoLevel(cup.rec.fill));
    cup.dipping = at;
    const end = this.spot(cup, at).sub(e.shownP).applyQuaternion(e.shownQ.clone().invert());
    dip.stretch(end);
  }

  private scoop(cup: Prop, now: number): void {
    const left = Math.max(0, Math.round(cup.rec.fill * 6) - 1);
    cup.rec = { ...cup.rec, fill: left / 6 };
    this.publish(cup, cup.rec.state, now);
  }

  private sloshQueso(e: Prop, dt: number, now: number): boolean {
    const moving = e.model.queso!.step(dt, e.rec.fill, e.shownQ, new THREE.Vector3(...this.velocity(e)), e.dipping);
    e.dipping = undefined;
    if (!this.mine(e) || !e.rec.fill) return moving;
    // Thick enough to cling until a whole dollop has crept over the rim.
    const down = new THREE.Vector3(0, 0, -1).applyQuaternion(e.shownQ.clone().invert());
    const overflow = 1.35 * Math.hypot(down.x, down.y) + down.z * (e.model.half - quesoLevel(e.rec.fill));
    if (overflow <= 0.12) {
      e.pourDebt = 0;
      return moving;
    }
    e.pourDebt += dt * Math.min(1, overflow);
    if (e.pourDebt >= 0.38) {
      e.pourDebt -= 0.38;
      const side = down.setZ(0).normalize();
      if (!side.lengthSq()) side.x = 1;
      const at = this.spot(e, side.multiplyScalar(1.76).setZ(0.93));
      if (this.overTable(at)) at.z = Math.max(0.14, at.z);
      const v = at.clone().sub(e.shownP).multiplyScalar(2).add(new THREE.Vector3(...this.velocity(e)));
      this.scoop(e, now);
      place([{ id: newId(), kind: 'dollop', wear: 0, fill: 1 / 6, p: at.toArray(), v: v.toArray(), q: [0, 0, 0, 1] }], e.rec.id);
      actions.unlock('fondue');
    }
    return true;
  }

  /** Soft foods and napkins, between one frame and the next. */
  private squirm(dt: number, now: number): void {
    for (const e of this.entities.values()) {
      const { worm, wobble, bite, cloth } = e.model;
      let lively = cloth ? this.drape(e, cloth, dt) : false;
      if (e.model.queso) lively = this.sloshQueso(e, dt, now);
      if (e.model.dip) this.coat(e, now);
      if (e.rec.kind === 'dollop') {
        const flying = THREE.MathUtils.smoothstep(e.shownP.z, 0.08, 0.65);
        const scale = e.model.object.scale;
        const spread = THREE.MathUtils.damp(scale.x, Math.sqrt(e.rec.fill * 6) * (1 - 0.6 * flying), 12, dt);
        lively = Math.abs(scale.x - spread) > 0.001;
        scale.set(spread, spread, 1 + 4 * flying);
      }
      if (worm) {
        const held = this.hold?.prop === e ? this.hold.grip : e.rec.state === HELD ? tmpV.set(0, 0, 0) : null;
        const glass = held ? null : e.inside && this.entities.has(e.inside.rec.id) ? e.inside : this.glassAround(e.shownP, e);
        const v = glass?.model.vessel;
        if (e.rec.fill > 0 && !held) this.swell(e, glass, dt, now);
        lively = worm.step(dt, 1 - e.rec.fill, e.rec.state === RESTING, e.shownP, e.shownQ, held?.clone() ?? null, glass && v ? { at: glass.shownP, q: glass.shownQ, wall: v.cup!.wall, lip: v.zLip } : null);
      }
      if (bite && e.bitten !== e.rec.fill) {
        const hulls = bite(e.rec.fill);
        if (hulls) {
          while (e.body.numColliders()) this.world.removeCollider(e.body.collider(0), true);
          this.harden(e.body, e.model, hulls);
        }
        if (e.bitten !== undefined) wobble?.kick(5, 3, -2);
        e.bitten = e.rec.fill;
      }
      e.model.filled?.(e.rec.fill, (e.loose ?? 0) * 0.35);
      e.model.cookSausage?.(e.rec.wear, e.rec.fill);
      if (e.model.mallow) {
        const since = useRealism.getState().fires[e.rec.id];
        const progress = since ? Math.min(1, (Date.now() - since) / (1000 * PROPS[e.rec.kind].burns!)) : 0;
        lively = e.model.mallow.step(dt, e.shownQ, Math.max(e.rec.wear, progress));
      }
      if (wobble?.step(dt, e.shownP, e.shownQ)) lively = true;
      if (lively) this.busyUntil = Math.max(this.busyUntil, now + 100);
    }
  }

  /** A napkin goes where its points go, and I say where that is. Somebody
   * else's goes by its own lights too, so long as it ends up in the same place. */
  private drape(e: Prop, cloth: Cloth, dt: number): boolean {
    const mine = this.mine(e);
    const held = e.rec.state === HELD || this.hold?.prop === e;
    let kick: THREE.Vector3 | null = null;
    if (mine && !held) {
      const v = e.body.linvel();
      const d = new THREE.Vector3(v.x, v.y, v.z).sub(e.drift ?? tmpV.set(0, 0, 0));
      if (d.length() > 2.5) kick = d;
    }
    const lumps = [...this.entities.values()].flatMap((o) => {
      const reach = o.model.radius + 0.3;
      if (o === e || o.model.cloth || o.model.worm || (o.rec.state === HELD && bladeOpen(o)) || o.shownP.distanceTo(cloth.mid) > reach + cloth.radius + 1) return [];
      return [{ p: o.shownP, q: o.shownQ, v: this.velocity(o), reach, bulk: bulkOf(o.model, !!o.model.blade && !bladeOpen(o)) }];
    });
    const home = mine || held || e.rec.p[2] < -1 ? null : tmpV2.set(...e.rec.p);
    // Put down on top of whichever others are there, the latest uppermost.
    if (held || kick || !cloth.landed) {
      const below = [...this.entities.values()].filter((o) => o !== e && o.model.cloth && o.shownP.distanceTo(e.shownP) < o.model.radius + cloth.radius);
      cloth.level = Math.min(6, Math.max(0, ...below.map((o) => o.model.cloth!.level + 1)));
      cloth.landed = cloth.touching > 0.5 && !held;
    }
    const lively = cloth.step(dt, e.shownP, e.shownQ, { pinch: held ? e.shownP.clone() : null, home, kick, lumps, table: !this.flippedUntil });
    if (mine && !held) {
      if (lively) {
        e.drift = cloth.v.clone();
        e.body.setTranslation(cloth.mid, true);
        e.body.setLinvel(cloth.v, true);
        e.shownP.copy(cloth.mid);
        e.body.setRotation(cloth.q, true);
        e.shownQ.copy(cloth.q);
      } else if (e.drift) {
        e.drift = undefined;
        e.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
      }
      e.body.setAngvel({ x: 0, y: 0, z: 0 }, false);
    }
    e.model.object.position.copy(e.shownP);
    e.model.object.quaternion.identity();
    if (lively || held || !mine) cloth.draw(e.shownP);
    return lively;
  }

  /** A gummy worm in a drink, or lying in a spill, soaks it up: `fill` is how
   * much more it could. Whoever has the glass sees to what's left in that. */
  private swell(e: Prop, glass: Prop | null, dt: number, now: number): void {
    const drink = glass && glass.rec.fill > 0.12 ? glass : null;
    if (!drink && !glass && this.fluid?.present && e.shownP.z < 1 && now - this.lastSip > 500) {
      this.lastSip = now;
      void this.fluid.sample().then((at) => {
        if (this.dead) return;
        for (const o of this.entities.values()) if (o.model.worm && o.shownP.z < 1 && at(o.shownP.x * 100, -o.shownP.y * 100)) o.soakingUntil = performance.now() + 1200;
      }).catch(() => undefined);
    }
    if (!drink && now > e.soakingUntil) return;
    const sip = Math.min(e.rec.fill, dt / SWELL_SECS);
    this.busyUntil = Math.max(this.busyUntil, now + 100);
    const take = (o: Prop, much: number) => {
      if (!this.mine(o)) return;
      o.rec = { ...o.rec, fill: Math.max(0, o.rec.fill - much) };
      props.set(o.rec.id, o.rec);
      if (now - (this.sipped.get(o) ?? 0) < 2000 && o.rec.fill > 0) return;
      this.sipped.set(o, now);
      this.publish(o, o.rec.state, now);
    };
    if (this.mine(e)) {
      const source = drink ? drink.rec : this.nearestPuddle(e.shownP.x * 100, -e.shownP.y * 100);
      const gin = (e.rec.gin ?? 0) + sip * (source?.gin ?? 0);
      if (gin) e.rec = { ...e.rec, gin };
      if (sip >= e.rec.fill && gin >= 0.5 - 1e-6) actions.unlock('swell');
    }
    take(e, sip);
    if (drink) take(drink, sip * 0.2);
  }

  /** A bite out of it. The last one finishes it. */
  private nibble(e: Prop): void {
    const bites = e.model.bites ?? 3;
    const fill = e.rec.fill - 1 / bites;
    if (e.model.bites) play(fill * bites < 2.5 ? 'crunch' : 'squish', 0.5, this.pan(e.shownP.x, e.shownP.y));
    if (fill < 0.6 / bites) return removeProps([e.rec.id]);
    this.claim(e);
    e.rec = { ...e.rec, fill };
    this.publish(e, e.rec.state, performance.now());
    this.wake();
  }

  /** A jello shot is held in by suction. Upside down, its weight works it
   * loose in a second or so; a shake, or a rap on the table, does it at once. */
  private loosen(e: Prop, dt: number): void {
    const v = e.body.linvel();
    const r = e.body.rotation();
    const was = (e.wasV ??= new THREE.Vector3(v.x, v.y, v.z));
    const out = UP.clone().applyQuaternion(tmpQ.set(r.x, r.y, r.z, r.w));
    const pull = (-GRAVITY * out.z - ((v.x - was.x) * out.x + (v.y - was.y) * out.y + (v.z - was.z) * out.z) / dt) / GRAVITY;
    was.set(v.x, v.y, v.z);
    const loose = e.loose ?? 0;
    // Only on its way out while it's tipped over: upright, it settles back.
    e.loose = out.z < -0.1 && pull > 0.5 ? loose + Math.min(8, pull) ** 2 * dt : Math.max(0, loose - 2 * dt);
    if (e.loose < 0.8) return;
    const p = e.body.translation();
    actions.unlock('loose');
    e.loose = 0;
    e.rec = { ...e.rec, fill: 0 };
    this.publish(e, e.rec.state, performance.now());
    const id = `${e.rec.id}.j`;
    place([{
      id, kind: 'jello', fill: 1, wear: 0, q: [r.x, r.y, r.z, r.w],
      p: [p.x + out.x * 0.9, p.y + out.y * 0.9, Math.max(0.65, p.z + out.z * 0.9)],
      v: [THREE.MathUtils.clamp(v.x, -25, 25) + out.x * 7, THREE.MathUtils.clamp(v.y, -25, 25) + out.y * 7, Math.min(0, v.z) + out.z * 7],
    }]);
    play('squish', 1, this.pan(p.x, p.y));
  }

  /** Out of its cup: squeezed, so there's a crushed cup too, or with the cup
   * burned away. */
  private unwrap(e: Prop, crushed: boolean): void {
    if (crushed && e.rec.fill > 0.5) actions.unlock('crush');
    const eaten = e.rec.fill < 0.5;
    const { x, y, z } = e.shownP;
    const { id } = e.rec;
    const q: PropRec['q'] = [0, 0, e.shownQ.z, e.shownQ.w];
    if (Math.hypot(q[2], q[3]) < 0.1) q[3] = 1;
    const d = this.right;
    removeProps([id]);
    place([
      ...(eaten ? [] : [{ id: `${id}.j`, kind: 'jello', fill: 1, wear: 0, q, p: [x, y, z + (crushed ? 0.7 : 0)], v: crushed ? [-d.x * 4, -d.y * 4, 14] : [0, 0, 0] } satisfies Parameters<typeof place>[0][number]]),
      ...(crushed ? [{ id: `${id}.c`, kind: 'papercup', fill: 1, wear: 0, q, p: [x + d.x * 2.2, y + d.y * 2.2, z + 0.4], v: [d.x * 6, d.y * 6, 8] } satisfies Parameters<typeof place>[0][number]] : []),
    ]);
    if (crushed) play('squish', 1, this.pan(x, y));
  }

  /** A knife's point, going across a worm? Then there are two. */
  private sever(p: THREE.Vector3, now: number): void {
    const was = this.blade;
    this.blade = { x: p.x, y: p.y, at: now };
    if (!was || now - was.at > 200) return;
    for (const e of this.entities.values()) {
      const { worm } = e.model;
      const i = worm && e.rec.state !== HELD ? worm.crossed(was, p) : null;
      if (!worm || i === null) continue;
      const { id, fill } = e.rec;
      actions.unlock('worm');
      const cut = worm.from + i;
      const ends = [worm.fit(0, i), worm.fit(i)];
      const apart = ends[0].at.clone().sub(ends[1].at).setZ(0).normalize();
      removeProps([id]);
      place(ends.map(({ at, yaw }, k) => {
        const s = k ? -1 : 1;
        return {
          id: `${id}.${k}`, kind: 'worm', fill, gin: e.rec.gin, wear: k ? wormWear(cut, worm.to) : wormWear(worm.from, cut),
          p: [at.x + apart.x * s * 0.12, at.y + apart.y * s * 0.12, Math.max(at.z, e.model.half + 0.02)],
          q: [0, 0, Math.sin(yaw / 2), Math.cos(yaw / 2)], v: [apart.x * s * 4, apart.y * s * 4, 0],
        };
      }));
      play('squish', 0.5, this.pan(p.x, p.y));
      return;
    }
  }

  /** A knife's point, going across a napkin? All the way, and it's in two. */
  private snip(p: THREE.Vector3): boolean {
    const was = this.snipping;
    for (const e of this.entities.values()) {
      const on = e.rec.state !== HELD && e.shownP.distanceTo(p) < e.model.radius + 2 ? e.model.cloth?.under(p.x, p.y) : null;
      if (!on) continue;
      if (was?.id === e.rec.id) was.to = on;
      else this.snipping = { id: e.rec.id, from: on, to: on };
      return true;
    }
    this.snipping = null;
    const e = was && this.entities.get(was.id);
    const pieces = e?.model.cloth?.snip(was!.id, was!.from, was!.to);
    if (!e || !pieces) return false;
    const { q, fill, wear } = e.rec;
    actions.unlock('snip');
    const apart = pieces[1].at.clone().sub(pieces[0].at).setZ(0).normalize();
    removeProps([e.rec.id]);
    place(pieces.map(({ id, at }, k) => ({
      id, kind: e.rec.kind, fill, wear, q, p: at.toArray(), v: [apart.x * (k ? 3 : -3), apart.y * (k ? 3 : -3), 0],
    })));
    play('scratch', 0.6, this.pan(p.x, p.y));
    return false;
  }

  /** Sweep the sharpened edge between frames. A quick swipe can put the tip
   * on opposite sides of the link without ever sampling a point inside it. */
  private sliceLink(hand: Hold, tip: THREE.Vector3, now: number, swift: boolean): boolean {
    const heel = this.spot(hand.prop, new THREE.Vector3(0.4, -0.24, 0));
    const last = hand.cut;
    hand.cut = { at: now, tip, heel };
    if (!swift) return false;
    const steps = last ? Math.ceil(Math.max(tip.distanceTo(last.tip), heel.distanceTo(last.heel)) / 0.15) : 0;
    for (const link of this.entities.values()) {
      if (link.rec.kind !== 'sausage' || link.rec.skewer ||
          link.rec.state === HELD || useRealism.getState().fires[link.rec.id]) continue;
      const axis = new THREE.Vector3(0, 1, 0).applyQuaternion(link.shownQ);
      const edge = new THREE.Line3();
      const center = new THREE.Vector3(), nearest = new THREE.Vector3();
      let entry = last?.link === link ? last.entry : undefined;
      // Overlapping spheres along the casing also cover its curved ends.
      for (let i = 0; i <= steps; i++) {
        const t = steps ? i / steps : 1;
        edge.start.lerpVectors(last?.tip ?? tip, tip, t);
        edge.end.lerpVectors(last?.heel ?? heel, heel, t);
        let touching = false;
        for (let j = -3; j <= 3; j++) {
          center.copy(link.shownP).addScaledVector(axis, j * 0.36);
          edge.closestPointToPoint(center, true, nearest);
          if (nearest.distanceToSquared(center) < 0.68 ** 2) {
            touching = true;
            break;
          }
        }
        if (!touching) {
          entry = undefined;
          continue;
        }
        entry ??= edge.start.clone();
        if (Math.hypot(edge.start.x - entry.x, edge.start.y - entry.y) >= 0.35) {
          this.makeCoins(link, axis.setZ(0).normalize());
          return true;
        }
      }
      if (entry) {
        hand.cut = { at: now, tip, heel, link, entry };
        return true;
      }
    }
    return false;
  }

  private makeCoins(e: Prop, axis: THREE.Vector3): void {
    const pieces: Parameters<typeof place>[0] = [];
    for (const offset of [-1.5, -0.5, 0.5, 1.5]) {
      const at = e.shownP.clone().addScaledVector(axis, offset * 1.09);
      const v = axis.clone().multiplyScalar(offset * 1.4).setZ(3 + Math.abs(offset));
      pieces.push({ id: newId(), kind: 'medallion', p: at.toArray(), q: [0, 0, 0, 1], v: v.toArray(), wear: e.rec.wear, fill: e.rec.fill });
    }
    removeProps([e.rec.id]);
    place(pieces);
    play('squish', 0.65, this.pan(e.shownP.x, e.shownP.y));
    actions.unlock('coins');
  }

  /** Track a full knife stroke across a piece of jello. */
  private slice(p: THREE.Vector3): boolean {
    const e = [...this.entities.values()].find((o) =>
      (o.rec.kind === 'jello' || o.rec.kind === 'jelloshot') && o.shownP.z < 2 && Math.hypot(o.shownP.x - p.x, o.shownP.y - p.y) < o.model.radius * 0.9);
    if (!e) {
      this.slicing = null;
      return false;
    }
    if (this.slicing?.id !== e.rec.id) {
      // In pieces that are still where the last cut left them? Out first.
      if (!this.slicing?.done) this.slicing = { id: e.rec.id, x: p.x, y: p.y, done: false };
      return true;
    }
    const [dx, dy] = [p.x - this.slicing.x, p.y - this.slicing.y];
    e.model.wobble?.kick(dx * 0.4, dy * 0.4, 0);
    if (this.slicing.done || Math.hypot(dx, dy) < e.model.radius * 1.05) return true;
    this.slicing.done = true;
    const cuts = cutsOf(e.rec.wear);
    if (e.rec.kind === 'jelloshot') this.unwrap(e, true);
    else if (cuts < MAX_CUTS) {
      const ahead = new THREE.Vector3(1, 0, 0).applyQuaternion(e.shownQ);
      const yaw = Math.atan2(ahead.y, ahead.x);
      const over = 1 - 2 * (e.shownQ.x ** 2 + e.shownQ.y ** 2) < 0;
      if (!cuts) actions.unlock('halves');
      const h = halfAngle(cuts);
      const off = cuts ? middle(h) : 0;
      const apex = { x: e.shownP.x - Math.cos(yaw) * off, y: e.shownP.y - Math.sin(yaw) * off };
      const { id, fill } = e.rec;
      const ways = cuts ? [yaw - h / 2, yaw + h / 2] : [-1, 1].map((s) => Math.atan2(dy, dx) + (s * Math.PI) / 2);
      removeProps([id]);
      place(ways.map((a, i) => {
        const out = middle(h / 2) + 0.14;
        return {
          id: `${id}.${i}`, kind: 'jello', fill, wear: (cuts + 1) / 8, p: [apex.x + Math.cos(a) * out, apex.y + Math.sin(a) * out, e.model.half + 0.02],
          q: over ? [Math.cos(a / 2), Math.sin(a / 2), 0, 0] : [0, 0, Math.sin(a / 2), Math.cos(a / 2)], v: [Math.cos(a) * 5, Math.sin(a) * 5, 0],
        };
      }));
      play('squish', 0.8, this.pan(p.x, p.y));
    }
    return true;
  }

  /** On every screen: the noise of it, and something to look at. */
  private munch(e: Prop, now: number): void {
    this.wake(400);
    if (now < e.soundAt) return;
    if (washing(poseOf(e.rec.wear))) {
      e.soundAt = now + 780;
      return play('lap', 0.2, this.pan(e.shownP.x, e.shownP.y));
    }
    const food = this.eating(e);
    e.soundAt = now + (food ? 420 : 260) * (0.8 + Math.random() * 0.4);
    play(!food ? 'lap' : CHEWY.has(food.rec.kind) ? 'squish' : 'crunch', food && CHEWY.has(food.rec.kind) ? 0.4 : 0.7, this.pan(e.shownP.x, e.shownP.y));
  }

  /** Bored. Now what? */
  private decide(e: Prop, w: Whim, now: number): void {
    const p = e.shownP;
    const go = (x: number, y: number, then: number, prey: string | null = null) => {
      Object.assign(w, { mode: 'walk', since: now, until: now + 9000, x, y, then, prey, puddle: null, bats: 0 });
      this.pose(e, STAND);
    };
    // Four minutes from legless, or from wired, to itself again.
    if (e.rec.fill !== SOBER) {
      const back = (now - w.soberAt) / 480_000;
      e.rec = { ...e.rec, fill: e.rec.fill + THREE.MathUtils.clamp(SOBER - e.rec.fill, -back, back) };
      props.set(e.rec.id, e.rec);
    }
    w.soberAt = now;
    if (drunkOf(e.rec.fill) > 0.65 && Math.random() < 0.5) return this.settleCat(e, LOAF, 15_000 + Math.random() * 10_000);
    const roll = Math.random();
    const taken = (x: number, y: number) =>
      [...this.entities.values()].some((o) => o !== e && o.whim && Math.min(Math.hypot(o.shownP.x - x, o.shownP.y - y), o.whim.mode === 'walk' ? Math.hypot(o.whim.x - x, o.whim.y - y) : 99) < 3);
    const somewhere = (): [number, number] => [2.5 + Math.random() * 19, -2.5 - Math.random() * 19];
    // Laps of the table, for no reason.
    if (!this.hot(p.x, p.y) && !(wiredOf(e.rec.fill) > 0.3 && Math.random() < 0.6)) {
      // Something is standing there, minding its own business.
      const prey = [...this.entities.values()].filter((o) => !o.whim && !dieOf(o.rec.id) && o.rec.state === RESTING && o.shownP.z > 0 && !this.hot(o.shownP.x, o.shownP.y));
      // Nothing else on the table comes close.
      // (One each, though: the nearest that nobody else is playing with.)
      const ball = [...this.entities.values()]
        .filter((o) => o.model.ball && o.rec.state !== HELD && o.shownP.z > 0 && !this.spokenFor(o, e) && !this.glassAround(o.shownP, o) && !this.hot(o.shownP.x, o.shownP.y))
        .sort((a, b) => a.shownP.distanceTo(p) - b.shownP.distanceTo(p))[0];
      if (ball && Math.random() < 0.8) return go(ball.shownP.x, ball.shownP.y, SIT, ball.rec.id);
      const ice = prey.filter(o => o.model.ice && o.shownP.z < 0.8 && !this.glassAround(o.shownP, o) && !this.spokenFor(o, e))
        .sort((a, b) => a.shownP.distanceToSquared(p) - b.shownP.distanceToSquared(p))[0];
      if (ice && Math.random() < 0.7) {
        const at = this.beside(ice);
        return go(at.x, at.y, SIT, ice.rec.id);
      }
      const food = prey.filter((o) => edible(o.rec.kind) && !this.spokenFor(o, e));
      if (food.length && Math.random() < 0.6) {
        const d = (o: Prop) => o.shownP.distanceTo(p);
        const o = food.reduce((a, b) => (d(b) < d(a) ? b : a));
        const at = this.beside(o);
        return go(at.x, at.y, SIT, o.rec.id);
      }
      if (this.fluid?.present && this.puddles.length && Math.random() < 0.6) return this.seekPuddle(e, w, now);
      if (roll < 0.5 && prey.length) {
        // Glasses for preference.
        const glasses = prey.filter((o) => o.model.vessel);
        const from = (glasses.length && Math.random() < 0.85 ? glasses : prey).filter((o) => !this.spokenFor(o, e));
        const o = from[Math.floor(Math.random() * from.length)];
        if (o) {
          const at = this.beside(o);
          return go(at.x, at.y, SIT, o.rec.id);
        }
      }
      if (Math.random() < 0.22) return this.wash(e);
      const { cards } = useGame.getState();
      const seats = Object.values(cards).filter((c) => c.zone === 'battlefield' && !c.die && c.x > 200 && c.y > 200 && c.x < TABLE - 200 && c.y < TABLE - 200 && !taken(c.x / 100, -c.y / 100));
      if (roll < 0.75 && seats.length) {
        // It's on the table, so it's for lying on.
        const c = seats[Math.floor(Math.random() * seats.length)];
        return go(c.x / 100, -c.y / 100, LOAF);
      }
    }
    let to = somewhere();
    for (let i = 0; i < 8 && (this.hot(...to) || taken(...to)); i++) to = somewhere();
    go(...to, Math.random() < 0.6 ? SIT : LOAF);
  }

  /** Which way is the nearest edge, from something a cat would like to see fall? */
  private outward(o: Prop): THREE.Vector3 {
    const c = TABLE / 200;
    const dx = o.shownP.x - c;
    const dy = o.shownP.y + c;
    return Math.abs(dx) > Math.abs(dy) ? new THREE.Vector3(Math.sign(dx || 1), 0, 0) : new THREE.Vector3(0, Math.sign(dy || 1), 0);
  }

  /** The inner side of it, at arm's length. */
  private beside(o: Prop): THREE.Vector3 {
    return this.outward(o).multiplyScalar(-(2.5 + this.footprint(o) * 0.6)).add(o.shownP);
  }

  /** Is another cat after it already? Of somebody else's cats all that can be
   * seen is where they are. */
  private spokenFor(o: Prop, e: Prop): boolean {
    return [...this.entities.values()].some((c) => c !== e && c.whim && (this.mine(c) ? c.whim.prey === o.rec.id : c.shownP.distanceTo(o.shownP) < 4));
  }

  /** Free to go after a fish? */
  private hungry(e: Prop, w: Whim, now: number): boolean {
    return this.mine(e) && this.hold?.prop !== e && w.mode !== 'eat' && w.mode !== 'leave' && w.mode !== 'left' && now > w.calmAt
      && this.entities.get(w.prey ?? '')?.rec.kind !== 'fish' && (w.mode !== 'idle' || now - w.since > 700);
  }

  /** Fish! Whatever else it was doing can wait. One each, to whoever is
   * nearest; the others get on with their day. */
  private fishFor(e: Prop, now: number): Prop | undefined {
    const all = [...this.entities.values()];
    let fish = all.filter((o) => o.rec.kind === 'fish' && o.rec.state === RESTING && o.shownP.z > 0 && !this.hot(o.shownP.x, o.shownP.y) && !useRealism.getState().fires[o.rec.id] && !this.spokenFor(o, e));
    if (!fish.length) return;
    let cats = all.filter((c) => c.whim && this.hungry(c, c.whim, now));
    const pairs = cats.flatMap((c) => fish.map((o) => ({ c, o, d: c.shownP.distanceTo(o.shownP) }))).sort((a, b) => a.d - b.d);
    for (const { c, o } of pairs) {
      if (!cats.includes(c) || !fish.includes(o)) continue;
      if (c === e) return o;
      cats = cats.filter((x) => x !== c);
      fish = fish.filter((x) => x !== o);
    }
  }

  /** Cats go through each other, or they'd get stuck. They'd rather not. */
  private elbowRoom(e: Prop, speed: number): THREE.Vector3 {
    const p = e.body.translation();
    const shove = new THREE.Vector3();
    for (const o of this.entities.values()) {
      if (o === e || !o.whim) continue;
      const away = tmpV.set(p.x - o.shownP.x, p.y - o.shownP.y, 0);
      const d = away.length();
      if (d > 0.01 && d < 2.6) shove.addScaledVector(away, (speed * 0.7 * (1 - d / 2.6)) / d);
    }
    return shove;
  }

  /** A ball! After it, smack it, after it again. */
  private play(e: Prop, w: Whim, ball: Prop, turn: (yaw: number, rate: number) => number, dt: number, now: number): void {
    const { body } = e;
    const p = body.translation();
    const z = body.linvel().z;
    const [dx, dy] = [ball.shownP.x - p.x, ball.shownP.y - p.y];
    const far = Math.hypot(dx, dy);
    // Into a cup, or over the edge while it watched.
    if (this.glassAround(ball.shownP, ball)) return this.settleCat(e, SIT, 4000);
    // Two balls that have crossed paths: each cat takes the one that came to it.
    for (const o of this.entities.values()) {
      const other = o !== e && o.whim && this.mine(o) ? this.entities.get(o.whim.prey ?? '') : undefined;
      if (!other?.model.ball || other === ball) continue;
      const d = (a: Prop, b: Prop) => a.shownP.distanceTo(b.shownP);
      if (d(e, ball) + d(o, other) < d(e, other) + d(o, ball) + 2) continue;
      w.prey = other.rec.id;
      o.whim!.prey = ball.rec.id;
      return;
    }
    // Right under it, which way it is means nothing.
    const off = far > 1 ? turn(Math.atan2(dy, dx), 9) : 0;
    // It would roll clean off the table every time otherwise.
    if (this.mine(ball) && ball.shownP.z < 1.2) {
      const v = ball.body.linvel();
      const k = Math.exp(-1.1 * dt);
      ball.body.setLinvel({ x: v.x * k, y: v.y * k, z: v.z }, true);
    }
    // It sits down to it within reach, and gets up only once it's well away and
    // has had a moment, or it would be up and down every frame.
    const settled = now - w.since > 450;
    if (w.mode === 'bat' ? far > 4.4 && settled : far > 3.2 || !settled) {
      if (w.mode !== 'walk') {
        Object.assign(w, { mode: 'walk', since: now });
        this.pose(e, STAND);
      }
      // Not off the table, not even for this.
      const inside = p.x + dx / far > 1.2 && p.x + dx / far < TABLE / 100 - 1.2 && p.y + dy / far < -1.2 && p.y + dy / far > 1.2 - TABLE / 100;
      const speed = inside ? (w.bats ? 11 : 7) * Math.max(0.1, Math.cos(Math.min(off, 1.5))) * THREE.MathUtils.clamp((far - 2.4) / 1.5, 0, 1) : 0;
      const shove = inside ? this.elbowRoom(e, speed) : tmpV.set(0, 0, 0);
      body.setLinvel({ x: Math.cos(w.yaw) * speed + shove.x, y: Math.sin(w.yaw) * speed + shove.y, z }, true);
      return;
    }
    body.setLinvel({ x: 0, y: 0, z }, true);
    if (w.mode !== 'bat') {
      Object.assign(w, { mode: 'bat', since: now, batAt: now + 250 + Math.random() * 500 });
      this.pose(e, BAT);
    }
    if (off > 0.4 || far > 3.8 || now < w.batAt || ball.shownP.z > 2.5) return;
    if (++w.bats > 12) return this.settleCat(e, SIT, 5000 + Math.random() * 5000);
    w.batAt = now + 500;
    w.until = now + 7000;
    // Roughly the way it's facing, and more toward the middle the nearer the
    // edge it is, or the game would soon be over. Now and then it is.
    const c = TABLE / 200;
    const a = w.yaw + (Math.random() - 0.5) * 1.4;
    const to = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
    if (Math.random() < 0.85) to.add(tmpV.set(c - ball.shownP.x, -c - ball.shownP.y, 0).multiplyScalar(2 / c)).normalize();
    const hard = 5 + Math.random() * 6;
    actions.unlock('play');
    this.claim(ball);
    ball.body.wakeUp();
    ball.body.setLinvel({ x: to.x * hard, y: to.y * hard, z: Math.random() < 0.4 ? 8 + Math.random() * 8 : 1 }, true);
    ball.body.setAngvel({ x: (-to.y * hard) / 0.8, y: (to.x * hard) / 0.8, z: 0 }, true);
    this.knock(ball, 14);
  }

  private think(e: Prop, w: Whim, dt: number, now: number): void {
    const { body } = e;
    if (this.hold?.prop === e) {
      Object.assign(w, { mode: 'idle', since: now, until: now + 1200, prey: null, puddle: null });
      this.face(e, 2 * Math.atan2(e.shownQ.z, e.shownQ.w));
      this.pose(e, STAND);
      return;
    }
    const p = body.translation();
    const v = body.linvel();
    if (p.z < GROUND) {
      // On the floor, and off to do something else.
      if (w.mode !== 'left' && w.mode !== 'leave' && !this.flippedUntil) play('meow', 0.6, this.pan(p.x, p.y), e.rec.id);
      w.mode = 'left';
      return;
    }

    // Always the right way up.
    body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    body.setRotation(tmpQ.setFromAxisAngle(UP, w.yaw), true);
    if (poseOf(e.rec.wear) === JUMP) {
      if (this.flippedUntil || p.z > e.model.half + 0.08 || p.z < 0 || Math.abs(v.z) > 3) return;
      // A jump over an obstacle can land back on the table.
      this.pose(e, STAND);
    }
    // In the air there's nothing to be done but land.
    if (Math.abs(v.z) > 4 || p.z < 0) return;
    if (w.mode !== 'leave' && now > w.calmAt - 900) {
      const fire = this.fireNear(p.x, p.y);
      if (fire) this.bolt(e, w, fire, now);
    }
    if (this.hungry(e, w, now)) {
      const fish = this.fishFor(e, now);
      if (fish) {
        const at = this.beside(fish);
        Object.assign(w, { mode: 'walk', since: now, until: now + 9000, x: at.x, y: at.y, then: SIT, prey: fish.rec.id, puddle: null, bats: 0 });
        this.pose(e, STAND);
        return;
      }
    }
    if (w.mode === 'idle') {
      body.setLinvel({ x: v.x * 0.8, y: v.y * 0.8, z: v.z }, true);
      if (now > w.until) this.decide(e, w, now);
      return;
    }
    const prey = w.prey ? this.entities.get(w.prey) : undefined;
    if (w.prey && (!prey || prey.shownP.z < -0.5 || prey.rec.state === HELD)) {
      // Gone. Sit and admire the result.
      return this.settleCat(e, SIT, 3500 + Math.random() * 3000);
    }
    if (prey?.model.ice && (prey.shownP.z > 0.8 || this.glassAround(prey.shownP, prey))) return this.settleCat(e, SIT, 1800);
    if (now > w.until && w.mode === 'eat' && prey) {
      const { proof, noun } = PROPS[prey.rec.kind];
      // Jello goes a bite at a time, and to its head.
      if (proof) this.tipple(e, w, proof, now);
      if (prey.model.wobble && prey.model.bite && prey.rec.fill > 0.5) {
        this.nibble(prey);
        w.until = now + 2600;
        return;
      }
      actions.logNote(`watched a cat eat ${noun}`);
      if (prey.model.cookSausage) actions.unlock('feast');
      const fish = prey.rec.kind === 'fish';
      removeProps([prey.rec.id]);
      // Bliss. Everyone gets to hear it.
      if (fish) {
        actions.unlock('fish');
        return sendPuff(e.rec.id);
      }
      return this.wash(e);
    }
    if (now > w.until && w.mode === 'lap' && w.puddle) {
      this.tipple(e, w, w.puddle.proof, now);
      return this.wash(e);
    }
    if (now > w.until && w.mode !== 'leave') return this.settleCat(e, w.then, 3000 + Math.random() * 5000);

    const turn = (yaw: number, rate: number) => {
      const off = Math.atan2(Math.sin(yaw - w.yaw), Math.cos(yaw - w.yaw));
      w.yaw += THREE.MathUtils.clamp(off, -rate * dt, rate * dt);
      return Math.abs(off);
    };
    if (w.mode === 'eat' || w.mode === 'lap') {
      const at = prey ? { x: prey.shownP.x, y: prey.shownP.y } : { x: w.puddle!.x / 100, y: -w.puddle!.y / 100 };
      body.setLinvel({ x: 0, y: 0, z: v.z }, true);
      // Somebody moved it.
      if (Math.hypot(at.x - p.x, at.y - p.y) > REACH + 1.8 + (prey ? this.footprint(prey) : 0)) return this.settleCat(e, STAND, 600);
      turn(Math.atan2(at.y - p.y, at.x - p.x), 6);
      if (prey?.model.ice) {
        const m = this.muzzle(e);
        if (Math.hypot(m.x - at.x, m.y - at.y) < 0.9) {
          this.claim(prey);
          if (!prey.lickedUntil) actions.unlock('lick');
          prey.lickedUntil = now + 80;
        }
      }
      return;
    }
    if (prey?.model.ball) return this.play(e, w, prey, turn, dt, now);
    if (w.mode === 'bat' && prey) {
      const dx = prey.shownP.x - p.x;
      const dy = prey.shownP.y - p.y;
      body.setLinvel({ x: 0, y: 0, z: v.z }, true);
      if (Math.hypot(dx, dy) > 3.4 + this.footprint(prey)) {
        const at = this.beside(prey);
        Object.assign(w, { mode: 'walk', until: now + 6000, x: at.x, y: at.y });
        this.pose(e, STAND);
        return;
      }
      if (turn(Math.atan2(dy, dx), 6) > 0.35 || now < w.batAt) return;
      w.batAt = now + 800 + Math.random() * 900;
      if (++w.bats > 9) return this.settleCat(e, SIT, 5000);
      // Pat.
      this.claim(prey);
      const out = this.outward(prey);
      const hard = 11 + w.bats * 1.6;
      prey.battedAt = now;
      prey.body.wakeUp();
      prey.body.setLinvel({ x: out.x * hard, y: out.y * hard, z: 2 }, true);
      prey.body.setAngvel({ x: -out.y * 1.5, y: out.x * 1.5, z: (Math.random() - 0.5) * 3 }, true);
      this.knock(prey, 12);
      return;
    }

    if (prey?.model.ice) {
      const at = this.outward(prey).multiplyScalar(-REACH).add(prey.shownP);
      w.x = at.x;
      w.y = at.y;
    }
    const dx = w.x - p.x;
    const dy = w.y - p.y;
    const far = Math.hypot(dx, dy);
    if (far < 0.7 && w.mode === 'walk') {
      if (w.puddle || prey?.model.ice) {
        Object.assign(w, { mode: 'lap', until: now + 6000 });
        this.pose(e, EAT);
      } else if (prey && edible(prey.rec.kind)) {
        Object.assign(w, { mode: 'eat', until: now + 2200 + prey.model.radius * 1500 });
        this.pose(e, EAT);
      } else if (prey) {
        Object.assign(w, { mode: 'bat', until: now + 14_000, batAt: now + 900 });
        this.pose(e, BAT);
      } else this.settleCat(e, w.then, (w.then === LOAF ? 14_000 : 5000) + Math.random() * 9000);
      return;
    }
    if (w.mode === 'leave') {
      const off = turn(Math.atan2(dy, dx), 11);
      const speed = 16 * Math.max(0, Math.cos(off));
      const vx = Math.cos(w.yaw), vy = Math.sin(w.yaw);
      // Look a stride ahead, so the hind paws push off before the edge.
      if (off < 0.4 && (now > w.until || !this.overTable({ x: p.x + 2 * vx, y: p.y + 2 * vy }))) {
        w.until = now + 1000;
        return this.leap(e, new THREE.Vector3(vx * 22, vy * 22, 22), now);
      }
      body.setLinvel({ x: vx * speed, y: vy * speed, z: v.z }, true);
      return;
    }
    const drunk = drunkOf(e.rec.fill);
    const weave = Math.sin(now / 420 + w.since) * drunk * Math.min(1, far / 4);
    const wired = wiredOf(e.rec.fill);
    const off = turn(Math.atan2(dy, dx) + weave, 5 + wired * 7);
    const speed = (now < w.calmAt ? 14 : prey?.rec.kind === 'fish' ? 12 : 5 - drunk * 1.5 + wired * 12) * Math.max(0.1, Math.cos(Math.min(off, 1.5)));
    const shove = this.elbowRoom(e, speed);
    body.setLinvel({ x: Math.cos(w.yaw) * speed + shove.x, y: Math.sin(w.yaw) * speed + shove.y, z: v.z }, true);
  }

  /** Somebody else's cat, sitting by a fire or a fish as if it weren't there?
   * Then their window's covered up, and nobody is home. (Two looks at it: it
   * takes a moment to hear that it's off.) */
  private unminded(e: Prop, now: number): boolean {
    const p = e.shownP;
    const odd = e.rec.state === RESTING && (!!this.fireNear(p.x, p.y) || this.snubbed(e));
    if (!odd) this.ignoring.delete(e);
    else if (!this.ignoring.has(e)) this.ignoring.set(e, now);
    if (!odd || now - this.ignoring.get(e)! < 1500) return false;
    this.ignoring.delete(e);
    return true;
  }

  /** A fish going begging, and this the nearest cat. If any cat is up and
   * about, it may be on its way there. */
  private snubbed(e: Prop): boolean {
    const all = [...this.entities.values()];
    const cats = all.filter((c) => c.whim);
    if (cats.some((c) => c.rec.state !== RESTING)) return false;
    const far = (c: Prop, o: Prop) => c.shownP.distanceTo(o.shownP);
    return all.some((o) => o.rec.kind === 'fish' && o.rec.state === RESTING && o.shownP.z > 0 && !this.hot(o.shownP.x, o.shownP.y)
      && !useRealism.getState().fires[o.rec.id] && cats.every((c) => far(e, o) <= far(c, o)));
  }

  /** Check sleeping cats and melting ice without keeping the animation loop alive. */
  private checkIdleProps = (): void => {
    const now = performance.now();
    for (const e of this.entities.values()) {
      if (document.hidden) continue;
      if (e.model.ice && e.rec.wear < 1 && (this.mine(e) || now - e.heard > 18000) && now - (e.meltAt ?? 0) > 1900) this.wake(1);
      if (!e.whim) continue;
      if (this.mine(e)) {
        if (now > e.whim.until) this.wake();
      } else if (this.unminded(e, now) || (e.rec.state === RESTING && now - e.heard > 45_000 + Math.random() * 20_000)) {
        // Whoever was minding it has gone, or isn't looking.
        this.claim(e);
        this.wake();
      }
      const drunk = drunkOf(e.rec.fill);
      if (wiredOf(e.rec.fill) > 0.3) this.wake(1300);
      if (drunk > 0.3 && Math.random() < 0.08) play('hic', 0.8, this.pan(e.shownP.x, e.shownP.y));
      if (drunk > 0.3 && poseOf(e.rec.wear) !== LOAF) this.wake(1300);
      // A flick of the tail.
      if (poseOf(e.rec.wear) !== LOAF && Math.random() < 0.25) this.wake(1300);
    }
  };

  // --- (╯°□°)╯︵ ┻━┻ ----------------------------------------------------------

  private flip(mine: boolean): void {
    const now = performance.now();
    if (this.flippedUntil) return;
    if (mine && [...this.entities.values()].some(e => e.whim && e.rec.state !== HELD && e.shownP.z > 0 && this.overTable(e.shownP))) actions.unlock('flip');
    this.flippedUntil = now + GONE_MS;
    if (this.hold) this.letGo(false);
    this.ground.setEnabled(false);
    for (const o of this.tabletop) o.visible = false;
    this.fluid?.clear();
    this.drops = [];
    this.flares = [];
    play('boom', 0.7);
    for (const e of this.entities.values()) {
      e.stood = null;
      if (e.whim) play('meow', 1, this.pan(e.shownP.x, e.shownP.y), e.rec.id);
      if (!mine || dieOf(e.rec.id)) continue;
      this.claim(e);
      e.body.wakeUp();
      const s = (k: number) => (Math.random() - 0.5) * k;
      const v = this.away.clone().multiplyScalar(14 + Math.random() * 26).addScaledVector(this.right, s(34));
      if (e.whim) {
        // Push off in the direction it's facing as the board rises beneath it.
        const yaw = e.whim.yaw;
        Object.assign(e.whim, { mode: 'leave', prey: null, puddle: null });
        this.leap(e, v.multiplyScalar(0.55).add(new THREE.Vector3(12 * Math.cos(yaw), 12 * Math.sin(yaw), 30)), now);
        continue;
      }
      e.body.setLinvel({ x: v.x, y: v.y, z: 34 + Math.random() * 22 }, true);
      e.body.setAngvel({ x: s(26), y: s(26), z: s(26) }, true);
      this.publish(e, MOVING, now);
    }
    this.wake(GONE_MS + 1200);
  }

  private tableBack(): void {
    this.flippedUntil = 0;
    this.ground.setEnabled(true);
    for (const o of this.tabletop) o.visible = true;
    play('boom', 1);
  }

  private stepFluid(now: number): void {
    if (!this.fluid) return;
    const walls: [number, number, number][] = [];
    const mops: [number, number, number, number][] = [];
    let wiping = false;
    for (const e of this.entities.values()) {
      const { x, y, z } = e.shownP;
      if (e.model.vessel && Math.abs(z - e.model.half) < 0.12) walls.push([x * 100, -y * 100, (e.model.vessel.foot ?? e.model.vessel.r) * 92]);
      const { cloth } = e.model;
      if (cloth && cloth.touching > 0.06) {
        mops.push([cloth.touch.x * 100, -cloth.touch.y * 100, 52 * Math.sqrt(cloth.area * Math.min(1, cloth.touching * 1.5)), 1 - (2 / 3) * Math.min(1, cloth.soaked * 1.25)]);
        wiping ||= e.rec.state !== RESTING || now < e.soakingUntil;
      }
    }
    // A tongue takes up what it touches.
    for (const e of this.entities.values()) {
      if (!e.whim || poseOf(e.rec.wear) !== EAT || e.rec.state === HELD || this.eating(e)) continue;
      const m = this.muzzle(e);
      mops.push([m.x * 100, -m.y * 100, 60, 1]);
      wiping = true;
    }
    this.fluid.setFizz(now, this.puddles.flatMap((s) => {
      const left = 1 - (now - s.fizzAt) / SPILL_FIZZ_MS;
      return left > 0 ? [[s.x, s.y, 420, left] as const] : [];
    }));
    if (this.fluid.fizzing) this.busyUntil = Math.max(this.busyUntil, now + 100);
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
    engineHooks.drawn?.();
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
    this.shards.clear();
    this.fluid?.dispose();
    this.fire?.dispose();
    this.scene.environment?.dispose();
    this.contacts.free();
    this.world.free();
    this.r.dispose();
  }
}
