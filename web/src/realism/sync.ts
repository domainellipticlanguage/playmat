/**
 * Realistic mode: shared state and the wire.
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
 * - Spills: nothing. Pouring follows from a glass's tilt and fill level, so
 *   each client runs its own fluid and sees much the same puddle.
 * - Wet cards: one flag per card, sent once, by whoever spilled — puddles
 *   differ slightly between screens, and "your card is soaked" shouldn't.
 */
import { create } from 'zustand';
import { useGame } from '../store';
import { fxHooks, sendEphemeral } from '../connection';
import * as actions from '../actions';
import { TABLE } from '../view';
import { MAX_PROPS, PROPS } from './catalog';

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
  /** Smokeables: how used up (a bong: how dirty), 0…1. */
  wear: number;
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
}

/** When each mishap befell a card (0/absent = it hasn't). */
export interface Stain {
  wet?: number;
  /** Wet with something that burns: how blue. 0 or absent, and it's fireproof. */
  booze?: number;
  dust?: number;
  burnt?: number;
}

/** Where a cold glass stood. Everyone works these out from the glasses; they're
 * only ever sent to someone arriving. */
export interface Ring {
  x: number;
  y: number;
  r: number;
  /** How long it stood there, 0…1. */
  wet: number;
}

type Msg =
  | { k: 'hello' }
  | { k: 'mode'; mode: Mode; ts: number }
  | { k: 'props'; p: unknown[][] }
  | { k: 'gone'; ids: string[] }
  | { k: 'puff'; id: string }
  | { k: 'fire'; ids: string[] }
  | { k: 'out'; ids: string[] }
  | { k: 'cut'; cut: Cut }
  | { k: 'stain'; what: 'wet' | 'dust' | 'clean'; guids: string[]; booze?: number[] }
  | { k: 'dry' }
  | { k: 'flip' }
  | { k: 'blast'; at: number[][] }
  | { k: 'fling'; fling: Fling }
  | { k: 'full'; mode: Mode; ts: number; p: unknown[][]; gone: string[]; cuts: Cut[]; stains: Record<string, Stain>; fires: Record<string, number>; rings: Ring[] };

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
  gone?: (ids: string[]) => void;
  /** Throw a die of the game's, at a velocity in table units/s. */
  throwDie?: (guid: string, vx: number, vy: number, sides?: number) => void;
  puff?: (id: string) => void;
  dry?: () => void;
  flip?: (mine: boolean) => void;
  blast?: (at: number[][], mine: boolean) => void;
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
  save();
}

// --- props ----------------------------------------------------------------

const r2 = (x: number) => Math.round(x * 100) / 100;
const r3 = (x: number) => Math.round(x * 1000) / 1000;

function pack(r: PropRec): unknown[] {
  return [r.id, r.kind, r.by, r.claim, r.n, r.state, r3(r.fill), ...r.p.map(r2), ...r.q.map(r3), ...r.v.map(r2), r3(r.wear)];
}

