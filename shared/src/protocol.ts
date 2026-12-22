/**
 * Playmat wire protocol.
 *
 * Transport is AppSync Events (or the local emulation of it): at-most-once
 * delivery, no ordering guarantee. Every state event therefore carries
 * absolute values (never deltas) and a per-subject sequence number. A dropped
 * or reordered event is corrected by the next event for that subject.
 *
 * Channels (namespace is the first path segment):
 *   /state/{roomCode}      committed actions; persisted to the Board table
 *   /ephemeral/{roomCode}  cursor + in-flight drag + presence; never persisted
 */
import type { DraftSubject } from './draft';

export type ZoneName =
  | 'library'
  | 'hand'
  | 'battlefield'
  | 'graveyard'
  | 'exile'
  | 'command';

/**
 * Zones a client shows face down to everyone but (for the hand) their owner.
 * This is presentation only: there is NO hidden information on the wire —
 * every card in every zone is synced state, and privacy is the honor system.
 */
export const FACE_DOWN_ZONES: ZoneName[] = ['library', 'hand'];

/**
 * A die or marker sitting on the table (see CardState.die): a number you can
 * put anywhere — on a token to say "five of these", on a card to track
 * charges, on bare felt for a storm count — or a numberless marker (goaded,
 * monarch). Deliberately rules-free: nothing reads it, proliferate skips it.
 */
export interface DieState {
  /**
   * 'ballot' is a slip of paper with `label` written on it, for secret
   * choices ("each opponent secretly chooses a number"): it goes down
   * `hidden` and is turned up later, one at a time or all together.
   */
  kind: 'die' | 'marker' | 'ballot';
  /** The number showing (dice only; markers ignore it). */
  value: number;
  /**
   * The die it was last rolled as (6, 10, 20…). Shape normally follows the
   * value — a d6 up to 6, a d10 up to 10, a d20 up to 20 — but a d20 that
   * rolled a 2 is still a d20, so this is the least it can look like.
   */
  // Two sides: a coin, 1 for heads and 2 for tails.
  sides?: number;
  /** Short caption: "Treasure", "Storm", "Goaded". */
  label?: string;
  /** Marker artwork: 'goad' | 'crown'. Unset = the label is the marker. */
  glyph?: string;
  /**
   * Ballot lying face down: clients show its text to nobody but its owner.
   * Presentation only — like hands, it is synced and kept by the honor system.
   */
  hidden?: boolean;
  /**
   * Guid of the battlefield card this sits on. It rides along when that card
   * moves or taps and is removed when the card leaves the battlefield.
   */
  on?: string;
}

/**
 * State of one card, keyed by guid. Every card in the game has one, whatever
 * zone it is in — hand and library included — so all zones work the same way:
 * a zone's contents are the cards whose `zone` (and owner) match, arranged by
 * `order`.
 */
export interface CardState {
  guid: string;
  zone: ZoneName;
  /** Seat owner of the physical card (whose deck/library it belongs to). */
  ownerId: string;
  /** Whose battlefield region it currently sits in / who controls it. */
  controllerId: string;
  /** Battlefield position in global table coordinates (seat 0 south). */
  x: number;
  y: number;
  /**
   * Battlefield stacking order (higher = on top). Every drag/play raises the
   * card above everything else (max+1), so "put the aura on the creature"
   * just works. Optional so snapshots written before this field still load.
   */
  z?: number;
  tapped: boolean;
  faceDown: boolean;
  /**
   * Face-down creature marker (manifest / morph / disguise / cloak): shows a
   * 2/2 P/T on the back. Cleared when turned face up or off the battlefield.
   */
  manifest?: boolean;
  /**
   * Creature override. true animates a non-creature (manland, Tezzeret,
   * March of the Machines); false un-creatures a printed one (a Glimmer back
   * as an enchantment) — a noncreature permanent has no P/T (CR 208.3).
   * Unset = as printed. Cleared off the battlefield.
   */
  creature?: boolean;
  /** Base power/toughness override, before counters. Unset = as printed. */
  basePT?: { p: string; t: string };
  /** Which face is showing for multi-face cards (0 = front). */
  faceIndex: number;
  /** Index into the card's crucible rotations array. */
  rotIndex: number;
  counters: Record<string, number>;
  /**
   * Set when this isn't a card at all but a die/marker on the battlefield. It
   * is a card subject so it drags, stacks, selects, syncs and undoes exactly
   * like one; it has no pool entry, never leaves the battlefield, and its
   * `ownerId` is whoever put it down (their color).
   */
  die?: DieState;
  /**
   * Position within every zone but the battlefield. Higher = closer to the
   * top of a pile (library, graveyard, exile, command) / further right in a
   * hand. Any real number: inserting between two cards takes the midpoint.
   */
  order: number;
  /** True while a hand card is shown face up to the table (C-10). */
  revealed?: boolean;
  /** Tombstone: token removed from the game. */
  del?: boolean;
  /**
   * Whose zone the card is in, when not the card's owner (Z-6: any card can
   * move to any player's zones). Defaults to ownerId.
   */
  zoneOwnerId?: string;
}

