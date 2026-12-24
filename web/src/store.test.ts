/**
 * Client game-logic regression tests: the store's event application (seq
 * guards, epochs) and the action layer — where a hand and a library are
 * ordinary zones of synced cards — with the network mocked out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CardState, PoolCard, StateEvent } from '@playmat/shared';

// Capture published events; apply them optimistically exactly like the real
// sendState does, so actions behave as in the browser.
const published: StateEvent[] = [];
vi.mock('./connection', () => ({
  sendState: (events: StateEvent[]) => {
    published.push(...events);
    for (const ev of events) useGame.getState().applyStateEvent(ev);
  },
  sendEphemeral: () => undefined,
}));

const { useGame } = await import('./store');
const actions = await import('./actions');
const { useUI } = await import('./uiStore');
const { matRect, matSeatAt, matSlots, relativeEdge } = await import('./view');
const { handGuids, libraryGuids } = await import('./zones');

type Snap = ReturnType<typeof useGame.getState>;
/** A library, top first / a hand, left to right — mine unless told otherwise. */
const lib = (s: Snap = useGame.getState(), who = ME) => libraryGuids(s.cards, who);
const hand = (s: Snap = useGame.getState(), who = ME) => handGuids(s.cards, who);

const ME = 'me-player';
const FOE = 'foe-player';

function seedSession() {
  useGame.setState({
    session: { roomCode: 'ROOM1', playerId: ME, seat: 0, token: 't', rejoinKey: 'r', name: 'Me' },
    players: [
      { playerId: ME, seat: 0, name: 'Me', joinedAt: 1 },
      { playerId: FOE, seat: 1, name: 'Foe', joinedAt: 2 },
    ],
    playerStates: {},
    room: null,
    pool: {},
    cards: {},
    seqs: {},
    poolImports: {},
    log: [],
    liveRoll: null,
    selection: [],
    setupGameId: null,
  });
}

function mkPool(n: number, opts: Partial<PoolCard> = {}): PoolCard[] {
  return Array.from({ length: n }, (_, i) => ({
    guid: `c${i}`,
    ownerId: ME,
    sf: { id: `sf${i}`, name: `Card ${i}`, layout: 'normal', faces: [{ name: `Card ${i}`, img: 'x' }] },
    ...opts,
  }));
}

beforeEach(() => {
  published.length = 0;
  seedSession();
});

it('shows each live roll once despite clock skew, later log lines and replay', () => {
  const apply = useGame.getState().applyStateEvent;
  const roll: StateEvent = { t: 'log', g: 'g1', by: FOE, seq: 1,
    entry: { kind: 'roll', text: 'Foe rolled a d20: 12', die: 20, result: 12, ts: Date.now() - 15000 } };
  apply(roll);
  apply({ ...roll, seq: 2, entry: { kind: 'note', text: 'Another action', ts: Date.now() } });
  expect(useGame.getState().liveRoll?.result).toBe(12);
  useGame.setState({ liveRoll: null });
  apply(roll);
  apply({ ...roll, seq: 3 }, { deriveLog: false });
  expect(useGame.getState().liveRoll).toBeNull();
  apply({ ...roll, seq: 4, entry: { kind: 'coin', text: 'Heads', result: 'heads', ts: roll.entry.ts } });
  expect(useGame.getState().liveRoll?.result).toBe('heads');
});

describe('seq guards', () => {
  const cardEv = (seq: number, by: string, x: number): StateEvent => ({
    t: 'card', g: 'g1', by, seq,
    card: { guid: 'k', zone: 'battlefield', ownerId: FOE, controllerId: FOE, x, y: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 },
  });

  it('discards stale and equal seqs, applies newer', () => {
    const s = useGame.getState();
    s.applyStateEvent(cardEv(2, FOE, 100));
    expect(useGame.getState().cards['k'].x).toBe(100);
    useGame.getState().applyStateEvent(cardEv(1, FOE, 50));
    expect(useGame.getState().cards['k'].x).toBe(100); // stale dropped
    useGame.getState().applyStateEvent(cardEv(2, FOE, 60));
    expect(useGame.getState().cards['k'].x).toBe(100); // equal dropped
    useGame.getState().applyStateEvent(cardEv(3, FOE, 70));
    expect(useGame.getState().cards['k'].x).toBe(70);
  });

  it('breaks seq ties deterministically by publisher id', () => {
    useGame.getState().applyStateEvent(cardEv(5, 'aaa', 1));
    useGame.getState().applyStateEvent(cardEv(5, 'zzz', 2));
    expect(useGame.getState().cards['k'].x).toBe(2); // zzz > aaa wins
    useGame.getState().applyStateEvent(cardEv(5, 'mmm', 3));
    expect(useGame.getState().cards['k'].x).toBe(2); // mmm < zzz dropped
  });
});

