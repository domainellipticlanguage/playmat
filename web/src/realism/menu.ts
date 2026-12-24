/** Realism mode's entries in the table's menus. */
import { buzzed, soberUp } from './buzz';
import { isSheet } from '../touchMenus';
import type { CtxMenuItem } from '../uiStore';
import { newGuid } from '@playmat/shared';
import * as actions from '../actions';
import { useGame } from '../store';
import { available, rackNames } from '../achievements';
import { TABLE, liveView, screenToWorld, seatAngle, viewRotation } from '../view';
import { diamond, POOL_RADIUS } from './billiards';
import { PROPS } from './catalog';
import { clearTable, douse, dryEverything, engineHooks, flipTable, newId, onFloor, place, setMode, spawn, useRealism } from './sync';

type Spot = { x: number; y: number };

const inside = (p: Spot): Spot => ({
  x: Math.min(TABLE - 250, Math.max(250, p.x)),
  y: Math.min(TABLE - 250, Math.max(250, p.y)),
});

/** Somewhere around the middle of what I'm looking at. */
function nearMiddle(): Spot {
  const w = screenToWorld(liveView.current, innerWidth / 2, innerHeight / 2);
  const j = () => (Math.random() - 0.5) * 500;
  return inside({ x: w.x + j(), y: w.y + j() });
}

/** Throw a die in from my side of the table. */
function throwDie(sides: number): void {
  const a = (-viewRotation(useGame.getState().session?.seat ?? null) * Math.PI) / 180;
  const turn = (x: number, y: number) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
  const from = turn((Math.random() - 0.5) * 500, 800);
  // A coin goes up more than along.
  const v = turn((Math.random() - 0.5) * 900, (-2600 - Math.random() * 900) * (sides === 2 ? 0.4 : 1));
  const guid = newGuid();
  actions.addDie(inside({ x: TABLE / 2 + from.x, y: TABLE / 2 + from.y }), { value: sides, sides }, undefined, guid);
  engineHooks.throwDie?.(guid, v.x, v.y, sides);
}

/** Dice ▾ → Roll a dN: thrown across the table, if there's such a die. */
export function tableRoll(sides: number): void {
  if (running() && engineHooks.throwDie && [6, 10, 20].includes(sides)) throwDie(sides);
  else actions.rollDie(sides);
}

/** Dice ▾ → Flip a coin, likewise. */
export function tableCoin(): void {
  if (running() && engineHooks.throwDie) throwDie(2);
  else actions.flipCoin();
}

const put = (group: string, at?: Spot, soft = false): CtxMenuItem[] =>
  Object.entries(PROPS)
    .filter(([kind, p]) => p.group === group && !!p.soft === soft && available(kind))
    .map(([kind, p]) => ({ label: p.label, keepOpen: true, action: () => spawn(kind, at ? inside(at) : nearMiddle()) }));

/** Six cups in a triangle, pointing at whoever put them there, with a splash in
 * each. */
function rack(at?: Spot): void {
  if (!available('rack')) return;
  const spot = at ?? nearMiddle();
  const a = ((seatAngle(useGame.getState().session?.seat) + 90) * Math.PI) / 180;
  const well = (v: number) => Math.min(TABLE - 600, Math.max(600, v));
  // The rolled rim is 354 units across. Leave clearance in every direction.
  const gap = 360;
  const deep = gap * Math.sqrt(3) / 2;
  place([0, 1, 2].flatMap((row) => Array.from({ length: row + 1 }, (_, i) => {
    const [along, across] = [deep * (1 - row), gap * (i - row / 2)];
    const x = well(spot.x) + Math.cos(a) * along - Math.sin(a) * across;
    const y = well(spot.y) + Math.sin(a) * along + Math.cos(a) * across;
    return { id: newId(), kind: 'solo', fill: 0.3, wear: 0, p: [x / 100, -y / 100, 2.7], q: [0, 0, 0, 1], v: [0, 0, 0] };
  })));
}
function nineBall(at?: Spot): void {
  if (!available('nineBall')) return;
  const spot = at ?? nearMiddle();
  const turn = seatAngle(useGame.getState().session?.seat) * Math.PI / 180;
  const balls = diamond(spot.x / 100, spot.y / 100, turn + Math.PI / 2, TABLE / 100);
  place(balls.map(({ n, x, y }) => ({
    id: newId(), kind: 'billiard', wear: n / 15, fill: 0,
    p: [x, -y, POOL_RADIUS + 0.01], q: [0, 0, -Math.sin(turn / 2), Math.cos(turn / 2)], v: [0, 0, 0],
  })));
}

