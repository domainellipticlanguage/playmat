/**
 * Draft events: booster draft → deckbuilding → Swiss tournament, run in an
 * event room (RoomKind 'draft', up to 8 seats).
 *
 * Everything rides the ordinary /state channel as `t: 'draft'` events, one
 * subject per key, last-writer-wins like every other subject:
 *
 *   config            DraftConfig — seats, pack shape, phase
 *   cards#<chunk>     CatalogChunk — card data, broadcast once (like pools)
 *   pack#<round>#<s>  PackState — one booster; s = the draft seat that opens it
 *   deck#<playerId>   DeckSubmission
 *   pairings#<round>  Pairings — the whole round in one subject
 *   result#<r>#<t>    MatchResult — one per table, so reports never collide
 *
 * The trick that keeps packs race-free without a server: a pack never stores
 * who holds it. Pick k of a pack is made by draft seat (start + dir·k) mod n,
 * so the holder is DERIVED from the pick count and exactly one seat can ever
 * publish the next state of a given pack. Each pick republishes the pack with
 * the pick appended (seq + 1). Bot picks are deterministic, so any client may
 * publish them — duplicates are identical.
 *
 * Pairings and bot picks use seeded randomness for the same reason: two
 * players clicking "Pair next round" at once publish the same pairings.
 *
 * Pack contents are public on the wire — the honor system, same as the
 * published library order (REQUIREMENTS §7.3). The UI only shows a player
 * their own current pack and picks.
 */
import type { PoolCard } from './protocol';

export const MAX_DRAFT_SEATS = 8;
export const COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type Color = (typeof COLORS)[number];
export const BASIC_NAMES: Record<Color, string> = {
  W: 'Plains',
  U: 'Island',
  B: 'Swamp',
  R: 'Mountain',
  G: 'Forest',
};

export type Rarity = 'common' | 'uncommon' | 'rare' | 'mythic' | 'special' | 'basic';

/** One card design in the draft's catalog (packs reference it by `k`). */
export interface DraftCard {
  /** Catalog key (the Scryfall id). */
  k: string;
  sf: NonNullable<PoolCard['sf']>;
  r: Rarity;
  cmc: number;
  /** Color identity, WUBRG letters. */
  ci: string[];
}

export interface DraftSeat {
  /** playerId, or `bot:<n>` for a bot drafter. */
  id: string;
  name: string;
  bot?: boolean;
}

/** Deckbuilding isn't a phase of its own: it starts when every pack is empty. */
export type DraftPhase = 'drafting' | 'tournament';

export interface DraftConfig {
  kind: 'config';
  draftId: string;
  /** "Duskmourn", "Cube", … */
  title: string;
  phase: DraftPhase;
  /** Draft order: index = draft seat. Pack 1 passes to index + 1. */
  seats: DraftSeat[];
  /** Packs per drafter. */
  rounds: number;
  packSize: number;
  commander?: boolean;
  setCodes?: string[];
  /** Catalog chunks to expect (cards#0 … cards#n-1). */
  nChunks: number;
  /** Basic land per color, as catalog keys. */
  basics: Partial<Record<Color, string>>;
  startedAt: number;
  /** Set by "abandon draft": the room goes back to setup. */
  abandoned?: boolean;
  /** Tournament entrants (playerIds), fixed when the tournament starts. */
  players?: string[];
  swissRounds?: number;
}

export interface CatalogChunk {
  kind: 'cards';
  draftId: string;
  chunk: number;
  cards: DraftCard[];
}

export interface PackState {
  kind: 'pack';
  draftId: string;
  /** 0-based pack round. */
  round: number;
  /** Draft seat that opens this pack. */
  start: number;
  /** Catalog keys, as opened. */
  cards: string[];
  /** Indices into `cards`, in pick order. */
  picks: number[];
}

export interface DeckSubmission {
  kind: 'deck';
  draftId: string;
  playerId: string;
  /** Catalog keys of the main deck's drafted cards. */
  main: string[];
  /** Physical copies in main that start in the command zone. */
  commanderIndices?: number[];
  basics: Partial<Record<Color, number>>;
  at: number;
}

export interface Match {
  table: number;
  a: string;
  /** null = a bye. */
  b: string | null;
}

export interface Pairings {
  kind: 'pairings';
  draftId: string;
  /** 1-based Swiss round. */
  round: number;
  matches: Match[];
}

export interface MatchResult {
  kind: 'result';
  draftId: string;
  round: number;
  table: number;
  /** Games won by the match's `a` / `b` player, and drawn games. */
  a: number;
  b: number;
  d: number;
}