describe('deck import + setup', () => {
  it('imports 100 cards, commanders to command zone, opening 7 dealt', () => {
    const pool = mkPool(100);
    pool[0].commander = true;
    actions.importDeck(pool);
    const s = useGame.getState();
    expect(Object.keys(s.pool)).toHaveLength(100);
    expect(lib(s)).toHaveLength(92);
    expect(hand(s)).toHaveLength(7);
    expect(lib(s)).not.toContain('c0');
    expect(hand(s)).not.toContain('c0');
    expect(s.cards['c0']?.zone).toBe('command');
    expect(s.playerStates[ME].life).toBe(40);
    // Every card of the deck has a synced state — nothing lives client-side.
    expect(Object.keys(s.cards)).toHaveLength(100);
    expect(published.filter((e) => e.t === 'card')).toHaveLength(100);
    expect(s.room?.gameId).toBeTruthy();
    expect(s.setupGameId).toBe(s.room?.gameId);
  });

  it('re-import replaces the pool entirely (importId epoch)', () => {
    actions.importDeck(mkPool(10));
    const g1 = useGame.getState().room?.gameId;
    actions.importDeck(mkPool(5).map((c) => ({ ...c, guid: `n${c.guid}` })));
    const s = useGame.getState();
    expect(s.room?.gameId).toBe(g1); // re-import swaps my deck, not the game
    const mine = Object.values(s.pool).filter((p) => p.ownerId === ME);
    expect(mine.map((p) => p.guid).sort()).toEqual(['nc0', 'nc1', 'nc2', 'nc3', 'nc4']);
    // 5-card deck: all 5 dealt into the opening hand, library empty.
    expect(hand(s)).toHaveLength(5);
    expect(lib(s)).toHaveLength(0);
  });

  it('mid-game deck swap leaves the rest of the table alone', () => {
    const pool = mkPool(10);
    pool[0].commander = true;
    actions.importDeck(pool);
    const g1 = useGame.getState().room!.gameId;
    // A foe's permanent, my turn marker, and a life change already in play.
    useGame.getState().applyStateEvent({
      t: 'card', g: g1, by: FOE, seq: 1,
      card: { guid: 'foeCard', zone: 'battlefield', ownerId: FOE, controllerId: FOE, x: 0, y: 0, z: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 },
    });
    actions.takeTurn();
    actions.setLife(ME, 35);
    const turnBefore = useGame.getState().room!.turn;

    actions.importDeck(mkPool(8).map((c) => ({ ...c, guid: `n${c.guid}` })));
    const s = useGame.getState();
    expect(s.room?.gameId).toBe(g1);
    expect(s.room?.turn).toBe(turnBefore);
    expect(s.cards['foeCard']).toBeDefined();
    expect(s.cards['c0']).toBeUndefined(); // old commander left the table
    expect(Object.values(s.cards).some((c) => c.ownerId === ME && c.guid.startsWith('c'))).toBe(false);
    expect([...lib(s), ...hand(s)].sort()).toEqual(
      ['nc0', 'nc1', 'nc2', 'nc3', 'nc4', 'nc5', 'nc6', 'nc7']
    );
    expect(s.playerStates[ME].life).toBe(35); // life survives the swap
  });

  it('mulligan shuffles the hand back and draws 7 again', () => {
    actions.importDeck(mkPool(20)); // 13 library / 7 hand
    const before = useGame.getState();
    const all = [...lib(before), ...hand(before)].sort();
    actions.mulligan();
    const s = useGame.getState();
    expect(hand(s)).toHaveLength(7);
    expect(lib(s)).toHaveLength(13);
    expect([...lib(s), ...hand(s)].sort()).toEqual(all);
  });

  it('search-to-top shuffles, then puts the picks on top in order', () => {
    actions.importDeck(mkPool(20)); // 13 library / 7 hand
    const before = lib();
    const picks = [before[9], before[4]];
    actions.shuffleLibrary({ top: [...picks, 'not-in-library'] });
    const s = useGame.getState();
    expect(lib(s).slice(0, 2)).toEqual(picks);
    expect([...lib(s)].sort()).toEqual([...before].sort());
    // The very next draw is the first pick.
    actions.drawCards(1);
    expect(hand().at(-1)).toBe(picks[0]);
  });

  it('anyone can shuffle or draw from anyone\'s library — it is all synced state', () => {
    actions.importDeck(mkPool(20));
    const g = useGame.getState().room!.gameId;
    // Foe's three-card library, as their client would have dealt it.
    ['f1', 'f2', 'f3'].forEach((guid, i) =>
      useGame.getState().applyStateEvent({
        t: 'card', g, by: FOE, seq: 1,
        card: { guid, zone: 'library', ownerId: FOE, controllerId: FOE, x: 0, y: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 3 - i },
      })
    );
    expect(lib(undefined, FOE)).toEqual(['f1', 'f2', 'f3']);
    actions.drawCards(1, FOE);
    expect(hand(undefined, FOE)).toEqual(['f1']);
    actions.shuffleLibrary({ ownerId: FOE, top: ['f3'] });
    expect(lib(undefined, FOE)).toEqual(['f3', 'f2']);
    actions.millCards(1, FOE);
    expect(useGame.getState().cards['f3'].zone).toBe('graveyard');
    expect(lib(undefined, FOE)).toEqual(['f2']);
  });

  it('stale pool chunks from an older import are ignored', () => {
    actions.importDeck(mkPool(3));
    const s = useGame.getState();
    const g = s.room!.gameId;
    // A straggler chunk from an older (lexicographically smaller) import:
    s.applyStateEvent({
      t: 'pool', g, by: ME, seq: 99, chunk: 7, nChunks: 8, importId: '0000-old',
      cards: [{ guid: 'ghost', ownerId: ME, sf: { id: 'x', name: 'Ghost', layout: 'normal', faces: [] } }],
    });
    expect(useGame.getState().pool['ghost']).toBeUndefined();
  });
});

describe('planeswalkers', () => {
  it('enter face up with their printed loyalty; face down or re-moved, no change', () => {
    const pw: PoolCard = {
      guid: 'pw1', ownerId: ME,
      sf: { id: 'p', name: 'Liliana', layout: 'normal', faces: [{ name: 'Liliana', img: '', type: 'Legendary Planeswalker — Liliana', loyalty: '3' }] },
    };
    const pw2: PoolCard = { ...pw, guid: 'pw2' };
    actions.importDeck([pw, pw2, ...mkPool(10)]);
    actions.moveCard('pw1', { zone: 'battlefield', x: 500, y: 1900 });
    expect(useGame.getState().cards['pw1'].counters).toEqual({ loyalty: 3 });
    actions.setCounter('pw1', 'loyalty', 5);
    actions.moveCard('pw1', { zone: 'battlefield', x: 700, y: 1900 }); // moving on the table keeps it
    expect(useGame.getState().cards['pw1'].counters).toEqual({ loyalty: 5 });
    actions.moveCard('pw2', { zone: 'battlefield', x: 900, y: 1900, faceDown: true });
    expect(useGame.getState().cards['pw2'].counters).toEqual({});
    actions.moveCard('c0', { zone: 'battlefield', x: 1100, y: 1900 }); // not a planeswalker
    expect(useGame.getState().cards['c0'].counters).toEqual({});
  });
});

describe('creature status + base P/T', () => {
  it('sticks on the battlefield and clears when the card leaves', () => {
    actions.importDeck(mkPool(10));
    const g = hand()[0];
    actions.playFromHand(g, 500, 1900);
    actions.setCreatureStatus(g, true, { p: '5', t: '5' }); // animate it
    expect(useGame.getState().cards[g]).toMatchObject({ creature: true, basePT: { p: '5', t: '5' } });
    actions.moveCard(g, { zone: 'battlefield', x: 700, y: 1900 }); // still on the table
    expect(useGame.getState().cards[g].creature).toBe(true);
    actions.moveCard(g, { zone: 'graveyard' });
    expect(useGame.getState().cards[g].creature).toBeUndefined();
    expect(useGame.getState().cards[g].basePT).toBeUndefined();
    actions.undoLast();
    expect(useGame.getState().cards[g]).toMatchObject({ creature: true, basePT: { p: '5', t: '5' } });
  });
});

