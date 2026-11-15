/**
 * HTTP contracts for the room/session API. Served by the Lambda Function URL
 * in production and by local-server in dev — identical shapes.
 */
import type { CardState, PlayerState, PoolCard, RoomState, LogEntry } from './protocol';
import type { DraftSubject } from './draft';
import { MAX_DRAFT_SEATS } from './draft';

/** 'table' = a game table (the default); 'draft' = a draft/tournament event. */
export type RoomKind = 'table' | 'draft';

export interface SeatRecord {
  playerId: string;
  seat: number;
  name: string;
  joinedAt: number;
}

export interface CreateRoomRequest {
  name: string;
  kind?: RoomKind;
}

/**
 * POST /rooms/{eventCode}/match-room (event-room token): the table room for
 * one tournament match. Idempotent per key — both players get the same code.
 */
export interface MatchRoomRequest {
  key: string;
}
export interface MatchRoomResponse {
  roomCode: string;
}
export interface JoinRoomRequest {
  name: string;
  /** For rejoin: previously issued playerId + rejoinKey resume the same seat. */
  playerId?: string;
  rejoinKey?: string;
  /**
   * Seat recovery: take over this seat (by playerId) — for a player who lost
   * their rejoin credentials (new device, cleared storage, joined as a new
   * player by mistake). Deliberately ungated: it's a kitchen table, and the
   * table log announces every takeover.
   */
  takeOver?: string;
  /** Watch without taking a seat, even when seats are free. */
  spectate?: boolean;
  /** With takeOver: the caller's current seat to free (only if they own nothing there). */
  release?: { playerId: string; rejoinKey: string };
}
export interface JoinRoomResponse {
  roomCode: string;
  playerId: string;
  /** null = joined as spectator (asked to, or the room is full). */
  seat: number | null;
  /** Room-scoped JWT for the events API + snapshot/hidden endpoints. */
  token: string;
  /** Secret proving seat ownership on rejoin. Store in localStorage. */
  rejoinKey: string;
  players: SeatRecord[];
  /** Absent on servers that predate draft events (= 'table'). */
  kind?: RoomKind;
}

export interface HiddenState {
  gameId: string;
  seq: number;
  /** Card guids, index 0 = top of library. */
  library: string[];
  hand: string[];
}

export interface SnapshotResponse {
  roomCode: string;
  players: SeatRecord[];
  room: RoomState | null;
  cards: CardState[];
  playerStates: PlayerState[];
  pools: PoolCard[];
  logs: LogEntry[];
  /** Per-subject seq map so a rejoining client resumes its counters. */
  seqs: Record<string, { seq: number; by: string }>;
  /** Latest deck-import epoch per owner (guards against stale pool chunks). */
  poolImports: Record<string, string>;
  /** Requesting player's own hidden zones (never anyone else's). */
  hidden: HiddenState | null;
  /** Draft-event subjects by key (empty for ordinary tables). */
  draft: Record<string, DraftSubject>;
  kind?: RoomKind;
}

export interface ApiError {
  error: string;
}

/** Room codes: unambiguous alphabet — no 0/O, 1/I/l (R-1). */
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const ROOM_CODE_LENGTH = 5;
export const MAX_SEATS = 4;

export function maxSeatsFor(kind: RoomKind | undefined): number {
  return kind === 'draft' ? MAX_DRAFT_SEATS : MAX_SEATS;
}
