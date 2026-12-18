/**
 * PoolCard -> mtg-crucible display plumbing.
 *
 * Real cards use Scryfall images directly in MtgCardDisplayData (no
 * renderCard call). Custom tokens are rendered in-browser by crucible.
 * Rotations come from crucible's standalone computeRotations; one synced
 * rotIndex covers both orientations (flip/battle/split) and faces
 * (transform/MDFC — the y:180 entries mean "show back face").
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { computeRotations, getArtDimensions, normalizeCard, toScryfallText } from 'mtg-crucible/parser';
import { renderCard, toDisplayCard } from 'mtg-crucible';
import type { CardData, MtgCardDisplayData, Rotation } from 'mtg-crucible';
import type { PlayerState, PoolCard, PoolFace } from '@playmat/shared';
import { cardFaceCropVars, parseArtCrop, withArtCrop, type ArtCrop } from './art';
import { paletteColor } from './colors';
import { useGame } from './store';

/**
 * A card's Scryfall fields as crucible CardData. Deliberately NO layout
 * mapping: crucible infers template and linkType from the fields themselves
 * (type line, mana costs, rules text, battleDefense), which is more reliable
 * than Scryfall's layout labels — e.g. Scryfall files battles under
 * "transform" and aftermath under "split".
 */
function crucibleData(pool: PoolCard): CardData {
  const face = (f: PoolFace): CardData => ({
    name: f.name,
    manaCost: f.mana,
    typeLine: f.type,
    abilities: f.oracle,
    power: f.power,
    toughness: f.toughness,
    startingLoyalty: f.loyalty,
    battleDefense: f.defense,
  });
  const [front, back] = pool.sf!.faces;
  const data: CardData = front ? face(front) : { name: pool.sf!.name };
  if (back) data.linkedCard = face(back);
  return data;
}

// ---------------------------------------------------------------------------
// Art: where the picture sits on a card image, and the mat/sleeve made of it
// ---------------------------------------------------------------------------

/** The art window of the standard frame — also the clear part of a full-art card. */
const STANDARD_ART: ArtCrop = { x: 0.0766, y: 0.113, w: 0.8478, h: 0.4428 };
/** Where a template's art box starts, when not at the standard height. */
const ART_TOP: Record<string, number> = { planeswalker: 0.099, planeswalker_tall: 0.05, flip: 0.2962 };
/**
 * Templates whose art runs on behind the text box: the top of the type bar,
 * where the unobstructed picture ends.
 */
const ART_FLOOR: Record<string, number> = { planeswalker: 0.5625, planeswalker_tall: 0.4967, mutate: 0.5664 };
/** Art that crucible draws turned or split in two — no single upright box. */
const NO_ART_BOX = new Set(['battle', 'split', 'fuse', 'aftermath', 'room']);
const SIDE_MARGIN = 0.0753;

/**
 * Where the art sits on a picture of the whole card (a custom card's only
 * image), assuming a regular frame. Crucible supplies the template and the
 * art box's size (getArtDimensions); it doesn't export where the box sits, so
 * the offsets above mirror its layouts. Best effort by design: a full-bleed
 * card (colorless/devoid) and a planeswalker both have art running under the
 * frame, and get the part of it nothing is printed over.
 */
export function cardArtCrop(pool: PoolCard): ArtCrop {
  try {
    const card = normalizeCard(crucibleData(pool));
    const template = card.cardTemplate ?? 'standard';
    if (NO_ART_BOX.has(template)) return STANDARD_ART;
    // Art sizes are pixels on the template's canvas: 2010x2814 for the plain
    // standard frame, 1500x2100 for every other upright one (incl. DFC faces).
    const dfc = card.linkType === 'transform' || card.linkType === 'modal_dfc';
    const [cw, ch] = template === 'standard' && !dfc ? [2010, 2814] : [1500, 2100];
    const art = getArtDimensions(card).primaryArtDimensions;
    const w = art.width / cw;
    const y = ART_TOP[template] ?? STANDARD_ART.y;
    const h = Math.min(art.height / ch, (ART_FLOOR[template] ?? 1) - y);
    // Full bleed (only the standard frame has it): the "art box" is the
    // whole card, which crucible reports as taller than any real window.
    if (template === 'standard' && h > 0.6) return STANDARD_ART;
    if (!(w > 0 && w < 1 && h > 0 && h < 1)) return STANDARD_ART;
    // Sagas keep their art on the right, classes on the left.
    const x = template === 'saga' ? 1 - SIDE_MARGIN - w : template === 'class' ? SIDE_MARGIN : (1 - w) / 2;
    return { x, y, w, h };
  } catch {
    return STANDARD_ART;
  }
}