export type DraftSubject = DraftConfig | CatalogChunk | PackState | DeckSubmission | Pairings | MatchResult;

export const draftKey = {
  config: 'config',
  chunk: (i: number) => `cards#${i}`,
  pack: (round: number, start: number) => `pack#${round}#${start}`,
  deck: (playerId: string) => `deck#${playerId}`,
  pairings: (round: number) => `pairings#${round}`,
  result: (round: number, table: number) => `result#${round}#${table}`,
};

// ---------------------------------------------------------------------------
// Seeded randomness
// ---------------------------------------------------------------------------

/** FNV-1a: string -> uint32. */
export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32: a tiny deterministic PRNG in [0, 1). */
export function seededRandom(seed: string): () => number {
  let a = hash32(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle<T>(arr: T[], seed: string): T[] {
  const rand = seededRandom(seed);
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ---------------------------------------------------------------------------
// Draft state
// ---------------------------------------------------------------------------

/** Pack 1 passes left (to seat + 1), pack 2 right, pack 3 left… */
export function passDirection(round: number): 1 | -1 {
  return round % 2 === 0 ? 1 : -1;
}

const mod = (a: number, n: number) => ((a % n) + n) % n;

/** Draft seat that makes pick number `pickNo` (0-based) from this pack. */
export function pickerOf(pack: Pick<PackState, 'round' | 'start'>, pickNo: number, nSeats: number, commander = false): number {
  return mod(pack.start + passDirection(pack.round) * (commander ? Math.floor(pickNo / 2) : pickNo), nSeats);
}

/** Draft seat currently holding the pack (the one who makes the next pick). */
export function holderOf(pack: PackState, nSeats: number, commander = false): number {
  return pickerOf(pack, pack.picks.length, nSeats, commander);
}

export function packRemaining(pack: PackState): number {
  return pack.cards.length - pack.picks.length;
}

export function remainingCards(pack: PackState): { idx: number; k: string }[] {
  const taken = new Set(pack.picks);
  return pack.cards.map((k, idx) => ({ idx, k })).filter((c) => !taken.has(c.idx));
}

/** Everything a client needs, derived from the raw subjects. */
export interface DraftView {
  config: DraftConfig;
  catalog: Map<string, DraftCard>;
  /** Chunks still missing — the UI waits for card data before showing packs. */
  catalogComplete: boolean;
  packs: (PackState & { key: string })[];
  /** Pack round in progress, or `config.rounds` once every pack is empty. */
  round: number;
  draftDone: boolean;
  decks: Record<string, DeckSubmission>;
  pairings: Pairings[];
  results: Record<string, MatchResult>;
}

export function deriveDraft(subjects: Record<string, DraftSubject>): DraftView | null {
  const config = subjects[draftKey.config];
  if (!config || config.kind !== 'config' || config.abandoned) return null;
  const id = config.draftId;
  const catalog = new Map<string, DraftCard>();
  let chunks = 0;
  const packs: DraftView['packs'] = [];
  const decks: Record<string, DeckSubmission> = {};
  const pairings: Pairings[] = [];
  const results: Record<string, MatchResult> = {};
  for (const [key, s] of Object.entries(subjects)) {
    if (s.kind === 'config' || s.draftId !== id) continue;
    switch (s.kind) {
      case 'cards':
        chunks++;
        for (const c of s.cards) catalog.set(c.k, c);
        break;
      case 'pack':
        packs.push({ ...s, key });
        break;
      case 'deck':
        decks[s.playerId] = s;
        break;
      case 'pairings':
        pairings.push(s);
        break;
      case 'result':
        results[draftKey.result(s.round, s.table)] = s;
        break;
    }
  }
  packs.sort((a, b) => a.round - b.round || a.start - b.start);
  pairings.sort((a, b) => a.round - b.round);
  let round = config.rounds;
  for (let r = 0; r < config.rounds; r++) {
    const these = packs.filter((p) => p.round === r);
    // A round whose packs haven't all arrived yet is still "in progress".
    if (these.length < config.seats.length || these.some((p) => packRemaining(p) > 0)) {
      round = r;
      break;
    }
  }
  return {
    config,
    catalog,
    catalogComplete: chunks >= config.nChunks,
    packs,
    round,
    draftDone: round >= config.rounds,
    decks,
    pairings,
    results,
  };
}

/** Packs waiting on a seat this round, oldest arrival first (fewest picks). */
export function queueFor(view: DraftView, seat: number): (PackState & { key: string })[] {
  const n = view.config.seats.length;
  return view.packs
    .filter((p) => p.round === view.round && packRemaining(p) > 0 && holderOf(p, n, view.config.commander) === seat)
    .sort((a, b) => a.picks.length - b.picks.length);
}

export interface PickedCard {
  k: string;
  /** Unique per physical card: `<packKey>:<index>`. */
  id: string;
  round: number;
  pickNo: number;
}

/** A seat's picks, in the order made. */
export function picksOf(view: DraftView, seat: number): PickedCard[] {
  const n = view.config.seats.length;
  const out: PickedCard[] = [];
  for (const p of view.packs) {
    p.picks.forEach((idx, pickNo) => {
      if (pickerOf(p, pickNo, n, view.config.commander) === seat) out.push({ k: p.cards[idx], id: `${p.key}:${idx}`, round: p.round, pickNo });
    });
  }
  return out.sort((a, b) => a.round - b.round || a.pickNo - b.pickNo);
}

/** The next state of `pack` after picking card `idx`. */
export function withPick(pack: PackState, idx: number): PackState {
  const { key: _key, ...rest } = pack as PackState & { key?: string };
  return { ...rest, picks: [...pack.picks, idx] };
}

// ---------------------------------------------------------------------------
// Card heuristics (bots, auto-build)
// ---------------------------------------------------------------------------

const RARITY_SCORE: Record<Rarity, number> = {
  mythic: 4.4,
  rare: 4,
  special: 3,
  uncommon: 2.6,
  common: 1.6,
  basic: 0,
};

export function isLand(card: DraftCard): boolean {
  return /\bLand\b/.test(card.sf.faces[0]?.type ?? '');
}

export function isBasicLand(card: DraftCard): boolean {
  return /\bBasic\b/.test(card.sf.faces[0]?.type ?? '');
}

/** Colored pips in a card's front-face mana cost (hybrid counts half each). */
export function pips(card: DraftCard): Partial<Record<Color, number>> {
  const out: Partial<Record<Color, number>> = {};
  const cost = card.sf.faces[0]?.mana ?? '';
  for (const sym of cost.match(/\{[^}]+\}/g) ?? []) {
    const colors = COLORS.filter((c) => sym.includes(c));
    for (const c of colors) out[c] = (out[c] ?? 0) + 1 / colors.length;
  }
  return out;
}

/** Color weights of a set of picks: how committed a drafter is to each color. */
export function colorWeights(cards: DraftCard[]): Record<Color, number> {
  const w: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of cards) {
    if (isLand(c)) continue;
    const base = RARITY_SCORE[c.r] ?? 1;
    for (const col of c.ci) if (col in w) w[col as Color] += base / c.ci.length;
  }
  return w;
}

export function topColors(cards: DraftCard[], n = 2): Color[] {
  const w = colorWeights(cards);
  return [...COLORS].sort((a, b) => w[b] - w[a]).filter((c) => w[c] > 0).slice(0, n);
}

/** How much a drafter holding `picks` wants `card`. */
export function cardScore(card: DraftCard, picks: DraftCard[]): number {
  let score = RARITY_SCORE[card.r] ?? 1;
  if (isBasicLand(card)) return -1;
  // Commitment grows over the first ~8 picks, then on-color matters a lot.
  const commit = Math.min(1, picks.length / 8);
  const mine = topColors(picks);
  if (card.ci.length === 0) score += 0.4 * commit;
  else if (mine.length >= 2) {
    const onColor = card.ci.every((c) => mine.includes(c as Color));
    const touches = card.ci.some((c) => mine.includes(c as Color));
    score += onColor ? 1.6 * commit : touches ? 0.2 * commit : -1.4 * commit;
  }
  if (isLand(card)) score -= 0.8;
  if (card.ci.length > 2) score -= 0.5;
  return score;
}

/**
 * A bot's pick from `pack` — deterministic, so every client computes the
 * same one and duplicate publishes are harmless.
 */
export function botPick(view: DraftView, pack: PackState, seat: number): number {
  const picks = picksOf(view, seat).map((p) => view.catalog.get(p.k)).filter((c): c is DraftCard => !!c);
  let best = -1;
  let bestScore = -Infinity;
  for (const { idx, k } of remainingCards(pack)) {
    const card = view.catalog.get(k);
    const jitter = seededRandom(`${view.config.draftId}:${pack.round}:${pack.start}:${pack.picks.length}:${idx}`)() * 0.6;
    const score = (card ? cardScore(card, picks) : 0) + jitter;
    if (score > bestScore) {
      bestScore = score;
      best = idx;
    }
  }
  return best;
}

/**
 * Basic land counts, split by colored pips: up to `total` cards (17 lands to
 * 23 spells), or in proportion when there aren't enough spells for a full
 * deck. Nonbasic lands already in `main` count toward the land total.
 */
export function suggestBasics(main: DraftCard[], total = 40): Partial<Record<Color, number>> {
  const spells = main.filter((c) => !isLand(c)).length;
  const nonbasics = main.length - spells;
  // Commander registration requires at least 60, even with a small on-color pool.
  const landTarget = total === 60 ? total - spells
    : Math.min(18, spells >= 20 ? total - spells : Math.round((spells * 17) / 23));
  const lands = Math.max(0, landTarget - nonbasics);
  const need: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const c of main) {
    if (isLand(c)) continue;
    for (const [col, n] of Object.entries(pips(c))) need[col as Color] += n!;
  }
  const sum = COLORS.reduce((s, c) => s + need[c], 0);
  if (lands === 0 || sum === 0) return {};
  // Largest-remainder rounding so the counts add up exactly.
  const raw = COLORS.map((c) => ({ c, v: (need[c] / sum) * lands }));
  const out: Partial<Record<Color, number>> = {};
  let given = 0;
  for (const r of raw) {
    out[r.c] = Math.floor(r.v);
    given += out[r.c]!;
  }
  for (const r of [...raw].sort((a, b) => (b.v % 1) - (a.v % 1))) {
    if (given >= lands) break;
    if (r.v > 0) {
      out[r.c]! += 1;
      given++;
    }
  }
  for (const c of COLORS) if (!out[c]) delete out[c];
  return out;
}

