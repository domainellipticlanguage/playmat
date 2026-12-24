/**
 * Game verbs. Every action publishes absolute-state events (E-1) with
 * per-subject sequence numbers (E-2) and applies them optimistically (E-7,
 * via sendState). Every card in every zone is synced state — a hand or a
 * library is handled exactly like a graveyard (see zones.ts).
 */
import {
  type CardState,
  type DieState,
  type LogEntry,
  type PlayerState,
  type PoolCard,
  type RoomState,
  type StateEvent,
  type ZoneName,
  FACE_DOWN_ZONES,
  newGuid,
  shuffled,
  inDeck,
} from '@playmat/shared';
import { canDiscover, feats, ids, tableGoals, type Feat } from './achievements';
import { sendState as sendToNet } from './connection';
import { nextSeq, useGame, cardName } from './store';
import { BALLOT_H, BALLOT_W, CARD_H, CARD_W, CLOCKWISE_SEATS, DIE, TABLE, matRect, matSeatAt, matSlots, seatAngle } from './view';
import { useUI } from './uiStore';
import { seatDefaultColor } from './colors';
import { commanderArt, faceAt, peekStateAt, playsEitherFace, tapRotation } from './cards';
import { type ZonePos, handGuids, libraryGuids, orderAt, zoneCards } from './zones';

// ---------------------------------------------------------------------------
// Event construction helpers
// ---------------------------------------------------------------------------

function ctx() {
  const s = useGame.getState();
  if (!s.session) throw new Error('No session');
  return {
    s,
    me: s.session.playerId,
    myName: s.session.name,
    gameId: s.room?.gameId ?? '',
  };
}

function cardEvent(card: CardState): StateEvent {
  const { me, gameId } = ctx();
  return { t: 'card', g: gameId, by: me, seq: nextSeq(`card#${card.guid}`), card };
}

function playerEvent(player: PlayerState): StateEvent {
  const { me, gameId } = ctx();
  return { t: 'player', g: gameId, by: me, seq: nextSeq(`player#${player.playerId}`), player };
}

/**
 * Log seqs are timestamp-based but strictly monotonic: two log events from
 * the same publisher in the same millisecond would otherwise share a subject
 * key and the store's supersedes guard would silently drop one (take-turn
 * publishes untap + draw + turn logs in a single burst).
 */
let lastLogSeq = 0;
export function nextLogSeq(): number {
  lastLogSeq = Math.max(lastLogSeq + 1, Date.now() % 1_000_000_000);
  return lastLogSeq;
}

function logEvent(entry: Omit<LogEntry, 'ts'>): StateEvent {
  const { me, gameId } = ctx();
  return { t: 'log', g: gameId, by: me, seq: nextLogSeq(), entry: { ...entry, ts: Date.now() } };
}

/** Put a line in everyone's log: "<my name> <what>". */
export function logNote(what: string): void {
  sendState([logEvent({ kind: 'note', text: `${ctx().myName} ${what}` })]);
}

export function unlock(id: Feat): void {
  if (useGame.getState().session?.seat == null || !canDiscover(id)) return;
  const goals = tableGoals();
  const complete = goals.length === ids.length - 1 && !goals.includes(id);
  const text = `${ctx().myName} unlocked “${feats[id].name}” for the table${complete ? ' and completed every achievement!' : ''}`;
  sendState([logEvent({ kind: 'note', text, achievement: { id, complete } })]);
}

function roomEvent(room: RoomState): StateEvent {
  const { me } = ctx();
  return { t: 'room', g: room.gameId, by: me, seq: nextSeq('room'), room };
}

/** My PlayerState with defaults + my identity prefs. */
function myPlayerState(patch: Partial<PlayerState> = {}): PlayerState {
  const { s, me, myName } = ctx();
  const prev = s.playerStates[me];
  const base: PlayerState = prev ?? {
    playerId: me,
    seat: s.session!.seat ?? 0,
    name: myName,
    life: s.room?.startingLife ?? s.prefs.defaultLife,
    counters: {},
    commanderDamage: {},
  };
  const merged = { ...base, ...patch };
  // Per-room state (a peer may open my hand — Duress, Gitaxian Probe); my
  // teaching-mode pref only seeds it the first time I publish in a room.
  merged.showHandToTable = patch.showHandToTable ?? prev?.showHandToTable ?? s.prefs.showHandToTable;
  // Identity color + playmat ride along on every publish; the color always
  // resolves (seat default) so peers never have to guess.
  merged.color = s.prefs.playerColor ?? merged.color ?? seatDefaultColor(merged.seat).name;
  merged.playmat = s.prefs.playmatStyle ?? merged.playmat;
  // Framing only means something for a custom image or my commander's art
  // (the framing that was made for this commander).
  const cf = s.prefs.commanderFrame;
  merged.playmatFrame = merged.playmat?.startsWith('url:')
    ? s.prefs.playmatFrame
    : merged.playmat === 'commander' && cf && cf.art === commanderArt(s.pool, merged.playerId)
      ? cf.frame
      : undefined;
  merged.sleeve = s.prefs.sleeveStyle ?? merged.sleeve;
  return merged;
}

/** Any player's state (honor system: you may adjust an opponent's life). */
function theirPlayerState(playerId: string, patch: Partial<PlayerState>): PlayerState {
  const { s } = ctx();
  const seat = s.players.find((p) => p.playerId === playerId);
  const prev = s.playerStates[playerId] ?? {
    playerId,
    seat: seat?.seat ?? 0,
    name: seat?.name ?? '?',
    life: s.room?.startingLife ?? s.prefs.defaultLife,
    counters: {},
    commanderDamage: {},
  };
  return { ...prev, ...patch };
}

function defaultCardState(guid: string): CardState {
  const { s, me } = ctx();
  const pool = s.pool[guid];
  return {
    guid,
    zone: 'library',
    ownerId: pool?.ownerId ?? me,
    controllerId: pool?.ownerId ?? me,
    x: 0,
    y: 0,
    z: 0,
    tapped: false,
    faceDown: false,
    faceIndex: 0,
    rotIndex: 0,
    counters: {},
    order: 0,
  };
}

function currentCard(guid: string): CardState {
  const { s } = ctx();
  return s.cards[guid] ?? defaultCardState(guid);
}

/**
 * The `order` that puts a card at `pos` (Nth from the top) of one player's
 * zone — every zone but the battlefield. `except` is the card being placed,
 * so re-positioning within a zone doesn't count itself.
 */
function orderIn(zone: ZoneName, zoneOwnerId: string, pos: ZonePos = 'top', except?: string): number {
  const { s } = ctx();
  const orders = zoneCards(s.cards, zone, zoneOwnerId)
    .filter((c) => c.guid !== except)
    .map((c) => c.order);
  return orderAt(orders, pos);
}

/** As orderIn, for a hand slot counted from the LEFT (0 = leftmost). */
function handOrderAt(ownerId: string, index: number | undefined, except?: string): number {
  if (index == null) return orderIn('hand', ownerId, 'top', except);
  const { s } = ctx();
  const n = handGuids(s.cards, ownerId).filter((g) => g !== except).length;
  return orderIn('hand', ownerId, n - Math.min(Math.max(index, 0), n), except);
}

const nameOf = (playerId: string): string =>
  ctx().s.players.find((p) => p.playerId === playerId)?.name ?? '?';

/** Highest battlefield stacking value; a dropped card lands at topZ()+1. */
function topZ(): number {
  const { s } = ctx();
  let max = 0;
  for (const c of Object.values(s.cards)) {
    if (c.zone === 'battlefield') max = Math.max(max, c.z ?? 0);
  }
  return max;
}

// ---------------------------------------------------------------------------
// Undo: a local stack of pre-action snapshots. Events are absolute per-subject
// states (LWW), so undo = republish each touched subject's PRIOR state with a
// fresh seq — no inverse verbs, no wire changes. Hand and library cards are
// card subjects like any other, so drawing or shuffling undoes the same way
// as tapping does.
// ---------------------------------------------------------------------------

type UndoPrior =
  | { t: 'card'; state: CardState }
  | { t: 'card-absent'; guid: string }
  | { t: 'player'; state: PlayerState }
  | { t: 'room'; state: RoomState }
  /** First touch had no prior worth restoring; blocks later mid-batch capture. */
  | { t: 'skip' };

