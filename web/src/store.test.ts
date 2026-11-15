/**
 * Client game-logic regression tests: the store's event application (seq
 * guards, epochs, Z-6 hidden integration) and the action layer's hidden-zone
 * bookkeeping, with the network mocked out.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  flushHidden: () => undefined,
}));

const { useGame } = await import('./store');
const actions = await import('./actions');
const { matRect, matSeatAt, matSlots } = await import('./view');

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
    hidden: { library: [], hand: [] },
    hiddenSeq: 0,
    log: [],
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
    expect(s.hidden.library).toHaveLength(92);
    expect(s.hidden.hand).toHaveLength(7);
    expect(s.hidden.library).not.toContain('c0');
    expect(s.hidden.hand).not.toContain('c0');
    expect(s.cards['c0']?.zone).toBe('command');
    expect(s.playerStates[ME].life).toBe(40);
    expect(s.playerStates[ME].libraryCount).toBe(92);
    expect(s.playerStates[ME].handCount).toBe(7);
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
    expect(s.hidden.hand).toHaveLength(5);
    expect(s.hidden.library).toHaveLength(0);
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
    expect([...s.hidden.library, ...s.hidden.hand].sort()).toEqual(
      ['nc0', 'nc1', 'nc2', 'nc3', 'nc4', 'nc5', 'nc6', 'nc7']
    );
    expect(s.playerStates[ME].life).toBe(35); // life survives the swap
  });

  it('mulligan shuffles the hand back and draws 7 again', () => {
    actions.importDeck(mkPool(20)); // 13 library / 7 hand
    const before = useGame.getState();
    const all = [...before.hidden.library, ...before.hidden.hand].sort();
    actions.mulligan();
    const s = useGame.getState();
    expect(s.hidden.hand).toHaveLength(7);
    expect(s.hidden.library).toHaveLength(13);
    expect([...s.hidden.library, ...s.hidden.hand].sort()).toEqual(all);
    expect(s.playerStates[ME].handCount).toBe(7);
    expect(s.playerStates[ME].libraryCount).toBe(13);
  });

  it('search-to-top shuffles, then puts the picks on top in order', () => {
    actions.importDeck(mkPool(20)); // 13 library / 7 hand
    const before = useGame.getState().hidden.library;
    const picks = [before[9], before[4]];
    actions.shuffleLibraryWithTop([...picks, 'not-in-library']);
    const s = useGame.getState();
    expect(s.hidden.library.slice(0, 2)).toEqual(picks);
    expect([...s.hidden.library].sort()).toEqual([...before].sort());
    expect(s.playerStates[ME].libraryCount).toBe(13);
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
    const g = useGame.getState().hidden.hand[0];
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

describe('hidden-zone bookkeeping', () => {
  beforeEach(() => actions.importDeck(mkPool(20)));

  it('draw moves top cards to hand and publishes counts only', () => {
    const st0 = useGame.getState();
    const openingHand = st0.hidden.hand; // 7 dealt at setup
    const top = st0.hidden.library.slice(0, 3);
    published.length = 0;
    actions.drawCards(3);
    const s = useGame.getState();
    expect(s.hidden.hand).toEqual([...openingHand, ...top]);
    expect(s.hidden.library).toHaveLength(10);
    expect(s.playerStates[ME].handCount).toBe(10);
    // No card identities leak: only player + log events.
    expect(published.filter((e) => e.t === 'card')).toHaveLength(0);
  });

  it('play from hand publishes the card; discard clears battlefield state', () => {
    actions.drawCards(3);
    const guid = useGame.getState().hidden.hand[0];
    actions.playFromHand(guid, 500, 600);
    let s = useGame.getState();
    expect(s.cards[guid]).toMatchObject({ zone: 'battlefield', x: 500, y: 600 });

    actions.tapCards([guid], true);
    actions.setCounter(guid, '+1/+1', 3);
    actions.moveCard(guid, { zone: 'graveyard' });
    s = useGame.getState();
    expect(s.cards[guid]).toMatchObject({ zone: 'graveyard', tapped: false, counters: {}, order: 1 });
  });

  it('opening hand shrinks by one after playing a drawn card', () => {
    actions.drawCards(3); // 7 opening + 3 = 10
    const guid = useGame.getState().hidden.hand[0];
    actions.playFromHand(guid, 500, 600);
    expect(useGame.getState().hidden.hand).toHaveLength(9);
  });

  it('tuck to library bottom returns the card to hidden order', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    actions.playFromHand(guid, 0, 0);
    actions.moveCard(guid, { zone: 'library', libPos: 'bottom' });
    const s = useGame.getState();
    expect(s.hidden.library[s.hidden.library.length - 1]).toBe(guid);
    expect(s.cards[guid]?.zone).toBe('library'); // removal marker for peers
  });

  it('Z-6: a peer putting a card into MY library integrates at the hinted spot', () => {
    const libBefore = useGame.getState().hidden.library.slice();
    useGame.getState().applyStateEvent({
      t: 'card', g: useGame.getState().room!.gameId, by: FOE, seq: 50,
      card: { guid: 'gift', zone: 'library', ownerId: FOE, controllerId: FOE, zoneOwnerId: ME, libPos: 'top', x: 0, y: 0, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 },
    });
    const s = useGame.getState();
    expect(s.hidden.library[0]).toBe('gift');
    expect(s.hidden.library).toHaveLength(libBefore.length + 1);
  });

  /** A card event the foe publishes about one of MY cards (teaching mode). */
  const foeMoves = (guid: string, patch: Partial<CardState>): StateEvent => ({
    t: 'card', g: useGame.getState().room!.gameId, by: FOE, seq: 90,
    card: {
      guid, zone: 'graveyard', ownerId: ME, controllerId: ME, x: 0, y: 0,
      tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 1,
      ...patch,
    },
  });

  it('teaching mode: a peer discarding from my hand drops it from my hand', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    const before = useGame.getState().hidden.hand.length;
    useGame.getState().applyStateEvent(foeMoves(guid, { zone: 'graveyard' }));
    const s = useGame.getState();
    expect(s.hidden.hand).not.toContain(guid);
    expect(s.hidden.hand).toHaveLength(before - 1);
  });

  it('teaching mode: a peer tucking my hand card lands it in my library exactly once', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    const libBefore = useGame.getState().hidden.library.length;
    useGame.getState().applyStateEvent(
      foeMoves(guid, { zone: 'library', zoneOwnerId: ME, libPos: 'top' })
    );
    const s = useGame.getState();
    // hidden -> hidden is the case a naive remove/insert pair gets wrong: the
    // insert bails because the guid is still in `hand`, so the card doubles.
    expect(s.hidden.hand).not.toContain(guid);
    expect(s.hidden.library.filter((g) => g === guid)).toHaveLength(1);
    expect(s.hidden.library).toHaveLength(libBefore + 1);
    expect(s.hidden.library[0]).toBe(guid);
  });

  it('a card may only be placed in its own owner\'s non-battlefield zones', () => {
    const guid = useGame.getState().hidden.library[0];
    expect(actions.canPlaceIn(guid, 'graveyard', ME)).toBe(true);
    expect(actions.canPlaceIn(guid, 'graveyard', FOE)).toBe(false);
    expect(actions.canPlaceIn(guid, 'library', FOE)).toBe(false);
    expect(actions.canPlaceIn(guid, 'hand', FOE)).toBe(false);
    // The battlefield is exempt: you may control an opponent's permanent.
    expect(actions.canPlaceIn(guid, 'battlefield', FOE)).toBe(true);
  });

  it('publishes my library order so peers can browse it, but never my hand', () => {
    actions.drawCards(1);
    const s = useGame.getState();
    const mine = s.playerStates[ME];
    expect(mine.library).toEqual(s.hidden.library);
    expect(mine.libraryCount).toBe(s.hidden.library.length);
    // The hand ships as a count only — no card identities.
    expect(mine.handCount).toBe(s.hidden.hand.length);
    expect(mine).not.toHaveProperty('hand');
  });

  it('a peer pulling from my library drops it from my hidden order', () => {
    const top = useGame.getState().hidden.library[0];
    const before = useGame.getState().hidden.library.length;
    useGame.getState().applyStateEvent(foeMoves(top, { zone: 'graveyard' }));
    const s = useGame.getState();
    expect(s.hidden.library).not.toContain(top);
    expect(s.hidden.library).toHaveLength(before - 1);
  });

  it('a peer bouncing my battlefield card lands it in my hand', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    actions.playFromHand(guid, 100, 100);
    const before = useGame.getState().hidden.hand.length;
    useGame.getState().applyStateEvent(foeMoves(guid, { zone: 'hand' }));
    expect(useGame.getState().hidden.hand).toContain(guid);
    expect(useGame.getState().hidden.hand).toHaveLength(before + 1);
  });

  /** A reconnect snapshot of the current board with some cards overridden by FOE. */
  const snapshotWith = (overrides: CardState[]) => {
    const s = useGame.getState();
    const cards = { ...s.cards };
    const seqs = { ...s.seqs };
    for (const c of overrides) {
      cards[c.guid] = c;
      seqs[`card#${c.guid}`] = { seq: 999, by: FOE };
    }
    return {
      roomCode: 'ROOM1', players: s.players, playerStates: Object.values(s.playerStates), room: s.room,
      pools: Object.values(s.pool), cards: Object.values(cards), seqs, logs: [], poolImports: s.poolImports,
      hidden: { gameId: s.room!.gameId, seq: s.hiddenSeq, ...s.hidden },
    } as any;
  };

  it('snapshot catch-up: a card bounced to my hand while I was offline is not lost', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    actions.playFromHand(guid, 100, 100);
    const before = useGame.getState().hidden.hand.length;
    const card = { ...useGame.getState().cards[guid], zone: 'hand' as const };
    useGame.getState().applySnapshot(snapshotWith([card]));
    const s = useGame.getState();
    expect(s.hidden.hand.filter((g) => g === guid)).toHaveLength(1);
    expect(s.hidden.hand).toHaveLength(before + 1);
    // Applying the same snapshot again must not duplicate it.
    useGame.getState().applySnapshot(snapshotWith([card]));
    expect(useGame.getState().hidden.hand.filter((g) => g === guid)).toHaveLength(1);
  });

  it('snapshot catch-up: a hand card a peer discarded while I was offline leaves my hand', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    useGame.getState().applySnapshot(snapshotWith([{ ...useGame.getState().cards[guid]!, ...(foeMoves(guid, { zone: 'graveyard' }) as Extract<StateEvent, { t: 'card' }>).card }]));
    expect(useGame.getState().hidden.hand).not.toContain(guid);
  });

  it('snapshot catch-up leaves my own moves alone', () => {
    actions.drawCards(1);
    const guid = useGame.getState().hidden.hand[0];
    actions.moveCard(guid, { zone: 'library', libPos: 'top' }); // my own marker
    const hidden = useGame.getState().hidden;
    useGame.getState().applySnapshot(snapshotWith([]));
    expect(useGame.getState().hidden).toEqual(hidden);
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
    expect(s.hidden.hand).not.toContain('foecard');
    expect(s.hidden.library).not.toContain('foecard');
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

  it('solo (goldfishing): passing hands the turn back to me as a new turn', () => {
    useGame.setState({ players: useGame.getState().players.filter((p) => p.playerId === ME) });
    actions.takeTurn();
    expect(useGame.getState().room?.turn).toBe(1);
    actions.passTurn();
    let s = useGame.getState();
    expect(s.room?.turnPlayerId).toBe(ME);
    expect(s.room?.turn).toBe(2);
    expect(s.room?.turnStarted).toBe(false); // UI shows the gold Take turn
    const hand = s.hidden.hand.length;
    actions.takeTurn();
    s = useGame.getState();
    expect(s.room?.turn).toBe(2); // no double count
    expect(s.room?.turnStarted).toBe(true);
    expect(s.hidden.hand.length).toBe(hand + 1);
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

  it('pinwheels counter-clockwise: each seat owns its front-RIGHT corner', () => {
    const seats = [0, 1, 2, 3];
    // Full table: the corner on each seat's right hand is always theirs.
    expect(matSeatAt(2290, 2290, seats)).toBe(0); // SE — seat 0 faces north, right = east
    expect(matSeatAt(110, 110, seats)).toBe(1); // NW
    expect(matSeatAt(2290, 110, seats)).toBe(2); // NE
    expect(matSeatAt(110, 2290, seats)).toBe(3); // SW
  });

  it('dropping a card on a mat claims control for that mat\'s player; the DMZ does not', () => {
    const guid = useGame.getState().hidden.library[0];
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
    const [a, b, c] = useGame.getState().hidden.hand;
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
    const guid = useGame.getState().hidden.hand[0];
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
    const guid = useGame.getState().hidden.hand[0];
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
    expect(s2.hidden.library).toHaveLength(3);
    expect(s2.hidden.hand).toHaveLength(7);
    expect(s2.playerStates[ME].life).toBe(40);
  });
});

describe('undo/redo', () => {
  beforeEach(() => {
    actions.importDeck(mkPool(10));
    actions.clearUndo();
  });

  it('undoes and redoes a tap', () => {
    const g = useGame.getState().hidden.hand[0];
    actions.playFromHand(g, 100, 100);
    actions.tapCards([g], true);
    expect(useGame.getState().cards[g].tapped).toBe(true);
    actions.undoLast();
    expect(useGame.getState().cards[g].tapped).toBe(false);
    expect(useGame.getState().log.some((l) => l.text.includes('undid: tap'))).toBe(true);
    actions.redoLast();
    expect(useGame.getState().cards[g].tapped).toBe(true);
  });

  it('undoing a play returns the card to hand and deletes the public marker', () => {
    const hand0 = useGame.getState().hidden.hand;
    const g = hand0[0];
    actions.playFromHand(g, 100, 100);
    expect(useGame.getState().cards[g].zone).toBe('battlefield');
    actions.undoLast();
    const s = useGame.getState();
    expect(s.cards[g]).toBeUndefined();
    expect(s.hidden.hand).toEqual(hand0);
    expect(s.playerStates[ME].handCount).toBe(hand0.length);
    actions.redoLast();
    expect(useGame.getState().cards[g].zone).toBe('battlefield');
    expect(useGame.getState().hidden.hand).not.toContain(g);
  });

  it('undoing a draw puts the cards back on top in order', () => {
    const lib0 = useGame.getState().hidden.library;
    actions.drawCards(2);
    expect(useGame.getState().hidden.library).toHaveLength(lib0.length - 2);
    actions.undoLast();
    expect(useGame.getState().hidden.library).toEqual(lib0);
  });

  it('copying a face-down card makes a Manifest token, not the hidden card', () => {
    actions.importDeck(mkPool(10));
    const g = useGame.getState().room!.gameId;
    useGame.getState().applyStateEvent({
      t: 'card', g, by: FOE, seq: 1,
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
    const [a, b] = useGame.getState().hidden.hand;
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
    useGame.setState((s) => ({
      pool: {
        ...s.pool,
        f1: { guid: 'f1', ownerId: FOE, sf: { id: 'f', name: 'Foe Card', layout: 'normal', faces: [{ name: 'Foe Card', img: '' }] } },
      },
    }));
    const gid = useGame.getState().room!.gameId;
    useGame.getState().applyStateEvent({
      t: 'player', g: gid, by: FOE, seq: 1,
      player: {
        playerId: FOE, seat: 1, name: 'Foe', life: 40, counters: {}, commanderDamage: {},
        handCount: 0, libraryCount: 1, topRevealed: null, library: ['f1'],
      },
    });
    actions.millTheirCards(FOE, 1);
    expect(useGame.getState().cards['f1'].zone).toBe('graveyard');
    actions.undoLast();
    const c = useGame.getState().cards['f1'];
    expect(c.zone).toBe('library');
    expect(c.libPos).toBe(0);
    expect(c.zoneOwnerId ?? c.ownerId).toBe(FOE);
  });

  it('undoing take turn restores the turn marker and the drawn card', () => {
    const lib0 = useGame.getState().hidden.library;
    actions.takeTurn();
    expect(useGame.getState().room?.turnPlayerId).toBe(ME);
    actions.undoLast();
    expect(useGame.getState().room?.turnPlayerId).toBe(null);
    expect(useGame.getState().hidden.library).toEqual(lib0);
  });

  it('a new action clears the redo stack; reset clears both', () => {
    const g = useGame.getState().hidden.hand[0];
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
