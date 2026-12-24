/**
 * Client game state. All mutations flow through applyStateEvent — the same
 * code path for optimistic local actions, live events, and (minus log
 * derivation) snapshot replay — so every client converges.
 */
import { discover, peerPresent } from './achievements';
import { create } from 'zustand';
import {
  type CardState,
  type DraftSubject,
  type EphemeralEvent,
  type LogEntry,
  type PlayerState,
  type PlaymatFrame,
  type PoolCard,
  type RoomState,
  type SeatRecord,
  type SnapshotResponse,
  type StateEvent,
  FACE_DOWN_ZONES,
  subjectKey,
  supersedes,
  inDeck,
} from '@playmat/shared';
import type { StoredSession } from './session';
import type { TransportStatus } from './transport';

export interface Prefs {
  /** Rotate opponents' battlefield cards to face you (readability). */
  faceOpponentCards: boolean;
  /** Mouse left-drag on empty felt pans (marquee moves to shift+drag)
   * instead of the default marquee-select (pan via space/alt/middle). */
  dragPansTable: boolean;
  /** Ephemeral publish rate for cursor/drag, events per second (E-4). */
  cursorRate: number;
  /** Broadcast my cursor position to the table (P-2). Off by default —
   * drag ghosts still broadcast; idle mousing stays private. */
  shareCursor: boolean;
  /** Show the big hover card preview. */
  hoverPreview: boolean;
  /** Don't show realism mode on this device, whatever the table has on. */
  hideRealism: boolean;
  /** …or show it, but in silence. */
  muteRealism: boolean;
  /** Teaching mode: continuously reveal my hand to the table. */
  showHandToTable: boolean;
  defaultLife: number;
  /** My identity color: a PLAYER_PALETTE name. Unset = seat default. */
  playerColor?: string;
  /** My playmat background: 'color' | 'commander' | 'url:…'. Unset = 'color'. */
  playmatStyle?: string;
  /** Last custom playmat URL — kept even while another style is active. */
  playmatUrl?: string;
  /** Framing for the custom playmat URL (reset when the URL changes). */
  playmatFrame?: PlaymatFrame;
  /**
   * Framing for my commander-art playmat, tied to the art it was made for
   * (a different commander starts unframed).
   */
  commanderFrame?: { art: string; frame: PlaymatFrame };
  /** My card backs: 'mtg' | 'playmat' | 'url:…'. Unset = 'mtg'. */
  sleeveStyle?: string;
  /** Last custom sleeve URL — kept even while another style is active. */
  sleeveUrl?: string;
}

export interface RemoteCursor {
  x: number;
  y: number;
  ts: number;
  name: string;
}
export interface RemoteDrag {
  x: number;
  y: number;
  by: string;
  ts: number;
  /**
   * Set when the dragger released. The override is NOT removed then — the
   * authoritative card event removes it, so the card never snaps back to its
   * pre-drag position while that event is still in flight. endedAt is only a
   * grace-period fallback for a dropped state event.
   */
  endedAt?: number;
}

interface GameStore {
  session: StoredSession | null;
  connStatus: TransportStatus;
  /** True once the first room snapshot has been applied this session — before
   * that, pool/cards are empty even for a returning player. */
  synced: boolean;
  players: SeatRecord[];
  playerStates: Record<string, PlayerState>;
  room: RoomState | null;
  pool: Record<string, PoolCard>;
  cards: Record<string, CardState>;
  /** Latest event per subject; `g` is the game it belonged to. */
  seqs: Record<string, { seq: number; by: string; g?: string }>;
  log: LogEntry[];
  /** Accepted live dice/coin events only. Snapshot history never triggers a popup. */
  liveRoll: (LogEntry & { key: string }) | null;
  cursors: Record<string, RemoteCursor>;
  drags: Record<string, RemoteDrag>;
  presence: Record<string, number>;
  prefs: Prefs;
  selection: string[];
  /** gameId whose per-player setup (shuffle, commanders out) we already ran. */
  setupGameId: string | null;
  /** Latest observed deck-import epoch per owner. */
  poolImports: Record<string, string>;
  /** Draft-event subjects by key (event rooms only; see shared/draft.ts). */
  draft: Record<string, DraftSubject>;

