/**
 * localStorage persistence: display name, last deck, rejoin credentials, and
 * the owner's hidden zones (library order + hand) per room.
 */
import type { HiddenState, PoolCard, RoomKind } from '@playmat/shared';

const KEY = 'playmat';

/** A resolved deck saved for reuse — card data without per-game identity. */
export interface SavedDeck {
  id: string;
  name: string;
  savedAt: number;
  count: number;
  commanders: string[];
  cards: Omit<PoolCard, 'guid' | 'ownerId'>[];
}

export interface StoredSession {
  roomCode: string;
  playerId: string;
  seat: number | null;
  token: string;
  rejoinKey: string;
  name: string;
  /** Absent = 'table'. */
  kind?: RoomKind;
}

/** A tournament match table, remembered so it can lead back to its event. */
export interface MatchLink {
  /** The event room's code (its session lives in `sessions`). */
  eventCode: string;
  /** "Draft: Duskmourn — round 2" */
  label: string;
  /** Drafted deck to choose automatically on arrival (cleared once used). */
  deck?: Omit<PoolCard, 'guid' | 'ownerId'>[];
  /** The tournament match this table is for (absent for a playtest table). */
  match?: { round: number; table: number; a: string; b: string | null };
}

interface Persisted {
  name?: string;
  decklistText?: string;
  archidektUrl?: string;
  lastSession?: StoredSession;
  /** Seat credentials per room code, so any room you've sat in can resume. */
  sessions?: Record<string, StoredSession>;
  /** Match table code -> its event. */
  matchLinks?: Record<string, MatchLink>;
  /** roomCode -> own hidden zones (mirror of the server copy). */
  hidden?: Record<string, HiddenState>;
  prefs?: Record<string, unknown>;
  decks?: SavedDeck[];
}

function load(): Persisted {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch {
    return {};
  }
}

function save(p: Persisted): void {
  localStorage.setItem(KEY, JSON.stringify(p));
}

export const persisted = {
  get: load,
  patch(partial: Partial<Persisted>): void {
    save({ ...load(), ...partial });
  },
  // Keyed by room AND player: joining the same room under a fresh identity
  // must not inherit the previous identity's hand/library mirror.
  saveHidden(roomCode: string, playerId: string, hidden: HiddenState): void {
    const p = load();
    p.hidden = { ...(p.hidden ?? {}), [`${roomCode}:${playerId}`]: hidden };
    // Cap stored rooms so localStorage doesn't grow forever.
    const entries = Object.entries(p.hidden);
    if (entries.length > 8) p.hidden = Object.fromEntries(entries.slice(-8));
    save(p);
  },
  saveSession(session: StoredSession): void {
    const p = load();
    const sessions = { ...(p.sessions ?? {}) };
    delete sessions[session.roomCode];
    sessions[session.roomCode] = session;
    const entries = Object.entries(sessions);
    p.sessions = Object.fromEntries(entries.slice(-16));
    p.lastSession = session;
    p.name = session.name;
    save(p);
  },
  sessionFor(roomCode: string): StoredSession | undefined {
    const p = load();
    return p.sessions?.[roomCode] ?? (p.lastSession?.roomCode === roomCode ? p.lastSession : undefined);
  },
  setMatchLink(roomCode: string, link: MatchLink | undefined): void {
    const p = load();
    const links = { ...(p.matchLinks ?? {}) };
    if (link) links[roomCode] = link;
    else delete links[roomCode];
    p.matchLinks = Object.fromEntries(Object.entries(links).slice(-16));
    save(p);
  },
  matchLink(roomCode: string): MatchLink | undefined {
    return load().matchLinks?.[roomCode];
  },
  getHidden(roomCode: string, playerId: string): HiddenState | undefined {
    return load().hidden?.[`${roomCode}:${playerId}`];
  },
  /** Save a resolved deck for one-click reuse. Same name updates in place. */
  saveDeck(name: string, cards: PoolCard[]): void {
    const p = load();
    const deck: SavedDeck = {
      id: crypto.randomUUID(),
      name,
      savedAt: Date.now(),
      count: cards.length,
      commanders: cards.filter((c) => c.commander).map((c) => c.sf?.name ?? '?'),
      cards: cards.map(({ guid: _g, ownerId: _o, ...rest }) => rest),
    };
    const decks = (p.decks ?? []).filter((d) => d.name !== name);
    decks.unshift(deck);
    p.decks = decks.slice(0, 12); // cap so localStorage stays comfortable
    try {
      save(p);
    } catch {
      // Quota — drop oldest decks and retry once.
      p.decks = decks.slice(0, 4);
      try {
        save(p);
      } catch {
        /* give up quietly */
      }
    }
  },
  listDecks(): SavedDeck[] {
    return load().decks ?? [];
  },
  deleteDeck(id: string): void {
    const p = load();
    p.decks = (p.decks ?? []).filter((d) => d.id !== id);
    save(p);
  },
};
