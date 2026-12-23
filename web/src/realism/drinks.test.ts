import { expect, it } from 'vitest';
import { Color } from 'three';
import { LIQUIDS, servingFill, validBlend } from './catalog';
import { blend, colorDrink, Slosh, sloshLoss } from './drinks';
import { buildModel } from './models';

it.each(['rum', 'wine', 'solo', 'everclear', 'pils', 'stein'])('fills %s to just below the rim', kind => {
  const { zFull, zLip, zEmpty } = buildModel(kind).vessel!;
  expect(zFull).toBeLessThan(zLip);
  expect((zFull - zEmpty) / (zLip - zEmpty)).toBeGreaterThan(0.9);
});

it('replaces rum with clear gin throughout the tumbler and in the outgoing stream', () => {
  const { liquid, vessel } = buildModel('rum');
  expect(vessel!.volume).toBe(300_000);
  const gin = blend({ rum: 1 }, { gin: 1 }, 1);
  const drink = colorDrink(liquid!, gin);
  const clear = new Color(LIQUIDS.gin.body);
  expect(liquid!.uniforms.body.value).toEqual(clear);
  expect(liquid!.uniforms.foam.value).toEqual(clear.clone().multiplyScalar(1.5));
  expect(drink.absorb).toEqual(LIQUIDS.gin.absorb);
  expect(drink.fizz).toBe(false);
  const cocktail = blend(gin, { clubsoda: 1 }, 0.6);
  expect(colorDrink(liquid!, cocktail).fizz).toBe(true);
  expect(cocktail).toEqual({ gin: 0.4, clubsoda: 0.6 });
  colorDrink(liquid!, { rum: 1 });
  expect(liquid!.uniforms.body.value).toEqual(new Color(LIQUIDS.rum.body));
});

it('carries the proportions through another pour and accepts only valid synced blends', () => {
  const mixed = blend({ wine: 1 }, { gin: 0.4, clubsoda: 0.6 }, 0.5);
  expect(mixed).toEqual({ wine: 0.5, gin: 0.2, clubsoda: 0.3 });
  expect(validBlend(JSON.parse(JSON.stringify(mixed)))).toBe(true);
  expect(validBlend({ gin: 2, water: -1 })).toBe(false);
  expect(validBlend({ unknown: 1 })).toBe(false);
  expect(validBlend({ rum: 0.1 })).toBe(false);
});

it.each([
  ['rum', 150, 1.7], ['wine', 190, 4.9], ['solo', 330, 3.1], ['everclear', 45, 1.65],
  ['pils', 480, 5.1], ['water', 480, 5.1], ['stein', 640, 4.5],
] as const)('keeps the original %s serving and leaves room to top it up', (kind, ml, height) => {
  const { vessel, half } = buildModel(kind);
  const fill = servingFill(kind);
  expect(fill).toBeLessThan(1);
  expect(fill * vessel!.volume / 1000).toBeCloseTo(ml);
  expect(half + vessel!.zEmpty + fill * (vessel!.zFull - vessel!.zEmpty)).toBeCloseTo(height, 1);
});

it('starts bottles and cans full', () => {
  expect(servingFill('gin')).toBe(1);
  expect(servingFill('can')).toBe(1);
});

// An upright glass comes to a stop after travelling at steady speed.
function stop(kind: string, speed: number, fps: number, fill = servingFill(kind)) {
  const v = buildModel(kind).vessel!;
  const wave = new Slosh();
  const start = fill;
  for (let i = -2 * fps; i < fps; i++) {
    wave.step(i < 0 ? speed : 0, 0, 1 / fps);
    if (i < 0) continue;
    const slope = Math.hypot(wave.x, wave.y);
    const gap = v.zLip - (v.zEmpty + fill * (v.zFull - v.zEmpty));
    const over = (v.lipR * slope - gap) / Math.hypot(1, slope);
    const lost = sloshLoss(slope, over, v.flow, 1 / fps);
    if (lost && fill === start) expect(wave.x).toBeLessThan(0);
    fill -= lost;
  }
  return start - fill;
}

it.each([30, 60, 120])('splashes forward on a sharp stop at %i fps, with room for gentle moves', fps => {
  const splash = stop('water', 26, fps);
  expect(splash).toBeGreaterThan(0.01);
  expect(splash).toBeLessThan(0.1);
  expect(stop('water', 8, fps, 1)).toBe(0);
  expect(stop('rum', 26, fps)).toBe(0);
  expect(stop('rum', 26, fps, 0.95)).toBeGreaterThan(0.01);
});
