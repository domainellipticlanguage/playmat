/**
 * Archidekt deck import (D-2). Their API blocks browser CORS, so we go via a
 * proxy that sets the courteous User-Agent: local-server in dev, and in prod
 * the Cloudflare Worker (worker/) — Archidekt's edge 403s AWS egress, so the
 * Lambda's /archidekt route can't be used from the live site. Card identity
 * comes back as Scryfall uids, so resolution afterwards is exact, and the
 * "Commander" category gives us D-5 inference for free.
 */
import type { ArchidektProxyFailure, PoolCard, PoolFace } from '@playmat/shared';
import { newGuid } from '@playmat/shared';
import { config } from './config';

export interface ArchidektEntry {
  id: string; // scryfall uid
  count: number;
  commander: boolean;
  name: string;
  /** Printing, so the mirrored text list re-resolves to the same card. */
  set?: string;
  cn?: string;
}

/**
 * A card the deck's owner made on Archidekt: no Scryfall identity, so the
 * deck JSON's own fields and uploaded image(s) are all there is. The public
 * API hands these out without a login (Archidekt's "show custom cards"
 * setting only gates its own site).
 */
export interface ArchidektCustom {
  /** Archidekt's custom-card id plus a content revision (see `revision`). */
  id: string;
  count: number;
  commander: boolean;
  name: string;
  faces: PoolFace[];
}

export interface ArchidektDeck {
  name: string;
  entries: ArchidektEntry[];
  customs: ArchidektCustom[];
}

const str = (v: unknown): string | undefined => {
  const s = v == null ? '' : String(v).trim();
  return s || undefined;
};

/** "Legendary" + "Creature" + "Eldrazi" -> "Legendary Creature — Eldrazi". */
function typeLine(superTypes: unknown, types: unknown, subTypes: unknown): string | undefined {
  const words = (v: unknown) => (str(v) ?? '').split(/[\s,]+/).filter(Boolean).join(' ');
  const main = [words(superTypes), words(types)].filter(Boolean).join(' ');
  const sub = words(subTypes);
  return [main, sub].filter(Boolean).join(' — ') || undefined;
}

function customFace(card: any, side: 'front' | 'back', img: string): PoolFace {
  const f = (field: string) => card[`${side}${field}`];
  return {
    name: str(f('Name')) ?? 'Custom card',
    img,
    mana: str(f('ManaCost')),
    type: typeLine(f('SuperTypes'), f('Types'), f('SubTypes')),
    oracle: str(f('Text')),
    power: str(f('Power')),
    toughness: str(f('Toughness')),
    loyalty: str(f('Loyalty')),
  };
}

/**
 * Faces of an Archidekt custom card. Archidekt only says "has a back"; what
 * kind of card it is (transform, MDFC, split, adventure, battle…) is left to
 * crucible, which infers it from these fields like it does for real cards
 * (see cardRotations). A back with no image of its own shares the front's.
 */
function customFaces(card: any): PoolFace[] {
  const frontImg = str(card.frontImageUrl) ?? '';
  const faces = [customFace(card, 'front', frontImg)];
  if (card.hasBack && (str(card.backName) || str(card.backImageUrl))) {
    faces.push(customFace(card, 'back', str(card.backImageUrl) ?? frontImg));
  }
  return faces;
}

/**
 * Custom cards are editable on Archidekt under the same id, and the pool id
 * keys per-card caches (rotations), so the id carries a hash of the content.
 */