/** Build around the chosen commanders or the two strongest colors. */
export function autoBuild(pool: PickedCard[], catalog: Map<string, DraftCard>, commanders: string[] = []): string[] {
  const cards = pool.map((p) => ({ p, c: catalog.get(p.k) })).filter((x): x is { p: PickedCard; c: DraftCard } => !!x.c);
  const leaders = cards.filter(({ p }) => commanders.includes(p.id));
  const colors = leaders.length ? leaders.flatMap(({ c }) => c.ci) : topColors(cards.map((x) => x.c));
  const playable = cards.filter(
    ({ p, c }) => !commanders.includes(p.id) && !isLand(c) && c.ci.every((col) => colors.includes(col as Color))
  );
  const chosen = playable
    .map((x) => ({ ...x, s: RARITY_SCORE[x.c.r] - Math.max(0, x.c.cmc - 5) * 0.4 }))
    .sort((a, b) => b.s - a.s)
    .slice(0, leaders.length ? 35 - leaders.length : 23);
  return [...commanders, ...chosen.map((x) => x.p.id)];
}

// ---------------------------------------------------------------------------
// Swiss tournament
// ---------------------------------------------------------------------------

export function defaultSwissRounds(nPlayers: number): number {
  if (nPlayers <= 2) return 1;
  // Small pods: a full round robin (odd counts need an extra round of byes).
  if (nPlayers <= 4) return nPlayers % 2 === 0 ? nPlayers - 1 : nPlayers;
  return 3;
}

