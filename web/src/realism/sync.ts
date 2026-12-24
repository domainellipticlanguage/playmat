/**
 * Realism mode: shared state and the wire.
 *
 * This is a toy bolted onto the side of the table, and it is kept that way on
 * purpose: none of it is game state. Everything travels as opaque `fx` events
 * on the ephemeral channel, the server stores nothing, and whoever is already
 * at the table tells newcomers what's on it. If everyone leaves, so does the
 * beer (apart from a copy in this tab, so a refresh doesn't clear the table).
 *
 * What's synced, and why it's cheap:
 * - Props: whoever touched one last simulates it and sends its pose ~10×/s
 *   while it moves. At rest it costs nothing. Everyone else just follows.
 * - Spills: nothing. Each glass pours what its owner says has gone from it, so
 *   each client runs its own fluid and sees much the same puddle.
 * - Wet cards: one flag per card, sent once, by whoever spilled — puddles
 *   differ slightly between screens, and "your card is soaked" shouldn't.
 * - Whoever was cut off, or had the window covered up, asks what they missed
 *   and is told, spills included. And now and then, once it's quiet, someone
 *   says what they make of it all in one number, so that a lost message is
 *   noticed (see `sumOf`).
 */
import { create } from 'zustand';
import { available, eraseSaved, feats, hasLegacyPong, joinParty, skipAhead, startOver, union, useEarned, useParty, useOmniscience, type Feat, type Party } from '../achievements';
import { useGame } from '../store';
import { fxHooks, sendEphemeral } from '../connection';
import * as actions from '../actions';
import { seatAngle, TABLE } from '../view';
import { nextBall } from './billiards';
import { servingFill, validBlend, type Blend, MAX_PROPS, PROPS } from './catalog';

export type Mode = 'off' | 'on';

/** Moving freely / come to rest / in somebody's hand. */
export const MOVING = 0;
export const RESTING = 1;
export const HELD = 2;

/** One prop, in physics units (100 table units; z up, y away from seat 0). */
export interface PropRec {
  id: string;
  kind: string;
  /** Number of times it has changed hands; the highest claim owns it. */
  claim: number;
  /** Update number within a claim. */
  n: number;
  /** Tab that simulates it. */
  by: string;
  state: number;
  fill: number;
  /** Smokeables: how used up. Open cups: mixer fraction. Spritzers: jet elevation. Knives: 0 open, 1 folded. Molotov: 1 in flight. */
  wear: number;
  /** Lighter case. Absent when intact, 1 scored, 2 pierced, 3 jet alight, 4 and
   * up burning or burnt (see `shrivelled`). A bong: how much of its bowl has been
   * smoked, 0…1. Molotov: paper consumed before the current flame, 0…1. */
  damage?: number;
  /** Gin fraction in a cup, or fraction of a worm's capacity filled with gin. */
  gin?: number;
  /** Open vessel contents after catching a pour. */
  contents?: Blend;
  /** Direction of an upright spill since the last pose update. */
  splashAngle?: number;
  /** Snack on a knife, [prop id, blade slot]. */
  skewer?: [string, number];
  p: [number, number, number];
  q: [number, number, number, number];
  v: [number, number, number];
}

/** A knife cut: flat [x, y, x, y, …] in table units, or on a card, from its
 * top left corner. */
export interface Cut {
  /** The card it's in, and which side of it. */
  on?: string;
  side?: string;
  id: string;
  pts: number[];
  /** When it was made, by the table's clock (see `tick`). */
  n: number;
}

/** When each mishap befell a card (0/absent = it hasn't). */
export interface Stain {
  wet?: number;
  /** Wet with something that burns: how blue. 0 or absent, and it's fireproof. */
  booze?: number;
  /** Was wet, and a flame has dried it: it'll burn again, but never lie flat. */
  parched?: boolean;
  dust?: number;
  burnt?: number;
}

/** Marks on the table that a napkin can wipe away. */
export interface Ring {
  x: number;
  y: number;
  r: number;
  /** How long it stood there, 0…1. */
  wet: number;
  ash?: number;
  /** Card-local center and rotation when a sleeve caught some of the ring. */
  on?: string;
  side?: string;
  angle?: number;
  segments?: number[];
}

/** Where the table (or a mat) got burned, in table units; or a card, from its
 * top left corner. */
export interface Scorch {
  /** The card it's in, and which side of it. */
  on?: string;
  side?: string;
  id: string;
  /** By something that lay there and burned, a spill, or an explosion. */
  kind: 'burn' | 'flash' | 'blast';
  x: number;
  y: number;
  w: number;
  h: number;
  /** How badly, 0…1. It's sent again, under the same id, as that gets worse. */
  heat: number;
  /** When, by the table's clock. It fades with age, on each screen by itself
   * (though not from a card: that's for mopping up to put right). */
  n: number;
}