  setSession(s: StoredSession | null): void;
  setConnStatus(s: TransportStatus): void;
  setPrefs(p: Partial<Prefs>): void;
  setSelection(guids: string[]): void;
  markSetupDone(gameId: string): void;
  applyStateEvent(ev: StateEvent, opts?: { deriveLog?: boolean }): void;
  applyEphemeral(ev: EphemeralEvent): void;
  applySnapshot(snap: SnapshotResponse): void;
  pruneEphemeral(): void;
  appendLog(entry: LogEntry): void;
}

const DEFAULT_PREFS: Prefs = {
  faceOpponentCards: false,
  dragPansTable: false,
  cursorRate: 8,
  shareCursor: false,
  hoverPreview: true,
  hideRealism: false,
  muteRealism: false,
  showHandToTable: false,
  defaultLife: 40,
};

function loadPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem('playmat') || '{}').prefs ?? {};
    return { ...DEFAULT_PREFS, ...p };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function cardName(pool: Record<string, PoolCard>, guid: string, faceDown: boolean): string {
  if (faceDown) return 'a face-down card';
  const p = pool[guid];
  return p?.sf?.name ?? (p?.custom?.name as string | undefined) ?? 'a card';
}

/**
 * Keep the PREVIOUS object when the incoming one is content-identical, so
 * React.memo'd components skip re-rendering. Matters most for snapshot
 * refetches (reconnects), which otherwise mint fresh objects for every card,
 * pool entry, and player — repainting the entire board in one frame.
 */
function keepIfEqual<T>(prev: T | undefined, next: T): T {
  return prev !== undefined && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
}