function revision(faces: PoolFace[]): string {
  let h = 5381;
  for (const ch of JSON.stringify(faces)) h = ((h * 33) ^ ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** One PoolCard per physical copy, shaped like a Scryfall-resolved card. */
export function customPoolCards(customs: ArchidektCustom[], ownerId: string): PoolCard[] {
  const cards: PoolCard[] = [];
  for (const c of customs) {
    for (let n = 0; n < c.count; n++) {
      cards.push({
        guid: newGuid(),
        ownerId,
        commander: c.commander || undefined,
        // `layout` is a label only — nothing reads it; crucible infers the
        // card type from the faces.
        sf: { id: `archidekt-custom:${c.id}`, name: c.name, layout: 'custom', faces: c.faces },
      });
    }
  }
  return cards;
}

export function parseArchidektUrl(url: string): string | null {
  const m = url.match(/archidekt\.com\/(?:decks|api\/decks)\/(\d+)/);
  return m ? m[1] : null;
}

/**
 * Turn a proxy failure into something the user can act on. The important
 * case: Archidekt's edge blocks cloud-hosted IPs, so the deployed proxy gets a
 * 403 for *every* deck — the fix on the user's side is Archidekt's own text
 * export pasted into the decklist box, which the import modal already accepts.
 */
export function describeArchidektFailure(status: number, failure?: Partial<ArchidektProxyFailure>): string {
  const upstream = failure?.upstreamStatus;
  if (upstream === 403 && failure?.detail) {
    return `Archidekt refused the deck (${failure.detail}). If it's private, make it public or unlisted — or paste its exported decklist below.`;
  }
  if (upstream === 403) {
    return "Archidekt is blocking requests from Playmat's server. Workaround: on Archidekt open the deck → Export → copy the text list, paste it below, and hit Resolve.";
  }
  if (upstream === 404) return 'Archidekt has no deck at that URL — check the link.';
  if (upstream) return `Archidekt answered ${upstream}; try again in a moment, or paste the exported decklist below.`;
  if (failure?.error === 'archidekt_unreachable') return 'Could not reach Archidekt; try again in a moment, or paste the exported decklist below.';
  if (failure?.error === 'rate_limited') return 'Too many deck fetches in the last minute — wait a bit and try again, or paste the exported decklist below.';
  return `Archidekt fetch failed (${status}).`;
}

export async function fetchArchidektDeck(deckId: string): Promise<ArchidektDeck> {
  const res = await fetch(`${config.archidektBase}/${deckId}`);
  if (!res.ok) {
    const failure = (await res.json().catch(() => undefined)) as Partial<ArchidektProxyFailure> | undefined;
    throw new Error(describeArchidektFailure(res.status, failure));
  }
  return parseArchidektDeck(await res.json(), deckId);
}

/** Archidekt's deck JSON -> what the import needs. */
export function parseArchidektDeck(deck: any, deckId: string): ArchidektDeck {
  // Categories marked premier=false + includedInDeck=false (Maybeboard,
  // Sideboard) are excluded. "Commander" category marks commanders.
  const excluded = new Set<string>(
    (deck.categories ?? [])
      .filter((c: any) => c.includedInDeck === false)
      .map((c: any) => String(c.name).toLowerCase())
  );
  /** null when the item sits in an excluded category. */
  const placement = (item: any): { count: number; commander: boolean } | null => {
    const categories: string[] = (item.categories ?? []).map((c: string) => c.toLowerCase());
    const primary = categories[0];
    if (primary && excluded.has(primary)) return null;
    return { count: item.quantity ?? 1, commander: categories.some((c) => c.startsWith('commander')) };
  };

  const entries: ArchidektEntry[] = [];
  for (const item of deck.cards ?? []) {
    const place = placement(item);
    const uid: string | undefined = item.card?.uid;
    if (!place || !uid) continue;
    entries.push({
      id: uid,
      ...place,
      name: item.card?.oracleCard?.name ?? 'Unknown',
      set: item.card?.edition?.editioncode || undefined,
      cn: item.card?.collectorNumber || undefined,
    });
  }

  // Custom cards live in their own list, with the same deck-side wrapper.
  const customs: ArchidektCustom[] = [];
  for (const item of deck.customCards ?? []) {
    const place = placement(item);
    if (!place || !item.card || item.deletedAt) continue;
    const faces = customFaces(item.card);
    customs.push({
      id: `${item.card.id ?? item.id}:${revision(faces)}`,
      ...place,
      name: faces.map((f) => f.name).join(' // '),
      faces,
    });
  }
  return { name: deck.name ?? `Archidekt deck ${deckId}`, entries, customs };
}
