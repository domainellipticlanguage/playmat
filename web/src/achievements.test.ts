import { afterEach, expect, it, vi } from 'vitest';
import { rackNames, bisects, icedGoals, makesGinTonic, mixedGoals, spillGoals } from './achievements';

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

it('ignores retired Go Wide saves while keeping the Solo rack and completion reward', async () => {
  vi.resetModules();
  const { ids } = await import('./achievements');
  expect(ids).not.toContain('rack');
  vi.stubGlobal('localStorage', { getItem: () => JSON.stringify([...ids, 'rack']) });
  vi.resetModules();
  const { useEarned, available } = await import('./achievements');
  expect(useEarned.getState()).toEqual(ids);
  expect(available('rack')).toBe(true);
  expect(available('honors')).toBe(true);
});

it('keeps the old ping-pong unlock without granting the new quarters achievement', async () => {
  const key = 'playmat.achievements.v1';
  const store = new Map([[key, '["solo"]']]);
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.resetModules();
  const old = await import('./achievements');
  expect(old.useEarned.getState()).toEqual(['solo']);
  expect(old.available('pong')).toBe(true);
  expect(old.canDiscover('quarters')).toBe(true);
  old.startOver(1);
  expect(old.available('pong')).toBe(false);
  old.eraseSaved();
  vi.resetModules();
  const fresh = await import('./achievements');
  fresh.earn('solo');
  expect(fresh.prize('solo')).toBe('');
  expect(fresh.available('pong')).toBe(false);
  vi.resetModules();
  const reload = await import('./achievements');
  expect(reload.available('pong')).toBe(false);
  reload.earn('quarters');
  expect(reload.available('pong')).toBe(true);
});

it('awards the individual ball and nine-ball rack separately', async () => {
  const { available, prize } = await import('./achievements');
  expect(available('rack', ['sink'], false)).toBe(true);
  expect(available('billiard', ['sink'], false)).toBe(false);
  expect(prize('bank')).toBe('Billiard ball');
  expect(available('billiard', ['bank'], false)).toBe(true);
  expect(available('nineBall', ['sink', 'bank'], false)).toBe(false);
  expect(prize('sidePocket')).toBe('Nine-ball rack + cue ball');
  expect(available('nineBall', ['bank', 'sidePocket'], false)).toBe(true);
});