export interface PlayerState {
  playerId: string;
  seat: number;
  name: string;
  life: number;
  /** poison / energy / experience / custom, absent = 0 */
  counters: Record<string, number>;
  /**
   * Commander damage TAKEN by this player, keyed by the attacking commander's
   * card guid. Incrementing this also decrements `life` in the same event so
   * the two never need double entry (README §2.1).
   */
  commanderDamage: Record<string, number>;
  /** Playing "with the top card of the library revealed". */
  topRevealed?: boolean;
  /**
   * This player's whole hand is shown face up to the table (teaching mode, or
   * someone revealed it — Duress, Gitaxian Probe).
   */
  showHandToTable?: boolean;
  /**
   * Identity color: a PLAYER_PALETTE name ('purple', 'orange', …) — deliberately
   * never a mana color. Auto-assigned from the seat; the player may change it.
   * Drives the ownership ring, cursor dot, and default playmat pattern.
   * Optional so snapshots written before this field still load.
   */
  color?: string;
  /**
   * Playmat background choice: 'color' (the stock pattern for `color`),
   * 'commander' (this player's commander art crop), or 'url:<https image url>'.
   */
  playmat?: string;
  /** How a custom ('url:') or commander playmat image is framed on the mat. */
  playmatFrame?: PlaymatFrame;
  /**
   * Card-back ("sleeve") choice for cards this player owns: 'mtg' (the
   * standard Magic back), 'playmat' (whatever their playmat shows), or
   * 'url:<https image url>'. Optional; unset = 'mtg'.
   */
  sleeve?: string;
}

/**
 * Framing for a custom playmat image, in the mat's own (player-facing)
 * orientation. x/y shift the image by a percentage of the mat's width/height;
 * zoom 1 shows the WHOLE image (CSS contain, black around it), above 1 zooms
 * in. An unframed custom mat (no playmatFrame) fills the mat (CSS cover).
 */
export interface PlaymatFrame {
  x: number;
  y: number;
  zoom: number;
}

export interface RoomState {
  /** Game epoch. "New game" mints a new id; items from old epochs are ignored. */
  gameId: string;
  turnPlayerId: string | null;
  /**
   * Decorative turn counter. Bumps whenever the turn marker changes hands
   * (pass, or take-turn by a player who didn't already hold it).
   * Optional so snapshots written before this field still load.
   */
  turn?: number;
  /**
   * False when the marker was passed and the holder hasn't taken the turn
   * (untap/draw) yet — they still need the Take-turn button. Absent means
   * started (older snapshots, take-turn itself).
   */
  turnStarted?: boolean;
  /**
   * Starting life for this room's games (draft matches play at 20). Unset =
   * each player's own default-life preference.
   */
  startingLife?: number;
}

/** One face of a resolved card (Scryfall-derived). */
export interface PoolFace {
  name: string;
  /** Scryfall image URL ("normal" size). */
  img: string;
  mana?: string;
  type?: string;
  oracle?: string;
  power?: string;
  toughness?: string;
  loyalty?: string;
  defense?: string;
}

/**
 * An entry in a player's card pool: the immutable identity of one physical
 * card (27 Forests = 27 pool entries with distinct guids). Broadcast once at
 * import, then all game events refer to cards by guid only.
 */
export interface PoolCard {
  guid: string;
  ownerId: string;
  commander?: boolean;
  isToken?: boolean;
  /**
   * Brought in from outside the game (a Wish, a Learn lesson). A real card —
   * it can go to any zone — but not part of its owner's deck, so a new game
   * doesn't deal it in.
   */
  outside?: boolean;
  /** Scryfall-resolved card. */
  sf?: {
    id: string;
    name: string;
    /** Scryfall layout: normal | transform | modal_dfc | split | flip | adventure | battle | ... */
    layout: string;
    faces: PoolFace[];
  };
  /**
   * Custom token: crucible CardData, rendered client-side by every peer.
   * Kept as an opaque record here so shared/ doesn't depend on mtg-crucible.
   */
  custom?: Record<string, unknown>;
}

