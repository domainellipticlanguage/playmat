import { expect, it } from 'vitest';
import { Shake } from './shake';

it('detects fast reversals with sparse or dense pointer samples in any direction', () => {
  for (const samples of [1, 12]) {
    const shake = new Shake(0, 0, 0);
    let hits = 0;
    for (let i = 1; i <= 3 * samples; i++) {
      const t = i / samples;
      const p = 1 - Math.abs(t % 2 - 1);
      if (shake.move(32 * p, -48 * p, t * 120)) hits++;
    }
    expect(hits).toBe(1);
  }
});

it('ignores jitter, one-way movement and slow reversals', () => {
  const shake = new Shake(0, 0, 0);
  for (let i = 1; i <= 12; i++) {
    expect(shake.move(10 * (-1) ** i, 0, i * 15)).toBe(false);
  }
  for (let i = 1; i <= 12; i++) expect(shake.move(i * 30, 0, 200 + i * 16)).toBe(false);
  for (let i = 1; i <= 6; i++) expect(shake.move(90 * (-1) ** i, 0, 400 + i * 400)).toBe(false);
});
