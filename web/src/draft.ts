/**
 * Draft events, client side: booster generation (Scryfall), publishing draft
 * subjects, bot picks, deck submission, and hopping to match tables. The
 * rules themselves — who holds which pack, pairings, standings — are pure
 * functions in shared/draft.ts.
 */
import {
  type Color,
  type DeckSubmission,
  type DraftCard,
  type DraftConfig,
  type DraftSeat,
  type DraftSubject,
  type DraftView,
  type Match,
  type PoolCard,
  type Rarity,
  type StateEvent,
  BASIC_NAMES,
  COLORS,
  botPick,
  defaultSwissRounds,
  deriveDraft,
  draftKey,
  frontFaceName,
  newGuid,
  pairRound,
  parseDecklist,
  queueFor,
  roundComplete,
  shuffled,
  tournamentFinished,
  withPick,
} from '@playmat/shared';
import { enterRoom, matchRoom, sendState, startSession } from './connection';
import { fetchCollection, facesOf, type ScryfallCard } from './scryfall';
import { persisted, type SavedDeck } from './session';
import { useGame, nextSeq } from './store';
import { nextLogSeq } from './actions';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// Derived view (memoized on the store's draft object)
// ---------------------------------------------------------------------------

let memo: { src: Record<string, DraftSubject>; view: DraftView | null } | null = null;

export function draftView(subjects = useGame.getState().draft): DraftView | null {
  if (memo?.src !== subjects) memo = { src: subjects, view: deriveDraft(subjects) };
  return memo.view;
}

export function useDraftView(): DraftView | null {
  return draftView(useGame((s) => s.draft));
}

/** My draft seat index, or -1 (spectating / joined after the draft began). */
export function mySeat(view: DraftView): number {
  const me = useGame.getState().session?.playerId;
  return view.config.seats.findIndex((s) => s.id === me);
}

// ---------------------------------------------------------------------------
// Scryfall: sets, set cards, cube lists, basics
// ---------------------------------------------------------------------------

export interface DraftSet {
  code: string;
  name: string;
  released: string;
  /** Not out yet — Scryfall's card list may still be partial. */
  unreleased: boolean;
  icon?: string;
}

const DRAFTABLE_SET_TYPES = ['expansion', 'core', 'draft_innovation', 'masters'];
let setsPromise: Promise<DraftSet[]> | null = null;

/** Paper sets you could plausibly draft, newest first — including unreleased
 *  sets once Scryfall has enough of their cards. */
export function fetchDraftSets(): Promise<DraftSet[]> {
  setsPromise ??= (async () => {
    const res = await fetch('https://api.scryfall.com/sets');
    if (!res.ok) throw new Error(`Scryfall sets ${res.status}`);
    const today = new Date().toISOString().slice(0, 10);
    const json = await res.json();
    return (json.data as Record<string, any>[])
      .filter(
        (s) =>
          DRAFTABLE_SET_TYPES.includes(s.set_type) &&
          !s.digital &&
          (s.card_count ?? 0) >= 100
      )
      .map((s) => ({
        code: s.code,
        name: s.name,
        released: s.released_at,
        unreleased: (s.released_at ?? '9999') > today,
        icon: s.icon_svg_uri,
      }));
  })().catch((err) => {
    setsPromise = null;
    throw err;
  });
  return setsPromise;
}

function toDraftCard(card: ScryfallCard): DraftCard {
  const type = card.type_line ?? card.card_faces?.[0]?.type_line ?? '';
  const rarity = card.rarity ?? 'common';
  const r: Rarity = /\bBasic\b/.test(type)
    ? 'basic'
    : (['common', 'uncommon', 'rare', 'mythic'] as string[]).includes(rarity)
      ? (rarity as Rarity)
      : 'special';
  return {
    k: card.id,
    sf: { id: card.id, name: card.name, layout: card.layout, faces: facesOf(card) },
    r,
    cmc: card.cmc ?? 0,
    ci: card.color_identity ?? [],
  };
}