type TableSpell = ReturnType<typeof useOmniscience.getState>;
type Msg =
  /** What have I missed? (`spills`: those too.) */
  | { k: 'hello'; spills?: boolean }
  /** What I make of it all, boiled down to one number. */
  | { k: 'sum'; sum: number }
  | { k: 'party'; personal: Feat[]; party: Party }
  | { k: 'omniscience'; spell: TableSpell }
  | { k: 'mode'; mode: Mode; ts: number }
  | { k: 'props'; p: unknown[][] }
  | { k: 'gone'; ids: string[] }
  | { k: 'puff'; id: string }
  | { k: 'clack'; id: string; power: number; rack: boolean }
  | { k: 'fire'; ids: string[]; n: number }
  | { k: 'out'; ids: string[]; n: number }
  | { k: 'cut'; cut: Cut }
  | { k: 'scorch'; s: Scorch }
  | { k: 'stain'; what: 'wet' | 'dust' | 'clean' | 'parch'; guids: string[]; booze?: number[]; n: number }
  | { k: 'ash'; x: number; y: number; amount: number; n: number }
  | { k: 'dry'; n: number }
  | { k: 'flip' }
  | { k: 'blast'; at: number[][]; cocktail?: boolean }
  | { k: 'fling'; fling: Fling }
  | { k: 'full'; spell?: TableSpell; mode: Mode; ts: number; p: unknown[][]; gone: string[]; cuts: Cut[]; scorches: Scorch[]; dried: number; facts: [string, number, number, number][]; rings: Ring[];
      /** Who asked, if they also wanted to know what's been spilled. */
      to?: string; spills?: Spills };

/** What's lying on the table, for someone who wasn't there to see it spill. */
export interface Spills {
  /** Every wet spot, packed (see fluid.ts). */
  wet: string;
  /** Where it was spilled: x, y, proof, how much, spirit, gin fraction. */
  from: number[][];
}

export interface Fling {
  guids: string[];
  /** Distance covered (table units); cards end at their committed position. */
  dx: number;
  dy: number;
  ms: number;
  spin: number;
}

/** Over the top, or off the table. */
export type Shot = 'lob' | 'bounce';

/** For the menu of a thing you might shoot: pull it back like a slingshot. */
export function aimItems(kind: 'pong' | 'coin'): { label: string; action: () => void }[] {
  const { aim, mode, unavailable } = useRealism.getState();
  if (mode !== 'on' || unavailable) return [];
  return (['lob', 'bounce'] as const).map((how) => ({
    label: `${aim[kind] === how ? '✓' : '🎯'} Pull back to ${how} it`,
    action: () => useRealism.setState((s) => ({ aim: { ...s.aim, [kind]: s.aim[kind] === how ? undefined : how } })),
  }));
}

/** This tab. Not the player id: a seat can be open in two tabs. */
export const TAB = Math.random().toString(36).slice(2, 8);
export const newId = () => Math.random().toString(36).slice(2, 9);

interface RealismStore {
  /** How I shoot these when I drag them, if I do, by kind of prop. Local. */
  aim: Partial<Record<string, Shot>>;
  mode: Mode;
  modeTs: number;
  /** I have a knife in my hand. Local. */
  knifeOut: boolean;
  cuts: Cut[];
  scorches: Scorch[];
  rings: Ring[];
  stains: Record<string, Stain>;
  /** What's alight (prop ids and card guids), and since when. How far it has
   * burned follows from that, so only the lighting and the dousing are sent. */
  fires: Record<string, number>;
  /** Set when this machine couldn't keep up or has no WebGL: props hidden. */
  unavailable: string | null;
  /** The engine is up, and drawing the dice. */
  drawing: boolean;
}

export const useRealism = create<RealismStore>(() => ({
  aim: {},
  mode: 'off',
  modeTs: 0,
  knifeOut: false,
  cuts: [],
  scorches: [],
  rings: [],
  stains: {},
  fires: {},
  unavailable: null,
  drawing: false,
}));

/** Every prop on the table. Read by the engine each frame, so not in React. */
export const props = new Map<string, PropRec>();
let gone = new Set<string>();

/** The engine, when it's running, listens here. */
export const engineHooks: {
  props?: (ids: string[]) => void;
  ice?: (id: string) => void;
  gone?: (ids: string[]) => void;
  /** Throw a die of the game's, at a velocity in table units/s. */
  throwDie?: (guid: string, vx: number, vy: number, sides?: number) => void;
  puff?: (id: string) => void;
  clack?: (id: string, power: number, rack: boolean) => void;
  dry?: () => void;
  /** What's been spilled, as I see it; null if I can't say. */
  spills?: () => Promise<Spills | null>;
  spilled?: (s: Spills) => void;
  flip?: (mine: boolean) => void;
  blast?: (at: number[][], mine: boolean, cocktail?: boolean) => void;
  /** There's a new picture of it all, for as long as this takes. */
  drawn?: () => void;
  fling?: (f: Fling, mine: boolean) => void;
} = {};

const seated = () => useGame.getState().session?.seat != null;
const myId = () => useGame.getState().session?.playerId ?? '';

function send(m: Msg): void {
  if (!useGame.getState().session) return;
  // Spectators may ask what's on the table, and nothing else.
  if (!seated() && m.k !== 'hello') return;
  sendEphemeral({ t: 'fx', by: myId(), m: { ...m, tab: TAB }, ts: Date.now() });
  if (m.k !== 'hello' && m.k !== 'sum' && m.k !== 'puff' && (m.k !== 'props' || m.p.some(settles))) stirred = Date.now();
  save();
}

// --- what's become of things ------------------------------------------------
//
// Cards get wet and are wiped, things catch fire and go out, and not everybody
// is there to see it. So each such fact is kept with when it came about, good
// riddance included, and whoever's is newer is right. "When" is a clock of the
// table's own: never earlier than anything it has heard of, and no two tabs'
// alike.

let clock = 0;
const tabNo = [...TAB].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 0);
const tick = (): number => (clock = Math.max(clock + 1, Math.floor(Date.now() / 100))) * 1000 + tabNo;
const heard = (n: unknown): number => {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1e15) return tick();
  clock = Math.max(clock, Math.floor(n / 1000));
  return n;
};