interface UndoEntry {
  label: string;
  gameId: string;
  priors: Map<string, UndoPrior>;
}

const UNDO_CAP = 50;
const undoStack: UndoEntry[] = [];
const redoStack: UndoEntry[] = [];
let batch: UndoEntry | null = null;

/** Group everything `fn` publishes into ONE undo entry (nesting: outermost wins). */
export function withUndo(label: string, fn: () => void): void {
  if (batch) return fn();
  const s = useGame.getState();
  if (!s.session) return fn();
  batch = { label, gameId: s.room?.gameId ?? '', priors: new Map() };
  try {
    fn();
  } finally {
    const b = batch!;
    batch = null;
    if ([...b.priors.values()].some((p) => p.t !== 'skip')) {
      undoStack.push(b);
      if (undoStack.length > UNDO_CAP) undoStack.shift();
      redoStack.length = 0; // a fresh action forks history
    }
  }
}

/** Wrap an action so each top-level call becomes one undo entry. */
function undoable<A extends unknown[]>(
  label: string | ((...args: A) => string),
  fn: (...args: A) => void
): (...args: A) => void {
  return (...args: A) =>
    withUndo(typeof label === 'function' ? label(...args) : label, () => fn(...args));
}

/** Snapshot the pre-publish state of every subject in `events` (first touch wins). */
function captureUndo(events: StateEvent[]): void {
  const b = batch;
  if (!b) return;
  const s = useGame.getState();
  for (const ev of events) {
    if (ev.t === 'card') {
      const key = `card#${ev.card.guid}`;
      if (b.priors.has(key)) continue;
      b.priors.set(key, cardPriorNow(ev.card.guid));
    } else if (ev.t === 'player') {
      const key = `player#${ev.player.playerId}`;
      if (b.priors.has(key)) continue;
      const prev = s.playerStates[ev.player.playerId];
      b.priors.set(key, prev ? { t: 'player', state: prev } : { t: 'skip' });
    } else if (ev.t === 'room') {
      if (!b.priors.has('room')) b.priors.set('room', s.room ? { t: 'room', state: s.room } : { t: 'skip' });
    }
  }
}

/** All action publishes flow through here: capture undo priors, then send. */
function sendState(events: StateEvent[]): void {
  captureUndo(events);
  sendToNet(events);
}

export function clearUndo(): void {
  undoStack.length = 0;
  redoStack.length = 0;
}

/** The current best restore target for one card guid (shared undo/redo capture). */
function cardPriorNow(guid: string): UndoPrior {
  const prev = useGame.getState().cards[guid];
  return prev ? { t: 'card', state: prev } : { t: 'card-absent', guid };
}

/** Current state of an entry's subjects — the inverse entry for the opposite stack. */
function inverseOf(entry: UndoEntry): UndoEntry {
  const s = useGame.getState();
  const priors = new Map<string, UndoPrior>();
  for (const key of entry.priors.keys()) {
    if (key === 'room') {
      priors.set(key, s.room ? { t: 'room', state: s.room } : { t: 'skip' });
    } else if (key.startsWith('card#')) {
      priors.set(key, cardPriorNow(key.slice('card#'.length)));
    } else if (key.startsWith('player#')) {
      const prev = s.playerStates[key.slice('player#'.length)];
      priors.set(key, prev ? { t: 'player', state: prev } : { t: 'skip' });
    }
  }
  return { label: entry.label, gameId: entry.gameId, priors };
}

/** Top entry of a stack for the CURRENT game (older-game leftovers are dropped). */
function peekValid(stack: UndoEntry[]): UndoEntry | null {
  const gid = useGame.getState().room?.gameId ?? '';
  while (stack.length && stack[stack.length - 1].gameId !== gid) stack.pop();
  return stack[stack.length - 1] ?? null;
}

export function canUndo(): boolean {
  return peekValid(undoStack) !== null;
}

export function undoLabel(): string | null {
  return peekValid(undoStack)?.label ?? null;
}

export function canRedo(): boolean {
  return peekValid(redoStack) !== null;
}

export function redoLabel(): string | null {
  return peekValid(redoStack)?.label ?? null;
}

/** Republish an entry's snapshots — the shared engine of undo AND redo. */
function applyEntry(entry: UndoEntry, verb: 'undid' | 'redid'): void {
  const { me, myName } = ctx();
  const events: StateEvent[] = [];
  for (const prior of entry.priors.values()) {
    switch (prior.t) {
      case 'card':
        events.push(cardEvent(prior.state));
        break;
      case 'card-absent':
        if (useGame.getState().cards[prior.guid]) {
          events.push(cardEvent({ ...currentCard(prior.guid), del: true }));
        }
        break;
      case 'player':
        if (prior.state.playerId === me) {
          events.push(playerEvent(myPlayerState(prior.state)));
        } else {
          events.push(playerEvent(theirPlayerState(prior.state.playerId, prior.state)));
        }
        break;
      case 'room':
        events.push(roomEvent(prior.state));
        break;
      case 'skip':
        break;
    }
  }
  events.push(logEvent({ kind: 'note', text: `${myName} ${verb}: ${entry.label}` }));
  sendState(events); // no batch open → captures nothing (undo isn't undoable)
}

export function undoLast(): void {
  const entry = peekValid(undoStack);
  if (!entry) return;
  undoStack.pop();
  redoStack.push(inverseOf(entry));
  applyEntry(entry, 'undid');
}

export function redoLast(): void {
  const entry = peekValid(redoStack);
  if (!entry) return;
  redoStack.pop();
  undoStack.push(inverseOf(entry));
  applyEntry(entry, 'redid');
}

// ---------------------------------------------------------------------------
// Public actions
// ---------------------------------------------------------------------------

/** Draw: the top N of a library into its owner's hand (mine by default). */
export const drawCards = undoable('draw', (n: number, ownerId?: string): void => {
  const { s, me, myName } = ctx();
  const owner = ownerId ?? me;
  const take = libraryGuids(s.cards, owner).slice(0, n);
  if (take.length === 0) return;
  const base = orderIn('hand', owner);
  const events: StateEvent[] = take.map((guid, i) =>
    cardEvent({ ...tidied(currentCard(guid)), zone: 'hand', order: base + i })
  );
  const count = `${take.length} card${take.length > 1 ? 's' : ''}`;
  events.push(
    logEvent({
      kind: 'note',
      text: owner === me ? `${myName} drew ${count}` : `${myName} drew ${count} for ${nameOf(owner)}`,
    })
  );
  sendState(events);
});

/** A card as it sits in a hand or library: upright, face up, nothing on it. */
function tidied(card: CardState): CardState {
  return {
    ...card,
    controllerId: card.ownerId,
    tapped: false,
    faceDown: false,
    rotIndex: 0,
    z: 0,
    counters: card.counters.tax ? { tax: card.counters.tax } : {},
    manifest: undefined,
    creature: undefined,
    basePT: undefined,
    revealed: false,
  };
}

export interface MoveTarget {
  zone: ZoneName;
  x?: number;
  y?: number;
  /**
   * Where in the destination zone: 'top' (the default — top of a pile, right
   * end of a hand), 'bottom', or N = Nth from the top. Not for the battlefield.
   */
  pos?: ZonePos;
  /** Hand only: insertion slot counted from the left, instead of `pos`. */
  handIndex?: number;
  faceDown?: boolean;
}

/** Whoever physically owns this card, per the pool (falling back to its state). */
export function ownerOf(guid: string): string {
  const { s, me } = ctx();
  return s.pool[guid]?.ownerId ?? s.cards[guid]?.ownerId ?? me;
}

/**
 * May this card be placed into `zone` belonging to `zoneOwnerId`?
 *
 * A card only ever occupies its OWNER's graveyard/library/hand/exile/command —
 * milling an opponent puts cards in THEIR graveyard, and nothing of yours can
 * end up in their deck. The battlefield is the exception: controllerId lets you
 * steal a permanent and it sits on your side of the table.
 */
export function canPlaceIn(guid: string, zone: ZoneName, zoneOwnerId?: string): boolean {
  if (zone === 'battlefield' || !zoneOwnerId) return true;
  return ownerOf(guid) === zoneOwnerId;
}

/** True when the card shows a land at this rotation state. */
function isLand(pool: PoolCard | undefined, rotIndex: number): boolean {
  return /\bLand\b/.test((pool && faceAt(pool, rotIndex)?.type) ?? '');
}