async function searchAll(q: string): Promise<ScryfallCard[]> {
  let url = `https://api.scryfall.com/cards/search?q=${encodeURIComponent(q)}&unique=cards`;
  const out: ScryfallCard[] = [];
  while (url) {
    const res = await fetch(url);
    if (res.status === 404) break; // no matches
    if (!res.ok) throw new Error(`Scryfall search ${res.status}`);
    const json = await res.json();
    out.push(...json.data);
    url = json.has_more ? json.next_page : '';
    if (url) await sleep(110); // Scryfall asks for ≤10 requests/second
  }
  return out;
}

/** A set's booster-eligible cards (basics excluded — those are free). */
export async function fetchSetCards(code: string): Promise<DraftCard[]> {
  let cards = await searchAll(`set:${code} is:booster -t:basic -is:boosterfun`);
  // Older sets lack Scryfall's booster data; fall back to the whole set.
  if (cards.length < 60) cards = await searchAll(`set:${code} -t:basic -is:boosterfun`);
  if (cards.length === 0) throw new Error(`No cards found for set "${code}"`);
  return cards.map(toDraftCard);
}

/** Resolve a pasted cube list. Every line's count becomes physical copies. */
export async function resolveCube(text: string): Promise<{ cards: DraftCard[]; notFound: string[] }> {
  const { entries } = parseDecklist(text);
  const names = [...new Set(entries.map((e) => frontFaceName(e.name)))];
  const byName = new Map<string, ScryfallCard>();
  const key = (n: string) => n.toLowerCase();
  for (let i = 0; i < names.length; i += 75) {
    if (i > 0) await sleep(120);
    const result = await fetchCollection(names.slice(i, i + 75).map((name) => ({ name })));
    for (const card of result.data) {
      byName.set(key(card.name), card);
      for (const f of card.card_faces ?? []) byName.set(key(f.name), card);
    }
  }
  const cards: DraftCard[] = [];
  const notFound: string[] = [];
  for (const e of entries) {
    const card = byName.get(key(e.name)) ?? byName.get(key(frontFaceName(e.name)));
    if (!card) notFound.push(e.name);
    else for (let n = 0; n < e.count; n++) cards.push(toDraftCard(card));
  }
  return { cards, notFound };
}

/** One basic land per color, from `set` when it has them. */
async function fetchBasics(set?: string): Promise<DraftCard[]> {
  const ids = COLORS.map((c): Record<string, string> => (set ? { name: BASIC_NAMES[c], set } : { name: BASIC_NAMES[c] }));
  const result = await fetchCollection(ids);
  const found = result.data;
  const missing = COLORS.filter((c) => !found.some((f) => f.name === BASIC_NAMES[c]));
  if (missing.length && set) {
    await sleep(120);
    found.push(...(await fetchCollection(missing.map((c) => ({ name: BASIC_NAMES[c] })))).data);
  }
  return found.map((c) => ({ ...toDraftCard(c), r: 'basic' as const }));
}

// ---------------------------------------------------------------------------
// Boosters
// ---------------------------------------------------------------------------

const pickFrom = <T,>(arr: T[], taken: Set<T>): T | undefined => {
  const free = arr.filter((x) => !taken.has(x));
  return free.length ? free[Math.floor(Math.random() * free.length)] : undefined;
};

/**
 * A set booster: 1 rare (mythic 1 in 8), 3 uncommons, the rest commons — no
 * duplicates within a pack. Short buckets borrow from the rest of the set.
 */
