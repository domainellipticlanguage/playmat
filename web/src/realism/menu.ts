/** Realistic mode's entries in the table's menus. */
import type { CtxMenuItem } from '../uiStore';
import { newGuid } from '@playmat/shared';
import * as actions from '../actions';
import { useGame } from '../store';
import { TABLE, liveView, screenToWorld, viewRotation } from '../view';
import { PROPS } from './catalog';
import { clearTable, douse, dryEverything, engineHooks, flipTable, sandTable, setMode, spawn, useRealism } from './sync';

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
    .filter(([, p]) => p.group === group && !!p.soft === soft)
    .map(([kind, p]) => ({ label: p.label, keepOpen: true, action: () => spawn(kind, at ? inside(at) : nearMiddle()) }));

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
    { label: 'Put a snack here', children: [...put('food', at), ...put('tool', at)] },
    { label: 'Put a cat here', keepOpen: true, action: () => spawn('cat', inside(at)) },
  ];
}

/** The topbar's snack menu. */
export function snackItems(): CtxMenuItem[] {
  if (!running()) return [];
  const { knife, cuts, fires } = useRealism.getState();
  const muted = useGame.getState().prefs.muteRealism;
  return [
    { label: 'Drinks', children: put('drink') },
    { label: 'Soft drinks', children: put('drink', undefined, true) },
    { label: 'Snacks', children: [...put('food'), ...put('tool')] },
    { label: 'Smokeables', children: put('smoke') },
    { label: '🎲 Throw a d6', keepOpen: true, action: () => throwDie(6) },
    { label: '🎲 Throw a d20', keepOpen: true, action: () => throwDie(20) },
    { label: '🪙 Flip a coin', keepOpen: true, action: () => throwDie(2) },
    { sep: true, label: '' },
    ...put('pet'),
    { label: knife ? '🔪 Put the knife away' : '🔪 Carve the table', action: () => useRealism.setState({ knife: !knife }) },
    { sep: true, label: '' },
    ...(Object.keys(fires).length ? [{ label: '🧯 Put out the fire', action: () => douse(Object.keys(useRealism.getState().fires)) }] : []),
    { label: 'Mop up, and fix up the cards', action: dryEverything },
    ...(cuts.length ? [{ label: 'Sand out the carvings', action: sandTable }] : []),
    { label: 'Clear everything away', action: clearTable },
    { label: '(╯°□°)╯︵ ┻━┻  Flip the table', action: flipTable },
    {
      label: muted ? '🔇 Sound is off (for me)' : '🔊 Sound is on (for me)',
      action: () => useGame.getState().setPrefs({ muteRealism: !muted }),
    },
  ];
}

/** Game ▾ → Realistic mode: on or off, for the whole table. */
export function realismModeItems(): CtxMenuItem[] {
  const { mode, unavailable } = useRealism.getState();
  const on = mode === 'on';
  return [
    { label: `${on ? '✓ ' : ''}Realistic mode`, action: () => setMode(on ? 'off' : 'on') },
    ...(on && unavailable
      ? [{ label: `Show realistic mode again (hidden: ${unavailable})`, action: () => useRealism.setState({ unavailable: null }) }]
      : []),
  ];
}