describe('hand and library are ordinary zones', () => {
  beforeEach(() => actions.importDeck(mkPool(20)));

  it('draw moves the top cards to the right end of the hand, in order', () => {
    const openingHand = hand(); // 7 dealt at setup
    const top = lib().slice(0, 3);
    published.length = 0;
    actions.drawCards(3);
    expect(hand()).toEqual([...openingHand, ...top]);
    expect(lib()).toHaveLength(10);
    // One card event per card drawn, and the log never names them.
    expect(published.filter((e) => e.t === 'card')).toHaveLength(3);
    const text = useGame.getState().log.map((l) => l.text).join('\n');
    expect(text).toContain('drew 3 cards');
    expect(text).not.toMatch(/moved Card \d+ to hand/);
  });

  it('play from hand publishes the card; discard clears battlefield state', () => {
    actions.drawCards(3);
    const guid = hand()[0];
    actions.playFromHand(guid, 500, 600);
    let s = useGame.getState();
    expect(s.cards[guid]).toMatchObject({ zone: 'battlefield', x: 500, y: 600 });
    expect(hand()).toHaveLength(9);

    actions.tapCards([guid], true);
    actions.setCounter(guid, '+1/+1', 3);
    actions.moveCard(guid, { zone: 'graveyard' });
    s = useGame.getState();
    expect(s.cards[guid]).toMatchObject({ zone: 'graveyard', tapped: false, counters: {}, order: 1 });
  });

  it('a card goes to the top, the bottom, or the Nth spot of a library', () => {
    const [a, b, c] = hand();
    actions.moveCard(a, { zone: 'library', pos: 'bottom' });
    expect(lib().at(-1)).toBe(a);
    actions.moveCard(b, { zone: 'library' }); // top is the default
    expect(lib()[0]).toBe(b);
    actions.moveCard(c, { zone: 'library', pos: 2 });
    expect(lib()[2]).toBe(c);
    expect(lib()).toHaveLength(16);
  });

  it('a tucked permanent is just a card again: untapped, face up, no counters', () => {
    const guid = hand()[0];
    actions.playFromHand(guid, 0, 0, true);
    actions.tapCards([guid], true);
    actions.setCounter(guid, 'charge', 2);
    actions.moveCard(guid, { zone: 'library', pos: 'top' });
    expect(useGame.getState().cards[guid]).toMatchObject({
      zone: 'library', tapped: false, faceDown: false, counters: {}, revealed: false,
    });
    expect(lib()[0]).toBe(guid);
  });

  it('hand cards reorder and take a dropped card at the slot the fan opened', () => {
    const start = hand(); // 7 cards
    actions.reorderHand(start[0], 3); // slot counts the hand WITHOUT the moved card
    expect(hand()).toEqual([start[1], start[2], start[3], start[0], start[4], start[5], start[6]]);
    const top = lib()[0];
    actions.moveCard(top, { zone: 'hand', handIndex: 0 });
    expect(hand()[0]).toBe(top);
    actions.moveCard(lib()[0], { zone: 'hand' }); // no slot: rightmost
    expect(hand()).toHaveLength(9);
    expect(hand().at(-1)).not.toBe(top);
  });

  /** A card event the foe publishes about one of MY cards. */
  const foeMoves = (guid: string, patch: Partial<CardState>): StateEvent => ({
    t: 'card', g: useGame.getState().room!.gameId, by: FOE, seq: 90,
    card: {
      guid, zone: 'graveyard', ownerId: ME, controllerId: ME, x: 0, y: 0,
      tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 1,
      ...patch,
    },
  });

  it('a peer acting on my hand or library needs no help from my client', () => {
    const inHand = hand()[0];
    const onTop = lib()[0];
    useGame.getState().applyStateEvent(foeMoves(inHand, { zone: 'graveyard' })); // Duress
    useGame.getState().applyStateEvent(foeMoves(onTop, { zone: 'exile' })); // mill-exile
    expect(hand()).not.toContain(inHand);
    expect(hand()).toHaveLength(6);
    expect(lib()).not.toContain(onTop);
    expect(lib()).toHaveLength(12);
    // And a bounce lands in my hand, a tuck in my library — once each.
    useGame.getState().applyStateEvent({ ...foeMoves(inHand, { zone: 'hand', order: 99 }), seq: 91 });
    expect(hand().at(-1)).toBe(inHand);
    useGame.getState().applyStateEvent({ ...foeMoves(inHand, { zone: 'library', order: 99 }), seq: 92 });
    expect(hand()).not.toContain(inHand);
    expect(lib().filter((g) => g === inHand)).toHaveLength(1);
    expect(lib()[0]).toBe(inHand);
  });

  it('a card may only be placed in its own owner\'s non-battlefield zones', () => {
    const guid = lib()[0];
    expect(actions.canPlaceIn(guid, 'graveyard', ME)).toBe(true);
    expect(actions.canPlaceIn(guid, 'graveyard', FOE)).toBe(false);
    expect(actions.canPlaceIn(guid, 'library', FOE)).toBe(false);
    expect(actions.canPlaceIn(guid, 'hand', FOE)).toBe(false);
    // The battlefield is exempt: you may control an opponent's permanent.
    expect(actions.canPlaceIn(guid, 'battlefield', FOE)).toBe(true);
  });

  it('a snapshot is the whole truth: hand and library come back from it', () => {
    actions.drawCards(2);
    const s = useGame.getState();
    const before = { hand: hand(), lib: lib() };
    const snap = {
      roomCode: 'ROOM1', players: s.players, playerStates: Object.values(s.playerStates), room: s.room,
      pools: Object.values(s.pool), cards: Object.values(s.cards), seqs: s.seqs, logs: [],
      poolImports: s.poolImports, draft: {},
    };
    useGame.setState({ cards: {}, pool: {}, playerStates: {} }); // a fresh page load
    useGame.getState().applySnapshot(snap);
    expect(hand()).toEqual(before.hand);
    expect(lib()).toEqual(before.lib);
  });

  it('scry: kept cards go on top in order, the rest underneath', () => {
    const [a, b, c] = lib();
    actions.commitPeek({ seen: 3, keepTop: [c, a], toBottom: [b] });
    expect(lib().slice(0, 2)).toEqual([c, a]);
    expect(lib().at(-1)).toBe(b);
    expect(lib()).toHaveLength(13);
  });

  it('moving a peer-owned card sends it to THEIR zone, never mine', () => {
    useGame.setState({
      pool: { ...useGame.getState().pool, foecard: { guid: 'foecard', ownerId: FOE } },
    });
    actions.moveCard('foecard', { zone: 'graveyard' });
    const s = useGame.getState();
    const c = s.cards['foecard'];
    expect(c.zone).toBe('graveyard');
    expect(c.zoneOwnerId ?? c.ownerId).toBe(FOE);
    expect(hand(s)).not.toContain('foecard');
    expect(lib(s)).not.toContain('foecard');
  });
});