export function setBooster(cards: DraftCard[], packSize: number, commander = false): string[] {
  const of = (...r: Rarity[]) => cards.filter((c) => r.includes(c.r)).map((c) => c.k);
  const commons = of('common');
  const uncommons = of('uncommon');
  const rares = of('rare', 'special');
  const mythics = of('mythic');
  const everything = cards.map((c) => c.k);
  const taken = new Set<string>();
  const take = (...buckets: string[][]) => {
    for (const b of buckets) {
      const k = pickFrom(b, taken);
      if (k) {
        taken.add(k);
        return k;
      }
    }
    return undefined;
  };
  const pack: (string | undefined)[] = [];
  if (commander) {
    const slot = (type: RegExp) => cards.filter(c => type.test(c.sf.faces[0]?.type ?? '')).map(c => c.k);
    const legends = slot(/Legendary.*(Creature|Planeswalker)/);
    const backgrounds = slot(/Background/);
    for (const bucket of [legends, backgrounds.length ? backgrounds : legends]) {
      const card = take(bucket);
      if (card) pack.push(card);
    }
  }
  const rareFirst = mythics.length && Math.random() < 1 / 8 ? [mythics, rares] : [rares, mythics];
  pack.push(take(...rareFirst, uncommons, everything));
  for (let i = 0; i < 3 && pack.length < packSize; i++) pack.push(take(uncommons, commons, everything));
  while (pack.length < packSize) pack.push(take(commons, uncommons, everything));
  // Display order: commons first, rare last — how a pack reads when opened.
  return pack.filter((k): k is string => !!k).reverse();
}

// ---------------------------------------------------------------------------
// Publishing
// ---------------------------------------------------------------------------

function ctx() {
  const s = useGame.getState();
  if (!s.session) throw new Error('No session');
  return { s, me: s.session.playerId, myName: s.session.name };
}

function draftEvent(key: string, data: DraftSubject): StateEvent {
  return { t: 'draft', g: '*', by: ctx().me, seq: nextSeq(`draft#${key}`), key, data };
}

function logEvent(text: string): StateEvent {
  return { t: 'log', g: '', by: ctx().me, seq: nextLogSeq(), entry: { kind: 'note', text, ts: Date.now() } };
}

/**
 * Set drafts name one set per pack round — everyone opens the same set at the
 * same time, but rounds may differ (a "mixed" draft, e.g. two of the new set
 * and one of an older one).
 */
export type DraftSource =
  | { kind: 'set'; sets: { code: string; name: string }[] }
  | { kind: 'cube'; name: string; cards: DraftCard[] };

/** Cards per set booster: a Play Booster's 14 (its token/ad slot isn't a card). */
export const SET_PACK_SIZE = 14;

/** "Duskmourn", or "Duskmourn / Bloomburrow" for a mixed draft. */
export function sourceTitle(source: DraftSource): string {
  if (source.kind === 'cube') return source.name;
  return [...new Set(source.sets.map((s) => s.name))].join(' / ');
}

/**
 * Open every pack up front and publish the lot: card catalog, packs, and the
 * config last (peers show the draft once config lands, and wait for the
 * catalog chunks it announces).
 */
