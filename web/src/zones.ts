/**
 * Zone queries. Every card in the game has a synced CardState (see
 * shared/protocol.ts), so a zone is nothing more than "the cards whose zone
 * and owner match, arranged by `order`" — the same for a hand, a library, a
 * graveyard, exile, or the command zone.
 */
import { useMemo } from 'react';
import type { CardState, ZoneName } from '@playmat/shared';
import { useGame } from './store';

export const zoneOwnerOf = (c: CardState): string => c.zoneOwnerId ?? c.ownerId;

/** One player's zone, TOP FIRST (highest `order` first; guid breaks ties). */
export function zoneCards(cards: Record<string, CardState>, zone: ZoneName, ownerId: string): CardState[] {
  const out: CardState[] = [];
  for (const c of Object.values(cards)) {
    if (c.zone === zone && zoneOwnerOf(c) === ownerId) out.push(c);
  }
  return out.sort((a, b) => b.order - a.order || (a.guid < b.guid ? -1 : 1));
}

/** A library, top card first. */
export function libraryGuids(cards: Record<string, CardState>, ownerId: string): string[] {
  return zoneCards(cards, 'library', ownerId).map((c) => c.guid);
}

/** A hand, left to right (a hand's "top" is its right end, where draws land). */
export function handGuids(cards: Record<string, CardState>, ownerId: string): string[] {
  return zoneCards(cards, 'hand', ownerId).map((c) => c.guid).reverse();
}

export type ZonePos = 'top' | 'bottom' | number;

/**
 * The `order` that lands a card at `pos` in a zone whose current orders are
 * `topFirst`: 'top', 'bottom', or N = Nth from the top (0-based).
 */
export function orderAt(topFirst: number[], pos: ZonePos): number {
  const n = topFirst.length;
  if (n === 0) return 1;
  if (pos === 'top' || (typeof pos === 'number' && pos <= 0)) return topFirst[0] + 1;
  if (pos === 'bottom' || pos >= n) return topFirst[n - 1] - 1;
  return (topFirst[pos - 1] + topFirst[pos]) / 2;
}

/** One player's zone as guids, top first; re-derived only when cards change. */
export function useZone(zone: ZoneName, ownerId: string | undefined): string[] {
  const cards = useGame((s) => s.cards);
  return useMemo(
    () => (ownerId ? zoneCards(cards, zone, ownerId).map((c) => c.guid) : []),
    [cards, zone, ownerId]
  );
}

/** One player's hand, left to right. */
export function useHand(ownerId: string | undefined): string[] {
  const cards = useGame((s) => s.cards);
  return useMemo(() => (ownerId ? handGuids(cards, ownerId) : []), [cards, ownerId]);
}