export interface Standing {
  playerId: string;
  points: number;
  wins: number;
  losses: number;
  draws: number;
  matches: number;
  gameWins: number;
  gamesPlayed: number;
  byes: number;
  opponents: string[];
  /** Match-win %, floored at 1/3 (standard Swiss tiebreak practice). */
  mwp: number;
  gwp: number;
  omwp: number;
  ogwp: number;
}

export function standings(players: string[], view: Pick<DraftView, 'pairings' | 'results'>): Standing[] {
  const s = new Map<string, Standing>();
  for (const id of players) {
    s.set(id, {
      playerId: id, points: 0, wins: 0, losses: 0, draws: 0, matches: 0,
      gameWins: 0, gamesPlayed: 0, byes: 0, opponents: [], mwp: 0, gwp: 0, omwp: 0, ogwp: 0,
    });
  }
  for (const round of view.pairings) {
    for (const m of round.matches) {
      const A = s.get(m.a);
      if (!A) continue;
      if (m.b === null) {
        // A bye is a 2–0 match win.
        A.byes++;
        A.points += 3;
        A.wins++;
        A.matches++;
        A.gameWins += 2;
        A.gamesPlayed += 2;
        continue;
      }
      const B = s.get(m.b);
      const r = view.results[draftKey.result(round.round, m.table)];
      if (!B || !r) continue;
      A.opponents.push(m.b);
      B.opponents.push(m.a);
      A.matches++;
      B.matches++;
      const games = r.a + r.b + r.d;
      A.gamesPlayed += games;
      B.gamesPlayed += games;
      A.gameWins += r.a;
      B.gameWins += r.b;
      if (r.a > r.b) {
        A.wins++; A.points += 3; B.losses++;
      } else if (r.b > r.a) {
        B.wins++; B.points += 3; A.losses++;
      } else {
        A.draws++; B.draws++; A.points++; B.points++;
      }
    }
  }
  for (const x of s.values()) {
    // Draws count a third of a game win toward game-win % (3 points per game).
    x.mwp = x.matches ? Math.max(1 / 3, x.points / (3 * x.matches)) : 0;
    x.gwp = x.gamesPlayed ? Math.max(1 / 3, x.gameWins / x.gamesPlayed) : 0;
  }
  // Byes don't count toward opponents' tiebreaks; use bye-less records.
  const real = (x: Standing) => {
    const m = x.matches - x.byes;
    const pts = x.points - 3 * x.byes;
    const g = x.gamesPlayed - 2 * x.byes;
    const gw = x.gameWins - 2 * x.byes;
    return {
      mwp: m ? Math.max(1 / 3, pts / (3 * m)) : 1 / 3,
      gwp: g ? Math.max(1 / 3, gw / g) : 1 / 3,
    };
  };
  for (const x of s.values()) {
    const opps = x.opponents.map((o) => s.get(o)!).filter(Boolean);
    x.omwp = opps.length ? opps.reduce((t, o) => t + real(o).mwp, 0) / opps.length : 0;
    x.ogwp = opps.length ? opps.reduce((t, o) => t + real(o).gwp, 0) / opps.length : 0;
  }
  return [...s.values()].sort(
    (a, b) => b.points - a.points || b.omwp - a.omwp || b.gwp - a.gwp || b.ogwp - a.ogwp
  );
}