export async function startDraft(opts: {
  source: DraftSource;
  bots: number;
  rounds: number;
  packSize: number;
  commander?: boolean;
  onStatus?: (text: string) => void;
}): Promise<void> {
  const { s, myName } = ctx();
  const status = opts.onStatus ?? (() => undefined);
  const humans: DraftSeat[] = s.players.map((p) => ({ id: p.playerId, name: p.name }));
  const bots: DraftSeat[] = Array.from({ length: opts.bots }, (_, i) => ({ id: `bot:${i + 1}`, name: `Bot ${i + 1}`, bot: true }));
  // Random seating, like a real draft table.
  const seats = shuffled([...humans, ...bots]);
  if (opts.commander && (seats.length !== 4 || opts.rounds !== 3 || opts.packSize !== 20)) {
    throw new Error('Commander Draft needs four draft seats and three 20-card packs per seat.');
  }
  const nPacks = seats.length * opts.rounds;

  let packs: string[][];
  const catalog = new Map<string, DraftCard>();
  const title = sourceTitle(opts.source);
  if (opts.source.kind === 'set') {
    const bySet = new Map<string, DraftCard[]>();
    for (const set of opts.source.sets) {
      if (bySet.has(set.code)) continue;
      if (bySet.size) await sleep(110);
      status(`Fetching ${set.name} from Scryfall…`);
      const cards = await fetchSetCards(set.code);
      bySet.set(set.code, cards);
      for (const c of cards) catalog.set(c.k, c);
    }
    // Pack r of every seat comes from round r's set.
    const sets = opts.source.sets;
    packs = Array.from({ length: nPacks }, (_, i) =>
      setBooster(bySet.get(sets[Math.floor(i / seats.length)].code)!, opts.packSize, opts.commander)
    );
  } else {
    const need = nPacks * opts.packSize;
    if (opts.source.cards.length < need) {
      throw new Error(`The cube has ${opts.source.cards.length} cards; ${seats.length} drafters × ${opts.rounds} packs × ${opts.packSize} needs ${need}.`);
    }
    for (const c of opts.source.cards) catalog.set(c.k, c);
    const deck = shuffled(opts.source.cards.map((c) => c.k));
    packs = Array.from({ length: nPacks }, (_, i) => deck.slice(i * opts.packSize, (i + 1) * opts.packSize));
  }
  status('Fetching basic lands…');
  const basics = await fetchBasics(opts.source.kind === 'set' ? opts.source.sets[0].code : undefined);
  const basicKeys: Partial<Record<Color, string>> = {};
  for (const b of basics) {
    catalog.set(b.k, b);
    const color = COLORS.find((c) => BASIC_NAMES[c] === b.sf.name);
    if (color) basicKeys[color] = b.k;
  }

  // Only cards that actually made it into a pack (plus basics) ship.
  const used = new Set([...packs.flat(), ...Object.values(basicKeys)]);
  const shipped = [...catalog.values()].filter((c) => used.has(c.k));
  const CHUNK = 15;
  const nChunks = Math.ceil(shipped.length / CHUNK);
  const draftId = newGuid();
  const config: DraftConfig = {
    kind: 'config',
    draftId,
    title,
    phase: 'drafting',
    seats,
    rounds: opts.rounds,
    packSize: opts.packSize,
    commander: opts.commander,
    setCodes: opts.source.kind === 'set' ? [...new Set(opts.source.sets.map(s => s.code))] : undefined,
    nChunks,
    basics: basicKeys,
    startedAt: Date.now(),
  };
  const events: StateEvent[] = [];
  for (let i = 0; i < nChunks; i++) {
    events.push(draftEvent(draftKey.chunk(i), { kind: 'cards', draftId, chunk: i, cards: shipped.slice(i * CHUNK, (i + 1) * CHUNK) }));
  }
  for (let r = 0; r < opts.rounds; r++) {
    seats.forEach((_, start) => {
      events.push(
        draftEvent(draftKey.pack(r, start), {
          kind: 'pack', draftId, round: r, start, cards: packs[r * seats.length + start], picks: [],
        })
      );
    });
  }
  events.push(draftEvent(draftKey.config, config));
  events.push(logEvent(`${myName} started a ${title} draft (${seats.length} seats)`));
  sendState(events);
}

export function abandonDraft(): void {
  const view = draftView();
  const { myName } = ctx();
  if (!view) return;
  sendState([
    draftEvent(draftKey.config, { ...view.config, abandoned: true }),
    logEvent(
      tournamentFinished(view)
        ? `${myName} cleared the table for a new draft`
        : `${myName} abandoned the ${view.config.title} draft`
    ),
  ]);
}

/** Pick card `idx` from the pack at the front of my queue. */
export function pickCard(packKey: string, idx: number): boolean {
  const view = draftView();
  if (!view) return false;
  const seat = mySeat(view);
  const front = seat >= 0 ? queueFor(view, seat)[0] : undefined;
  if (!front || front.key !== packKey || front.picks.includes(idx)) return false;
  sendState([draftEvent(packKey, withPick(front, idx))]);
  return true;
}