/** By `wet:`, `dust:`, `burnt:` or `fire:` and whose it is: when, and what (0:
 * not any more; wet counts up from 1 by how well it would burn). */
const facts = new Map<string, [n: number, what: number]>();
/** When it was all last mopped up: nothing from before that counts. */
let dried = 0;

/** Take these as read, where they're news. */
function learn(news: [key: string, n: number, what: number, ago?: number][]): void {
  const fresh = news.filter(([key, n, what]) => {
    if (n <= dried || n <= (facts.get(key)?.[0] ?? -1)) return false;
    facts.set(key, [n, what]);
    return true;
  });
  if (!fresh.length) return;
  useRealism.setState((s) => {
    const stains = { ...s.stains };
    const fires = { ...s.fires };
    for (const [key, , what, ago = 0] of fresh) {
      const i = key.indexOf(':');
      const [kind, id] = [key.slice(0, i), key.slice(i + 1)];
      const since = Date.now() - ago;
      if (kind === 'fire') {
        if (what) fires[id] ??= since;
        else delete fires[id];
        continue;
      }
      const { [kind as 'wet' | 'dust' | 'burnt']: _, ...rest } = stains[id] ?? {};
      if (kind === 'wet') {
        delete rest.booze;
        delete rest.parched;
      }
      const now: Stain = !what ? rest : { ...rest, [kind]: since, ...(kind === 'wet' && (what < 1 ? { parched: true } : { booze: Math.min(1, what - 1) })) };
      if (Object.keys(now).length) stains[id] = now;
      else delete stains[id];
    }
    return { stains, fires };
  });
}

/** All mopped up, as of `n`. */
function dry(n: number): void {
  if (n <= dried) return;
  dried = n;
  const gone = (key: string, id: string) => (facts.get(`${key}:${id}`)?.[0] ?? 0) <= n;
  useRealism.setState((s) => ({
    rings: [],
    cuts: s.cuts.filter((c) => c.n > n),
    scorches: s.scorches.filter((c) => c.n > n),
    fires: Object.fromEntries(Object.entries(s.fires).filter(([id]) => !gone('fire', id))),
    stains: Object.fromEntries(Object.entries(s.stains).filter(([g]) => !['wet', 'dust', 'burnt'].every((k) => gone(k, g)))),
  }));
  for (const [key, [at]] of facts) if (at <= n) facts.delete(key);
  engineHooks.dry?.();
}

// --- props ----------------------------------------------------------------

const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function pack(r: PropRec): unknown[] {
  const extra = r.contents ?? r.damage ?? (r.gin && r3(r.gin));
  const tail = r.skewer ?? (r.splashAngle != null ? [extra ?? 0, r3(r.splashAngle)] : extra ? [extra] : []);
  return [r.id, r.kind, r.by, r.claim, r.n, r.state, r3(r.fill), ...r.p.map(r2), ...r.q.map(r3), ...r.v.map(r2), r3(r.wear), ...tail];
}

function unpack(a: unknown): PropRec | null {
  if (!Array.isArray(a) || (a.length < 18 || a.length > 20)) return null;
  const [id, kind, by, ...n] = a;
  if (typeof id !== 'string' || typeof by !== 'string' || typeof kind !== 'string' || !Object.hasOwn(PROPS, kind)) return null;
  let skewer: PropRec['skewer'];
  let contents: Blend | undefined;
  let splashAngle: number | undefined;
  if (n.length === 17 && PROPS[kind].liquid) {
    if (!Number.isFinite(n[16]) || Math.abs(n[16]) > r3(Math.PI)) return null;
    splashAngle = n.pop();
    if (n[15] === 0) n.pop();
  }
  if (n.length === 16 && validBlend(n[15])) {
    if (!PROPS[kind].liquid || kind === 'bong') return null;
    contents = n.pop();
  } else if (n.length === 17) {
    const [knife, slot] = n.splice(15);
    if ((kind !== 'marshmallow' && kind !== 'sausage') || typeof knife !== 'string' || !knife || (slot !== 0 && slot !== 1)) return null;
    skewer = [knife, slot];
  }
  // One NaN would take down the whole physics world.
  if (!n.every((x) => Number.isFinite(x) && Math.abs(x) < 1e9)) return null;
  const tracksGin = kind === 'worm' || (kind !== 'bong' && !!PROPS[kind].liquid);
  if (n.length === 16) {
    const ok = kind === 'bong' || kind === 'molotov' || tracksGin ? n[15] > 0 && n[15] <= 1 : kind === 'lighter' && ([1, 2, 3].includes(n[15]) || (n[15] >= 4 && n[15] < 6));
    if (!ok) return null;
  }
  const len = Math.hypot(n[7], n[8], n[9], n[10]);
  if (len < 0.1) return null;
  return {
    id, kind, by, claim: n[0], n: n[1], state: n[2], fill: Math.min(1, Math.max(0, n[3])),
    p: [n[4], n[5], n[6]],
    q: [n[7] / len, n[8] / len, n[9] / len, n[10] / len],
    v: [n[11], n[12], n[13]],
    wear: Math.min(1, Math.max(0, n[14])),
    ...(tracksGin ? { gin: contents?.gin ?? n[15], contents, splashAngle } : { damage: n[15] }), skewer,
  };
}

const newer = (a: PropRec, b: PropRec | undefined) =>
  !b || a.claim > b.claim || (a.claim === b.claim && (a.by === b.by ? a.n > b.n : a.by > b.by));