function unpack(a: unknown): PropRec | null {
  if (!Array.isArray(a) || a.length !== 18) return null;
  const [id, kind, by, ...n] = a;
  if (typeof id !== 'string' || typeof by !== 'string' || typeof kind !== 'string' || !Object.hasOwn(PROPS, kind)) return null;
  // One NaN would take down the whole physics world.
  if (!n.every((x) => Number.isFinite(x) && Math.abs(x) < 1e9)) return null;
  const len = Math.hypot(n[7], n[8], n[9], n[10]);
  if (len < 0.1) return null;
  return {
    id, kind, by, claim: n[0], n: n[1], state: n[2], fill: Math.min(1, Math.max(0, n[3])),
    p: [n[4], n[5], n[6]],
    q: [n[7] / len, n[8] / len, n[9] / len, n[10] / len],
    v: [n[11], n[12], n[13]],
    wear: Math.min(1, Math.max(0, n[14])),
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
  if (!seated()) return;
  if (props.size >= MAX_PROPS) removeProps([props.keys().next().value!]);
  const turn = Math.random() * Math.PI * 2;
  const rec: PropRec = {
    id: newId(), kind, claim: 1, n: 1, by: TAB, state: MOVING, fill: PROPS[kind].group === 'pet' ? 0.5 : 1, wear: 0,
    p: [at.x / 100, -at.y / 100, 4.5],
    q: [0, 0, Math.sin(turn / 2), Math.cos(turn / 2)],
    v: [throwing.x / 100, -throwing.y / 100, 0],
  };
  props.set(rec.id, rec);
  engineHooks.props?.([rec.id]);
  sendProps([rec]);
}

/** Put down what something else has turned into, right where that is. */
export function place(made: Pick<PropRec, 'id' | 'kind' | 'fill' | 'wear' | 'p' | 'q' | 'v'>[]): void {
  if (!seated()) return;
  const over = props.size + made.length - MAX_PROPS;
  if (over > 0) removeProps([...props.keys()].slice(0, over));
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

/** Somebody took a hit (or flicked the lighter): just for show. */
export function sendPuff(id: string): void {
  engineHooks.puff?.(id);
  send({ k: 'puff', id });
}

/** Lighters went up, here and here. They're gone; everyone sees to their own
 * things being blown about. */
export function sendBlast(ids: string[], at: number[][]): void {
  removeProps(ids);
  const round = at.map((p) => p.map(r2));
  engineHooks.blast?.(round, true);
  send({ k: 'blast', at: round });
}

// --- table and cards --------------------------------------------------------

/** Anything whose middle is past the edge of the wood is on the floor. */
export const onFloor = (c: { x: number; y: number }): boolean =>
  c.x < 60 || c.y < 60 || c.x > TABLE - 60 || c.y > TABLE - 60;

export function setMode(mode: Mode): void {
  if (!seated() || mode === useRealism.getState().mode) return;
  const ts = Math.max(Date.now(), useRealism.getState().modeTs + 1);
  useRealism.setState({ mode, modeTs: ts });
  send({ k: 'mode', mode, ts });
  actions.logNote(
    mode === 'off' ? 'turned realistic mode off' : 'turned on realistic mode'
  );
}

/** Scratches are cheap but not free; the oldest wear away past this. */
const MAX_CUT_POINTS = 12_000;

function addCut(cut: Cut): void {
  useRealism.setState((s) => {
    if (s.cuts.some((c) => c.id === cut.id)) return s;
    const cuts = [...s.cuts, cut];
    let total = cuts.reduce((n, c) => n + c.pts.length, 0);
    while (total > MAX_CUT_POINTS) total -= cuts.shift()!.pts.length;
    return { cuts };
  });
}

const validCut = (c: Cut | undefined): c is Cut =>
  !!c && typeof c.id === 'string' && Array.isArray(c.pts) && c.pts.length <= 1000 && c.pts.every((n) => Number.isFinite(n)) &&
  [c.on, c.side].every((s) => s === undefined || typeof s === 'string');

export function carve(pts: number[], on?: { guid: string; side: string }): void {
  if (pts.length < 4) return;
  // Cards are small, and looked at closely.
  const k = on ? 4 : 1;
  const cut: Cut = { id: newId(), pts: pts.map((n) => Math.round(n * k) / k), ...(on && { on: on.guid, side: on.side }) };
  addCut(cut);
  send({ k: 'cut', cut });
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

function applyStain(what: 'wet' | 'dust' | 'clean', guids: string[], booze: unknown[] = []): void {
  useRealism.setState((s) => {
    const stains = { ...s.stains };
    for (const g of guids) {
      // A napkin gets the wet off. It can't unburn a card.
      if (what === 'clean') {
        if (stains[g]?.burnt) stains[g] = { burnt: stains[g].burnt };
        else delete stains[g];
      }
      else {
        stains[g] = { ...stains[g], [what]: Date.now() };
        const proof = booze[guids.indexOf(g)];
        if (what === 'wet') stains[g].booze = typeof proof === 'number' && proof > 0 ? Math.min(1, proof) : 0;
      }
    }
    return { stains };
  });
}

/** Too wet to catch, and not with booze. */
export const fireproof = (s: Stain | undefined): boolean => !!s?.wet && !s.booze;

export function stain(what: 'wet' | 'dust' | 'clean', guids: string[], booze?: number[]): void {
  const { stains, mode } = useRealism.getState();
  if (mode === 'off') return;
  const fresh = guids.filter((g, i) =>
    what === 'clean' ? stains[g]?.wet || stains[g]?.dust
      // Rum on a wet card makes it flammable, and water on a rummy one puts a stop to that.
      : !stains[g]?.[what] || (what === 'wet' && booze && !!stains[g].booze !== booze[i] > 0));
  if (!fresh.length) return;
  const proofs = booze && fresh.map((g) => booze[guids.indexOf(g)]);
  applyStain(what, fresh, proofs);
  send({ k: 'stain', what, guids: fresh, ...(proofs?.some(Boolean) && { booze: proofs }) });
}

const setFires = (f: (fires: Record<string, number>) => void): void =>
  useRealism.setState((s) => {
    const fires = { ...s.fires };
    f(fires);
    return { fires };
  });

/** Set things alight. */
export function ignite(ids: string[]): void {
  const { fires, mode } = useRealism.getState();
  const fresh = ids.filter((id) => !fires[id]);
  if (mode === 'off' || !fresh.length) return;
  setFires((f) => fresh.forEach((id) => (f[id] = Date.now())));
  send({ k: 'fire', ids: fresh });
}

/** Put them out. */
export function douse(ids: string[]): void {
  const lit = ids.filter((id) => useRealism.getState().fires[id]);
  if (!lit.length) return;
  setFires((f) => lit.forEach((id) => delete f[id]));
  send({ k: 'out', ids: lit });
}

/** Burned right down: everyone sees that for themselves. */
export function burnedOut(ids: string[], cards: string[]): void {
  setFires((f) => ids.forEach((id) => delete f[id]));
  if (cards.length) useRealism.setState((s) => ({ stains: { ...s.stains, ...Object.fromEntries(cards.map((g) => [g, { burnt: Date.now() }])) } }));
  save();
}

const MAX_RINGS = 60;

export function addRing(ring: Ring): void {
  if (![ring.x, ring.y, ring.r, ring.wet].every(Number.isFinite)) return;
  useRealism.setState((s) =>
    s.rings.some((o) => Math.hypot(o.x - ring.x, o.y - ring.y) < 4) ? s : { rings: [...s.rings, ring].slice(-MAX_RINGS) }
  );
  save();
}

/** A napkin went over here. */
export function wipeRings(x: number, y: number, reach: number): void {
  const { rings } = useRealism.getState();
  const left = rings.filter((o) => Math.hypot(o.x - x, o.y - y) > reach);
  if (left.length < rings.length) useRealism.setState({ rings: left });
}

/** Mop up every puddle, put out every fire, and make every card good as new. */
export function dryEverything(): void {
  useRealism.setState({ stains: {}, fires: {}, rings: [], cuts: [] });
  engineHooks.dry?.();
  send({ k: 'dry' });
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
    k: 'full', mode: s.mode, ts: s.modeTs, p: [...props.values()].map(pack),
    gone: [...gone].slice(-200), cuts: s.cuts, stains: s.stains, rings: s.rings,
    // Clocks differ; how long it's been burning doesn't.
    fires: Object.fromEntries(Object.entries(s.fires).map(([id, t]) => [id, Date.now() - t])),
  };
}

function takeEverything(m: Extract<Msg, { k: 'full' }>): void {
  if (Array.isArray(m.gone)) {
    const dead = m.gone.filter((id) => typeof id === 'string' && !gone.has(id));
    if (dead.length) dropProps(dead);
  }
  takeProps(m.p);
  for (const c of Array.isArray(m.cuts) ? m.cuts : []) if (validCut(c)) addCut(c);
  for (const o of Array.isArray(m.rings) ? m.rings.slice(0, MAX_RINGS) : []) if (o) addRing({ x: o.x, y: o.y, r: o.r, wet: o.wet });
  if (m.stains && typeof m.stains === 'object') useRealism.setState((s) => ({ stains: { ...m.stains, ...s.stains } }));
  if (m.fires && typeof m.fires === 'object') {
    setFires((f) => {
      for (const [id, ago] of Object.entries(m.fires).slice(0, 200)) if (!f[id] && ago >= 0 && ago < 60_000) f[id] = Date.now() - ago;
    });
  }
  takeMode(m.mode, m.ts);
}

function takeMode(mode: Mode, ts: number): void {
  if (!['off', 'on'].includes(mode) || !(ts > useRealism.getState().modeTs)) return;
  useRealism.setState({ mode, modeTs: ts });
}

let room = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let replyTimer: ReturnType<typeof setTimeout> | null = null;
let restoreTimer: ReturnType<typeof setTimeout> | null = null;

const cacheKey = () => `playmat-realism:${room}`;

function save(): void {
  if (saveTimer || !room) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      if (useRealism.getState().modeTs) sessionStorage.setItem(cacheKey(), JSON.stringify(everything()));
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
    useRealism.setState({ mode: 'off', modeTs: 0, cuts: [], rings: [], stains: {}, fires: {} });
  }
  send({ k: 'hello' });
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
  switch (m.k) {
    case 'hello':
      // One answer is enough: wait a moment and stand down if a peer is faster.
      if (!useRealism.getState().modeTs || replyTimer) return;
      replyTimer = setTimeout(() => {
        replyTimer = null;
        send(everything());
      }, 50 + Math.random() * 500);
      return;
    case 'full':
      if (replyTimer) clearTimeout(replyTimer);
      if (restoreTimer) clearTimeout(restoreTimer);
      replyTimer = restoreTimer = null;
      takeEverything(m);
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
    case 'puff':
      if (typeof m.id === 'string') engineHooks.puff?.(m.id);
      break;
    case 'cut':
      if (validCut(m.cut)) addCut(m.cut);
      break;
    case 'stain':
      if (Array.isArray(m.guids) && ['wet', 'dust', 'clean'].includes(m.what)) applyStain(m.what, m.guids, Array.isArray(m.booze) ? m.booze : []);
      break;
    case 'fire':
    case 'out': {
      const ids = Array.isArray(m.ids) ? m.ids.filter((id) => typeof id === 'string').slice(0, 200) : [];
      const lit = m.k === 'fire';
      setFires((f) => ids.forEach((id) => (lit ? (f[id] ??= Date.now()) : delete f[id])));
      break;
    }
    case 'dry':
      useRealism.setState({ stains: {}, fires: {}, rings: [], cuts: [] });
      engineHooks.dry?.();
      break;
    case 'flip':
      useRealism.setState({ rings: [] });
      engineHooks.flip?.(false);
      break;
    case 'blast':
      if (Array.isArray(m.at) && m.at.length && m.at.length <= MAX_PROPS && m.at.every((p) => Array.isArray(p) && p.length === 3 && p.every((n) => Number.isFinite(n) && Math.abs(n) < 1000))) engineHooks.blast?.(m.at, false);
      break;
    case 'fling':
      if (Array.isArray(m.fling?.guids)) engineHooks.fling?.(m.fling, false);
      break;
  }
  save();
};