/**
 * A card's art as an image URL: Scryfall's art crop (its images share one
 * path scheme, so it's a substring swap), or — for any other image, which is
 * a picture of the whole card — that picture tagged with where the art is
 * (see art.ts).
 */
export function cardArtUrl(pool: PoolCard | undefined): string | undefined {
  const img = pool?.sf?.faces[0]?.img;
  if (!pool || !img) return undefined;
  if (img.includes('/normal/')) return img.replace('/normal/', '/art_crop/');
  return withArtCrop(img, cardArtCrop(pool));
}

// Card backs ask for the playmat once per rendered card back, so memoize the
// pool scan per pool object (the store replaces the object on any change).
const commanderArtCache = new WeakMap<Record<string, PoolCard>, Map<string, string | undefined>>();
export function commanderArt(pool: Record<string, PoolCard>, ownerId: string): string | undefined {
  let byOwner = commanderArtCache.get(pool);
  if (!byOwner) commanderArtCache.set(pool, (byOwner = new Map()));
  if (!byOwner.has(ownerId)) {
    byOwner.set(ownerId, cardArtUrl(Object.values(pool).find((p) => p.ownerId === ownerId && p.commander)));
  }
  return byOwner.get(ownerId);
}

/**
 * A player's mat background image, from their published choice: a custom URL,
 * their commander's art, or the stock pattern for their color. May carry an
 * art crop (art.ts) — draw it with PlaymatImage or parseArtCrop.
 */
export function playmatImageUrl(
  ps: PlayerState | undefined,
  seat: number,
  pool: Record<string, PoolCard>
): string {
  const choice = ps?.playmat ?? 'color';
  if (choice.startsWith('url:')) return choice.slice(4);
  if (choice === 'commander' && ps) {
    const art = commanderArt(pool, ps.playerId);
    if (art) return art;
  }
  return `/playmats/${paletteColor(ps?.color, seat).name}.jpg`;
}

const rotationsCache = new Map<string, Rotation[]>();
const IDENTITY: Rotation[] = [{ x: 0, y: 0, z: 0 }];

/**
 * Synced rotation states for a card. Battles drop the leading upright state
 * so they sit sideways by default (they enter the battlefield tilted).
 */
export function cardRotations(pool: PoolCard): Rotation[] {
  if (!pool.sf) return IDENTITY;
  const key = pool.sf.id;
  const cached = rotationsCache.get(key);
  if (cached) return cached;

  let rotations: Rotation[];
  try {
    const normalized = normalizeCard(crucibleData(pool));
    rotations = computeRotations(normalized);
    if (normalized.cardTemplate === 'battle') {
      rotations = rotations.filter((r, i) => !(i === 0 && r.x === 0 && r.y === 0 && r.z === 0));
    }
  } catch {
    rotations = IDENTITY;
  }
  rotationsCache.set(key, rotations);
  return rotations;
}

export function rotationAt(pool: PoolCard, rotIndex: number): Rotation {
  const rots = cardRotations(pool);
  return rots[rotIndex % rots.length] ?? { x: 0, y: 0, z: 0 };
}

/**
 * The states a card cycles through when its holder peeks at it off the
 * battlefield (hand, opening hand, zone viewers): the synced rotation states,
 * led by a plain upright one when the card doesn't have it (battles sit
 * sideways on the table, but you hold them upright).
 */
export interface PeekState {
  /** Synced rotation state whose face this shows. */
  rotIndex: number;
  /** How the card is turned (crucible's rotation for this state). */
  rot: Rotation;
}
export function peekStates(pool: PoolCard): PeekState[] {
  const rots = cardRotations(pool);
  const states = rots.map((rot, i) => ({ rotIndex: i, rot }));
  const first = rots[0];
  if (first && (first.x || first.y || first.z)) states.unshift({ rotIndex: 0, rot: { x: 0, y: 0, z: 0 } });
  return states;
}
/** Where in peekStates a card shown at synced state `baseRot` starts. */
export function peekStart(pool: PoolCard, baseRot: number): number {
  const n = cardRotations(pool).length;
  const base = ((baseRot % n) + n) % n;
  return base === 0 ? 0 : peekStates(pool).length - n + base;
}
/** The peek state `peek` steps on from how the card is shown at `baseRot`. */
export function peekStateAt(pool: PoolCard, baseRot: number, peek: number): PeekState {
  const states = peekStates(pool);
  return states[(peekStart(pool, baseRot) + peek) % states.length];
}