it('reaches every goal and menu item with no starting props', async () => {
  const { ids, available, feats, rewards } = await import('./achievements');
  const { PROPS } = await import('./realism/catalog');
  const menu = [...Object.keys(PROPS).filter(k => !['dice', 'scrap'].includes(PROPS[k].group)), ...Object.keys(rackNames)];
  expect(menu.filter(k => available(k, [], false))).toEqual([]);
  expect(feats.floor.reward).toBe('cheeto');
  expect(feats.cheese.reward).toBe('water');
  expect(feats.dust.reward).toBe('napkin');
  // Racks are shortcuts for arranging props, not prerequisites.
  const used = new Set(ids.flatMap(id => feats[id].needs));
  expect(menu.filter(kind => !Object.hasOwn(rackNames, kind) && !used.has(kind))).toEqual(['honors']);
  expect(feats.breakShot.needs).toEqual(['billiard']);
  expect(available('stout', ['toast'], false)).toBe(true);
  expect(available('honors', ids.filter(id => id !== 'stout'), false)).toBe(false);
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

it('keeps the Honors Stein out of Omniscience without changing the save', async () => {
  vi.resetModules();
  const { available, parseSpell, useOmniscience, earn, useEarned } = await import('./achievements');
  earn('sip');
  expect(parseSpell('no')).toBe(null);
  expect(parseSpell('  OmniScience ')).toBe('omniscience');
  expect(available('honors')).toBe(false);
  useOmniscience.setState({ enabled: true });
  expect(available('rack')).toBe(true);
  expect(available('honors')).toBe(false);
  expect(earn('pizza')).toBe(false);
  useOmniscience.setState({ enabled: false });
  expect(useEarned.getState()).toEqual(['sip']);
  expect(available('cola')).toBe(true);
  expect(available('rack')).toBe(false);
});

it('shares Dear Old Maine within one room without granting achievements', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.resetModules();
  const { parseSpell, joinParty, resetParty, available, startOver, useParty, tableGoals, useEarned } = await import('./achievements');
  expect(parseSpell('  Dear  old MAINE ')).toBe('honors');
  resetParty(false, 'ROOM');
  const before = useParty.getState();
  const spell = { ...before, honors: true };
  joinParty('bob', [], spell, 'Bob');
  joinParty('carol', [], before, 'Carol');
  expect(available('honors')).toBe(true);
  expect(available('water')).toBe(false);
  expect(tableGoals()).toEqual([]);
  expect(useEarned.getState()).toEqual([]);
  resetParty(false, 'OTHER');
  expect(available('honors')).toBe(false);
  resetParty(false, 'ROOM');
  expect(available('honors')).toBe(true);
  startOver(10);
  joinParty('bob', [], spell, 'Bob');
  expect(available('honors')).toBe(false);
});

it('celebrates a complete union once without saving borrowed goals or carrying them to another room', async () => {
  vi.resetModules();
  const { ids, joinParty, resetParty, earn, useParty, useEarned, useNotices, available } = await import('./achievements');
  earn('sip');
  const others = ids.filter(id => id !== 'sip');
  const initial = useParty.getState();
  joinParty('bob', others, initial, 'Bob');
  joinParty('bob', others, initial, 'Bob');
  expect(available('honors')).toBe(true);
  expect(useNotices.getState().filter(n => n.complete)).toHaveLength(1);
  expect(useEarned.getState()).toEqual(['sip']);
  resetParty();
  expect(available('honors')).toBe(false);
  expect(available('cola')).toBe(true);
  expect(available('chip')).toBe(false);
});

it('allows demonstrations once per group, with no spectator or cheat credit', async () => {
  vi.resetModules();
  const { canDiscover, discover, joinParty, resetParty, useParty, useEarned, useOmniscience, earn, available } = await import('./achievements');
  earn('sip');
  joinParty('bob', [], useParty.getState(), 'Bob');
  expect(canDiscover('sip')).toBe(true);
  discover('sip', 'Alice', true, true);
  expect(canDiscover('sip')).toBe(false);
  useOmniscience.setState({ enabled: true });
  discover('pizza', 'Bob', false, true);
  useOmniscience.setState({ enabled: false });
  expect(useEarned.getState()).toEqual(['sip']);
  resetParty(true);
  expect(available('cola')).toBe(false);
  discover('pretzel', 'Alice', false, false);
  expect(available('pizza')).toBe(true);
  expect(available('chip')).toBe(false);
  expect(useEarned.getState()).toEqual(['sip']);
});

it('saves sausages for roasting and keeps potato chips on the queso branch', async () => {
  const { available, originals } = await import('./achievements');
  expect(available('sausage', ['skewer'], false)).toBe(false);
  expect(available('sausage', ['roast'], false)).toBe(true);
  expect(available('chip', ['dip'], false)).toBe(true);
  expect(originals.has('sausage')).toBe(true);
  expect(originals.has('chip')).toBe(false);
});

it('can earn the entire basic menu without unlocking any later items', async () => {
  vi.resetModules();
  const { originals, available, ids, feats, rewards } = await import('./achievements');
  const earned: typeof ids = [];
  for (const kind of originals) {
    const id = rewards.get(kind)!;
    expect(feats[id].needs.filter(item => !originals.has(item)), kind).toEqual([]);
  }
  for (;;) {
    const next = ids.find(id => originals.has(feats[id].reward ?? '') && !earned.includes(id)
      && feats[id].needs.every(k => available(k, earned, false)));
    if (!next) break;
    earned.push(next);
  }
  expect(earned).toHaveLength(33);
  expect(new Set(earned.map(id => feats[id].reward))).toEqual(originals);
});

it('Back to Basics skips ahead to the basic menu, with the rest still to be earned', async () => {
  vi.resetModules();
  const { available, earn, originals, parseSpell, skipAhead, startOver, discover, tableGoals, useEarned } = await import('./achievements');
  const { PROPS } = await import('./realism/catalog');
  const menu = () => new Set([...Object.keys(PROPS), ...Object.keys(rackNames)].filter(k => available(k)));
  expect(parseSpell('  BACK to   basics ')).toBe('basics');
  earn('sip');
  expect(skipAhead()).toBe(32);
  expect(menu()).toEqual(originals);
  expect(useEarned.getState()).toHaveLength(33);
  expect(skipAhead()).toBe(0);
  expect(earn('pizza')).toBe(true);
  expect(available('wine')).toBe(true);
  // It works the same in a room that's been reset.
  startOver(10);
  expect(menu()).toEqual(new Set());
  expect(skipAhead()).toBe(33);
  expect(menu()).toEqual(originals);
  discover('pizza', 'Alice', true, true);
  expect(tableGoals()).toHaveLength(34);
});

it('resets a room without touching saves, whoever comes along later', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) });
  vi.resetModules();
  const { discover, startOver, joinParty, resetParty, tableGoals, useParty, useEarned, canDiscover, available } = await import('./achievements');
  resetParty(false, 'ROOM');
  discover('sip', 'Alice', true, true);
  joinParty('bob', ['pretzel'], useParty.getState(), 'Bob');
  const before = { ...useParty.getState(), hints: ['ice' as const], pin: 'ice' as const };
  startOver(10);
  expect(tableGoals()).toEqual([]);
  expect(useEarned.getState()).toEqual(['sip']);
  expect(available('cola')).toBe(false);
  // Bob hasn't heard yet; Carol has, and has seen it all before.
  joinParty('bob', ['pretzel'], { ...before, n: 20 }, 'Bob');
  joinParty('carol', ['chip', 'sip'], { shared: [], hints: [], pin: null, n: 0, era: 10 }, 'Carol');
  expect(useParty.getState()).toMatchObject({ shared: [], hints: [], pin: null });
  // What's already saved can be found again, and new finds are saved as ever.
  expect(canDiscover('sip')).toBe(true);
  discover('sip', 'Alice', true, true);
  discover('cheese', 'Bob', false, true);
  expect(available('cola')).toBe(true);
  expect(useEarned.getState()).toEqual(['sip', 'cheese']);
  // Back after a refresh, with nobody else there; then in some other room.
  const party = useParty.getState();
  resetParty(false, 'ROOM');
  expect([...tableGoals()].sort()).toEqual(['cheese', 'sip']);
  expect(useParty.getState().era).toBe(10);
  resetParty(false, 'OTHER');
  expect(useParty.getState().era).toBe(0);
  // A newcomer to the room takes the table's word over their own save.
  useEarned.setState(['pizza'], true);
  joinParty('alice', ['sip', 'cheese'], party, 'Alice');
  expect([...tableGoals()].sort()).toEqual(['cheese', 'sip']);
});