describe('game state', () => {
  beforeEach(() => actions.importDeck(mkPool(10)));

  it('take turn claims the marker; the count bumps only when it changes hands', () => {
    actions.takeTurn();
    let s = useGame.getState();
    expect(s.room?.turnPlayerId).toBe(ME);
    expect(s.room?.turn).toBe(1);
    // Re-taking your own turn (double click) is the same turn — no double count.
    actions.takeTurn();
    expect(useGame.getState().room?.turn).toBe(1);
    // Free-for-all: a peer just takes the next turn (there is no pass step).
    s = useGame.getState();
    s.applyStateEvent({
      t: 'room', g: s.room!.gameId, by: FOE, seq: s.seqs['room'].seq + 1,
      room: { gameId: s.room!.gameId, turnPlayerId: FOE, turn: (s.room!.turn ?? 0) + 1 },
    });
    expect(useGame.getState().room?.turn).toBe(2);
    // Taking it back is a fresh turn again.
    actions.takeTurn();
    s = useGame.getState();
    expect(s.room?.turnPlayerId).toBe(ME);
    expect(s.room?.turn).toBe(3);
  });

  it('passes clockwise around the mats regardless of join order and skips empty seats', () => {
    const session = useGame.getState().session!;
    for (const order of [[0, 1, 2], [0, 3, 1, 2], [0, 4, 3, 1, 2], [0, 3, 2]]) {
      const players = [...order].sort((a, b) => a - b).map(seat => ({
        seat, name: 'Player ' + seat, playerId: 'p' + seat, joinedAt: seat,
      }));
      order.forEach((seat, i) => {
        useGame.setState({ players, session: { ...session, seat, playerId: 'p' + seat } });
        actions.passTurn();
        expect(useGame.getState().room?.turnPlayerId).toBe('p' + order[(i + 1) % order.length]);
      });
    }
  });

  it('solo (goldfishing): passing hands the turn back to me as a new turn', () => {
    useGame.setState({ players: useGame.getState().players.filter((p) => p.playerId === ME) });
    actions.takeTurn();
    expect(useGame.getState().room?.turn).toBe(1);
    actions.passTurn();
    let s = useGame.getState();
    expect(s.room?.turnPlayerId).toBe(ME);
    expect(s.room?.turn).toBe(2);
    expect(s.room?.turnStarted).toBe(false); // UI shows the gold Take turn
    const handBefore = hand(s).length;
    actions.takeTurn();
    s = useGame.getState();
    expect(s.room?.turn).toBe(2); // no double count
    expect(s.room?.turnStarted).toBe(true);
    expect(hand(s).length).toBe(handBefore + 1);
  });

  it('taking and passing the turn keep the room settings (draft matches stay at 20 life)', () => {
    const s = useGame.getState();
    s.applyStateEvent({
      t: 'room', g: s.room!.gameId, by: FOE, seq: s.seqs['room'].seq + 1,
      room: { ...s.room!, startingLife: 20 },
    });
    actions.takeTurn();
    expect(useGame.getState().room?.startingLife).toBe(20);
    actions.passTurn();
    expect(useGame.getState().room?.startingLife).toBe(20);
  });

  it('a passed turn arrives unstarted; taking it starts it without a recount', () => {
    actions.takeTurn();
    // Foe passes the marker to me (as their client would publish it).
    let s = useGame.getState();
    s.applyStateEvent({
      t: 'room', g: s.room!.gameId, by: FOE, seq: s.seqs['room'].seq + 1,
      room: { gameId: s.room!.gameId, turnPlayerId: ME, turn: 2, turnStarted: false },
    });
    expect(useGame.getState().room?.turnStarted).toBe(false); // UI shows Take turn
    actions.takeTurn();
    s = useGame.getState();
    expect(s.room?.turnStarted).toBe(true); // UI swaps to Pass turn
    expect(s.room?.turn).toBe(2);
    actions.passTurn();
    s = useGame.getState();
    expect(s.room?.turnPlayerId).toBe(FOE);
    expect(s.room?.turnStarted).toBe(false);
  });

  it('lands slot into the edge row, spells into the center row, taken slots skip', () => {
    const land: PoolCard = {
      guid: 'land1', ownerId: ME,
      sf: { id: 'l', name: 'Swamp', layout: 'normal', faces: [{ name: 'Swamp', img: '', type: 'Basic Land — Swamp' }] },
    };
    const land2: PoolCard = { ...land, guid: 'land2' };
    const spell: PoolCard = {
      guid: 'spell1', ownerId: ME,
      sf: { id: 's', name: 'Bear', layout: 'normal', faces: [{ name: 'Bear', img: '', type: 'Creature — Bear' }] },
    };
    useGame.setState((s) => ({ pool: { ...s.pool, land1: land, land2, spell1: spell } }));
    const p1 = actions.autoPlayPosition('land1');
    actions.moveCard('land1', { zone: 'battlefield', ...p1 });
    const p2 = actions.autoPlayPosition('land2');
    const ps = actions.autoPlayPosition('spell1');
    // Same row, different slot for the second land; different row for the spell.
    expect(p2).not.toEqual(p1);
    expect(ps.x === p1.x && ps.y === p1.y).toBe(false);
    const seatDepth = (p: { x: number; y: number }) => Math.hypot(p.x - 1200, p.y - 1200);
    // Lands sit farther from the table center (closer to the owner's edge).
    expect(seatDepth(p1)).toBeGreaterThan(seatDepth(ps));
  });

  it('a full slot row overflows into a second layer across the slots, not a pile on one', () => {
    const seats = [0, 1];
    const slots = matSlots(0, matRect(0, (q) => seats.includes(q)), 0);
    const n = slots.length;
    const mkLand = (guid: string): PoolCard => ({
      guid, ownerId: ME,
      sf: { id: guid, name: 'Swamp', layout: 'normal', faces: [{ name: 'Swamp', img: '', type: 'Basic Land — Swamp' }] },
    });
    const pool: Record<string, PoolCard> = {};
    for (let i = 0; i < n + 2; i++) pool[`ld${i}`] = mkLand(`ld${i}`);
    useGame.setState((s) => ({ pool: { ...s.pool, ...pool } }));
    for (let i = 0; i < n; i++) {
      const p = actions.autoPlayPosition(`ld${i}`);
      actions.moveCard(`ld${i}`, { zone: 'battlefield', ...p });
    }
    // Row full: the next two cards layer onto the first two slots in fill
    // order — a small stagger off each base slot — not a cascade off the last.
    const o1 = actions.autoPlayPosition(`ld${n}`);
    actions.moveCard(`ld${n}`, { zone: 'battlefield', ...o1 });
    const o2 = actions.autoPlayPosition(`ld${n + 1}`);
    expect(o1).toEqual({ x: slots[0].x + 32, y: slots[0].y + 24 });
    expect(o2).toEqual({ x: slots[1].x + 32, y: slots[1].y + 24 });
  });

  it('mats never overlap and never cover the DMZ, for any seat occupancy', () => {
    for (let mask = 1; mask < 16; mask++) {
      const seats = [0, 1, 2, 3].filter((s) => mask & (1 << s));
      const rects = seats.map((s) => matRect(s, (q) => seats.includes(q)));
      for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i];
          const b = rects[j];
          const overlap = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
          expect(overlap, `seats ${seats.join(',')}: mats ${seats[i]} and ${seats[j]} overlap`).toBe(false);
        }
      }
      // The table center stays neutral ground.
      expect(matSeatAt(1200, 1200, seats)).toBeNull();
      // Every mat is big enough for its two slot rows.
      for (const s of seats) {
        expect(matSlots(s, matRect(s, (q) => seats.includes(q)), 0).length).toBeGreaterThanOrEqual(3);
      }
    }
  });

  it('squeezes in a fifth player, whoever else is there, with room for everyone', () => {
    for (let mask = 0; mask < 16; mask++) {
      const seats = [0, 1, 2, 3, 4].filter((s) => s === 4 || mask & (1 << s));
      const rects = seats.map((s) => matRect(s, (q) => seats.includes(q)));
      rects.forEach((a, i) => {
        expect(Math.min(a.x0, a.y0, 2400 - a.x1, 2400 - a.y1)).toBeGreaterThan(0);
        for (const b of rects.slice(i + 1)) {
          expect(a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1).toBe(false);
        }
        for (const row of [0, 1] as const) {
          const slots = matSlots(seats[i], a, row);
          expect(slots.length).toBeGreaterThanOrEqual(2);
          for (const p of slots) expect(matSeatAt(p.x, p.y, seats)).toBe(seats[i]);
        }
      });
    }
    // Every tray has a place of its own, and mine is always at the bottom.
    for (const me of [0, 1, 2, 3, 4]) {
      expect(new Set([0, 1, 2, 3, 4].map((s) => relativeEdge(s, me))).size).toBe(5);
      expect(relativeEdge(me, me)).toBe('bottom');
    }
  });

  it('pinwheels counter-clockwise: each seat owns its front-RIGHT corner', () => {
    const seats = [0, 1, 2, 3];
    // Full table: the corner on each seat's right hand is always theirs.
    expect(matSeatAt(2290, 2290, seats)).toBe(0); // SE — seat 0 faces north, right = east
    expect(matSeatAt(110, 110, seats)).toBe(1); // NW
    expect(matSeatAt(2290, 110, seats)).toBe(2); // NE
    expect(matSeatAt(110, 2290, seats)).toBe(3); // SW
  });

  it('dropping a card on a mat claims control for that mat\'s player; the DMZ does not', () => {
    const guid = lib()[0];
    const seats = [0, 1];
    // Deep inside FOE's (seat 1) mat:
    const foeSpot = matSlots(1, matRect(1, (q) => seats.includes(q)), 1)[0];
    actions.moveCard(guid, { zone: 'battlefield', x: foeSpot.x, y: foeSpot.y });
    expect(useGame.getState().cards[guid].controllerId).toBe(FOE);
    // Dragging to the DMZ keeps the current controller…
    actions.moveCardsGroup([{ guid, x: 1200, y: 1200 }]);
    expect(useGame.getState().cards[guid].controllerId).toBe(FOE);
    // …and onto my own mat takes it back (with a log line).
    const mySpot = matSlots(0, matRect(0, (q) => seats.includes(q)), 1)[0];
    actions.moveCardsGroup([{ guid, x: mySpot.x, y: mySpot.y }]);
    expect(useGame.getState().cards[guid].controllerId).toBe(ME);
    expect(useGame.getState().log.some((l) => /now controls/.test(l.text))).toBe(true);
    // Leaving the battlefield resets control to the owner.
    actions.moveCard(guid, { zone: 'graveyard' });
    expect(useGame.getState().cards[guid].controllerId).toBe(ME);
  });

  it('proliferate adds one of each existing counter and touches nothing else', () => {
    const [a, b, c] = hand();
    actions.playFromHand(a, 100, 100);
    actions.playFromHand(b, 200, 100);
    actions.playFromHand(c, 300, 100);
    actions.setCounter(a, '+1/+1', 2);
    actions.setCounter(a, 'charge', 1);
    actions.setCounter(b, 'loyalty', 4);
    actions.setPlayerCounter(ME, 'poison', 3);
    // A countered card OFF the battlefield must not proliferate.
    const s0 = useGame.getState();
    s0.applyStateEvent({
      t: 'card', g: s0.room!.gameId, by: FOE, seq: 1,
      card: { guid: 'gy', zone: 'graveyard', ownerId: FOE, controllerId: FOE, x: 0, y: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: { charge: 1 }, order: 1 },
    });

    actions.proliferate();
    const s = useGame.getState();
    expect(s.cards[a].counters).toEqual({ '+1/+1': 3, charge: 2 });
    expect(s.cards[b].counters).toEqual({ loyalty: 5 });
    expect(s.cards[c].counters).toEqual({});
    expect(s.cards['gy'].counters).toEqual({ charge: 1 });
    expect(s.playerStates[ME].counters).toEqual({ poison: 4 });
    expect(s.log.some((l) => l.text.includes('proliferated'))).toBe(true);
  });

  it('commander tax survives leaving the battlefield; other counters fall off', () => {
    const pool = mkPool(10);
    pool[0].commander = true;
    actions.importDeck(pool);
    actions.setCounter('c0', 'tax', 1);
    actions.moveCard('c0', { zone: 'battlefield', x: 0, y: 0 });
    actions.setCounter('c0', '+1/+1', 2);
    actions.moveCard('c0', { zone: 'command' });
    expect(useGame.getState().cards['c0'].counters).toEqual({ tax: 1 });
  });

  it('manifest marks a face-down card 2/2 until it turns face up or leaves', () => {
    actions.importDeck(mkPool(10));
    const guid = hand()[0];
    actions.playFromHand(guid, 100, 100, true);
    actions.setManifest(guid, true);
    expect(useGame.getState().cards[guid].manifest).toBe(true);
    actions.setFaceDown(guid, false);
    expect(useGame.getState().cards[guid].manifest).toBeUndefined();
    actions.setFaceDown(guid, true);
    actions.setManifest(guid, true);
    actions.moveCard(guid, { zone: 'graveyard' });
    expect(useGame.getState().cards[guid].manifest).toBeUndefined();
  });

  it('commander damage ticks life in the same event', () => {
    const cmdrGuid = 'enemy-cmdr';
    useGame.setState((s) => ({
      pool: { ...s.pool, [cmdrGuid]: { guid: cmdrGuid, ownerId: FOE, commander: true, sf: { id: 'e', name: 'Enemy', layout: 'normal', faces: [] } } },
    }));
    actions.dealCommanderDamage(ME, cmdrGuid, 3);
    const ps = useGame.getState().playerStates[ME];
    expect(ps.commanderDamage[cmdrGuid]).toBe(3);
    expect(ps.life).toBe(37);
    actions.dealCommanderDamage(ME, cmdrGuid, -1);
    const ps2 = useGame.getState().playerStates[ME];
    expect(ps2.commanderDamage[cmdrGuid]).toBe(2);
    expect(ps2.life).toBe(38);
  });

  it('new game purges the board and reruns setup with the same deck', () => {
    actions.drawCards(3);
    const guid = hand()[0];
    actions.playFromHand(guid, 1, 2);
    const g1 = useGame.getState().room!.gameId;

    actions.resetGame();
    const s = useGame.getState();
    expect(s.room!.gameId).not.toBe(g1);
    // Board purged by the epoch change...
    expect(Object.values(s.cards).filter((c) => c.zone === 'battlefield')).toHaveLength(0);
    // ...and per-client setup is the connection layer's job (guarded by setupGameId).
    expect(s.setupGameId).toBe(g1); // not yet re-run here (no connection layer in test)
    actions.runNewGameSetup(s.room!.gameId);
    const s2 = useGame.getState();
    expect(lib(s2)).toHaveLength(3);
    expect(hand(s2)).toHaveLength(7);
    expect(s2.playerStates[ME].life).toBe(40);
  });
});