const modalCache = new Map<string, boolean>();
/**
 * Can this card be played as either face (an MDFC)? Anything else with a back
 * only gets there by transforming, so it always enters on its front. Crucible
 * works out which is which from the card itself.
 */
export function playsEitherFace(pool: PoolCard): boolean {
  if (!pool.sf || pool.sf.faces.length < 2) return false;
  let modal = modalCache.get(pool.sf.id);
  if (modal === undefined) {
    try {
      modal = normalizeCard(crucibleData(pool)).linkType === 'modal_dfc';
    } catch {
      modal = false;
    }
    modalCache.set(pool.sf.id, modal);
  }
  return modal;
}

/**
 * Display data for a card its holder may flip and turn in place (hand, zone
 * viewers): both faces and every peek state, so crucible's own rotate widget
 * and flip animation do the work. Never used on the battlefield, where the
 * display is pinned to the one synced state (displayDataFor).
 */
export function peekDisplayData(pool: PoolCard): MtgCardDisplayData {
  const [front, back] = pool.sf!.faces;
  const rotations = peekStates(pool).map((s) => s.rot);
  const flips = rotations.some((r) => Math.round(Math.abs(r.y) / 180) % 2 === 1);
  return {
    frontFaceImageUrl: front?.img || CARD_BACK_URL,
    backFaceImageUrl: flips && back?.img ? back.img : undefined,
    name: front?.name ?? pool.sf!.name,
    backFaceName: flips ? back?.name : undefined,
    rotations,
    scryfallJson: '',
    scryfallText: front?.oracle ?? '',
    crucibleText: '',
  };
}

/** Which face a rotation state shows (y:180 => back). */
export function faceIndexAt(pool: PoolCard, rotIndex: number): number {
  const rot = rotationAt(pool, rotIndex);
  const backish = Math.round(Math.abs(rot.y) / 180) % 2 === 1;
  return backish ? 1 : 0;
}

export function faceAt(pool: PoolCard, rotIndex: number): PoolFace | null {
  if (!pool.sf) return null;
  const idx = faceIndexAt(pool, rotIndex);
  return pool.sf.faces[Math.min(idx, pool.sf.faces.length - 1)] ?? pool.sf.faces[0] ?? null;
}

/** True when this card has more than one synced rotation/face state. */
export function hasRotationStates(pool: PoolCard): boolean {
  return cardRotations(pool).length > 1;
}

export const CARD_BACK_URL =
  'https://backs.scryfall.io/normal/2/2/222b7a3b-2321-4d4c-af19-19338b134971.jpg';

/**
 * The card-back image for cards `ownerId` owns — their published sleeve
 * choice. My own reads my local prefs so the settings preview is instant.
 * Returns a string, so subscribers only re-render when the URL changes. It
 * may carry an art crop: put it through backFaceProps on the way to MtgCard.
 */
export function useSleeveUrl(ownerId?: string): string {
  return useGame((s) => {
    if (!ownerId) return CARD_BACK_URL;
    const mine = ownerId === s.session?.playerId;
    const published = s.playerStates[ownerId];
    const choice = (mine ? s.prefs.sleeveStyle : undefined) ?? published?.sleeve ?? 'mtg';
    if (choice.startsWith('url:')) return choice.slice(4).trim() || CARD_BACK_URL;
    if (choice !== 'playmat') return CARD_BACK_URL;
    const ps = published && mine
      ? { ...published, playmat: s.prefs.playmatStyle ?? published.playmat, color: s.prefs.playerColor ?? published.color }
      : published;
    const seat = s.players.find((p) => p.playerId === ownerId)?.seat ?? 0;
    return playmatImageUrl(ps, seat, s.pool);
  });
}