it('erases my save for good, but not what others have or what a reset room has found', async () => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  vi.resetModules();
  const { discover, earn, eraseSaved, startOver, joinParty, resetParty, tableGoals, useParty, useEarned } = await import('./achievements');
  resetParty(false, 'ROOM');
  discover('sip', 'Alice', true, true);
  joinParty('bob', ['pretzel'], useParty.getState(), 'Bob');
  eraseSaved();
  expect(useEarned.getState()).toEqual([]);
  expect(tableGoals()).toEqual(['pretzel']);
  earn('chip');
  expect(store.get('playmat.achievements.v1')).toBe('["chip"]');
  startOver(10);
  discover('cheese', 'Alice', true, true);
  eraseSaved();
  expect(useEarned.getState()).toEqual([]);
  expect(tableGoals()).toEqual(['cheese']);
});

it('accepts gin and spritzer soda in either order, even with other liquids', () => {
  expect(makesGinTonic({ fill: 0.6, gin: 0.2 }, { clubsoda: 1 })).toBe(true);
  expect(makesGinTonic({ fill: 0.1, clubsoda: 1 }, { gin: 1 })).toBe(true);
  expect(makesGinTonic({ fill: 0.5, gin: 1 }, {})).toBe(false);
  expect(makesGinTonic({ fill: 0.5 }, { gin: 1 })).toBe(false);
  expect(makesGinTonic({ fill: 0, clubsoda: 1 }, { gin: 1 })).toBe(false);
  expect(makesGinTonic({ fill: 0, gin: 1 }, { clubsoda: 1 })).toBe(false);
});

it('checks the actual beers and the receiving glass', () => {
  expect(mixedGoals('stein', { lager: 0.1, pils: 0.2, ipa: 0.7 })).toEqual(['flight']);
  expect(mixedGoals('stein', { lager: 0.5, keg: 0.5 })).toEqual([]);
  expect(mixedGoals('pint', { lager: 0.5, pils: 0.5 })).toEqual([]);
  expect(mixedGoals('pint', { lager: 0.4, stout: 0.6 })).toEqual(['blackTan']);
  expect(mixedGoals('stein', { lager: 0.4, stout: 0.6 })).toEqual([]);
});

it('requires all three sodas and distinguishes the two iced recipes', () => {
  expect(mixedGoals('solo', { orange: 0.5, lime: 0.5 })).toEqual([]);
  expect(mixedGoals('solo', { orange: 0.5, lime: 0.2, ginger: 0.3 })).toEqual(['citrus']);
  expect(icedGoals({ cola: 1 })).toEqual([]);
  expect(icedGoals({ rum: 0.5, cola: 0.5 })).toEqual(['cuba']);
  expect(icedGoals({ cinnamon: 1 })).toEqual(['cinnamon']);
});

it('matches land types and Gingerbrute on the exposed face', () => {
  expect(spillGoals({ wine: 1 }, 'Swamp', 'Basic Snow Land — Swamp')).toEqual([]);
  expect(spillGoals({ stout: 1 }, 'Swamp', 'Basic Land — Swamp')).toEqual(['stout']);
  expect(spillGoals({ stout: 0.5, wine: 0.5 }, 'Badlands', 'Land — Swamp Mountain')).toEqual(['stout', 'bloodMoon']);
  expect(spillGoals({ stout: 1 }, 'Swamp Mosquito', 'Creature — Insect')).toEqual([]);
  expect(spillGoals({ ginger: 1 }, 'Gingerbrute', 'Artifact Creature — Food Golem')).toEqual(['ginger']);
  expect(spillGoals({ wine: 1 }, 'Gingerbrute', 'Artifact Creature — Food Golem')).toEqual([]);
});

it('keeps drink branding off menus, activity messages and achievement instructions', async () => {
  const { feats, itemName, prize } = await import('./achievements');
  const { PROPS } = await import('./realism/catalog');
  expect(prize('cellar')).toBe('Can of red ale');
  expect(prize('metalcraft')).toBe('Can of bitter soda');
  const instructions = Object.values(feats).map(({ hint, task }) => hint + ' ' + task).join(' ');
  for (const [kind, prop] of Object.entries(PROPS)) {
    if (prop.group !== 'drink' || !prop.brand) continue;
    expect([itemName(kind), prop.noun, instructions].join(' ')).not.toContain(prop.brand[0]);
  }
});
