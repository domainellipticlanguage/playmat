import { afterEach, expect, it, vi } from 'vitest';
import { bisects } from './achievements';

afterEach(() => vi.unstubAllGlobals());

it('restores only unique known achievements and saves new progress', async () => {
  const setItem = vi.fn();
  vi.stubGlobal('localStorage', { getItem: () => '["pizza","pizza","unknown"]', setItem });
  vi.resetModules();
  const { earn, useEarned } = await import('./achievements');
  expect(useEarned.getState()).toEqual(['pizza']);
  expect(earn('pizza')).toBe(false);
  expect(earn('ice')).toBe(true);
  expect(setItem).toHaveBeenCalledWith('playmat.achievements.v1', '["pizza","ice"]');
});

it('keeps progress in memory when storage is unavailable', async () => {
  vi.stubGlobal('localStorage', { getItem: () => '{', setItem: () => { throw Error('quota'); } });
  vi.resetModules();
  const { earn, useEarned } = await import('./achievements');
  expect(earn('shot')).toBe(true);
  expect(useEarned.getState()).toEqual(['shot']);
});

it('accepts a cut in either direction across the middle, excluding scratches', () => {
  expect(bisects([0, 180], [250, 180], true, 260, 360)).toBe(true);
  expect(bisects([130, 356], [130, 4], true, 260, 360)).toBe(true);
  expect(bisects([0, 18], [250, 18], false, 260, 360)).toBe(false);
  expect(bisects([120, 180], [180, 170], true, 260, 360)).toBe(false);
});

it('reaches every goal and menu item with no starting props', async () => {
  const { ids, available, feats, rewards } = await import('./achievements');
  const { PROPS } = await import('./realism/catalog');
  const menu = [...Object.keys(PROPS).filter(k => !['dice', 'scrap'].includes(PROPS[k].group)), 'rack'];
  expect(menu.filter(k => available(k, [], false))).toEqual([]);
  expect(feats.floor.reward).toBe('cheeto');
  expect(feats.cheese.reward).toBe('water');
  expect(feats.dust.reward).toBe('napkin');
  expect(ids.filter(id => feats[id].reward)).toHaveLength(rewards.size);
  expect(feats.bowl.reward).toBe('bud');
  expect(feats.ash.reward).toBe('grinder');
  for (const item of rewards.keys()) expect(menu).toContain(item);
  let earned: typeof ids = [];
  for (;;) {
    const next = ids.filter(id => !earned.includes(id) && feats[id].needs.every(k => available(k, earned, false)));
    if (!next.length) break;
    earned = [...earned, ...next];
  }
  expect(ids.filter(id => !earned.includes(id))).toEqual([]);
  expect(menu.filter(k => !available(k, earned, false))).toEqual([]);
});

it('temporarily opens the entire menu without changing the save', async () => {
  vi.resetModules();
  const { available, setCheat, earn, useEarned } = await import('./achievements');
  earn('sip');
  expect(setCheat('no')).toBe(false);
  expect(available('stout')).toBe(false);
  expect(setCheat('  I have NO maximum  hand size ')).toBe(true);
  expect(available('rack')).toBe(true);
  expect(available('stout')).toBe(true);
  expect(earn('pizza')).toBe(false);
  setCheat(null);
  expect(useEarned.getState()).toEqual(['sip']);
  expect(available('cola')).toBe(true);
  expect(available('rack')).toBe(false);
});

it('celebrates a complete union once without saving borrowed goals or carrying them to another room', async () => {
  vi.resetModules();
  const { ids, joinParty, resetParty, earn, useParty, useEarned, useNotices, available } = await import('./achievements');
  earn('sip');
  const others = ids.filter(id => id !== 'sip');
  const initial = useParty.getState();
  joinParty('bob', others, initial, 'Bob');
  joinParty('bob', others, initial, 'Bob');
  expect(available('stout')).toBe(true);
  expect(useNotices.getState().filter(n => n.complete)).toHaveLength(1);
  expect(useEarned.getState()).toEqual(['sip']);
  resetParty();
  expect(available('stout')).toBe(false);
  expect(available('cola')).toBe(true);
  expect(available('chip')).toBe(false);
});

it('allows demonstrations once per group, with no spectator or cheat credit', async () => {
  vi.resetModules();
  const { canDiscover, discover, joinParty, resetParty, useParty, useEarned, setCheat, earn, available } = await import('./achievements');
  earn('sip');
  joinParty('bob', [], useParty.getState(), 'Bob');
  expect(canDiscover('sip')).toBe(true);
  discover('sip', 'Alice', true, true);
  expect(canDiscover('sip')).toBe(false);
  setCheat('I have no maximum hand size');
  discover('pizza', 'Bob', false, true);
  setCheat(null);
  expect(useEarned.getState()).toEqual(['sip']);
  resetParty(true);
  expect(available('cola')).toBe(false);
  discover('pretzel', 'Alice', false, false);
  expect(available('chip')).toBe(true);
  expect(useEarned.getState()).toEqual(['sip']);
});