export const useGame = create<GameStore>((set, get) => ({
  session: null,
  connStatus: 'idle',
  synced: false,
  players: [],
  playerStates: {},
  room: null,
  pool: {},
  cards: {},
  seqs: {},
  log: [],
  liveRoll: null,
  cursors: {},
  drags: {},
  presence: {},
  prefs: loadPrefs(),
  selection: [],
  setupGameId: null,
  poolImports: {},
  draft: {},

  setSession: (session) => set({ session }),
  setConnStatus: (connStatus) => set({ connStatus }),
  setPrefs: (partial) =>
    set((s) => {
      const prefs = { ...s.prefs, ...partial };
      try {
        const stored = JSON.parse(localStorage.getItem('playmat') || '{}');
        stored.prefs = prefs;
        localStorage.setItem('playmat', JSON.stringify(stored));
      } catch {
        // non-fatal
      }
      return { prefs };
    }),
  setSelection: (selection) => set({ selection }),
  markSetupDone: (gameId) => set({ setupGameId: gameId }),

  appendLog: (entry) =>
    set((s) => ({ log: [...s.log.slice(-499), entry] })),

  applyStateEvent: (ev, opts = {}) => {
    const state = get();
    const sk = subjectKey(ev);
    const last = state.seqs[sk];
    if (!supersedes(ev, last)) return;
    const deriveLog = opts.deriveLog ?? true;

    const patch: Partial<GameStore> = {
      seqs: { ...state.seqs, [sk]: { seq: ev.seq, by: ev.by, g: ev.g } },
    };

    switch (ev.t) {
      case 'card': {
        const prev = state.cards[ev.card.guid];
        const cards = { ...state.cards };
        if (ev.card.del) delete cards[ev.card.guid];
        // Seq-bump republishes (reassertCards) keep the old object identity.
        else cards[ev.card.guid] = keepIfEqual(prev, ev.card);
        patch.cards = cards;

        // The authoritative position has landed: retire any drag ghost so the
        // card settles exactly once (no snap-back through the old position).
        if (state.drags[ev.card.guid]) {
          const drags = { ...state.drags };
          delete drags[ev.card.guid];
          patch.drags = drags;
        }

        // Dice and markers come and go without a line each (their actions log
        // what's worth saying).
        if (deriveLog && !ev.card.die && !prev?.die) {
          const mover = state.players.find((p) => p.playerId === ev.by)?.name ?? 'Someone';
          const name = cardName(state.pool, ev.card.guid, ev.card.faceDown && !prev);
          // Only tokens get a removal line: a mid-game deck swap tombstones a
          // whole deck at once, which would otherwise flood the log.
          // Hand and library are face down by convention: moves within and
          // between them (draws, shuffles, the deal) stay out of the log, and
          // the action that caused them writes its own line ("drew 2 cards").
          const wasDown = !prev || FACE_DOWN_ZONES.includes(prev.zone);
          const isDown = FACE_DOWN_ZONES.includes(ev.card.zone);
          if (ev.card.del) {
            if (state.pool[ev.card.guid]?.isToken) patch.log = [...state.log.slice(-499), { kind: 'zone', text: `${mover} removed ${name}`, ts: Date.now() }];
          } else if (wasDown && ev.card.zone === 'battlefield') {
            patch.log = [...state.log.slice(-499), { kind: 'zone', text: `${mover} put ${cardName(state.pool, ev.card.guid, ev.card.faceDown)} onto the battlefield`, ts: Date.now() }];
          } else if (prev && prev.zone !== ev.card.zone && !(wasDown && isDown)) {
            patch.log = [...state.log.slice(-499), { kind: 'zone', text: `${mover} moved ${name} to ${ev.card.zone}`, ts: Date.now() }];
          } else if (!prev?.revealed && ev.card.revealed) {
            patch.log = [...state.log.slice(-499), { kind: 'reveal', text: `${mover} revealed ${cardName(state.pool, ev.card.guid, false)}`, ts: Date.now() }];
          }
        }

        break;
      }
      case 'player':
        if (deriveLog) {
          const prev = state.playerStates[ev.player.playerId];
          if (prev && prev.life !== ev.player.life) {
            patch.log = [
              ...state.log.slice(-499),
              { kind: 'life', text: `${ev.player.name}: ${prev.life} → ${ev.player.life} life`, ts: Date.now() },
            ];
          }
        }
        patch.playerStates = {
          ...state.playerStates,
          [ev.player.playerId]: keepIfEqual(state.playerStates[ev.player.playerId], ev.player),
        };
        break;
      case 'pool': {
        // New import epoch replaces the owner's previous deck;
        // stale chunks from an older import are dropped (see protocol.ts).
        if (ev.importId) {
          const cur = state.poolImports[ev.by];
          if (cur && ev.importId < cur) return;
        }
        const pool = { ...state.pool };
        if (ev.importId && state.poolImports[ev.by] !== ev.importId) {
          for (const [guid, entry] of Object.entries(pool)) {
            if (entry.ownerId === ev.by && inDeck(entry)) delete pool[guid];
          }
          patch.poolImports = { ...state.poolImports, [ev.by]: ev.importId };
        }
        for (const c of ev.cards) pool[c.guid] = c;
        patch.pool = pool;
        break;
      }
      case 'room':
        // Game epoch change: the old game's board evaporates (G-7 reset).
        // Delivery isn't ordered, so a few of the new game's events may have
        // beaten this one here — those stay.
        if (state.room && state.room.gameId !== ev.room.gameId) {
          const inNewGame = (key: string) => state.seqs[key]?.g === ev.room.gameId;
          patch.cards = Object.fromEntries(
            Object.entries(state.cards).filter(([guid]) => inNewGame(`card#${guid}`))
          );
          patch.playerStates = Object.fromEntries(
            Object.entries(state.playerStates).filter(([pid]) => inNewGame(`player#${pid}`))
          );
          patch.selection = [];
          patch.drags = {};
        }
        patch.room = ev.room;
        break;
      case 'seats':
        patch.players = ev.seats;
        break;
      case 'log':
        // Peers' clocks may disagree. The subject guard above deduplicates echoes.
        if (deriveLog && (ev.entry.kind === 'roll' || ev.entry.kind === 'coin')) {
          patch.liveRoll = { ...ev.entry, key: sk };
        }
        if (deriveLog && ev.entry.achievement) {
          const mine = state.session?.playerId === ev.by;
          const name = state.players.find(p => p.playerId === ev.by)?.name ?? 'Someone';
          discover(ev.entry.achievement.id, name, mine, state.session?.seat != null);
        }
        patch.log = [...state.log.slice(-499), ev.entry];
        break;
      case 'draft':
        patch.draft = { ...state.draft, [ev.key]: ev.data };
        break;
    }

    set(patch);
  },

  applyEphemeral: (ev) => {
    const state = get();
    const me = state.session?.playerId;
    if ('by' in ev && ev.by === me) return;
    switch (ev.t) {
      case 'cursor': {
        const cur = state.cursors[ev.by];
        if (cur && cur.ts > ev.ts) return;
        const name = state.players.find((p) => p.playerId === ev.by)?.name ?? '?';
        set({
          cursors: { ...state.cursors, [ev.by]: { x: ev.x, y: ev.y, ts: ev.ts, name } },
          presence: { ...state.presence, [ev.by]: Date.now() },
        });
        break;
      }
      case 'drag': {
        const cur = state.drags[ev.guid];
        if (cur && cur.ts > ev.ts) return;
        set({ drags: { ...state.drags, [ev.guid]: { x: ev.x, y: ev.y, by: ev.by, ts: ev.ts } } });
        break;
      }
      case 'dragend': {
        // Keep the ghost at its last position; the card state event clears it.
        const cur = state.drags[ev.guid];
        if (cur) {
          set({ drags: { ...state.drags, [ev.guid]: { ...cur, endedAt: Date.now() } } });
        }
        break;
      }
      case 'presence':
        peerPresent(ev.by);
        set({ presence: { ...state.presence, [ev.by]: Date.now() } });
        break;
    }
  },

  applySnapshot: (snap) => {
    const state = get();
    // Reuse existing objects wherever the snapshot didn't change them —
    // otherwise a reconnect refetch re-renders every card on the table at
    // once (the "whole board blinks" jank).
    const playerStates: Record<string, PlayerState> = {};
    for (const ps of snap.playerStates) playerStates[ps.playerId] = keepIfEqual(state.playerStates[ps.playerId], ps);
    const pool: Record<string, PoolCard> = {};
    for (const c of snap.pools) pool[c.guid] = keepIfEqual(state.pool[c.guid], c);
    const cards: Record<string, CardState> = {};
    for (const c of snap.cards) cards[c.guid] = keepIfEqual(state.cards[c.guid], c);

    set({
      players: keepIfEqual(state.players, snap.players),
      playerStates,
      room: keepIfEqual(state.room ?? undefined, snap.room) ?? null,
      pool,
      cards,
      seqs: snap.seqs,
      poolImports: snap.poolImports ?? {},
      draft: keepIfEqual(state.draft, snap.draft ?? {}),
      log: snap.logs.slice(-500),
      synced: true,
    });
  },

  pruneEphemeral: () => {
    const state = get();
    const now = Date.now();
    const cursors = Object.fromEntries(Object.entries(state.cursors).filter(([, c]) => now - c.ts < 8000));
    const drags = Object.fromEntries(
      Object.entries(state.drags).filter(
        ([, d]) => now - d.ts < 5000 && !(d.endedAt && now - d.endedAt > 1500)
      )
    );
    if (
      Object.keys(cursors).length !== Object.keys(state.cursors).length ||
      Object.keys(drags).length !== Object.keys(state.drags).length
    ) {
      set({ cursors, drags });
    }
  },
}));

/** Next sequence number for a subject, from this client's perspective. */
export function nextSeq(sk: string): number {
  const cur = useGame.getState().seqs[sk];
  return (cur?.seq ?? 0) + 1;
}

// Dev-only escape hatch for debugging in the browser console.
if (import.meta.env.DEV && typeof window !== 'undefined') {
  (window as unknown as Record<string, unknown>).__game = useGame;
}