function takeProps(list: unknown): void {
  if (!Array.isArray(list)) return;
  const changed: string[] = [];
  for (const raw of list.slice(0, MAX_PROPS * 2)) {
    const rec = unpack(raw);
    if (!rec || gone.has(rec.id) || !newer(rec, props.get(rec.id))) continue;
    props.set(rec.id, rec);
    changed.push(rec.id);
  }
  if (changed.length) engineHooks.props?.(changed);
}

export function sendProps(recs: PropRec[]): void {
  if (recs.length) send({ k: 'props', p: recs.map(pack) });
}

/**
 * Put a new prop on the table at a table position, dropped from just above —
 * or thrown, given a velocity (table units/s).
 */
export function spawn(kind: string, at: { x: number; y: number }, throwing = { x: 0, y: 0 }): void {
  if (!seated() || !available(kind)) return;
  if (props.size >= MAX_PROPS) removeProps([props.keys().next().value!]);
  // Face the award plaque toward the player placing the stein.
  const turn = kind === 'honors' || kind === 'billiard' ? -seatAngle(useGame.getState().session?.seat) * Math.PI / 180 : Math.random() * Math.PI * 2;
  const rec: PropRec = {
    id: newId(), kind, claim: 1, n: 1, by: TAB, state: MOVING, fill: PROPS[kind].group === 'pet' ? 0.5 : servingFill(kind), wear: kind === 'billiard' ? nextBall(props.values()) / 15 : 0,
    p: [at.x / 100, -at.y / 100, 4.5],
    q: [0, 0, Math.sin(turn / 2), Math.cos(turn / 2)],
    v: [throwing.x / 100, -throwing.y / 100, 0],
  };
  props.set(rec.id, rec);
  engineHooks.props?.([rec.id]);
  sendProps([rec]);
  if (kind === 'water') engineHooks.ice?.(rec.id);
  for (const goal of ['cellar', 'metalcraft'] as const) {
    const { needs } = feats[goal];
    if (!needs.includes(kind)) continue;
    const here = new Set([...props.values()].filter(p => p.p[2] >= 0 && !onFloor({ x: p.p[0] * 100, y: -p.p[1] * 100 })).map(p => p.kind));
    if (needs.every(k => here.has(k))) actions.unlock(goal);
  }
}

/** Put down what something else has turned into, right where that is. */
export function place(made: Pick<PropRec, 'id' | 'kind' | 'fill' | 'wear' | 'gin' | 'p' | 'q' | 'v'>[], keep?: string): void {
  if (!seated()) return;
  const over = props.size + made.length - MAX_PROPS;
  if (over > 0) removeProps([...props.keys()].filter(id => id !== keep).slice(0, over));
  const recs = made.map((m): PropRec => ({ ...m, claim: 1, n: 2, by: TAB, state: MOVING }));
  for (const r of recs) props.set(r.id, r);
  engineHooks.props?.(recs.map((r) => r.id));
  sendProps(recs);
}

function dropProps(ids: string[]): void {
  for (const id of ids) {
    props.delete(id);
    gone.add(id);
  }
  engineHooks.gone?.(ids);
}

export function removeProps(ids: string[]): void {
  if (!ids.length) return;
  dropProps(ids);
  send({ k: 'gone', ids });
}

// A game die in motion is a prop under an id that says whose body it is. It
// stays a game die throughout: the prop only lasts until it has landed.
export const dieProp = (guid: string): string => `die~${guid}~${newId()}`;
export const dieOf = (propId: string): string | null => (propId.startsWith('die~') ? propId.split('~')[1] : null);

/** Roll a die on the table: really, if there's an engine to roll it. */
export function rollDieFor(guid: string, sides: number): void {
  if (!engineHooks.throwDie) return actions.rollTableDie(guid, sides);
  const a = Math.random() * Math.PI * 2;
  engineHooks.throwDie(guid, Math.cos(a) * 900, Math.sin(a) * 900, sides);
}

export function sendClack(id: string, power: number, rack: boolean): void {
  engineHooks.clack?.(id, power, rack);
  send({ k: 'clack', id, power, rack });
}

/** Somebody took a hit (or flicked the lighter): just for show. */
export function sendPuff(id: string): void {
  engineHooks.puff?.(id);
  send({ k: 'puff', id });
}

/** Lighters went up, here and here. They're gone; everyone sees to their own
 * things being blown about. */
export function sendBlast(ids: string[], at: number[][], cocktail?: boolean): void {
  removeProps(ids);
  const round = at.map((p) => p.map(r2));
  engineHooks.blast?.(round, true, cocktail);
  send({ k: 'blast', at: round, cocktail });
}

// --- table and cards --------------------------------------------------------

/** Anything whose middle is past the edge of the wood is on the floor. */
export const onFloor = (c: { x: number; y: number }): boolean =>
  c.x < 60 || c.y < 60 || c.x > TABLE - 60 || c.y > TABLE - 60;

// Independent of realism mode so a spell cast before the first prop is
// shared with newcomers too. Keep the off timestamp to reject stale replies.
const hasTableState = () => !!(useRealism.getState().modeTs || useOmniscience.getState().n);

function takeSpell(spell?: TableSpell): void {
  if (!spell || typeof spell.enabled !== 'boolean' || !Number.isSafeInteger(spell.n)
    || spell.n > 1e15 || spell.n <= useOmniscience.getState().n) return;
  useOmniscience.setState({ enabled: spell.enabled, n: heard(spell.n) });
}

// Every seat answers independently. Unlike the physics snapshot, each
// answer can bring unique progress and tell us which goals to replay.
function shareParty(): void {
  if (seated()) send({ k: 'party', personal: useEarned.getState(), party: { ...useParty.getState(), legacyPong: hasLegacyPong() } });
}