/**
 * The rotation state a card enters the battlefield in: an MDFC I've turned
 * over in my hand (or a zone viewer) is played as the side I'm looking at.
 */
export function enteringRot(guid: string): number {
  const { s } = ctx();
  const pool = s.pool[guid];
  const rotIndex = s.cards[guid]?.rotIndex ?? 0;
  const peek = useUI.getState().peek[guid];
  return peek && pool && playsEitherFace(pool) ? peekStateAt(pool, rotIndex, peek).rotIndex : rotIndex;
}

/** The seat numbers currently occupied (mats exist only for these). */
function occupiedSeats(): number[] {
  const { s } = ctx();
  return s.players.map((p) => p.seat);
}

/**
 * Archidekt-style placement for "Play" without an explicit drop point: lands
 * slot into the row hugging their owner's edge of their PLAYMAT, everything
 * else into the row toward the table center. A slot counts as occupied when
 * any battlefield card sits near it, so manually dragging a card away frees
 * its slot — no synced state.
 */
export function autoPlayPosition(guid: string, faceDown = false): { x: number; y: number } {
  const { s } = ctx();
  const owner = ownerOf(guid);
  const seats = occupiedSeats();
  const seat = s.players.find((p) => p.playerId === owner)?.seat ?? s.session?.seat ?? 0;
  // Face down it's a spell as far as anyone can tell — the land row would
  // give away what it is.
  const row = !faceDown && isLand(s.pool[guid], enteringRot(guid)) ? 0 : 1;
  const taken = (x: number, y: number) =>
    Object.values(s.cards).some(
      (c) =>
        c.zone === 'battlefield' &&
        !c.die &&
        Math.abs(c.x - x) < CARD_W * 0.55 &&
        Math.abs(c.y - y) < CARD_H * 0.55
    );
  const slots = matSlots(seat, matRect(seat, (q) => seats.includes(q)), row);
  for (const p of slots) {
    if (!taken(p.x, p.y)) return p;
  }
  // Row full: start a new LAYER across the same slots — every slot gets its
  // second card (staggered so the buried card keeps a readable corner)
  // before any slot gets a third, instead of one slot growing a runaway
  // pile. Needs its own tight occupancy check: the stagger step is
  // deliberately smaller than a card, so `taken`'s card-sized tolerance
  // would call every layered spot occupied.
  const near = (x: number, y: number) =>
    Object.values(s.cards).some(
      (c) => c.zone === 'battlefield' && !c.die && Math.abs(c.x - x) < 20 && Math.abs(c.y - y) < 20
    );
  for (let layer = 1; layer < 15; layer++) {
    for (const p of slots) {
      const cand = { x: p.x + 32 * layer, y: p.y + 24 * layer };
      if (!near(cand.x, cand.y)) return cand;
    }
  }
  const last = slots[slots.length - 1];
  return { x: last.x + 32, y: last.y + 24 };
}

/**
 * Battlefield control follows the playmats: a card sitting on a player's mat
 * is controlled by that player (dragging someone's card onto your mat claims
 * it — and rotates it to your orientation, since cards render in their
 * controller's orientation). The DMZ and off-mat space keep the current
 * controller.
 */
function controllerAt(x: number, y: number, current: string): string {
  const { s } = ctx();
  const seat = matSeatAt(x, y, occupiedSeats());
  if (seat === null) return current;
  return s.players.find((p) => p.seat === seat)?.playerId ?? current;
}

/** A control-change log entry, or null when nothing changed. */
function controlLog(guid: string, prev: CardState, nextController: string): StateEvent | null {
  const { s } = ctx();
  if (prev.zone !== 'battlefield' || prev.controllerId === nextController) return null;
  const name = s.players.find((p) => p.playerId === nextController)?.name ?? '?';
  return logEvent({ kind: 'zone', text: `${name} now controls ${cardName(s.pool, guid, prev.faceDown)}` });
}

/**
 * Re-publish a card's current state unchanged (just a seq bump). A drag that
 * ends without a move — e.g. a drop refused by canPlaceIn — publishes no card
 * event, so peers' drag ghosts would hover out the full 1.5s dragend grace
 * before snapping back. A card event retires the ghost immediately.
 */
export function reassertCards(guids: string[]): void {
  const { s } = ctx();
  sendState(guids.filter((g) => s.cards[g]).map((g) => cardEvent(currentCard(g))));
}

/** The universal move (C-11, Z-6): any card, to any zone, at any position. */
export const moveCard = undoable('move card', (guid: string, target: MoveTarget): void => {
  const { s } = ctx();
  const cur = currentCard(guid);
  // Dice and markers live on the battlefield and nowhere else.
  if (cur.die) return;
  // Not caller-supplied: the destination zone's owner IS the card's owner for
  // every non-battlefield zone, so a mis-aimed drop can't relocate a card into
  // someone else's deck. Callers should gate on canPlaceIn() to avoid a
  // surprise teleport home; this is the backstop that makes it impossible.
  const zoneOwnerId = ownerOf(guid);

  // Tokens are battlefield-only (Archidekt behavior): moved anywhere else,
  // they cease to exist instead of changing zone.
  if (cur.zone === 'battlefield' && target.zone !== 'battlefield' && s.pool[guid]?.isToken) {
    sendState([
      cardEvent({ ...cur, del: true }),
      ...sweepDice(guid),
      logEvent({ kind: 'zone', text: `${cardName(s.pool, guid, cur.faceDown)} ceased to exist (token)` }),
    ]);
    return;
  }

  const leavingBattlefield = cur.zone === 'battlefield' && target.zone !== 'battlefield';
  const entering = cur.zone !== 'battlefield' && target.zone === 'battlefield';
  const faceDown = target.faceDown ?? (leavingBattlefield ? false : cur.faceDown);
  const targetX = target.x ?? cur.x;
  const targetY = target.y ?? cur.y;
  // On the battlefield the mat under the card decides control; everywhere
  // else control reverts to the owner.
  const controllerId =
    target.zone === 'battlefield' ? controllerAt(targetX, targetY, cur.controllerId) : zoneOwnerId;
  const next: CardState = {
    ...cur,
    zone: target.zone,
    zoneOwnerId: zoneOwnerId === cur.ownerId ? undefined : zoneOwnerId,
    controllerId,
    x: targetX,
    y: targetY,
    // Anything placed on the battlefield lands on top of the stack.
    z: target.zone === 'battlefield' ? topZ() + 1 : 0,
    tapped: leavingBattlefield ? false : cur.tapped,
    faceDown,
    rotIndex: leavingBattlefield ? 0 : entering && !faceDown ? enteringRot(guid) : cur.rotIndex,
    // Counters fall off a permanent that leaves — except commander tax, which
    // belongs to the commander across every trip back to the command zone.
    counters: leavingBattlefield ? (cur.counters.tax ? { tax: cur.counters.tax } : {}) : cur.counters,
    manifest: leavingBattlefield || target.faceDown === false ? undefined : cur.manifest,
    // A new object when it comes back: creature-ness starts over.
    creature: leavingBattlefield ? undefined : cur.creature,
    basePT: leavingBattlefield ? undefined : cur.basePT,
    revealed: false,
    order:
      target.zone === 'battlefield'
        ? 0
        : target.zone === 'hand' && target.handIndex != null
          ? handOrderAt(zoneOwnerId, target.handIndex, guid)
          : orderIn(target.zone, zoneOwnerId, target.pos, guid),
  };
  // Into a hand or library a card is just a card again.
  if (FACE_DOWN_ZONES.includes(target.zone)) Object.assign(next, { ...tidied(next), order: next.order });

  // A planeswalker entering face up arrives with its printed loyalty (unless
  // something already put loyalty on it).
  if (entering && !next.faceDown && next.counters.loyalty == null) {
    const loyalty = startingLoyalty(s.pool[guid], next.rotIndex);
    if (loyalty > 0) next.counters = { ...next.counters, loyalty };
  }

  const events: StateEvent[] = [cardEvent(next)];
  // Whatever was sitting on the card goes when it leaves the table.
  if (leavingBattlefield) events.push(...sweepDice(guid));
  const ctlLog = controlLog(guid, cur, next.controllerId);
  if (ctlLog) events.push(ctlLog);
  sendState(events);
});