/** Part of its owner's deck: not a token, nor brought in from outside. */
export const inDeck = (p: PoolCard): boolean => !p.isToken && !p.outside;

export interface LogEntry {
  achievement?: { id: string; complete: boolean };
  kind:
    | 'roll'
    | 'coin'
    | 'shuffle'
    | 'reveal'
    | 'zone'
    | 'life'
    | 'note'
    | 'turn'
    | 'reset'
    | 'join';
  text: string;
  /** roll/coin payload for animation on peers. */
  die?: number;
  result?: number | string;
  ts: number;
}

/** Seat roster snapshot, published by the server when someone joins/rejoins. */
export interface SeatsPayload {
  seats: { playerId: string; seat: number; name: string; joinedAt: number }[];
}

/** Events on /state/{roomCode}. All carry gameId `g`, publisher `by`, seq. */
export type StateEvent =
  | { t: 'card'; g: string; by: string; seq: number; card: CardState }
  | { t: 'player'; g: string; by: string; seq: number; player: PlayerState }
  | {
      t: 'pool';
      g: string;
      by: string;
      seq: number;
      chunk: number;
      nChunks: number;
      cards: PoolCard[];
      /**
       * Deck-import epoch (lexicographically increasing). All chunks of one
       * import share it; a NEW importId replaces the owner's previous
       * non-token pool entirely. Token pool events omit it (tokens accrete).
       */
      importId?: string;
    }
  | { t: 'room'; g: string; by: string; seq: number; room: RoomState }
  | { t: 'log'; g: string; by: string; seq: number; entry: LogEntry }
  | { t: 'seats'; g: string; by: string; seq: number; seats: SeatsPayload['seats'] }
  /** Draft-event subjects (see draft.ts); subject = `draft#${key}`. */
  | { t: 'draft'; g: string; by: string; seq: number; key: string; data: DraftSubject };

/** Events on /ephemeral/{roomCode}. Best-effort, throttled, never persisted. */
export type EphemeralEvent =
  | { t: 'cursor'; by: string; x: number; y: number; ts: number }
  | { t: 'drag'; by: string; guid: string; x: number; y: number; ts: number }
  | { t: 'dragend'; by: string; guid: string; ts: number }
  | { t: 'presence'; by: string; name: string; seat: number | null; ts: number }
  /**
   * Realistic mode's private line (web/src/realism): props, spills, scratches.
   * Opaque on purpose — nothing outside that folder knows what's in it, and
   * none of it is game state or ever persisted by the server.
   */
  | { t: 'fx'; by: string; m: unknown; ts: number };

export type AnyEvent = StateEvent | EphemeralEvent;

export const stateChannel = (roomCode: string) => `/state/${roomCode}`;
export const ephemeralChannel = (roomCode: string) => `/ephemeral/${roomCode}`;

/**
 * DynamoDB sort key (and client-side state key) for a state event's subject.
 * One item per subject; each event overwrites the subject's item.
 */
export function subjectKey(e: StateEvent): string {
  switch (e.t) {
    case 'card':
      return `card#${e.card.guid}`;
    case 'player':
      return `player#${e.player.playerId}`;
    case 'pool':
      return `pool#${e.by}#${e.chunk}`;
    case 'room':
      return 'room';
    case 'seats':
      return 'seats';
    case 'log':
      return `log#${String(e.seq).padStart(9, '0')}#${e.by}`;
    case 'draft':
      return `draft#${e.key}`;
  }
}

/**
 * Deterministic per-subject ordering (E-2/E-3): higher seq wins; equal seq
 * tie-breaks on publisher id so every client picks the same winner.
 */
export function supersedes(
  incoming: { seq: number; by: string },
  current: { seq: number; by: string } | undefined
): boolean {
  if (!current) return true;
  if (incoming.seq !== current.seq) return incoming.seq > current.seq;
  return incoming.by > current.by;
}

/** Max events per publish (AppSync Events hard limit). */
export const MAX_EVENTS_PER_PUBLISH = 5;
/** Pool cards per pool event chunk — keeps each event comfortably small. */
export const POOL_CHUNK_SIZE = 15;