export function pinGoal(pin: Feat | null): void {
  if (!seated()) return;
  useParty.setState({ pin, n: tick() });
  shareParty();
}

export function shareHint(id: Feat): void {
  if (!seated() || useParty.getState().hints.includes(id)) return;
  useParty.setState(s => ({ hints: union(s.hints, [id]) }));
  shareParty();
}

export function resetAchievements(): void {
  if (!seated()) return;
  startOver(tick());
  shareParty();
  actions.logNote('reset the achievements for this room');
}

export function eraseAchievements(): void {
  eraseSaved();
  shareParty();
}

export function castDearOldMaine(): void {
  if (!seated() || useParty.getState().honors) return;
  useParty.setState({ honors: true });
  shareParty();
  actions.logNote('unlocked the Maine Phase Honors Stein for the table');
}

export function castBasics(): number {
  if (!seated()) return 0;
  const skipped = skipAhead();
  shareParty();
  if (skipped) actions.logNote(`cast Back to Basics: ${skipped} achievements skipped, basic items unlocked`);
  return skipped;
}

export function setOmniscience(enabled: boolean): void {
  if (!seated() || enabled === useOmniscience.getState().enabled) return;
  const spell = { enabled, n: tick() };
  useOmniscience.setState(spell);
  send({ k: 'omniscience', spell });
  actions.logNote(`${enabled ? 'cast' : 'ended'} Omniscience for the whole table`);
}

export function setMode(mode: Mode): void {
  if (!seated() || mode === useRealism.getState().mode) return;
  const ts = Math.max(Date.now(), useRealism.getState().modeTs + 1);
  useRealism.setState({ mode, modeTs: ts });
  send({ k: 'mode', mode, ts });
  actions.logNote(
    mode === 'off' ? 'turned realism mode off' : 'turned on realism mode'
  );
}

/** Scratches are cheap but not free; the oldest wear away past this. */
const MAX_CUT_POINTS = 12_000;

function addCut(cut: Cut): void {
  if (cut.n <= dried) return;
  useRealism.setState((s) => {
    if (s.cuts.some((c) => c.id === cut.id)) return s;
    // In order, so that everyone gives up the same ones.
    const cuts = [...s.cuts, cut].sort((a, b) => a.n - b.n);
    let total = cuts.reduce((n, c) => n + c.pts.length, 0);
    while (total > MAX_CUT_POINTS) total -= cuts.shift()!.pts.length;
    return { cuts };
  });
}

const validCut = (c: Cut | undefined): c is Cut =>
  !!c && typeof c.id === 'string' && Number.isFinite(c.n) && Array.isArray(c.pts) && c.pts.length <= 1000 && c.pts.every((n) => Number.isFinite(n)) &&
  [c.on, c.side].every((s) => s === undefined || typeof s === 'string');

export function carve(pts: number[], on?: { guid: string; side: string }): void {
  if (pts.length < 4) return;
  // Cards are small, and looked at closely.
  const k = on ? 4 : 1;
  const cut: Cut = { id: newId(), n: tick(), pts: pts.map((n) => Math.round(n * k) / k), ...(on && { on: on.guid, side: on.side }) };
  addCut(cut);
  send({ k: 'cut', cut });
}

/** Past this, the oldest go. They aren't dropped for having faded: clocks
 * differ, and then so would what we each make of the table (see `sumOf`). */
const MAX_SCORCHES = 60;

function addScorch(s: Scorch): void {
  if (s.n <= dried) return;
  useRealism.setState((was) => {
    const old = was.scorches.find((o) => o.id === s.id);
    if (old && old.n >= s.n) return was;
    return { scorches: [...was.scorches.filter((o) => o !== old), s].sort((a, b) => a.n - b.n).slice(-MAX_SCORCHES) };
  });
}

const validScorch = (s: Scorch | undefined): s is Scorch =>
  !!s && typeof s.id === 'string' && ['burn', 'flash', 'blast'].includes(s.kind) && [s.x, s.y, s.w, s.h, s.heat, s.n].every(Number.isFinite) &&
  [s.on, s.side].every((v) => v === undefined || typeof v === 'string') && s.w > 0 && s.h > 0 && s.w <= 1000 && s.h <= 1000 && s.heat > 0 && s.heat <= 1;

export function scorch(mark: Omit<Scorch, 'n'>): void {
  if (!seated() || useRealism.getState().mode === 'off') return;
  const s: Scorch = { ...mark, x: Math.round(mark.x), y: Math.round(mark.y), w: Math.round(mark.w), h: Math.round(mark.h), heat: r2(mark.heat), n: tick() };
  addScorch(s);
  send({ k: 'scorch', s });
}

/** When cards last stopped being wet, so that they can be seen to dry. Each
 * screen works it out for itself. */
const driedAt = new Map<string, number>();
export const DRYING_MS = 5000;
useRealism.subscribe((s, was) => {
  if (s.stains === was.stains) return;
  for (const g in was.stains) if (was.stains[g].wet && !s.stains[g]?.wet) driedAt.set(g, Date.now());
});
/** Since when it's been drying out, or 0 if it isn't. */
export function dryingSince(guid: string): number {
  const at = driedAt.get(guid) ?? 0;
  if (Date.now() - at < DRYING_MS) return at;
  driedAt.delete(guid);
  return 0;
}