/** Printed loyalty of the face a card enters on; 0 if none/X. */
function startingLoyalty(pool: PoolCard | undefined, rotIndex = 0): number {
  const raw = (pool && faceAt(pool, rotIndex)?.loyalty) ?? (pool?.custom?.loyalty as string | number | undefined);
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

export const playFromHand = undoable(
  'play card',
  (guid: string, x: number, y: number, faceDown: boolean = false): void => {
    moveCard(guid, { zone: 'battlefield', x, y, faceDown });
  }
);

/** Mill: the top N of a library (mine by default) into its owner's graveyard. */
export const millCards = undoable('mill', (n: number, ownerId?: string): void => {
  const { s, me, myName } = ctx();
  const owner = ownerId ?? me;
  const take = libraryGuids(s.cards, owner).slice(0, n);
  for (const guid of take) moveCard(guid, { zone: 'graveyard' });
  if (take.length) {
    const count = `${take.length}${owner === me ? '' : ` of ${nameOf(owner)}'s`} card${take.length > 1 ? 's' : ''}`;
    sendState([logEvent({ kind: 'zone', text: `${myName} milled ${count}` })]);
  }
});

/** Slide a hand card to another slot (counted from the left, as the fan shows it). */
export function reorderHand(guid: string, toIndex: number): void {
  const cur = ctx().s.cards[guid];
  if (!cur || cur.zone !== 'hand') return;
  sendState([cardEvent({ ...cur, order: handOrderAt(cur.zoneOwnerId ?? cur.ownerId, toIndex, guid) })]);
}

export const setCardPosition = undoable('move card', (guid: string, x: number, y: number): void => {
  moveCardsGroup([{ guid, x, y }]);
});

export const moveCardsGroup = undoable('move cards', (moves: { guid: string; x: number; y: number }[]): void => {
  const { s } = ctx();
  const events: StateEvent[] = [];
  // Where everything in this move ends up. Dice sitting on a moved card ride
  // along by the same amount, whether or not the caller listed them.
  const at = new Map(moves.map((m) => [m.guid, { x: m.x, y: m.y }]));
  for (const m of moves) {
    const cur = s.cards[m.guid];
    if (!cur || cur.die) continue;
    for (const d of diceOn(m.guid)) {
      if (!at.has(d.guid)) at.set(d.guid, { x: d.x + m.x - cur.x, y: d.y + m.y - cur.y });
    }
  }
  // The whole group rises above everything else, keeping its own internal
  // stacking (sort by current z, then reassign contiguously above topZ).
  const base = topZ();
  const ordered = [...at]
    .map(([guid, p]) => ({ guid, ...p }))
    .sort((a, b) => (currentCard(a.guid).z ?? 0) - (currentCard(b.guid).z ?? 0));
  ordered.forEach(({ guid, x, y }, i) => {
    const cur = currentCard(guid);
    const z = cur.zone === 'battlefield' ? base + 1 + i : cur.z;
    if (cur.die) {
      // A die stays with its card when both move; otherwise it sits on
      // whatever card it was dropped onto (or on the felt).
      const on = cur.die.on && at.has(cur.die.on) ? cur.die.on : dieHostAt(x, y, at);
      events.push(cardEvent({ ...cur, x, y, z, die: { ...cur.die, on } }));
      return;
    }
    const controllerId = cur.zone === 'battlefield' ? controllerAt(x, y, cur.controllerId) : cur.controllerId;
    events.push(cardEvent({ ...cur, x, y, z, controllerId }));
    const log = controlLog(guid, cur, controllerId);
    if (log) events.push(log);
  });
  sendState(events);
});

/** Battlefield cards lying entirely off the table. */
const beyondTable = (c: CardState) =>
  Math.max(Math.abs(c.x - TABLE / 2), Math.abs(c.y - TABLE / 2)) > TABLE / 2 + CARD_H / 2;

export const strayCards = (outside = beyondTable): CardState[] =>
  Object.values(ctx().s.cards).filter((c) => c.zone === 'battlefield' && !c.die?.on && outside(c));

/**
 * Bring every stray back to the table's rim. Just short of the mats, so being
 * tidied up never changes who controls a card.
 */
export function retrieveStrays(outside = beyondTable): void {
  const rim = (n: number) => Math.min(TABLE - 95, Math.max(95, n));
  const moves = strayCards(outside).map((c) => ({ guid: c.guid, x: rim(c.x), y: rim(c.y) }));
  if (moves.length) moveCardsGroup(moves);
}

export const tapCards = undoable(
  (_guids: string[], tapped: boolean) => (tapped ? 'tap' : 'untap'),
  (guids: string[], tapped: boolean): void => {
    const turning = guids.map((g) => currentCard(g)).filter((c) => !c.die && c.tapped !== tapped);
    const events = turning.flatMap((c) => [cardEvent({ ...c, tapped }), ...diceTurned(c, tapped)]);
    if (events.length) sendState(events);
  }
);

export const untapAll = undoable('untap all', (): void => {
  const { s, me, myName } = ctx();
  const mine = Object.values(s.cards).filter(
    (c) => c.zone === 'battlefield' && c.controllerId === me && c.tapped
  );
  if (!mine.length) return;
  sendState([
    ...mine.flatMap((c) => [cardEvent({ ...c, tapped: false }), ...diceTurned(c, false)]),
    logEvent({ kind: 'note', text: `${myName} untapped` }),
  ]);
});

/**
 * Proliferate (Archidekt's "Proliferate all counters", honor system): every
 * battlefield card and every player with at least one counter gets one more
 * of each kind it already has. Rules-wise proliferate is "any number you
 * choose" — the common case is everything, and stragglers are hand-fixed.
 */
export const proliferate = undoable('proliferate', (): void => {
  const { s, me, myName } = ctx();
  const events: StateEvent[] = [];
  for (const c of Object.values(s.cards)) {
    if (c.zone !== 'battlefield' || Object.keys(c.counters).length === 0) continue;
    const counters = { ...c.counters };
    for (const k of Object.keys(counters)) counters[k] += 1;
    events.push(cardEvent({ ...c, counters }));
  }
  for (const p of Object.values(s.playerStates)) {
    if (Object.keys(p.counters ?? {}).length === 0) continue;
    const counters = { ...p.counters };
    for (const k of Object.keys(counters)) counters[k] += 1;
    events.push(
      playerEvent(p.playerId === me ? myPlayerState({ counters }) : theirPlayerState(p.playerId, { counters }))
    );
  }
  if (!events.length) return;
  events.push(logEvent({ kind: 'note', text: `${myName} proliferated` }));
  sendState(events);
});

export const setRotIndex = undoable('turn/transform', (guid: string, rotIndex: number): void => {
  sendState([cardEvent({ ...currentCard(guid), rotIndex })]);
});

export const setFaceDown = undoable('flip', (guid: string, faceDown: boolean): void => {
  sendState([cardEvent({ ...currentCard(guid), faceDown, manifest: faceDown ? currentCard(guid).manifest : undefined })]);
});

/** Creature / base P/T overrides (see CardState); undefined = as printed. */
export const setCreatureStatus = undoable(
  'creature status',
  (guid: string, creature: boolean | undefined, basePT: { p: string; t: string } | undefined): void => {
    sendState([cardEvent({ ...currentCard(guid), creature, basePT })]);
  }
);

/** Mark a face-down card as a 2/2 creature (manifest, morph, disguise…). */
export const setManifest = undoable('manifest', (guid: string, manifest: boolean): void => {
  sendState([cardEvent({ ...currentCard(guid), manifest: manifest || undefined })]);
});

export const setCounter = undoable('counter change', (guid: string, label: string, value: number): void => {
  const cur = currentCard(guid);
  const counters = { ...cur.counters };
  if (value <= 0) delete counters[label];
  else counters[label] = value;
  sendState([cardEvent({ ...cur, counters })]);
});

export const revealFromHand = undoable('reveal', (guid: string, revealed: boolean): void => {
  sendState([cardEvent({ ...currentCard(guid), revealed })]);
});

/** The teaching-mode pref: my default for new rooms, and this room right now. */
export function setShowHandToTable(on: boolean): void {
  const { s, me } = ctx();
  s.setPrefs({ showHandToTable: on });
  setHandOpen(me, on);
}

/**
 * Show (or stop showing) a player's whole hand to the table — anyone may, for
 * anyone (Duress, Gitaxian Probe…; honor system).
 */
export const setHandOpen = undoable('reveal hand', (playerId: string, on: boolean): void => {
  const { me, myName } = ctx();
  const whose = playerId === me ? 'their' : `${nameOf(playerId)}'s`;
  sendState([
    playerEvent(
      playerId === me ? myPlayerState({ showHandToTable: on }) : theirPlayerState(playerId, { showHandToTable: on })
    ),
    logEvent({ kind: 'reveal', text: on ? `${myName} revealed ${whose} hand` : `${myName} stopped revealing ${whose} hand` }),
  ]);
});

/** Looking at someone's hand is free (honor system) — but the table hears about it. */
export function logHandPeek(playerId: string): void {
  const { myName } = ctx();
  sendState([logEvent({ kind: 'reveal', text: `${myName} looked at ${nameOf(playerId)}'s hand` })]);
}

// --- Library operations -----------------------------------------------------

/** Card events that arrange `topFirst` as one player's library, top card first. */
function libraryOrderEvents(topFirst: string[]): StateEvent[] {
  const events: StateEvent[] = [];
  topFirst.forEach((guid, i) => {
    const cur = currentCard(guid);
    const order = topFirst.length - i;
    if (cur.zone !== 'library' || cur.order !== order || cur.revealed) {
      events.push(cardEvent({ ...tidied(cur), zone: 'library', order }));
    }
  });
  return events;
}

/**
 * Shuffle a library (mine by default). `top` cards (first = topmost) are put
 * on top AFTER the shuffle — a tutor to the top; any that have left the
 * library meanwhile are ignored.
 */
export const shuffleLibrary = undoable(
  'shuffle',
  (opts: { ownerId?: string; top?: string[]; quiet?: boolean } = {}): void => {
    const { s, me, myName } = ctx();
    const owner = opts.ownerId ?? me;
    const lib = libraryGuids(s.cards, owner);
    const picks = (opts.top ?? []).filter((g) => lib.includes(g));
    const events = libraryOrderEvents([...picks, ...shuffled(lib.filter((g) => !picks.includes(g)))]);
    if (!opts.quiet) {
      const whose = owner === me ? 'their' : `${nameOf(owner)}'s`;
      const n = picks.length;
      events.push(
        logEvent({
          kind: 'shuffle',
          text: `${myName} shuffled ${whose} library${n ? ` and put ${n} card${n > 1 ? 's' : ''} on top` : ''}`,
        })
      );
    }
    sendState(events);
  }
);

/**
 * Commit a peek/scry/surveil of a library (mine by default): `keepTop` (first
 * = topmost) go on top of everything else, `toBottom` underneath, in order.
 */
export const commitPeek = undoable(
  'peek/scry',
  (opts: { seen: number; keepTop: string[]; toBottom: string[]; label?: string; ownerId?: string }): void => {
    const { s, me, myName } = ctx();
    const owner = opts.ownerId ?? me;
    const lib = libraryGuids(s.cards, owner);
    const keepTop = opts.keepTop.filter((g) => lib.includes(g));
    const toBottom = opts.toBottom.filter((g) => lib.includes(g));
    const rest = lib.filter((g) => !keepTop.includes(g) && !toBottom.includes(g));
    const restOrders = rest.map((g) => s.cards[g].order);
    const hi = restOrders.length ? restOrders[0] : 0;
    const lo = restOrders.length ? restOrders[restOrders.length - 1] : 0;
    const events: StateEvent[] = [
      ...keepTop.map((g, i) => cardEvent({ ...currentCard(g), order: hi + keepTop.length - i })),
      ...toBottom.map((g, i) => cardEvent({ ...currentCard(g), order: lo - 1 - i })),
    ];
    const what = opts.label ?? `looked at the top ${opts.seen}`;
    events.push(
      logEvent({ kind: 'note', text: `${myName} ${what}${owner === me ? '' : ` of ${nameOf(owner)}'s library`}` })
    );
    sendState(events);
  }
);

/** Play with the top card of a library revealed (mine by default). */
export const setTopRevealed = undoable('top reveal', (on: boolean, ownerId?: string): void => {
  const { me } = ctx();
  const owner = ownerId ?? me;
  sendState([
    playerEvent(owner === me ? myPlayerState({ topRevealed: on }) : theirPlayerState(owner, { topRevealed: on })),
  ]);
});

// --- Player state -----------------------------------------------------------

/**
 * (Re)publish my PlayerState: identity (color, playmat, sleeves) rides on it,
 * so this runs when I join and whenever I change one of those prefs.
 */
export function publishIdentity(): void {
  sendState([playerEvent(myPlayerState())]);
}

export const setLife = undoable('life change', (playerId: string, life: number): void => {
  const { me } = ctx();
  const ps = playerId === me ? myPlayerState({ life }) : theirPlayerState(playerId, { life });
  sendState([playerEvent(ps)]);
});

export const setPlayerCounter = undoable('player counter', (playerId: string, name: string, value: number): void => {
  const { s, me } = ctx();
  const prev = s.playerStates[playerId]?.counters ?? {};
  const counters = { ...prev };
  if (value <= 0) delete counters[name];
  else counters[name] = value;
  const ps = playerId === me ? myPlayerState({ counters }) : theirPlayerState(playerId, { counters });
  sendState([playerEvent(ps)]);
});

/** Commander damage ticks the victim's life in the same event (README §2.1). */
export const dealCommanderDamage = undoable('commander damage', (victimId: string, commanderGuid: string, delta: number): void => {
  const { s, me } = ctx();
  const prev = s.playerStates[victimId];
  const prevDmg = prev?.commanderDamage?.[commanderGuid] ?? 0;
  const nextDmg = Math.max(0, prevDmg + delta);
  const applied = nextDmg - prevDmg;
  const commanderDamage = { ...(prev?.commanderDamage ?? {}), [commanderGuid]: nextDmg };
  if (nextDmg === 0) delete commanderDamage[commanderGuid];
  const life = (prev?.life ?? s.room?.startingLife ?? s.prefs.defaultLife) - applied;
  const ps =
    victimId === me
      ? myPlayerState({ commanderDamage, life })
      : theirPlayerState(victimId, { commanderDamage, life });
  sendState([playerEvent(ps)]);
});

// --- Tokens (C-7) -----------------------------------------------------------

function nextPoolChunk(): number {
  const { s, me } = ctx();
  let max = 999; // token chunks start above any import chunk
  for (const sk of Object.keys(s.seqs)) {
    const m = sk.match(new RegExp(`^pool#${me}#(\\d+)$`));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

export const createTokens = undoable('create tokens', (tokens: PoolCard[], at: { x: number; y: number }): void => {
  const { s, me, gameId, myName } = ctx();
  const events: StateEvent[] = [
    { t: 'pool', g: gameId, by: me, seq: 1, chunk: nextPoolChunk(), nChunks: 1, cards: tokens },
  ];
  const base = topZ();
  tokens.forEach((tok, i) => {
    const x = at.x + i * 30;
    const y = at.y + i * 12;
    events.push(
      cardEvent({
        ...defaultCardState(tok.guid),
        ownerId: me,
        // A token spawned onto someone's mat is theirs to control.
        controllerId: controllerAt(x, y, me),
        zone: 'battlefield',
        x,
        y,
        z: base + 1 + i,
      })
    );
  });
  events.push(logEvent({ kind: 'note', text: `${myName} created ${tokens.length} token${tokens.length > 1 ? 's' : ''}` }));
  // Tokens need their pool entry to land with/before their card state; the
  // store applies optimistically in order and peers tolerate either order.
  sendState(events);
});

/**
 * Bring a real card in from outside the game: onto the battlefield at a point,
 * or into my hand (where a Wish puts it).
 */
export const bringCard = undoable('bring in a card', (card: PoolCard, to: { x: number; y: number } | 'hand'): void => {
  const { me, gameId, myName } = ctx();
  const entry: PoolCard = { ...card, ownerId: me, outside: true, isToken: undefined };
  const loyalty = startingLoyalty(entry);
  const name = entry.sf?.name ?? 'a card';
  sendState([
    { t: 'pool', g: gameId, by: me, seq: 1, chunk: nextPoolChunk(), nChunks: 1, cards: [entry] },
    cardEvent({
      ...defaultCardState(entry.guid),
      ownerId: me,
      ...(to === 'hand'
        ? { zone: 'hand' as const, controllerId: me, order: orderIn('hand', me, undefined, entry.guid) }
        : {
            zone: 'battlefield' as const,
            controllerId: controllerAt(to.x, to.y, me),
            x: to.x,
            y: to.y,
            z: topZ() + 1,
            counters: loyalty > 0 ? { loyalty } : {},
          }),
    }),
    logEvent({ kind: 'note', text: `${myName} brought ${name} in from outside the game${to === 'hand' ? ' (to hand)' : ''}` }),
  ]);
});

const TOKEN_FRAME: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };

/**
 * Crucible CardData for a token copy of a real card: same name/type/text/P-T
 * and the card's art crop, but drawn as a token face — so a copy is visibly
 * a token, not a pixel-identical duplicate.
 */
function tokenDataFrom(src: PoolCard): Record<string, unknown> {
  if (src.custom) return { ...src.custom };
  const face = src.sf?.faces[0];
  // "Token" leads the type line, ahead of supertypes — strip any existing
  // placement first so odd sources ("Creature Token — X") still canonicalize.
  const base = (face?.type ?? '').replace(/\s*\bToken\b\s*/g, ' ').replace(/\s+/g, ' ').trim();
  const data: Record<string, unknown> = {
    name: face?.name ?? src.sf?.name ?? 'Token',
    typeLine: `Token ${base || 'Copy'}`,
    rarity: 'common',
  };
  if (face?.oracle) data.abilities = face.oracle;
  if (face?.power != null && face?.toughness != null) {
    data.power = face.power;
    data.toughness = face.toughness;
  }
  if (face?.img) data.artUrl = face.img.replace('/normal/', '/art_crop/');
  const colors = new Set<string>();
  for (const m of (face?.mana ?? '').matchAll(/\{([^}]+)\}/g)) {
    for (const ch of m[1].toUpperCase()) if (ch in TOKEN_FRAME) colors.add(ch);
  }
  if (colors.size) {
    const frames = Object.keys(TOKEN_FRAME).filter((c) => colors.has(c)).map((c) => TOKEN_FRAME[c]);
    data.typeLineColor = frames.length === 1 ? frames[0] : frames;
  }
  return data;
}

/**
 * Copying a face-down permanent copies nothing but a nameless 2/2 creature —
 * never the hidden card. Scryfall's Manifest reminder token (Fate Reforged)
 * is exactly that card.
 */
const FACE_DOWN_TOKEN: NonNullable<PoolCard['sf']> = {
  id: 'e9f896d4-34b4-407d-be7e-bf7a69aaf811',
  name: 'Manifest',
  layout: 'token',
  faces: [
    {
      name: 'Manifest',
      img: 'https://cards.scryfall.io/normal/front/e/9/e9f896d4-34b4-407d-be7e-bf7a69aaf811.jpg?1783938662',
      type: 'Creature',
      power: '2',
      toughness: '2',
    },
  ],
};

/** A token that's a copy of a real card nobody has on the table ("create a
 * token that's a copy of Lightning Greaves"), drawn as a token like any copy. */
export function createTokenOf(card: PoolCard, at: { x: number; y: number }): void {
  createTokens([{ guid: newGuid(), ownerId: ctx().me, isToken: true, custom: tokenDataFrom(card) }], at);
}

/** Token copy of an existing card (C-7), rendered as a crucible token face. */
export const copyCardAsToken = undoable('copy as token', (guid: string, at: { x: number; y: number }): void => {
  const { s, me } = ctx();
  const src = s.pool[guid];
  if (!src) return;
  const token: PoolCard = s.cards[guid]?.faceDown
    ? { guid: newGuid(), ownerId: me, isToken: true, sf: FACE_DOWN_TOKEN }
    : src.isToken
      ? // A token copies as itself — same Scryfall printing or custom face.
        { ...src, guid: newGuid(), ownerId: me, commander: undefined }
      : { guid: newGuid(), ownerId: me, isToken: true, custom: tokenDataFrom(src) };
  createTokens([token], at);
});

export const removeToken = undoable('remove token', (guid: string): void => {
  const cur = currentCard(guid);
  sendState([cardEvent({ ...cur, del: true }), ...sweepDice(guid)]);
});

// --- Dice & markers (CardState.die) -----------------------------------------

/** Dice/markers sitting on a battlefield card. */
function diceOn(guid: string): CardState[] {
  return Object.values(ctx().s.cards).filter((c) => c.zone === 'battlefield' && c.die?.on === guid);
}

/** Events removing everything that sits on a card which is leaving the table. */
function sweepDice(guid: string): StateEvent[] {
  return diceOn(guid).map((d) => cardEvent({ ...d, del: true }));
}

/**
 * Events swinging a card's dice round with it as it taps (a quarter turn
 * about its center, clockwise unless it's a battle) or untaps, so they stay on the card.
 */
function diceTurned(host: CardState, tapped: boolean): StateEvent[] {
  const clockwise = tapRotation(ctx().s.pool[host.guid], host.rotIndex) > 0 === tapped;
  return diceOn(host.guid).map((d) => {
    const dx = d.x - host.x;
    const dy = d.y - host.y;
    return cardEvent({ ...d, x: host.x + (clockwise ? -dy : dy), y: host.y + (clockwise ? dx : -dx) });
  });
}

/**
 * The topmost battlefield card under a world point — what a die dropped there
 * sits on. `at` overrides positions for cards moving in the same action.
 * Cards are boxes in their controller's orientation, turned when tapped
 * (a battle's sideways printing is ignored: close enough for "is it on it").
 */
function dieHostAt(x: number, y: number, at?: Map<string, { x: number; y: number }>): string | undefined {
  const { s } = ctx();
  let best: CardState | undefined;
  for (const c of Object.values(s.cards)) {
    if (c.zone !== 'battlefield' || c.die) continue;
    const pos = at?.get(c.guid) ?? c;
    const seat = s.players.find((p) => p.playerId === c.controllerId)?.seat ?? 0;
    const sideways = (seatAngle(seat) + (c.tapped ? 90 : 0)) % 180 === 90;
    const hw = (sideways ? CARD_H : CARD_W) / 2;
    const hh = (sideways ? CARD_W : CARD_H) / 2;
    if (Math.abs(x - pos.x) > hw || Math.abs(y - pos.y) > hh) continue;
    if (!best || (c.z ?? 0) > (best.z ?? 0)) best = c;
  }
  return best?.guid;
}

const DIE_MAX = 9999;
const clampDie = (n: number): number => Math.min(DIE_MAX, Math.max(0, Math.round(Number.isFinite(n) ? n : 0)));

/**
 * Put a die or marker on the table at a world point. It sits on whatever
 * card is there — or pass `on` to put it on a specific card, fanned out
 * beside anything already sitting on it.
 */
export const addDie = undoable(
  'add die',
  (at: { x: number; y: number }, die: Partial<Omit<DieState, 'on'>> = {}, on?: string, guid: string = newGuid()): void => {
    const { s, me } = ctx();
    const host = on ? s.cards[on] : undefined;
    const n = host ? diceOn(host.guid).length : 0;
    const x = host ? host.x + (n % 3) * DIE * 0.55 - (n ? DIE * 0.3 : 0) : at.x;
    const y = host ? host.y + Math.floor(n / 3) * DIE * 0.55 : at.y;
    sendState([
      cardEvent({
        ...defaultCardState(guid),
        ownerId: me,
        controllerId: me,
        zone: 'battlefield',
        x,
        y,
        z: topZ() + 1,
        die: {
          kind: die.kind ?? 'die',
          value: clampDie(die.value ?? 1),
          sides: die.sides,
          label: die.label || undefined,
          glyph: die.glyph,
          hidden: die.hidden || undefined,
          on: host?.guid ?? dieHostAt(x, y),
        },
      }),
    ]);
  }
);

/** Change a die/marker: its value, caption, anything in DieState. */
export const setDie = undoable('die change', (guid: string, patch: Partial<DieState>): void => {
  const cur = ctx().s.cards[guid];
  if (!cur?.die) return;
  const die = { ...cur.die, ...patch };
  die.value = clampDie(die.value);
  die.label = die.label?.trim() || undefined;
  sendState([cardEvent({ ...cur, die })]);
});

/** A two-sided die, until somebody sets it to something else. */
export const isCoin = (die: Pick<DieState, 'value' | 'sides'>): boolean => die.sides === 2 && (die.value === 1 || die.value === 2);
const coinSide = (value: number): 'heads' | 'tails' => (value === 1 ? 'heads' : 'tails');

/** Turn a die up or down by `delta` (never below zero). */
export function bumpDie(guid: string, delta: number): void {
  const die = ctx().s.cards[guid]?.die;
  if (die?.kind !== 'die') return;
  // A coin only has the other side.
  setDie(guid, { value: isCoin(die) ? 3 - die.value : die.value + delta });
}

/** Roll a die on the table: it lands on a random face, and the log says so. */
export const rollTableDie = undoable('roll die', (guid: string, sides: number): void => {
  const { s, myName } = ctx();
  const cur = s.cards[guid];
  if (!cur?.die) return;
  const result = 1 + secureRandomInt(sides);
  sendState([
    cardEvent({ ...cur, die: { ...cur.die, value: result, sides } }),
    sides === 2
      ? logEvent({ kind: 'coin', text: `${myName} flipped ${coinSide(result)}`, result: coinSide(result) })
      : logEvent({ kind: 'roll', text: `${myName} rolled a d${sides}: ${result}`, die: sides, result }),
  ]);
});

/** A die thrown (or knocked) across the table in realism mode has landed. */
export const landDie = undoable(
  'throw die',
  (guid: string, at: { x: number; y: number }, value: number, sides: number, how: 'thrown' | 'knocked'): void => {
    const { s, myName } = ctx();
    const cur = s.cards[guid];
    if (!cur?.die) return;
    const was = cur.die.value;
    const events: StateEvent[] = [
      cardEvent({ ...cur, ...at, z: topZ() + 1, die: { ...cur.die, value, sides, on: dieHostAt(at.x, at.y) } }),
    ];
    const coin = sides === 2;
    if (how === 'thrown' && coin) events.push(logEvent({ kind: 'note', text: `${myName} flipped a coin: ${coinSide(value)}` }));
    else if (how === 'thrown') events.push(logEvent({ kind: 'note', text: `${myName} threw a d${sides}: ${value}` }));
    else if (value !== was) events.push(logEvent({ kind: 'note', text: coin ? `${myName} knocked a coin over to ${coinSide(value)}` : `${myName} knocked a die from ${was} to ${value}` }));
    sendState(events);
  }
);

/** A second die/marker like this one, beside it. */
export const copyDie = undoable('copy die', (guid: string): void => {
  const cur = ctx().s.cards[guid];
  if (!cur?.die) return;
  const { on: _on, ...die } = cur.die;
  addDie({ x: cur.x + DIE * 0.7, y: cur.y + DIE * 0.3 }, die);
});

// --- Ballots: secret choices, written down and placed face down --------------

const ballotsDown = (): CardState[] =>
  Object.values(ctx().s.cards).filter((c) => c.zone === 'battlefield' && c.die?.kind === 'ballot' && c.die.hidden);

/** How many ballots are lying face down on the table. */
export const hiddenBallotCount = (): number => ballotsDown().length;

/** Write a ballot and put it face down (on card `on`, if given). */
export const addBallot = undoable('ballot', (at: { x: number; y: number }, text: string, on?: string): void => {
  const { myName } = ctx();
  addDie(at, { kind: 'ballot', label: text, hidden: true }, on);
  sendState([logEvent({ kind: 'note', text: `${myName} put a ballot face down` })]);
});

/**
 * Rewrite a ballot. Changing one that's face down is announced (not what it
 * says) — nobody can quietly switch their answer after the others show.
 */
export const writeBallot = undoable('ballot', (guid: string, text: string): void => {
  const { s, myName } = ctx();
  const cur = s.cards[guid];
  if (cur?.die?.kind !== 'ballot') return;
  setDie(guid, { label: text });
  if (cur.die.hidden) {
    const did = cur.die.label ? 'rewrote a face-down ballot' : 'filled in a ballot';
    sendState([logEvent({ kind: 'note', text: `${myName} ${did}` })]);
  }
});

/**
 * Call a secret vote: a blank face-down ballot for each player ('all') or
 * each of my opponents, on the corner of their mat nearest the middle of the
 * table. Nobody is made to do anything — a ballot left blank stays blank, and
 * anyone can reveal whenever the table is ready. Loose ballots from an
 * earlier vote are cleared; one sitting on a card is somebody's standing
 * secret and stays.
 */
export const holdVote = undoable('secret vote', (who: 'all' | 'opponents'): void => {
  const { s, me, myName } = ctx();
  const seats = occupiedSeats();
  const voters = s.players.filter((p) => who === 'all' || p.playerId !== me);
  if (!voters.length) return;
  const events: StateEvent[] = Object.values(s.cards)
    .filter((c) => c.die?.kind === 'ballot' && !c.die.on)
    .map((c) => cardEvent({ ...c, del: true }));
  const base = topZ();
  const mid = TABLE / 2;
  const within = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  voters.forEach((p, i) => {
    const r = matRect(p.seat, (q) => seats.includes(q));
    events.push(
      cardEvent({
        ...defaultCardState(newGuid()),
        ownerId: p.playerId,
        controllerId: p.playerId,
        zone: 'battlefield',
        x: within(mid, r.x0 + BALLOT_W * 0.7, r.x1 - BALLOT_W * 0.7),
        y: within(mid, r.y0 + BALLOT_H * 0.9, r.y1 - BALLOT_H * 0.9),
        z: base + 1 + i,
        die: { kind: 'ballot', value: 0, hidden: true },
      })
    );
  });
  events.push(
    logEvent({
      kind: 'note',
      text: `${myName} called a secret vote — ${who === 'all' ? 'everyone' : `${myName}'s opponents`}: write on your ballot`,
    })
  );
  sendState(events);
});

/** Turn ballots face up — the given ones, or every face-down ballot. */
export const revealBallots = undoable('reveal ballots', (guids?: string[]): void => {
  const { myName } = ctx();
  const down = ballotsDown().filter((c) => !guids || guids.includes(c.guid));
  if (!down.length) return;
  const events: StateEvent[] = down.map((c) => cardEvent({ ...c, die: { ...c.die!, hidden: undefined } }));
  const said = down.map((c) => `${nameOf(c.ownerId)}: “${c.die!.label ?? ''}”`).join(', ');
  events.push(
    logEvent({ kind: 'reveal', text: `${myName} revealed ${down.length > 1 ? `${down.length} ballots` : 'a ballot'} — ${said}` })
  );
  sendState(events);
});

/** Turn a ballot back face down. */
export const hideBallot = undoable('hide ballot', (guid: string): void => {
  const cur = ctx().s.cards[guid];
  if (cur?.die?.kind === 'ballot') sendState([cardEvent({ ...cur, die: { ...cur.die, hidden: true } })]);
});

/** Clear the table of ballots once the vote is done. */
export const removeAllBallots = undoable('remove ballots', (): void => {
  removeDice(Object.values(ctx().s.cards).filter((c) => c.die?.kind === 'ballot').map((c) => c.guid));
});

export const removeDice = undoable('remove die', (guids: string[]): void => {
  const { s } = ctx();
  const events = guids.filter((g) => s.cards[g]?.die).map((g) => cardEvent({ ...s.cards[g], del: true }));
  if (events.length) sendState(events);
});

// --- Dice, turns, resets ----------------------------------------------------

function secureRandomInt(maxExclusive: number): number {
  return Math.floor((crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) * maxExclusive);
}

export function rollDie(sides: number): void {
  const { myName } = ctx();
  const result = 1 + secureRandomInt(sides);
  sendState([
    logEvent({ kind: 'roll', text: `${myName} rolled a d${sides}: ${result}`, die: sides, result }),
  ]);
}

export function flipCoin(): void {
  const { myName } = ctx();
  const result = secureRandomInt(2) === 0 ? 'heads' : 'tails';
  sendState([logEvent({ kind: 'coin', text: `${myName} flipped ${result}`, result })]);
}

/**
 * G-5 shortcut: untap all + draw, announced as one turn. Claims the turn
 * marker — deliberately free-for-all, anyone may take it at any time ("I'm
 * done" is said out of band). The count bumps only when the marker actually
 * changes hands, so re-taking your own turn doesn't inflate it.
 */
export const takeTurn = undoable('take turn', (): void => {
  const { s, me, myName } = ctx();
  untapAll();
  drawCards(1);
  const alreadyMine = s.room?.turnPlayerId === me;
  const turn = (s.room?.turn ?? 0) + (alreadyMine ? 0 : 1);
  sendState([
    // Spread the room: fields like startingLife must survive a turn change.
    roomEvent({ ...s.room, gameId: s.room?.gameId ?? '', turnPlayerId: me, turn, turnStarted: true }),
    logEvent({ kind: 'turn', text: `${myName} took turn ${turn} (untap, upkeep, draw)` }),
  ]);
});

/**
 * Hand the turn marker to the next seat. Deliberately NO untap/upkeep/draw on
 * their behalf — the recipient still takes their own turn (which won't
 * re-bump the count, since the marker is already theirs).
 */
export const passTurn = undoable('pass turn', (): void => {
  const { s, me, myName } = ctx();
  const seated = [...s.players].sort((a, b) => CLOCKWISE_SEATS.indexOf(a.seat) - CLOCKWISE_SEATS.indexOf(b.seat));
  const i = seated.findIndex((p) => p.playerId === me);
  if (i < 0) return;
  // Alone at the table (goldfishing), the turn passes back to me: it still
  // ends this turn, so the count advances and Take turn untaps/draws.
  const next = seated[(i + 1) % seated.length];
  if (!next) return;
  const solo = next.playerId === me;
  sendState([
    roomEvent({
      ...s.room,
      gameId: s.room?.gameId ?? '',
      turnPlayerId: next.playerId,
      turn: (s.room?.turn ?? 0) + 1,
      turnStarted: false,
    }),
    logEvent({
      kind: 'turn',
      text: solo ? `${myName} ended turn ${s.room?.turn ?? 0}` : `${myName} passed the turn to ${next.name}`,
    }),
  ]);
});

/** G-7: new game. Broadcasts a fresh gameId; every seated client re-sets-up. */
export function resetGame(): void {
  const { s, myName } = ctx();
  clearUndo();
  sendState([
    roomEvent({ gameId: newGuid(), turnPlayerId: null, turn: 0, startingLife: s.room?.startingLife }),
    logEvent({ kind: 'reset', text: `${myName} started a new game — shuffle up!` }),
  ]);
}

// --- Deck import + per-game setup -------------------------------------------

/**
 * Broadcast my pool and set up my side. Starts a game only when there isn't
 * one yet; re-importing mid-game swaps just MY deck — my old cards leave the
 * table (wherever they are), the new deck is dealt, and everyone else's board,
 * life, and the turn carry on. Pool chunks precede the room event so the
 * game-change side effect always sees the NEW deck.
 */
export function importDeck(cards: PoolCard[], opts: { startingLife?: number } = {}): void {
  const { s, me, myName } = ctx();
  const alreadyPlaying = Object.values(s.pool).some((p) => p.ownerId === me && inDeck(p));
  const bumpGame = !s.room?.gameId;
  const gameId = bumpGame ? newGuid() : s.room!.gameId;
  // Mid-game swap: tombstone my old deck's public cards BEFORE the new pool
  // lands, so peers never hold a card whose pool entry has vanished.
  const swapping = !bumpGame && alreadyPlaying;
  // importId must be lexicographically GREATER than any previous import of
  // mine — two imports in the same millisecond would otherwise race.
  let importId = `${Date.now().toString(36)}-${newGuid().slice(0, 8)}`;
  const prevImport = s.poolImports[me];
  if (prevImport && importId <= prevImport) importId = `${prevImport}1`;
  const events: StateEvent[] = [];
  if (swapping) {
    for (const c of Object.values(s.cards)) {
      // My dice stay on the table — unless the card under them is going.
      if (c.die) continue;
      const p = s.pool[c.guid];
      if (c.ownerId === me && !c.del && (!p || inDeck(p))) {
        events.push(cardEvent({ ...c, del: true }), ...sweepDice(c.guid));
      }
    }
  }

  const CHUNK = 15;
  const nChunks = Math.ceil(cards.length / CHUNK) || 1;
  for (let i = 0; i < nChunks; i++) {
    events.push({
      t: 'pool',
      g: gameId,
      by: me,
      seq: nextSeq(`pool#${me}#${i}`),
      chunk: i,
      nChunks,
      importId,
      cards: cards.slice(i * CHUNK, (i + 1) * CHUNK),
    });
  }
  if (bumpGame) {
    events.push({
      t: 'room', g: gameId, by: me, seq: nextSeq('room'),
      room: { gameId, turnPlayerId: null, turn: 0, startingLife: opts.startingLife },
    });
  }
  events.push({
    t: 'log', g: gameId, by: me, seq: nextLogSeq(),
    entry: {
      kind: 'note',
      text: swapping
        ? `${myName} swapped to a new deck (${cards.length} cards)`
        : `${myName} chose a deck (${cards.length} cards)`,
      ts: Date.now(),
    },
  });
  sendState(events);
  dealMySide(gameId, { freshPlayer: !swapping });
}

/**
 * Shuffle up for gameId: library = my pool minus commanders, commanders to
 * the command zone, fresh player state. Idempotent per gameId.
 */
export function runNewGameSetup(gameId: string): void {
  const { s, me } = ctx();
  if (!gameId || s.setupGameId === gameId || s.session?.seat === null) return;
  if (!Object.values(s.pool).some((p) => p.ownerId === me && inDeck(p))) return;
  dealMySide(gameId, { freshPlayer: true });
}

/**
 * Deal my pool: shuffled library, opening hand, commanders to the command
 * zone. `freshPlayer` resets life/counters (new game); a mid-game deck swap
 * keeps them.
 */
function dealMySide(gameId: string, { freshPlayer }: { freshPlayer: boolean }): void {
  const { s, me } = ctx();
  const mine = Object.values(s.pool).filter((p) => p.ownerId === me && inDeck(p));
  if (mine.length === 0) return;
  s.markSetupDone(gameId);
  clearUndo(); // new deck: nothing before shuffle-up is undoable

  const commanders = mine.filter((p) => p.commander);
  const deck = shuffled(mine.filter((p) => !p.commander).map((p) => p.guid));
  // Deal the opening hand automatically (Archidekt playtester behavior).
  const hand = deck.slice(0, OPENING_HAND);
  const library = deck.slice(OPENING_HAND);

  // Every card gets a state in this game — fresh ones, so nothing from a
  // previous game (position, counters, zone) leaks into the new deal.
  const place = (guid: string, zone: ZoneName, order: number): StateEvent => ({
    t: 'card', g: gameId, by: me, seq: nextSeq(`card#${guid}`),
    card: { ...defaultCardState(guid), zone, order },
  });
  const events: StateEvent[] = [
    ...commanders.map((c, i) => place(c.guid, 'command', i + 1)),
    ...hand.map((g, i) => place(g, 'hand', i + 1)),
    ...library.map((g, i) => place(g, 'library', library.length - i)),
  ];
  // Fresh game state via myPlayerState, NOT a bare literal: identity fields
  // (color, playmat) must survive the reset — a literal without color made
  // players snap back to their seat-default color at shuffle-up.
  events.push(
    playerEvent(
      myPlayerState(
        freshPlayer
          ? { life: s.room?.startingLife ?? s.prefs.defaultLife, counters: {}, commanderDamage: {}, topRevealed: false }
          : { topRevealed: false }
      )
    )
  );
  sendState(events);

  // The decision moment: show the dealt hand with Keep / Mulligan.
  if (hand.length > 0) {
    void import('./uiStore').then(({ useUI }) => useUI.getState().openModal({ kind: 'openingHand' }));
  }
}

const OPENING_HAND = 7;

/**
 * Mulligan (Archidekt-style): the whole hand shuffles back in, draw 7 again.
 * London-rule bottoming is left to the player ("to library (bottom)").
 */
export const mulligan = undoable('mulligan', (): void => {
  const { s, me, myName } = ctx();
  const deck = shuffled([...libraryGuids(s.cards, me), ...handGuids(s.cards, me)]);
  if (deck.length === 0) return;
  const hand = deck.slice(0, OPENING_HAND);
  const events = libraryOrderEvents(deck.slice(OPENING_HAND));
  hand.forEach((guid, i) => events.push(cardEvent({ ...tidied(currentCard(guid)), zone: 'hand', order: i + 1 })));
  events.push(logEvent({ kind: 'shuffle', text: `${myName} took a mulligan` }));
  sendState(events);
});
