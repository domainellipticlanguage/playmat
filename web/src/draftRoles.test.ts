import { afterEach, expect, it, vi } from 'vitest';
import type { DraftCard } from '@playmat/shared';
import { cardRoles, draftRoles, primaryRole } from './draftRoles';

function card(type: string, oracle: string): DraftCard {
  return {
    k: 'a', ci: [], r: 'common', cmc: 1,
    sf: { id: 'a', name: 'Example', layout: 'normal', faces: [{ name: 'Example', img: '', type, oracle }] },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('handles overlapping roles and per-copy overrides without editing the cached roles', () => {
  const c = card('Artifact', '');
  const index = { Example: ['Ramp', 'Draw'] };
  expect(cardRoles(c, index, { add: ['Draw', 'Combo'], remove: ['Ramp'] })).toEqual(['Draw', 'Combo']);
  expect(cardRoles(c, index)).toEqual(['Ramp', 'Draw']);
});

it('uses one stable role per copy and respects explicit choices and legacy tags', () => {
  expect(primaryRole(['Ramp', 'Lands', 'Mana fixing'])).toBe('Lands');
  expect(primaryRole(['Draw', 'Targeted removal'])).toBe('Targeted removal');
  expect(primaryRole(['Ramp', 'Draw', 'Combo'], { add: ['Combo'], remove: [] })).toBe('Combo');
  expect(primaryRole(['Ramp', 'Draw'], { add: [], remove: [], primary: 'Draw' })).toBe('Draw');
  expect(primaryRole(['Draw'], { add: [], remove: [], primary: 'Untagged' })).toBe('Untagged');
  expect(primaryRole([])).toBe('Untagged');
});

it('recognizes mana fixing and uses text when no set index is available', () => {
  expect(cardRoles(card('Land', '{T}: Add one mana of any color.'))).toEqual(['Lands', 'Mana fixing']);
  expect(cardRoles(card('Instant', 'Destroy target creature. Draw a card.'))).toEqual(['Draw', 'Targeted removal']);
});

it('shares paginated lookups and skips empty tags', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (url: string) => {
    const params = new URL(url).searchParams;
    if (!params.get('q')?.endsWith('otag:ramp')) return new Response(null, { status: 404 });
    const first = params.get('page') === '1';
    return Response.json({ data: [{ name: first ? 'One' : 'Two' }], has_more: first });
  });
  vi.stubGlobal('fetch', fetch);
  const both = Promise.all([draftRoles(['clb']), draftRoles(['clb'])]);
  await vi.runAllTimersAsync();
  for (const index of await both) expect(index).toEqual({ One: ['Ramp'], Two: ['Ramp'] });
  expect(fetch).toHaveBeenCalledTimes(8);
});