describe('undo/redo', () => {
  beforeEach(() => {
    actions.importDeck(mkPool(10));
    actions.clearUndo();
  });

  it('undoes and redoes a tap', () => {
    const g = hand()[0];
    actions.playFromHand(g, 100, 100);
    actions.tapCards([g], true);
    expect(useGame.getState().cards[g].tapped).toBe(true);
    actions.undoLast();
    expect(useGame.getState().cards[g].tapped).toBe(false);
    expect(useGame.getState().log.some((l) => l.text.includes('undid: tap'))).toBe(true);
    actions.redoLast();
    expect(useGame.getState().cards[g].tapped).toBe(true);
  });

  it('undoing a play returns the card to its place in the hand', () => {
    const hand0 = hand();
    const g = hand0[0];
    actions.playFromHand(g, 100, 100);
    expect(useGame.getState().cards[g].zone).toBe('battlefield');
    actions.undoLast();
    const s = useGame.getState();
    expect(s.cards[g].zone).toBe('hand');
    expect(hand(s)).toEqual(hand0);
    actions.redoLast();
    expect(useGame.getState().cards[g].zone).toBe('battlefield');
    expect(hand()).not.toContain(g);
  });

  it('undoing a draw puts the cards back on top in order', () => {
    const lib0 = lib();
    actions.drawCards(2);
    expect(lib()).toHaveLength(lib0.length - 2);
    actions.undoLast();
    expect(lib()).toEqual(lib0);
  });

  it('copying a face-down card makes a Manifest token, not the hidden card', () => {
    actions.importDeck(mkPool(10));
    const g = useGame.getState().room!.gameId;
    useGame.getState().applyStateEvent({
      t: 'card', g, by: FOE, seq: 50,
      card: { guid: 'c9', zone: 'battlefield', ownerId: ME, controllerId: ME, x: 0, y: 0, z: 0, tapped: false, faceDown: true, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 },
    });
    const before = new Set(Object.keys(useGame.getState().pool));
    actions.copyCardAsToken('c9', { x: 10, y: 10 });
    const tok = Object.values(useGame.getState().pool).find((p) => !before.has(p.guid))!;
    expect(tok.isToken).toBe(true);
    expect(tok.sf?.name).toBe('Manifest');
    expect(tok.custom).toBeUndefined();
    expect(JSON.stringify(tok)).not.toContain('Card 9');
  });

  it('copying a Scryfall token copies it as-is (no crucible re-render)', () => {
    actions.importDeck(mkPool(5));
    const tok = { guid: 'tk', ownerId: ME, isToken: true, sf: { id: 'soldier', name: 'Soldier', layout: 'token', faces: [{ name: 'Soldier', img: 'soldier.jpg', type: 'Token Creature — Soldier', power: '1', toughness: '1' }] } };
    actions.createTokens([tok], { x: 10, y: 10 });
    const before = new Set(Object.keys(useGame.getState().pool));
    actions.copyCardAsToken('tk', { x: 50, y: 50 });
    const copy = Object.values(useGame.getState().pool).find((p) => !before.has(p.guid))!;
    expect(copy.sf).toEqual(tok.sf);
    expect(copy.custom).toBeUndefined();
    expect(copy.isToken).toBe(true);
  });

  it('a card from outside the game is a real card, but not part of my deck', () => {
    actions.importDeck(mkPool(20));
    const wish = { guid: 'wish', ownerId: ME, sf: { id: 'bolt', name: 'Lightning Bolt', layout: 'normal', faces: [{ name: 'Lightning Bolt', img: 'bolt.jpg', type: 'Instant' }] } };
    actions.bringCard(wish, 'hand');
    expect(hand().at(-1)).toBe('wish');
    actions.moveCard('wish', { zone: 'graveyard' }); // a token would cease to exist
    expect(useGame.getState().cards['wish'].zone).toBe('graveyard');
    actions.resetGame();
    actions.runNewGameSetup(useGame.getState().room!.gameId);
    expect(useGame.getState().cards['wish']).toBeUndefined();
    expect(lib().length + hand().length).toBe(20);
  });

  describe('a card turned over in hand', () => {
    const face = (name: string, type: string, mana: string, oracle = '', loyalty?: string) => ({ name, type, mana, oracle, loyalty, img: `${name}.jpg` });
    const put = (guid: string, front: object, back: object) => {
      const faces = [front, back] as any;
      const g = useGame.getState().room!.gameId;
      const card = { guid, ownerId: ME, sf: { id: guid, name: guid, layout: 'whatever', faces } };
      useGame.getState().applyStateEvent({ t: 'pool', g, by: ME, seq: 1, chunk: 900, nChunks: 1, cards: [card] });
      useGame.getState().applyStateEvent({ t: 'card', g, by: ME, seq: 50, card: { guid, zone: 'hand', ownerId: ME, controllerId: ME, x: 0, y: 0, z: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 } });
      useUI.getState().setPeek(guid, 1);
    };
    const play = (guid: string, faceDown = false) => {
      const at = actions.autoPlayPosition(guid, faceDown);
      actions.moveCard(guid, { zone: 'battlefield', faceDown, ...at });
      return useGame.getState().cards[guid];
    };
    const mimic = [face('Glasspool Mimic', 'Creature — Shapeshifter Rogue', '{2}{U}', 'You may have this creature enter as a copy of a creature you control.'), face('Glasspool Shore', 'Land', '', 'This land enters tapped.\n{T}: Add {U}.')] as const;

    beforeEach(() => actions.importDeck(mkPool(5)));
    afterEach(() => useUI.setState({ peek: {} }));

    it('an MDFC is played as the side I see, land in the land row', () => {
      put('mimic', ...mimic);
      const landRow = actions.autoPlayPosition('mimic').y;
      expect(play('mimic').rotIndex).toBe(1);
      useUI.setState({ peek: {} });
      put('mimic2', ...mimic);
      useUI.setState({ peek: {} });
      expect(actions.autoPlayPosition('mimic2').y).not.toBe(landRow);
      expect(play('mimic2').rotIndex).toBe(0);
    });

    it('…but face down it is just a face-down card', () => {
      put('mimic', ...mimic);
      expect(play('mimic', true).rotIndex).toBe(0);
    });

    it('a planeswalker back arrives with its own loyalty', () => {
      put('valki', face('Valki, God of Lies', 'Legendary Creature — God', '{1}{B}'), face('Tibalt, Cosmic Impostor', 'Legendary Planeswalker — Tibalt', '{5}{B}{R}', '+2: Exile the top card.', '5'));
      expect(play('valki').counters.loyalty).toBe(5);
    });

    it('a card that transforms always enters on its front', () => {
      put('huntmaster', face('Huntmaster of the Fells', 'Creature — Human Werewolf', '{2}{R}{G}', 'At the beginning of each upkeep, if no spells were cast last turn, transform this creature.'), face('Ravager of the Fells', 'Creature — Werewolf', ''));
      put('ojer', face('Ojer Axonil', 'Legendary Creature — God', '{2}{R}{R}', 'When Ojer Axonil dies, return it to the battlefield tapped and transformed.'), face('Temple of Power', 'Land', '', '(Transforms from Ojer Axonil.)\n{T}: Add {R}.'));
      expect(play('huntmaster').rotIndex).toBe(0);
      expect(play('ojer').rotIndex).toBe(0);
    });
  });

  it('a token of a real card is a token: it ceases to exist off the battlefield', () => {
    actions.importDeck(mkPool(5));
    const before = new Set(Object.keys(useGame.getState().pool));
    actions.createTokenOf({ guid: 'x', ownerId: ME, sf: { id: 'bear', name: 'Grizzly Bears', layout: 'normal', faces: [{ name: 'Grizzly Bears', img: 'bear.jpg', type: 'Creature — Bear', power: '2', toughness: '2' }] } }, { x: 5, y: 6 });
    const tok = Object.values(useGame.getState().pool).find((p) => !before.has(p.guid))!;
    expect(tok.isToken).toBe(true);
    expect(tok.custom).toMatchObject({ name: 'Grizzly Bears', typeLine: 'Token Creature — Bear', power: '2' });
    actions.moveCard(tok.guid, { zone: 'graveyard' });
    expect(useGame.getState().cards[tok.guid]).toBeUndefined();
  });

  it('a card from outside survives choosing a deck after it', () => {
    actions.bringCard({ guid: 'wish', ownerId: ME }, { x: 5, y: 6 });
    actions.importDeck(mkPool(20));
    expect(useGame.getState().pool['wish']).toBeDefined();
    expect(lib().length + hand().length).toBe(20);
  });

  it('token create → delete → undo ×2 round-trips through resurrection', () => {
    actions.createTokens([{ guid: 'tok1', ownerId: ME, isToken: true, custom: { name: 'Tok' } }], { x: 5, y: 6 });
    expect(useGame.getState().cards['tok1'].zone).toBe('battlefield');
    actions.removeToken('tok1');
    expect(useGame.getState().cards['tok1']).toBeUndefined();
    actions.undoLast(); // undo the delete → resurrect
    expect(useGame.getState().cards['tok1']?.zone).toBe('battlefield');
    actions.undoLast(); // undo the create → gone again
    expect(useGame.getState().cards['tok1']).toBeUndefined();
    actions.redoLast(); // redo the create → back
    expect(useGame.getState().cards['tok1']?.zone).toBe('battlefield');
  });

  it('withUndo groups a multi-call action into one entry', () => {
    const [a, b] = hand();
    actions.playFromHand(a, 100, 100);
    actions.playFromHand(b, 200, 100);
    actions.withUndo('group counters', () => {
      actions.setCounter(a, '+1/+1', 1);
      actions.setCounter(b, '+1/+1', 2);
    });
    actions.undoLast();
    const s = useGame.getState();
    expect(s.cards[a].counters).toEqual({});
    expect(s.cards[b].counters).toEqual({});
  });

  it('undoing a mill of a peer restores their library card', () => {
    const gid = useGame.getState().room!.gameId;
    useGame.setState((s) => ({
      pool: {
        ...s.pool,
        f1: { guid: 'f1', ownerId: FOE, sf: { id: 'f', name: 'Foe Card', layout: 'normal', faces: [{ name: 'Foe Card', img: '' }] } },
      },
    }));
    useGame.getState().applyStateEvent({
      t: 'card', g: gid, by: FOE, seq: 1,
      card: { guid: 'f1', zone: 'library', ownerId: FOE, controllerId: FOE, x: 0, y: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 1 },
    });
    actions.millCards(1, FOE);
    expect(useGame.getState().cards['f1'].zone).toBe('graveyard');
    actions.undoLast();
    expect(lib(undefined, FOE)).toEqual(['f1']);
  });

  it('undoing a shuffle restores the exact order', () => {
    const lib0 = lib();
    actions.shuffleLibrary();
    actions.undoLast();
    expect(lib()).toEqual(lib0);
  });

  it('undoing take turn restores the turn marker and the drawn card', () => {
    const lib0 = lib();
    actions.takeTurn();
    expect(useGame.getState().room?.turnPlayerId).toBe(ME);
    actions.undoLast();
    expect(useGame.getState().room?.turnPlayerId).toBe(null);
    expect(lib()).toEqual(lib0);
  });

  it('a new action clears the redo stack; reset clears both', () => {
    const g = hand()[0];
    actions.playFromHand(g, 100, 100);
    actions.tapCards([g], true);
    actions.undoLast();
    expect(actions.canRedo()).toBe(true);
    actions.setCounter(g, 'charge', 1);
    expect(actions.canRedo()).toBe(false);
    expect(actions.canUndo()).toBe(true);
    actions.resetGame();
    expect(actions.canUndo()).toBe(false);
  });
});