/** Make the bot pick for a seat — a bot, or an AFK human (honor system). */
export function autopick(seat: number): void {
  const view = draftView();
  if (!view) return;
  const front = queueFor(view, seat)[0];
  if (!front) return;
  const idx = botPick(view, front, seat);
  if (idx >= 0) sendState([draftEvent(front.key, withPick(front, idx))]);
}

let botTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Bots pick on every human client: the first seated human after a short
 * beat, the others later as backup in case they've dropped. Picks are
 * deterministic, so a duplicate publish is the same event twice.
 */
export function kickBots(): void {
  if (botTimer) return;
  const view = draftView();
  if (!view || view.config.phase !== 'drafting' || !view.catalogComplete || view.draftDone) return;
  const humans = view.config.seats.filter((s) => !s.bot);
  const rank = humans.findIndex((s) => s.id === useGame.getState().session?.playerId);
  if (rank < 0) return;
  const work = view.config.seats.some((s, i) => s.bot && queueFor(view, i).length > 0);
  if (!work) return;
  botTimer = setTimeout(() => {
    botTimer = null;
    const v = draftView();
    if (!v || v.draftDone) return;
    const events: StateEvent[] = [];
    v.config.seats.forEach((s, i) => {
      if (!s.bot) return;
      const front = queueFor(v, i)[0];
      if (!front) return;
      const idx = botPick(v, front, i);
      if (idx >= 0) events.push(draftEvent(front.key, withPick(front, idx)));
    });
    if (events.length) sendState(events);
  }, 900 + rank * 2500 + Math.random() * 400);
}

export function stopBots(): void {
  if (botTimer) clearTimeout(botTimer);
  botTimer = null;
}

// ---------------------------------------------------------------------------
// Decks
// ---------------------------------------------------------------------------

/** A submitted deck as pool-card data (no guids — those are per game). */
export function deckCards(view: DraftView, deck: Pick<DeckSubmission, 'main' | 'basics' | 'commanderIndices'>): SavedDeck['cards'] {
  const out: SavedDeck['cards'] = [];
  for (const [i, k] of deck.main.entries()) {
    const c = view.catalog.get(k);
    if (c) out.push({ sf: c.sf, commander: deck.commanderIndices?.includes(i) || undefined });
  }
  for (const color of COLORS) {
    const k = view.config.basics[color];
    const c = k ? view.catalog.get(k) : undefined;
    for (let i = 0; i < (deck.basics[color] ?? 0) && c; i++) out.push({ sf: c.sf });
  }
  return out;
}

export function deckName(view: DraftView): string {
  return `Draft: ${view.config.title} (${new Date(view.config.startedAt).toLocaleDateString()})`;
}

export function submitDeck(main: string[], basics: Partial<Record<Color, number>>, commanderIndices?: number[]): void {
  const view = draftView();
  const { me, myName } = ctx();
  if (!view) return;
  const deck: DeckSubmission = { kind: 'deck', draftId: view.config.draftId, playerId: me, main, basics, commanderIndices, at: Date.now() };
  const resubmit = !!view.decks[me];
  const cards = deckCards(view, deck);
  sendState([
    draftEvent(draftKey.deck(me), deck),
    logEvent(`${myName} ${resubmit ? 'updated' : 'registered'} a ${cards.length}-card deck`),
  ]);
  // Also keep it with my saved decks, for playing it anywhere later.
  persisted.saveDeck(deckName(view), cards.map((c) => ({ ...c, guid: '', ownerId: '' }) as PoolCard));
}

// ---------------------------------------------------------------------------
// Tournament
// ---------------------------------------------------------------------------

