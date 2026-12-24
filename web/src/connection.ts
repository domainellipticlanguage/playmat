/**
 * Session lifecycle: join/create over HTTP, connect the events client,
 * subscribe, snapshot, reconnect handling (E-6: refetch, never replay), and
 * the presence heartbeat.
 */
import {
  type JoinRoomRequest,
  type JoinRoomResponse,
  type MatchRoomResponse,
  type RoomKind,
  type SnapshotResponse,
  type StateEvent,
  type EphemeralEvent,
  ephemeralChannel,
  inDeck,
  stateChannel,
} from '@playmat/shared';
import { config } from './config';
import { logWire } from './debug';
import { EventsClient } from './transport';
import { persisted, type StoredSession } from './session';
import { useGame } from './store';
import { resetParty } from './achievements';

/**
 * Where realism mode plugs in (it registers itself; see realism/sync.ts).
 * A hook rather than an import so the core never depends on the toy.
 */
export const fxHooks: {
  receive?: (ev: Extract<EphemeralEvent, { t: 'fx' }>) => void;
  /** Connected (or reconnected) to this room and synced. */
  ready?: (roomCode: string) => void;
} = {};

let client: EventsClient | null = null;
let presenceTimer: ReturnType<typeof setInterval> | null = null;
let pruneTimer: ReturnType<typeof setInterval> | null = null;
let storeUnsub: (() => void) | null = null;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${config.apiBase}${path}`, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as T;
}

export async function createRoom(name: string, kind: RoomKind = 'table'): Promise<JoinRoomResponse> {
  return api<JoinRoomResponse>('/rooms', { method: 'POST', body: JSON.stringify({ name, kind }) });
}

/** The table room for one tournament match of my current event (idempotent). */
export async function matchRoom(key: string): Promise<string> {
  const session = useGame.getState().session;
  if (!session) throw new Error('Not in an event');
  const resp = await api<MatchRoomResponse>(`/rooms/${session.roomCode}/match-room`, {
    method: 'POST',
    body: JSON.stringify({ key }),
    headers: { Authorization: `Bearer ${session.token}` },
  });
  return resp.roomCode;
}

/**
 * Join a room as myself — resuming my seat there if I've sat in it before.
 * `spectate` watches instead, taking no seat even when one is free.
 */
export async function enterRoom(code: string, name: string, spectate = false): Promise<StoredSession> {
  const known = persisted.sessionFor(code);
  const resp = await joinRoom(
    code,
    name,
    spectate ? { spectate: true } : known ? { playerId: known.playerId, rejoinKey: known.rejoinKey } : undefined
  );
  return {
    roomCode: resp.roomCode,
    playerId: resp.playerId,
    seat: resp.seat,
    token: resp.token,
    rejoinKey: resp.rejoinKey,
    name,
    kind: resp.kind,
  };
}

export async function joinRoom(
  code: string,
  name: string,
  extra?: Omit<JoinRoomRequest, 'name'>
): Promise<JoinRoomResponse> {
  return api<JoinRoomResponse>(`/rooms/${code}/join`, {
    method: 'POST',
    body: JSON.stringify({ name, ...extra }),
  });
}

/** A link that drops whoever opens it into `playerId`'s seat (seat recovery). */
export function takeOverLink(roomCode: string, playerId: string): string {
  return `${location.origin}${location.pathname}?room=${roomCode}&takeover=${playerId}`;
}

/**
 * Seat recovery: become `targetPlayerId` in `roomCode` — their deck, hand,
 * library, and board all live server-side under that id, so this picks up
 * exactly where they left off. If my current seat in that room is empty (no
 * cards — e.g. I rejoined as a "new player" by mistake), it's freed rather
 * than left behind as a ghost seat; a seat with a deck is kept so I can take
 * it back the same way.
 */
export async function takeOverSeat(roomCode: string, targetPlayerId: string): Promise<void> {
  const live = useGame.getState().session;
  const cur = live ?? persisted.get().lastSession;
  const savedName = persisted.get().name;
  let release: JoinRoomRequest['release'];
  if (cur && cur.roomCode === roomCode && cur.seat !== null && cur.playerId !== targetPlayerId) {
    let ownsCards = true;
    if (live) {
      ownsCards = Object.values(useGame.getState().pool).some((p) => p.ownerId === cur.playerId);
    } else {
      ownsCards = await fetchSnapshot(cur)
        .then((snap) => snap.pools.some((p) => p.ownerId === cur.playerId))
        .catch(() => true);
    }
    if (!ownsCards) release = { playerId: cur.playerId, rejoinKey: cur.rejoinKey };
  }
  const resp = await joinRoom(roomCode, savedName ?? cur?.name ?? 'Someone', { takeOver: targetPlayerId, release });
  const seatName = resp.players.find((p) => p.playerId === resp.playerId)?.name ?? savedName ?? 'Player';
  await startSession({
    roomCode: resp.roomCode,
    playerId: resp.playerId,
    seat: resp.seat,
    token: resp.token,
    rejoinKey: resp.rejoinKey,
    name: seatName,
    kind: resp.kind,
  });
  // At the table I'm them; my lobby default name stays mine.
  if (savedName) persisted.patch({ name: savedName });
}

async function fetchSnapshot(session: StoredSession): Promise<SnapshotResponse> {
  return api<SnapshotResponse>(`/rooms/${session.roomCode}/snapshot`, {
    headers: { Authorization: `Bearer ${session.token}` },
  });
}

/**
 * Publish committed state events: optimistic local apply + fan out.
 *
 * Spectators publish nothing — the server would reject it, and applying it
 * locally anyway would leave their screen showing a table that doesn't exist.
 */
export function sendState(events: StateEvent[]): void {
  const store = useGame.getState();
  if (!store.session || store.session.seat === null) return;
  for (const ev of events) store.applyStateEvent(ev);
  const code = store.session?.roomCode;
  logWire('send', 'state', events);
  if (client && code) client.publish(stateChannel(code), events, { queueOffline: true });
}

export function sendEphemeral(ev: EphemeralEvent): void {
  const code = useGame.getState().session?.roomCode;
  logWire('send', 'ephemeral', [ev]);
  if (client && code) client.publish(ephemeralChannel(code), [ev]);
}

export async function startSession(session: StoredSession): Promise<void> {
  disconnect();
  resetParty(session.seat === null, session.roomCode);
  // Undo entries republish states as whoever recorded them — never carry
  // them into a different seat.
  void import('./actions').then((a) => a.clearUndo());
  // Fresh room, fresh state — nothing may bleed over from a previous session.
  useGame.setState({
    synced: false,
    players: [],
    playerStates: {},
    room: null,
    pool: {},
    cards: {},
    seqs: {},
    poolImports: {},
    log: [],
    liveRoll: null,
    cursors: {},
    drags: {},
    presence: {},
    selection: [],
    setupGameId: null,
    draft: {},
  });
  const store = useGame.getState();
  store.setSession(session);
  persisted.saveSession(session);

  client = new EventsClient(session.token);
  client.onStatus((s) => useGame.getState().setConnStatus(s));

  await client.connect();

  // Subscribe FIRST, then snapshot: events landing in between are also in the
  // snapshot (persisted before broadcast) and the seq guard dedupes (R-5).
  await Promise.all([
    client.subscribe(stateChannel(session.roomCode), (ev) => {
      logWire('recv', 'state', [ev]);
      useGame.getState().applyStateEvent(ev as StateEvent);
    }),
    client.subscribe(ephemeralChannel(session.roomCode), (ev) => {
      logWire('recv', 'ephemeral', [ev]);
      if ((ev as EphemeralEvent).t === 'fx') {
        fxHooks.receive?.(ev as Extract<EphemeralEvent, { t: 'fx' }>);
        return;
      }
      useGame.getState().applyEphemeral(ev as EphemeralEvent);
    }),
  ]);

  const snap = await fetchSnapshot(session);
  // Sessions saved before room kinds existed learn theirs from the snapshot.
  if (snap.kind && snap.kind !== (session.kind ?? 'table')) {
    session = { ...session, kind: snap.kind };
    useGame.getState().setSession(session);
    persisted.saveSession(session);
  }
  useGame.getState().applySnapshot(snap);
  adoptExistingSetup();
  fxHooks.ready?.(session.roomCode);

  // Publish identity (color/playmat ride on PlayerState) right away: until
  // the first publish, everyone renders seat-default colors, so a player with
  // a saved color pick would visibly change color on their first action.
  if (session.seat !== null) {
    queueMicrotask(() => {
      void import('./actions').then((a) => a.publishIdentity());
    });
  }

  client.onReconnected(() => {
    void fetchSnapshot(session)
      .then((s) => {
        useGame.getState().applySnapshot(s);
        adoptExistingSetup();
        fxHooks.ready?.(session.roomCode);
      })
      .catch(() => undefined);
  });

  // Presence heartbeat + ephemeral pruning.
  presenceTimer = setInterval(() => {
    sendEphemeral({
      t: 'presence',
      by: session.playerId,
      name: session.name,
      seat: session.seat,
      ts: Date.now(),
    });
  }, 10_000);
  pruneTimer = setInterval(() => useGame.getState().pruneEphemeral(), 2_000);

  // Run my per-game setup when the game epoch changes (peer reset / new game).
  storeUnsub = useGame.subscribe((s, prev) => {
    const gid = s.room?.gameId;
    if (gid && gid !== prev.room?.gameId) {
      // Microtask: let the current event batch finish applying first.
      queueMicrotask(() => {
        void import('./actions').then((a) => a.runNewGameSetup(gid));
      });
    }
  });
}

/**
 * After a snapshot: if the current game already has my cards in it, mark setup
 * done so we don't re-deal on top of a live game; otherwise deal me in.
 */
function adoptExistingSetup(): void {
  const s = useGame.getState();
  const gameId = s.room?.gameId;
  const me = s.session?.playerId;
  if (!gameId || !me) return;
  // Every card of a dealt deck has a state, so "any card of mine" = dealt.
  if (Object.values(s.cards).some((c) => c.ownerId === me && s.pool[c.guid] && inDeck(s.pool[c.guid]))) {
    s.markSetupDone(gameId);
    return;
  }
  // I have a deck but it isn't in this game (it was reset while I was away).
  void import('./actions').then((a) => a.runNewGameSetup(gameId));
}

export function stopSession(): void {
  disconnect();
  resetParty();
}

function disconnect(): void {
  if (presenceTimer) clearInterval(presenceTimer);
  if (pruneTimer) clearInterval(pruneTimer);
  presenceTimer = pruneTimer = null;
  storeUnsub?.();
  storeUnsub = null;
  client?.close();
  client = null;
}