function applyStain(what: 'wet' | 'dust' | 'clean' | 'parch', guids: string[], n: number, booze: unknown[] = []): void {
  learn(guids.flatMap((g, i): [string, number, number][] => {
    // A napkin gets the wet off. It can't unburn a card.
    if (what === 'clean') return [[`wet:${g}`, n, 0], [`dust:${g}`, n, 0]];
    if (what === 'parch') return [[`wet:${g}`, n, 0.5]];
    const proof = booze[i];
    return [[`${what}:${g}`, n, what === 'wet' && typeof proof === 'number' && proof > 0 ? 1 + Math.min(1, proof) : 1]];
  }));
}

/** Too wet to catch, and not with booze. */
export const fireproof = (s: Stain | undefined): boolean => !!s?.wet && !s.booze && !s.parched;

export function stain(what: 'wet' | 'dust' | 'clean' | 'parch', guids: string[], booze?: number[]): void {
  const { stains, mode } = useRealism.getState();
  if (mode === 'off') return;
  const fresh = guids.filter((g, i) =>
    what === 'clean' ? stains[g]?.wet || stains[g]?.dust
      : what === 'parch' ? fireproof(stains[g])
      // Rum on a wet card makes it flammable, and water on a rummy one puts a stop to that.
      : !stains[g]?.[what] || (what === 'wet' && stains[g].parched) || (what === 'wet' && booze && !!stains[g].booze !== booze[i] > 0));
  if (!fresh.length) return;
  const proofs = booze && fresh.map((g) => booze[guids.indexOf(g)]);
  const n = tick();
  applyStain(what, fresh, n, proofs);
  send({ k: 'stain', what, guids: fresh, n, ...(proofs?.some(Boolean) && { booze: proofs }) });
}

/** Set things alight. */
export function ignite(ids: string[]): void {
  const { fires, mode } = useRealism.getState();
  const fresh = ids.filter((id) => !fires[id]);
  if (mode === 'off' || !fresh.length) return;
  const n = tick();
  learn(fresh.map((id) => [`fire:${id}`, n, 1]));
  send({ k: 'fire', ids: fresh, n });
}

/** Put them out. */
export function douse(ids: string[]): void {
  const lit = ids.filter((id) => useRealism.getState().fires[id]);
  if (!lit.length) return;
  const n = tick();
  learn(lit.map((id) => [`fire:${id}`, n, 0]));
  send({ k: 'out', ids: lit, n });
}

/** Burned right down: everyone sees that for themselves. */
export function burnedOut(ids: string[], cards: string[]): void {
  // Dated from when it was lit, so that they all come to the same.
  const at = (id: string) => (facts.get(`fire:${id}`)?.[0] ?? tick()) + 0.5;
  const burnt = cards.map((g): [string, number, number] => [`burnt:${g}`, at(g), 1]);
  learn([...ids.map((id): [string, number, number] => [`fire:${id}`, at(id), 0]), ...burnt]);
  save();
}

const MAX_RINGS = 60;

export function addRing(ring: Ring): void {
  if (![ring.x, ring.y, ring.r, ring.wet, ring.angle ?? 0].every(Number.isFinite) || ring.r < 4 ||
      ![ring.on, ring.side].every(v => v === undefined || typeof v === 'string') ||
      (ring.segments !== undefined && (!Array.isArray(ring.segments) || ring.segments.length > 72 || !ring.segments.every(Number.isInteger)))) return;
  useRealism.setState((s) =>
    s.rings.some((o) => o.on === ring.on && o.side === ring.side && !!o.ash === !!ring.ash && Math.hypot(o.x - ring.x, o.y - ring.y) < 4) ? s : { rings: [...s.rings, ring].slice(-MAX_RINGS) }
  );
  save();
}

function ashMark(x: number, y: number, amount: number): void {
  if (Number.isFinite(amount) && amount > 0) addRing({ x, y, wet: 0, r: 105, ash: Math.min(1, amount) });
}

export function scatterAsh(x: number, y: number, amount: number): void {
  ashMark(x, y, amount);
  send({ k: 'ash', x, y, amount, n: tick() });
}

/** A napkin went over here. */
export function wipeRings(touches: (ring: Ring) => boolean): boolean {
  const { rings } = useRealism.getState();
  const left = rings.filter((o) => !touches(o));
  if (left.length === rings.length) return false;
  useRealism.setState({ rings: left });
  return true;
}

/** Mop up every puddle, put out every fire, and make every card good as new. */
export function dryEverything(): void {
  const n = tick();
  dry(n);
  send({ k: 'dry', n });
}

/** (╯°□°)╯︵ ┻━┻ Props go flying; the game itself stays as it was. */
export function flipTable(): void {
  if (!seated() || !engineHooks.flip) return;
  useRealism.setState({ rings: [] });
  send({ k: 'flip' });
  engineHooks.flip(true);
  actions.logNote('flipped the table (╯°□°)╯︵ ┻━┻');
}

export function clearTable(): void {
  removeProps([...props.keys()]);
  dryEverything();
}

export function sendFling(fling: Fling): void {
  engineHooks.fling?.(fling, true);
  send({ k: 'fling', fling });
}

// --- joining, refreshing --------------------------------------------------

function everything(): Extract<Msg, { k: 'full' }> {
  const s = useRealism.getState();
  return {
    k: 'full', spell: useOmniscience.getState(), mode: s.mode, ts: s.modeTs, p: [...props.values()].map(pack),
    gone: [...gone].slice(-200), cuts: s.cuts, scorches: s.scorches, rings: s.rings, dried,
    // Clocks differ; how long it's been burning doesn't.
    facts: [...facts].map(([key, [n, what]]) => [key, n, what, key.startsWith('fire:') && what ? Date.now() - (s.fires[key.slice(5)] ?? Date.now()) : 0]),
  };
}

