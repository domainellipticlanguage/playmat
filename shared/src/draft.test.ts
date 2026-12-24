import { describe, expect, it } from 'vitest';
import {
  type DraftCard,
  type DraftConfig,
  type DraftSubject,
  type MatchResult,
  type PackState,
  type Pairings,
  autoBuild,
  botPick,
  defaultSwissRounds,
  deriveDraft,
  draftKey,
  holderOf,
  pairRound,
  picksOf,
  queueFor,
  roundComplete,
  standings,
  suggestBasics,
  withPick,
} from './draft';

const COLORS = ['W', 'U', 'B', 'R', 'G'];

function card(i: number): DraftCard {
  const c = COLORS[i % 5];
  return {
    k: `c${i}`,
    sf: { id: `c${i}`, name: `Card ${i}`, layout: 'normal', faces: [{ name: `Card ${i}`, img: '', mana: `{2}{${c}}`, type: 'Creature' }] },
    r: i % 15 === 0 ? 'rare' : i % 5 === 0 ? 'uncommon' : 'common',
    cmc: 3,
    ci: [c],
  };
}

function setup(nSeats: number, rounds = 3, packSize = 14) {
  const seats = Array.from({ length: nSeats }, (_, i) => ({ id: `p${i}`, name: `P${i}`, bot: i > 0 }));
  const config: DraftConfig = {
    kind: 'config', draftId: 'D', title: 'Test', phase: 'drafting', seats, rounds, packSize,
    nChunks: 1, basics: {}, startedAt: 0,
  };
  const cards = Array.from({ length: 400 }, (_, i) => card(i));
  const subjects: Record<string, DraftSubject> = {
    [draftKey.config]: config,
    [draftKey.chunk(0)]: { kind: 'cards', draftId: 'D', chunk: 0, cards },
  };
  let n = 0;
  for (let r = 0; r < rounds; r++) {
    for (let s = 0; s < nSeats; s++) {
      const pack: PackState = {
        kind: 'pack', draftId: 'D', round: r, start: s,
        cards: Array.from({ length: packSize }, () => `c${n++ % 400}`), picks: [],
      };
      subjects[draftKey.pack(r, s)] = pack;
    }
  }
  return subjects;
}

/** Run every seat as a bot, one pick per seat per step, like a real table. */
function runDraft(subjects: Record<string, DraftSubject>) {
  for (let step = 0; step < 1000; step++) {
    const view = deriveDraft(subjects)!;
    if (view.draftDone) return view;
    let moved = false;
    view.config.seats.forEach((_, seat) => {
      const front = queueFor(view, seat)[0];
      if (!front) return;
      // Exactly one seat holds any given pack.
      expect(holderOf(front, view.config.seats.length, view.config.commander)).toBe(seat);
      subjects[front.key] = withPick(front, botPick(view, front, seat));
      moved = true;
    });
    expect(moved).toBe(true);
  }
  throw new Error('draft never finished');
}

describe('pack passing', () => {
  it('keeps Commander packs for two picks and gives each drafter 60 cards', () => {
    const subjects = setup(4, 3, 20);
    const { config, packs } = deriveDraft(subjects)!;
    config.commander = true;
    for (const p of packs.filter(p => p.start === 0)) {
      expect(holderOf({ ...p, picks: [0] }, 4, true)).toBe(0);
      expect(holderOf({ ...p, picks: [0, 1] }, 4, true)).toBe(p.round === 1 ? 3 : 1);
    }
    const view = runDraft(subjects);
    const all = view.config.seats.flatMap((_, seat) => {
      const picks = picksOf(view, seat);
      expect(picks).toHaveLength(60);
      return picks.map(p => p.id);
    });
    expect(new Set(all).size).toBe(240);
  });

  it('keeps both commander copies and suggests only their combined colors', () => {
    const cards = [card(0), card(1), card(2), card(5), card(6)];
    const pool = cards.map(c => ({ id: c.k, k: c.k, round: 0, pickNo: 0 }));
    const main = autoBuild(pool, new Map(cards.map(c => [c.k, c])), ['c0', 'c1']);
    expect(main.sort()).toEqual(['c0', 'c1', 'c5', 'c6']);
  });

  it('fills a 35-spell Commander deck to 60', () => {
    const basics = suggestBasics(Array.from({ length: 35 }, (_, i) => card(i)), 60);
    expect(Object.values(basics).reduce((a, b) => a + b, 0)).toBe(25);
  });

  it('gives every seat packSize × rounds distinct physical cards', () => {
    const view = runDraft(setup(8));
    const all = new Set<string>();
    view.config.seats.forEach((_, seat) => {
      const picks = picksOf(view, seat);
      expect(picks).toHaveLength(42);
      for (const p of picks) {
        expect(all.has(p.id)).toBe(false);
        all.add(p.id);
      }
    });
    expect(all.size).toBe(8 * 42);
  });

  it('passes left in pack 1 and right in pack 2', () => {
    const subjects = setup(4);
    let view = deriveDraft(subjects)!;
    const p = view.packs.find((x) => x.round === 0 && x.start === 0)!;
    subjects[p.key] = withPick(p, 0);
    view = deriveDraft(subjects)!;
    expect(queueFor(view, 1).map((x) => x.key)).toContain(p.key);
    const p2 = { ...view.packs.find((x) => x.round === 1 && x.start === 0)!, picks: [0] };
    expect(holderOf(p2, 4)).toBe(3);
  });

  it('holds the next round until every pack of this one is empty', () => {
    const view = deriveDraft(setup(2, 2, 2))!;
    expect(view.round).toBe(0);
    expect(queueFor(view, 0).every((p) => p.round === 0)).toBe(true);
  });

  it('works for small pods', () => {
    const view = runDraft(setup(2, 3, 14));
    expect(picksOf(view, 0)).toHaveLength(42);
    expect(picksOf(view, 1)).toHaveLength(42);
  });

  it('bots settle into colors', () => {
    const view = runDraft(setup(8));
    for (let seat = 0; seat < 8; seat++) {
      const counts: Record<string, number> = {};
      for (const p of picksOf(view, seat)) {
        const c = view.catalog.get(p.k)!.ci[0];
        counts[c] = (counts[c] ?? 0) + 1;
      }
      const top2 = Object.values(counts).sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0);
      expect(top2).toBeGreaterThanOrEqual(30);
    }
  });
});