// ---------------------------------------------------------------------------
// Mana symbols (crucible's own CDN assets, symbols/mana/*.svg)
// ---------------------------------------------------------------------------

const WUBRG = ['W', 'U', 'B', 'R', 'G'] as const;

/** Vendored crucible mana symbols (web/public/mana/, incl. colorless c.svg). */
export function manaSymbolUrl(color: string): string {
  return `/mana/${color.toLowerCase()}.svg`;
}

/**
 * A deck's color identity in WUBRG order. With commanders present, identity
 * comes from their mana costs + rules text (the actual rule); otherwise from
 * mana costs across the whole list.
 */
export function deckColorIdentity(cards: Pick<PoolCard, 'sf' | 'commander'>[]): string[] {
  const found = new Set<string>();
  const scan = (text?: string) => {
    if (!text) return;
    for (const m of text.matchAll(/\{([^}]+)\}/g)) {
      for (const ch of m[1].toUpperCase()) if ((WUBRG as readonly string[]).includes(ch)) found.add(ch);
    }
  };
  const commanders = cards.filter((c) => c.commander);
  if (commanders.length) {
    for (const c of commanders) {
      for (const f of c.sf?.faces ?? []) {
        scan(f.mana);
        scan(f.oracle);
      }
    }
  } else {
    for (const c of cards) for (const f of c.sf?.faces ?? []) scan(f.mana);
  }
  return WUBRG.filter((c) => found.has(c));
}

/**
 * Display data for MtgCard, pinned to one synced state: the current face's
 * image only, no rotations array — so the component's own click-to-rotate
 * stays inert and every player sees the same thing.
 */
export function displayDataFor(
  pool: PoolCard,
  rotIndex: number,
  faceDown: boolean,
  backUrl: string = CARD_BACK_URL
): MtgCardDisplayData {
  if (faceDown || (!pool.sf && !pool.custom)) {
    return {
      frontFaceImageUrl: backUrl,
      name: 'Face-down card',
      scryfallJson: '',
      scryfallText: '',
      crucibleText: '',
    };
  }
  const face = pool.sf ? faceAt(pool, rotIndex)! : null;
  return {
    frontFaceImageUrl: face?.img || CARD_BACK_URL,
    name: face?.name ?? pool.sf?.name ?? 'Card',
    scryfallJson: '',
    scryfallText: face?.oracle ?? '',
    crucibleText: '',
  };
}

/**
 * className/style for an MtgCard showing a card back: a sleeve made of a
 * cropped picture (a custom commander's art) needs the crop applied to the
 * face. Empty for every ordinary back, and for a face-up card.
 */
export function backFaceProps(
  display: MtgCardDisplayData | null | undefined,
  className?: string,
  style?: CSSProperties
): { card?: MtgCardDisplayData; className?: string; style?: CSSProperties } {
  const { url, crop } = parseArtCrop(display?.frontFaceImageUrl);
  if (!display || !crop) return { className, style };
  return {
    card: { ...display, frontFaceImageUrl: url },
    className: className ? `${className} art-cropped` : 'art-cropped',
    style: { ...style, ...cardFaceCropVars(crop) },
  };
}

/** The z-rotation (degrees) to apply for the current synced state. */
export function zRotation(pool: PoolCard, rotIndex: number): number {
  return rotationAt(pool, rotIndex).z;
}

/**
 * How far tapping turns a card, on top of zRotation. A card that enters
 * sideways (a battle) turns back upright; another quarter turn the usual way
 * would leave it upside down.
 */
export function tapRotation(pool: PoolCard | undefined, rotIndex: number): number {
  if (!pool) return 90;
  const entersSideways = Math.abs(cardRotations(pool)[0].z) % 180 === 90;
  const z = zRotation(pool, rotIndex);
  return entersSideways && Math.abs(z) % 180 === 90 ? -z : 90;
}

/**
 * Which physical side of the card is showing. Changes exactly when the card
 * has been turned over, as opposed to turned around (or re-sleeved).
 */
export function sideShowing(pool: PoolCard, rotIndex: number, faceDown: boolean): string {
  return faceDown ? 'back' : faceAt(pool, rotIndex)?.img ?? 'custom';
}

const searchTextCache = new Map<string, string | undefined>();