const FACT = /^(wet|dust|burnt|fire):./;

function takeEverything(m: Extract<Msg, { k: 'full' }>): void {
  if (Number.isFinite(m.dried) && m.dried > 0) dry(heard(m.dried));
  if (Array.isArray(m.gone)) {
    const dead = m.gone.filter((id) => typeof id === 'string' && !gone.has(id));
    if (dead.length) dropProps(dead);
  }
  takeProps(m.p);
  for (const c of Array.isArray(m.cuts) ? m.cuts : []) if (validCut(c)) addCut(c);
  for (const c of Array.isArray(m.scorches) ? m.scorches : []) if (validScorch(c)) addScorch(c);
  if (Array.isArray(m.facts)) {
    learn(m.facts.slice(0, 2000).filter((f) => Array.isArray(f) && typeof f[0] === 'string' && FACT.test(f[0]) && f.slice(1).every((x) => Number.isFinite(x)))
      .map(([key, n, what, ago]) => [key, heard(n), what, Math.max(0, ago)]));
  }
  // Those wear off and get wiped without anyone saying so.
  if (m.to === TAB) useRealism.setState({ rings: [] });
  for (const o of Array.isArray(m.rings) ? m.rings.slice(0, MAX_RINGS) : []) if (o) {
    if (o.ash) ashMark(o.x, o.y, o.ash);
    else addRing(o);
  }
  takeSpell(m.spell);
  takeMode(m.mode, m.ts);
}

// --- are we looking at the same table? --------------------------------------
//
// Nothing here is guaranteed to arrive. So once things have gone quiet, someone
// says what they make of it, as one number; anyone who makes it something else
// asks. A table that's quiet and agreed costs one tiny message every so often.

const SUM_MS = 25_000;
/** When something other than a cat last moved, or anything else happened. */
let stirred = 0;
let summed = { at: 0, sum: 0 };
let doubt: ReturnType<typeof setTimeout> | null = null;

/** Cats are never still, and dice are the game's own. */
const settles = (a: unknown[]): boolean => {
  const [id, kind] = a as [string, string];
  return !dieOf(id) && PROPS[kind]?.group !== 'pet';
};

function sumOf(m: Extract<Msg, { k: 'full' }>): number {
  const all = [
    ...m.p.map((a) => (settles(a) ? `${a[0]}/${a[2]}/${a[3]}/${a[4]}` : `${a[0]}`)),
    ...m.facts.map(([key, n]) => `${key}/${n}`),
    ...m.cuts.map((c) => c.id),
    ...(Array.isArray(m.scorches) ? m.scorches : []).map((c) => `${c.id}/${c.n}`),
    `${m.mode}/${m.ts}/${m.dried}`,
    m.spell?.n ? `spell/${m.spell.n}/${m.spell.enabled}` : '',
  ].filter(Boolean).sort().join('|');
  let h = 2166136261;
  for (let i = 0; i < all.length; i++) h = Math.imul(h ^ all.charCodeAt(i), 16777619);
  return h >>> 0;
}

const quiet = (ms: number): boolean => Date.now() - stirred > ms && ![...props.values()].some((r) => r.state !== RESTING && PROPS[r.kind].group !== 'pet' && !dieOf(r.id));

setInterval(() => {
  if (!room || !seated() || !hasTableState() || !quiet(2500)) return;
  const sum = sumOf(everything());
  // Not all at once, and not again if somebody has just said the same.
  if (Date.now() - summed.at < (sum === summed.sum ? SUM_MS + Math.random() * 10_000 : 2000) || Math.random() < 0.4) return;
  summed = { at: Date.now(), sum };
  send({ k: 'sum', sum });
}, 2000);

function compare(sum: number): void {
  const mine = sumOf(everything());
  if (sum === mine) summed = { at: Date.now(), sum };
  if (sum === mine || doubt) return;
  const was = stirred;
  doubt = setTimeout(() => {
    doubt = null;
    if (stirred === was && quiet(500) && sumOf(everything()) !== sum) send({ k: 'hello' });
  }, 800 + Math.random() * 1200);
}

/** Back, or here for the first time: what have I missed? */
let asked = 0;
function ask(): void {
  asked = Date.now();
  send({ k: 'hello', spills: true });
}

async function answer(to: string | null): Promise<void> {
  // Out of sight, the table isn't kept up: I couldn't say what's been spilled.
  const spills = to && !document.hidden ? await engineHooks.spills?.().catch(() => null) : null;
  send({ ...everything(), ...(spills && to && { to, spills }) });
}

// A window that's covered up draws nothing, and so misses what's spilled.
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (room && hiddenAt && Date.now() - hiddenAt > 700 && useRealism.getState().mode === 'on') ask();
});

function takeMode(mode: Mode, ts: number): void {
  if (!['off', 'on'].includes(mode) || !(ts > useRealism.getState().modeTs)) return;
  useRealism.setState({ mode, modeTs: ts });
}

let room = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let replyTimer: ReturnType<typeof setTimeout> | null = null;
let restoreTimer: ReturnType<typeof setTimeout> | null = null;
/** Spills I've been told of, with nothing up yet to show them. */
let waiting: Spills | null = null;
export function takeWaiting(): Spills | null {
  const s = waiting;
  waiting = null;
  return s;
}

const cacheKey = () => `playmat-realism:${room}`;

function save(): void {
  if (saveTimer || !room) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (hasTableState()) sessionStorage.setItem(cacheKey(), JSON.stringify(everything()));
    } catch {
      /* full or blocked: a refresh clears the table, no harm done */
    }
  }, 1000);
}