/** Every Swiss round has been played. */
export function tournamentFinished(view: Pick<DraftView, 'config' | 'pairings' | 'results'>): boolean {
  const last = view.pairings[view.pairings.length - 1];
  return !!last && last.round >= (view.config.swissRounds ?? 0) && roundComplete(view, last);
}

export function roundComplete(view: Pick<DraftView, 'results'>, p: Pairings): boolean {
  return p.matches.every((m) => m.b === null || !!view.results[draftKey.result(p.round, m.table)]);
}

/**
 * Pair a Swiss round. Round 1 pairs across the draft table (seat i vs i + n/2,
 * so you don't face your neighbors); later rounds pair within point groups,
 * avoiding rematches when possible. The lowest-ranked player without a bye
 * gets the bye. Deterministic per (draftId, round).
 */
export function pairRound(
  draftId: string,
  round: number,
  /** Entrants in draft-seat order. */
  players: string[],
  view: Pick<DraftView, 'pairings' | 'results'>
): Match[] {
  const seed = `${draftId}:swiss:${round}`;
  const table = standings(players, view);
  const byId = new Map(table.map((t) => [t.playerId, t]));
  let order: string[];
  if (round === 1) {
    order = players.slice();
  } else {
    // Shuffle first so equal standings pair randomly, then stable-sort by points.
    order = seededShuffle(players, seed).sort((a, b) => byId.get(b)!.points - byId.get(a)!.points);
  }
  let bye: string | null = null;
  if (order.length % 2 === 1) {
    const ranked = round === 1 ? seededShuffle(order, seed) : order;
    // Lowest-ranked without a bye yet (round 1: a random entrant).
    for (let i = ranked.length - 1; i >= 0; i--) {
      if ((byId.get(ranked[i])?.byes ?? 0) === 0) {
        bye = ranked[i];
        break;
      }
    }
    bye ??= ranked[ranked.length - 1];
    order = order.filter((p) => p !== bye);
  }

  let pairs: [string, string][];
  if (round === 1) {
    const half = order.length / 2;
    pairs = order.slice(0, half).map((p, i) => [p, order[i + half]] as [string, string]);
  } else {
    const played = (a: string, b: string) => byId.get(a)!.opponents.includes(b);
    const solve = (left: string[]): [string, string][] | null => {
      if (left.length === 0) return [];
      const [first, ...rest] = left;
      for (let i = 0; i < rest.length; i++) {
        if (played(first, rest[i])) continue;
        const sub = solve(rest.filter((_, j) => j !== i));
        if (sub) return [[first, rest[i]], ...sub];
      }
      return null;
    };
    // No rematch-free pairing exists (tiny pods, many rounds): pair in order.
    pairs = solve(order) ?? Array.from({ length: order.length / 2 }, (_, i) => [order[2 * i], order[2 * i + 1]] as [string, string]);
  }
  const matches: Match[] = pairs.map(([a, b], i) => ({ table: i + 1, a, b }));
  if (bye) matches.push({ table: matches.length + 1, a: bye, b: null });
  return matches;
}