/**
 * Scryfall-style spoiler text for MtgCard's invisible cardText overlay — via
 * crucible's toScryfallText, so ctrl+F finds a card by name, mana cost, type
 * line, rules, or P/T, and only by its functional text (no flavor/artist).
 * Covers custom tokens straight from their recipe.
 */
export function cardSearchText(pool: PoolCard, rotIndex: number): string | undefined {
  const key = pool.custom ? pool.guid : `${pool.guid}#${faceIndexAt(pool, rotIndex)}`;
  if (searchTextCache.has(key)) return searchTextCache.get(key);
  let text: string | undefined;
  try {
    if (pool.custom) {
      text = toScryfallText(normalizeCard(pool.custom as CardData));
    } else {
      const face = pool.sf ? faceAt(pool, rotIndex) : null;
      text = face
        ? toScryfallText(
            normalizeCard({
              name: face.name,
              manaCost: face.mana,
              typeLine: face.type,
              abilities: face.oracle,
              power: face.power,
              toughness: face.toughness,
            })
          )
        : undefined;
    }
  } catch {
    text = undefined;
  }
  searchTextCache.set(key, text);
  return text;
}

// ---------------------------------------------------------------------------
// Custom tokens: rendered in-browser by crucible on every client.
// ---------------------------------------------------------------------------

const customCache = new Map<string, MtgCardDisplayData>();
const customPending = new Map<string, Promise<MtgCardDisplayData | null>>();

export function renderCustomCard(guid: string, data: Record<string, unknown>): Promise<MtgCardDisplayData | null> {
  const hit = customCache.get(guid);
  if (hit) return Promise.resolve(hit);
  let pending = customPending.get(guid);
  if (!pending) {
    pending = renderCard(data as CardData, { quality: 'low', format: 'jpeg' })
      .then((rendered) => {
        const display = toDisplayCard(rendered);
        customCache.set(guid, display);
        return display;
      })
      .catch((err) => {
        console.warn('custom token render failed', err);
        return null;
      });
    customPending.set(guid, pending);
  }
  return pending;
}

/** React hook: display data for a custom-token pool entry (null while rendering). */
export function useCustomDisplay(pool: PoolCard | undefined): MtgCardDisplayData | null {
  const isCustom = !!pool?.custom;
  const guid = pool?.guid;
  const [display, setDisplay] = useState<MtgCardDisplayData | null>(
    isCustom && guid ? customCache.get(guid) ?? null : null
  );
  useEffect(() => {
    if (!isCustom || !guid || !pool?.custom) return;
    let alive = true;
    void renderCustomCard(guid, pool.custom).then((d) => {
      if (alive && d) setDisplay(d);
    });
    return () => {
      alive = false;
    };
  }, [guid, isCustom]);
  return isCustom ? display : null;
}

/**
 * Effective power/toughness with +1/+1 and -1/-1 counters (Archidekt-style
 * convenience). Non-numeric bases like star/star render as base±n.
 */
/** Printed P/T of the showing face (or a custom token's), if any. */
export function printedPT(pool: PoolCard | undefined, rotIndex: number): { p: string; t: string } | null {
  const face = pool ? faceAt(pool, rotIndex) : null;
  if (face?.power != null && face.toughness != null) return { p: face.power, t: face.toughness };
  const c = pool?.custom;
  if (c && typeof c.power === 'string' && typeof c.toughness === 'string') return { p: c.power, t: c.toughness };
  return null;
}

/**
 * Does this permanent show P/T right now? Explicit override wins; otherwise
 * anything with printed P/T does (creatures, and Vehicles — loosely).
 */
export function isCreatureNow(card: { creature?: boolean }, pool: PoolCard | undefined, rotIndex: number): boolean {
  return card.creature ?? printedPT(pool, rotIndex) != null;
}

export function effectivePT(
  face: PoolFace | null,
  counters: Record<string, number>
): { p: string; t: string } | null {
  if (!face || face.power === undefined || face.toughness === undefined) return null;
  const delta = (counters['+1/+1'] ?? 0) - (counters['-1/-1'] ?? 0);
  const fmt = (base: string): string => {
    const n = Number(base);
    if (Number.isFinite(n)) return String(n + delta);
    return delta === 0 ? base : `${base}${delta > 0 ? '+' : ''}${delta}`;
  };
  return { p: fmt(face.power), t: fmt(face.toughness) };
}