export function startTournament(rounds?: number): void {
  const view = draftView();
  const { myName } = ctx();
  if (!view) return;
  const players = view.config.seats.filter((s) => !s.bot && view.decks[s.id]).map((s) => s.id);
  if (players.length < 2) return;
  const swissRounds = rounds ?? defaultSwissRounds(players.length);
  const config: DraftConfig = { ...view.config, phase: 'tournament', players, swissRounds };
  const matches = pairRound(view.config.draftId, 1, players, view);
  sendState([
    draftEvent(draftKey.config, config),
    draftEvent(draftKey.pairings(1), { kind: 'pairings', draftId: view.config.draftId, round: 1, matches }),
    logEvent(`${myName} started the tournament: ${players.length} players, ${swissRounds} round${swissRounds === 1 ? '' : 's'}`),
  ]);
}

export function pairNextRound(): void {
  const view = draftView();
  if (!view?.config.players) return;
  const last = view.pairings[view.pairings.length - 1];
  if (!last || !roundComplete(view, last) || last.round >= (view.config.swissRounds ?? 0)) return;
  const round = last.round + 1;
  const matches = pairRound(view.config.draftId, round, view.config.players, view);
  sendState([
    draftEvent(draftKey.pairings(round), { kind: 'pairings', draftId: view.config.draftId, round, matches }),
    logEvent(`Round ${round} paired`),
  ]);
}

export function reportResult(round: number, match: Match, a: number, b: number, d = 0): void {
  const view = draftView();
  const { myName } = ctx();
  if (!view || !match.b) return;
  const name = (id: string) => view.config.seats.find((s) => s.id === id)?.name ?? '?';
  sendState([
    draftEvent(draftKey.result(round, match.table), {
      kind: 'result', draftId: view.config.draftId, round, table: match.table, a, b, d,
    }),
    logEvent(`${myName} reported round ${round}: ${name(match.a)} ${a}–${b}${d ? `–${d}` : ''} ${name(match.b)}`),
  ]);
}

/**
 * Sit down at a table the event hands out (one room per key — both players of
 * a match get the same code). My registered deck is chosen automatically on
 * arrival, and the table offers a way back here.
 */
async function goToTable(key: string, label: string, match?: { round: number } & Match): Promise<void> {
  const view = draftView();
  const { s, me, myName } = ctx();
  if (!view) return;
  const code = await matchRoom(`${view.config.draftId}:${key}`);
  const deck = view.decks[me];
  persisted.setMatchLink(code, {
    eventCode: s.session!.roomCode,
    label,
    startingLife: view.config.commander ? 40 : 20,
    deck: deck ? deckCards(view, deck) : undefined,
    match,
  });
  await startSession(await enterRoom(code, myName));
}

export function joinCommanderTable(): Promise<void> {
  return goToTable('commander', 'Back to the draft');
}

export function goToMatch(round: number, match: Match): Promise<void> {
  const view = draftView();
  return goToTable(`${round}:${match.table}`, `${view?.config.title} · round ${round}`, { round, ...match });
}

/** A private table to goldfish my registered deck (e.g. a solo draft). */
export function playtestDeck(): Promise<void> {
  return goToTable(`playtest:${ctx().me}`, 'Back to the draft');
}

/**
 * "Match over" from the table's Game menu: back to the event and report the
 * result there. `mine`/`theirs` are games won from my side.
 */
export async function reportFromTable(eventCode: string, match: { round: number } & Match, mine: number, theirs: number, draws = 0): Promise<void> {
  await backToEvent(eventCode);
  const me = useGame.getState().session?.playerId;
  if (match.a === me) reportResult(match.round, match, mine, theirs, draws);
  else reportResult(match.round, match, theirs, mine, draws);
}

/** From a match table back to its event. */
export async function backToEvent(eventCode: string): Promise<void> {
  const known = persisted.sessionFor(eventCode);
  const name = useGame.getState().session?.name ?? persisted.get().name ?? 'Player';
  await startSession(known ?? (await enterRoom(eventCode, name)));
}