fxHooks.ready = (roomCode) => {
  if (roomCode !== room) {
    engineHooks.gone?.([...props.keys()]);
    if (saveTimer) clearTimeout(saveTimer);
    if (replyTimer) clearTimeout(replyTimer);
    saveTimer = replyTimer = null;
    props.clear();
    gone = new Set();
    room = roomCode;
    useOmniscience.setState({ enabled: false, n: 0 }, true);
    facts.clear();
    dried = 0;
    waiting = null;
    useRealism.setState({ mode: 'off', modeTs: 0, cuts: [], scorches: [], rings: [], stains: {}, fires: {} });
  }
  ask();
  shareParty();
  // Nobody answered: I'm alone here, so my own copy is the table.
  if (restoreTimer) clearTimeout(restoreTimer);
  restoreTimer = setTimeout(() => {
    restoreTimer = null;
    try {
      const saved = JSON.parse(sessionStorage.getItem(cacheKey()) ?? 'null');
      if (saved) takeEverything(saved);
    } catch {
      /* stale or malformed copy */
    }
  }, 1500);
};

fxHooks.receive = (ev) => {
  const m = ev.m as (Msg & { tab?: string }) | null;
  if (!m || m.tab === TAB) return;
  if (m.k !== 'hello' && m.k !== 'sum' && m.k !== 'puff' && (m.k !== 'props' || (Array.isArray(m.p) && m.p.some((a) => Array.isArray(a) && settles(a))))) stirred = Date.now();
  switch (m.k) {
    case 'party': {
      if (!m.tab || !m.party || !Array.isArray(m.personal)) return;
      if (ev.by === myId()) return;
      const player = useGame.getState().players.find(p => p.playerId === ev.by);
      heard(m.party.n);
      joinParty(ev.by, m.personal, m.party, player?.name ?? 'A player');
      return;
    }
    case 'hello': {
      shareParty();
      // Both just back? Then one of us has to be the one who was here.
      if (m.spills && Date.now() - asked < 2500 && TAB < (m.tab ?? '')) asked = 0;
      // One answer is enough: wait a moment and stand down if a peer is faster.
      if (!hasTableState() || replyTimer) return;
      const to = m.spills && m.tab ? m.tab : null;
      replyTimer = setTimeout(() => {
        replyTimer = null;
        void answer(to);
      }, 50 + Math.random() * 500 + (document.hidden ? 800 : 0));
      return;
    }
    case 'sum':
      compare(m.sum);
      return;
    case 'full': {
      if (replyTimer) clearTimeout(replyTimer);
      if (restoreTimer) clearTimeout(restoreTimer);
      replyTimer = restoreTimer = null;
      takeEverything(m);
      if (m.to === TAB && asked && m.spills && typeof m.spills.wet === 'string' && Array.isArray(m.spills.from)) {
        asked = 0;
        if (engineHooks.spilled) engineHooks.spilled(m.spills);
        else waiting = m.spills;
      }
      // I know something they don't?
      if (seated() && Array.isArray(m.facts) && Array.isArray(m.cuts) && Array.isArray(m.p) && sumOf(everything()) !== sumOf(m)) {
        replyTimer = setTimeout(() => {
          replyTimer = null;
          void answer(null);
        }, 200 + Math.random() * 600);
      }
      break;
    }
    case 'omniscience':
      takeSpell(m.spell);
      break;
    case 'mode':
      takeMode(m.mode, m.ts);
      break;
    case 'props':
      takeProps(m.p);
      break;
    case 'gone':
      if (Array.isArray(m.ids)) dropProps(m.ids);
      break;
    case 'clack':
      if (props.get(m.id)?.kind === 'billiard' && Number.isFinite(m.power) && m.power > 0 && m.power <= 1) engineHooks.clack?.(m.id, m.power, m.rack === true);
      break;
    case 'puff':
      if (typeof m.id === 'string') engineHooks.puff?.(m.id);
      break;
    case 'cut':
      if (validCut(m.cut)) addCut(m.cut);
      break;
    case 'scorch':
      if (validScorch(m.s)) {
        heard(m.s.n);
        addScorch(m.s);
      }
      break;
    case 'stain':
      if (Array.isArray(m.guids) && ['wet', 'dust', 'clean', 'parch'].includes(m.what)) applyStain(m.what, m.guids, heard(m.n), Array.isArray(m.booze) ? m.booze : []);
      break;
    case 'fire':
    case 'out': {
      const ids = Array.isArray(m.ids) ? m.ids.filter((id) => typeof id === 'string').slice(0, 200) : [];
      const n = heard(m.n);
      learn(ids.map((id) => [`fire:${id}`, n, m.k === 'fire' ? 1 : 0]));
      break;
    }
    case 'ash':
      if (heard(m.n) > dried) ashMark(m.x, m.y, m.amount);
      break;
    case 'dry':
      dry(heard(m.n));
      break;
    case 'flip':
      useRealism.setState({ rings: [] });
      engineHooks.flip?.(false);
      break;
    case 'blast':
      if (Array.isArray(m.at) && m.at.length && m.at.length <= MAX_PROPS && m.at.every((p) => Array.isArray(p) && p.length === 3 && p.every((n) => Number.isFinite(n) && Math.abs(n) < 1000))) engineHooks.blast?.(m.at, false, m.cocktail === true);
      break;
    case 'fling':
      if (Array.isArray(m.fling?.guids)) engineHooks.fling?.(m.fling, false);
      break;
  }
  save();
};