const misc = (at?: Spot): CtxMenuItem[] => [
  ...put('pet', at), ...put('gear', at), ...put('tool', at),
  ...(available('nineBall') ? [{ label: '🎱 ' + rackNames.nineBall, action: () => nineBall(at) }] : []),
  ...(available('rack') ? [{ label: '🔺 ' + rackNames.rack, action: () => rack(at) }] : []),
];

const running = () => {
  const { mode, unavailable } = useRealism.getState();
  return mode !== 'off' && !unavailable && !useGame.getState().prefs.hideRealism;
};

/** For the table's right-click menu: put something down right there. */
export function putHereItems(at: Spot): CtxMenuItem[] {
  if (!running()) return [];
  return [
    { label: 'Put a drink here', children: put('drink', at) },
    { label: 'Put a soft drink here', children: put('drink', at, true) },
    { label: 'Put a smokeable here', children: put('smoke', at) },
    { label: 'Put a snack here', children: put('food', at) },
    { label: 'Put something else here', children: misc(at) },
  ].filter(item => item.children.length);
}

/** With a mouse, a submenu each: they're quick, and leave the table in view.
 * On a phone, all on one page under headings, to save going in and out. */
const section = (label: string, items: CtxMenuItem[]): CtxMenuItem[] =>
  !items.length ? [] : isSheet() ? [{ head: true, label }, ...items.map((i) => ({ ...i, cell: true }))] : [{ label, children: items }];

/** The topbar's snack menu. */
export function snackItems(): CtxMenuItem[] {
  if (!running()) return [];
  const { fires } = useRealism.getState();
  const muted = useGame.getState().prefs.muteRealism;
  const urgent: CtxMenuItem[] = [
    ...(Object.keys(fires).length ? [{ label: '🧯 Put out the fire', action: () => douse(Object.keys(useRealism.getState().fires)) }] : []),
    ...(buzzed() ? [{ label: '☕ Sober up (me)', action: soberUp }] : []),
  ];
  return [
    // Nobody should have to scroll for those.
    ...(isSheet() ? urgent : []),
    ...section('Drinks', put('drink')),
    ...section('Soft drinks', put('drink', undefined, true)),
    ...section('Snacks', put('food')),
    ...section('Smokeables', put('smoke')),
    ...section('Miscellaneous', misc()),
    ...(isSheet() ? [{ head: true, label: 'The table' }] : [{ sep: true, label: '' }, ...urgent]),
    { label: 'Mop up, sand the table, fix the cards', action: () => {
      dryEverything();
      actions.retrieveStrays(onFloor);
    } },
    { label: 'Clear everything away', action: clearTable },
    { label: '(╯°□°)╯︵ ┻━┻  Flip the table', action: flipTable },
    {
      label: muted ? '🔇 Sound is off (for me)' : '🔊 Sound is on (for me)',
      action: () => useGame.getState().setPrefs({ muteRealism: !muted }),
    },
  ];
}

/** Game ▾ → Realism mode: on or off, for the whole table. */
export function realismModeItems(): CtxMenuItem[] {
  const { mode, unavailable } = useRealism.getState();
  const on = mode === 'on';
  return [
    { label: `${on ? '✓ ' : ''}Realism mode`, action: () => setMode(on ? 'off' : 'on') },
    ...(on && unavailable
      ? [{ label: `Show realism mode again (hidden: ${unavailable})`, action: () => useRealism.setState({ unavailable: null }) }]
      : []),
  ];
}