describe('dice, markers and ballots', () => {
  beforeEach(() => {
    actions.importDeck(mkPool(10));
    actions.clearUndo();
  });

  const dice = () => Object.values(useGame.getState().cards).filter((c) => c.die);
  /** A card of mine on the battlefield at (x, y). */
  const play = (x: number, y: number) => {
    const g = hand()[0];
    actions.playFromHand(g, x, y);
    return g;
  };

  it('a die goes up, down (never below zero) and to any value, and undoes', () => {
    actions.addDie({ x: 1200, y: 1200 });
    const d = dice()[0];
    expect(d.die).toMatchObject({ kind: 'die', value: 1 });
    expect(d.die!.on).toBeUndefined();
    actions.bumpDie(d.guid, 1);
    actions.bumpDie(d.guid, 1);
    expect(dice()[0].die!.value).toBe(3);
    actions.setDie(d.guid, { value: 17 });
    expect(dice()[0].die!.value).toBe(17);
    actions.undoLast();
    expect(dice()[0].die!.value).toBe(3);
    actions.setDie(d.guid, { value: 0 });
    actions.bumpDie(d.guid, -1);
    expect(dice()[0].die!.value).toBe(0);
  });

  it('a die dropped on a card sits on it, rides with it, and comes off when dragged away', () => {
    const g = play(1500, 1900);
    actions.addDie({ x: 1520, y: 1880 });
    const d = dice()[0].guid;
    expect(dice()[0].die!.on).toBe(g);
    actions.moveCardsGroup([{ guid: g, x: 1700, y: 2000 }]);
    let s = useGame.getState();
    expect([s.cards[d].x, s.cards[d].y]).toEqual([1720, 1980]);
    expect(s.cards[d].die!.on).toBe(g);
    actions.moveCardsGroup([{ guid: d, x: 600, y: 600 }]);
    s = useGame.getState();
    expect(s.cards[d].die!.on).toBeUndefined();
    expect([s.cards[g].x, s.cards[g].y]).toEqual([1700, 2000]);
  });

  it('tapping swings the die round with the card; untapping swings it back', () => {
    const g = play(1500, 1900);
    actions.addDie({ x: 1540, y: 1800 });
    const d = dice()[0].guid;
    actions.tapCards([g], true);
    let c = useGame.getState().cards[d];
    expect([c.x, c.y]).toEqual([1600, 1940]);
    actions.untapAll();
    c = useGame.getState().cards[d];
    expect([c.x, c.y]).toEqual([1540, 1800]);
  });

  it('a die leaves with its card, and undo brings both back', () => {
    const g = play(1500, 1900);
    actions.addDie(useGame.getState().cards[g], { value: 4 }, g);
    actions.addDie({ x: 300, y: 300 });
    expect(dice()).toHaveLength(2);
    actions.moveCard(g, { zone: 'graveyard' });
    expect(dice()).toHaveLength(1);
    expect(dice()[0].die!.on).toBeUndefined();
    actions.undoLast();
    expect(dice()).toHaveLength(2);
    expect(useGame.getState().cards[g].zone).toBe('battlefield');
  });

  it('dice are not cards: never tapped, moved to a zone, proliferated or logged as cards', () => {
    actions.addDie({ x: 300, y: 300 }, { value: 2 });
    const d = dice()[0].guid;
    actions.tapCards([d], true);
    actions.moveCard(d, { zone: 'hand' });
    actions.proliferate();
    const c = useGame.getState().cards[d];
    expect(c).toMatchObject({ zone: 'battlefield', tapped: false });
    expect(c.die!.value).toBe(2);
    expect(useGame.getState().log.some((l) => l.text.includes('onto the battlefield') && l.text.includes('a card'))).toBe(false);
  });

  it('a mid-game deck swap keeps my free dice', () => {
    actions.addDie({ x: 300, y: 300 });
    actions.importDeck(mkPool(10).map((c) => ({ ...c, guid: `n${c.guid}` })));
    expect(dice()).toHaveLength(1);
  });

  it('a rolled die remembers what it was rolled as', () => {
    actions.addDie({ x: 300, y: 300 });
    const d = dice()[0].guid;
    actions.rollTableDie(d, 20);
    const die = useGame.getState().cards[d].die!;
    expect(die.sides).toBe(20);
    expect(die.value).toBeGreaterThanOrEqual(1);
    expect(die.value).toBeLessThanOrEqual(20);
    // Counting it up or down afterwards doesn't forget that.
    actions.setDie(d, { value: 2 });
    expect(useGame.getState().cards[d].die!.sides).toBe(20);
  });

  it('ballots go down hidden and are revealed one at a time or all together', () => {
    actions.addBallot({ x: 300, y: 300 }, '7');
    actions.addBallot({ x: 600, y: 300 }, 'Foe');
    actions.addBallot({ x: 900, y: 300 }, '3');
    expect(actions.hiddenBallotCount()).toBe(3);
    const [a] = dice();
    expect(a.die).toMatchObject({ kind: 'ballot', label: '7', hidden: true });
    actions.revealBallots([a.guid]);
    expect(actions.hiddenBallotCount()).toBe(2);
    expect(useGame.getState().cards[a.guid].die!.hidden).toBeUndefined();
    actions.revealBallots();
    expect(actions.hiddenBallotCount()).toBe(0);
    const log = useGame.getState().log.map((l) => l.text);
    expect(log.some((t) => t.includes('revealed 2 ballots') && t.includes('“Foe”') && t.includes('“3”'))).toBe(true);
  });

  it('a secret vote deals each voter a blank ballot on their own mat', () => {
    const g = play(1500, 1900);
    actions.addBallot(useGame.getState().cards[g], 'standing secret', g);
    actions.addBallot({ x: 300, y: 300 }, 'old vote');
    actions.holdVote('opponents');
    let ballots = dice();
    // The loose old ballot is cleared; the one sitting on a card stays.
    expect(ballots.map((b) => b.die!.label).sort()).toEqual(['standing secret', undefined].sort());
    const foes = ballots.find((b) => b.ownerId === FOE)!;
    expect(foes.die).toMatchObject({ kind: 'ballot', hidden: true });
    expect(matSeatAt(foes.x, foes.y, [0, 1])).toBe(1);
    actions.holdVote('all');
    ballots = dice().filter((b) => !b.die!.on);
    expect(ballots.map((b) => b.ownerId).sort()).toEqual([FOE, ME].sort());
    const mine = ballots.find((b) => b.ownerId === ME)!;
    expect(matSeatAt(mine.x, mine.y, [0, 1])).toBe(0);
    actions.writeBallot(mine.guid, '4');
    expect(useGame.getState().log.some((l) => l.text.includes('filled in a ballot'))).toBe(true);
  });

  it('rewriting a face-down ballot is announced without saying what it says', () => {
    actions.addBallot({ x: 300, y: 300 }, 'secret one');
    const b = dice()[0].guid;
    actions.writeBallot(b, 'secret two');
    expect(useGame.getState().cards[b].die!.label).toBe('secret two');
    const log = useGame.getState().log.map((l) => l.text);
    expect(log.some((t) => t.includes('rewrote a face-down ballot'))).toBe(true);
    expect(log.some((t) => t.includes('secret'))).toBe(false);
  });
});

