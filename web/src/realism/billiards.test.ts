import { expect, it } from 'vitest';
import { ballNumber, collisionGain, diamond, nextBall, POOL_RADIUS } from './billiards';

it('starts on eight, wraps through the cue ball, and ignores racks and unrelated props', () => {
  const props = [{ kind: 'billiard', fill: 0, wear: 1 }, { kind: 'pong', fill: 1, wear: 0 }];
  for (const n of [8, 9, 10, 11, 12, 13, 14, 15, 0, 1, 2]) {
    expect(nextBall(props)).toBe(n);
    const wear = Math.round(n / 15 * 1000) / 1000;
    expect(ballNumber(wear)).toBe(n);
    props.push({ kind: 'billiard', fill: 1, wear });
  }
});

it.each([0, 90, 180, 270])('keeps the rack intact even near an edge at %i degrees', degrees => {
  const balls = diamond(0, 24, degrees * Math.PI / 180, 24);
  expect(balls.map(b => b.n).sort()).toEqual([0,1,2,3,4,5,6,7,8,9]);
  const [cue, one, nine, back] = [0,1,9,2].map(n => balls.find(b => b.n === n)!);
  expect((one.x + back.x) / 2).toBeCloseTo(nine.x);
  expect((one.y + back.y) / 2).toBeCloseTo(nine.y);
  expect(Math.hypot(cue.x - nine.x, cue.y - nine.y)).toBeCloseTo(10);
  expect(Math.hypot(cue.x - one.x, cue.y - one.y)).toBeLessThan(7);
  for (const a of balls) {
    expect(Math.min(a.x, a.y, 24 - a.x, 24 - a.y)).toBeGreaterThan(0.6 + POOL_RADIUS);
    for (const b of balls) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(2 * POOL_RADIUS);
  }
});

it('keeps light contacts quiet and leaves headroom for strong breaks', () => {
  expect(collisionGain(-10)).toBe(0);
  expect(collisionGain(1)).toBe(0);
  expect(collisionGain(3)).toBeLessThan(0.1);
  expect(collisionGain(21)).toBeCloseTo(0.5);
  expect(collisionGain(30)).toBeLessThan(collisionGain(40));
  expect(collisionGain(60)).toBe(1);
});
