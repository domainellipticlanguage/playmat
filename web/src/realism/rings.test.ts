import { expect, it } from 'vitest';
import { splitRing, touchesRing } from './rings';

const ring = { x: 900, y: 700, r: 90, wet: 0.4 };
const card = { guid: 'top', side: 'front', at: { x: 130, y: 182 }, angle: 0 };

it('leaves a whole ring on bare felt or the top sleeve', () => {
  expect(splitRing(ring, [])).toEqual([ring]);
  expect(splitRing(ring, [card, { ...card, guid: 'bottom' }])).toEqual([
    { ...ring, ...card.at, on: 'top', side: 'front', angle: 0 },
  ]);
});

it('splits a ring between a rotated card and the exposed surface only once', () => {
  const edge = { ...card, at: { x: 0, y: 182 }, angle: -Math.PI / 2 };
  for (const cards of [[edge], [edge, { ...card, guid: 'bottom' }]]) {
    const [top, rest] = splitRing(ring, cards);
    expect(top.on).toBe('top');
    expect(rest.on).toBe(cards[1]?.guid);
    expect(top.segments).toHaveLength(36);
    expect(rest.segments).toHaveLength(36);
    expect(new Set([...top.segments!, ...rest.segments!]).size).toBe(72);
    expect(touchesRing(top, ring, 10, [{ ...edge, at: { x: 90, y: 182 } }])).toBe(true);
    expect(touchesRing(top, ring, 110, [{ ...edge, side: 'back' }])).toBe(false);
    expect(touchesRing(top, ring, 110, [])).toBe(false);
  }
});