describe('achievement announcements', () => {
  const reset = async () => {
    const { useEarned, useNotices, resetParty } = await import('./achievements');
    resetParty();
    useEarned.setState([], true);
    useNotices.setState([], true);
  };
  afterEach(reset);

  it('publishes once, ignores echoes and awards the last prize only on completion', async () => {
    const { ids, useNotices, available } = await import('./achievements');
    expect(available('wine')).toBe(false);
    actions.unlock('pizza');
    actions.unlock('pizza');
    expect(published).toHaveLength(1);
    useGame.getState().applyStateEvent(published[0]);
    expect(useNotices.getState()).toEqual([{ id: 'pizza', name: 'Me', mine: true, complete: false }]);
    expect(available('wine')).toBe(true);
    expect(available('honors')).toBe(false);
    ids.forEach(actions.unlock);
    expect(useNotices.getState().filter(n => n.complete)).toHaveLength(1);
    expect(available('fireball')).toBe(true);
    expect(available('honors')).toBe(true);
    expect(available('ipa')).toBe(true);
    expect(useGame.getState().log.at(-1)?.text).toContain('completed every achievement');
  });

  it('saves live peer discoveries but never replays history', async () => {
    const { useNotices, useEarned } = await import('./achievements');
    const ev: StateEvent = { t: 'log', g: '', by: FOE, seq: 1,
      entry: { kind: 'note', text: 'Foe unlocked “Fireball”', ts: 1, achievement: { id: 'fireball', complete: false } } };
    useGame.getState().applyStateEvent(ev, { deriveLog: false });
    expect(useNotices.getState()).toHaveLength(0);
    expect(useEarned.getState()).toEqual([]);
    useGame.getState().applyStateEvent({ ...ev, seq: 2 });
    expect(useNotices.getState()).toEqual([{ id: 'fireball', name: 'Foe', mine: false, complete: false }]);
    expect(useEarned.getState()).toEqual(['fireball']);
  });
});