describe('swiss', () => {
  function play(players: string[], rounds: number) {
    const view = { pairings: [] as Pairings[], results: {} as Record<string, MatchResult> };
    for (let r = 1; r <= rounds; r++) {
      const matches = pairRound('D', r, players, view);
      const p: Pairings = { kind: 'pairings', draftId: 'D', round: r, matches };
      view.pairings.push(p);
      for (const m of matches) {
        if (!m.b) continue;
        // Lower id always wins 2–1.
        const aWins = m.a < m.b;
        view.results[draftKey.result(r, m.table)] = {
          kind: 'result', draftId: 'D', round: r, table: m.table, a: aWins ? 2 : 1, b: aWins ? 1 : 2, d: 0,
        };
      }
      expect(roundComplete(view, p)).toBe(true);
    }
    return view;
  }

  it('8 players, 3 rounds, no rematches, one undefeated', () => {
    const players = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const view = play(players, defaultSwissRounds(8));
    const seen = new Set<string>();
    for (const p of view.pairings) {
      const inRound = new Set<string>();
      for (const m of p.matches) {
        const pair = [m.a, m.b].sort().join('-');
        expect(seen.has(pair)).toBe(false);
        seen.add(pair);
        for (const x of [m.a, m.b]) {
          expect(inRound.has(x!)).toBe(false);
          inRound.add(x!);
        }
      }
    }
    const table = standings(players, view);
    expect(table[0].playerId).toBe('p0');
    expect(table[0].points).toBe(9);
    expect(table.filter((s) => s.points === 9)).toHaveLength(1);
  });

  it('round 1 pairs across the draft table', () => {
    const players = Array.from({ length: 8 }, (_, i) => `p${i}`);
    const m = pairRound('D', 1, players, { pairings: [], results: {} });
    expect(m.map((x) => [x.a, x.b])).toEqual([['p0', 'p4'], ['p1', 'p5'], ['p2', 'p6'], ['p3', 'p7']]);
  });

  it('4 players get a full round robin', () => {
    const players = ['a', 'b', 'c', 'd'];
    const view = play(players, defaultSwissRounds(4));
    const pairs = new Set(view.pairings.flatMap((p) => p.matches.map((m) => [m.a, m.b].sort().join(''))));
    expect(pairs.size).toBe(6);
  });

  it('odd counts rotate the bye', () => {
    const players = ['a', 'b', 'c'];
    const view = play(players, defaultSwissRounds(3));
    const byes = view.pairings.map((p) => p.matches.find((m) => m.b === null)!.a);
    expect(new Set(byes).size).toBe(3);
    const table = standings(players, view);
    expect(table.every((s) => s.matches === 3)).toBe(true);
  });

  it('pairing is deterministic', () => {
    const players = ['a', 'b', 'c', 'd', 'e', 'f'];
    const v = play(players, 1);
    expect(pairRound('D', 2, players, v)).toEqual(pairRound('D', 2, players, v));
  });
});

describe('suggestBasics', () => {
  it('stays proportional for a thin pool', () => {
    const basics = suggestBasics(Array.from({ length: 6 }, (_, i) => card(i * 5)), 40);
    expect(Object.values(basics).reduce((a, b) => a + b!, 0)).toBe(4);
  });

  it('fills to 40 split by pips', () => {
    const main = [...Array.from({ length: 15 }, (_, i) => card(i * 5)), ...Array.from({ length: 8 }, (_, i) => card(i * 5 + 1))];
    const basics = suggestBasics(main, 40);
    expect(Object.values(basics).reduce((a, b) => a + b!, 0)).toBe(17);
    expect(basics.W! > basics.U!).toBe(true);
  });
});
