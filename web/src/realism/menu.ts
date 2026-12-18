/** Realistic mode's entries in the table's menus. */
import type { CtxMenuItem } from '../uiStore';
import { useGame } from '../store';
import { TABLE, liveView, screenToWorld, viewRotation } from '../view';
import { PROPS } from './catalog';
import { clearTable, dryEverything, sandTable, setMode, spawn, useRealism, type Mode } from './sync';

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
function throwDie(kind: string): void {
  const a = (-viewRotation(useGame.getState().session?.seat ?? null) * Math.PI) / 180;
  const turn = (x: number, y: number) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
  const from = turn((Math.random() - 0.5) * 500, 800);
  spawn(kind, inside({ x: TABLE / 2 + from.x, y: TABLE / 2 + from.y }), turn((Math.random() - 0.5) * 700, -1700 - Math.random() * 700));
}

const put = (group: string, at?: Spot): CtxMenuItem[] =>
  Object.entries(PROPS)
    .filter(([, p]) => p.group === group)
    .map(([kind, p]) => ({ label: p.label, action: () => spawn(kind, at ? inside(at) : nearMiddle()) }));

const running = () => {
  const { mode, unavailable } = useRealism.getState();
  return mode !== 'off' && !unavailable && !useGame.getState().prefs.hideRealism;
};

/** For the table's right-click menu: put something down right there. */
export function putHereItems(at: Spot): CtxMenuItem[] {
  if (!running()) return [];
  return [
    { label: 'Put a drink here', children: put('drink', at) },
    { label: 'Put a snack here', children: [...put('food', at), ...put('tool', at)] },
  ];
}

/** The topbar's snack menu. */
export function snackItems(): CtxMenuItem[] {
  if (!running()) return [];
  const { mode, knife, cuts } = useRealism.getState();
  return [
    { label: 'Drinks', children: put('drink') },
    { label: 'Snacks', children: put('food') },
    { label: '🎲 Throw a d6', action: () => throwDie('d6') },
    { label: '🎲 Throw a d20', action: () => throwDie('d20') },
    { sep: true, label: '' },
    ...put('tool'),
    ...(mode === 'full'
      ? [{ label: knife ? '🔪 Put the knife away' : '🔪 Carve the table', action: () => useRealism.setState({ knife: !knife }) }]
      : []),
    { sep: true, label: '' },
    { label: 'Mop up spills', action: dryEverything },
    ...(cuts.length ? [{ label: 'Sand out the carvings', action: sandTable }] : []),
    { label: 'Clear everything away', action: clearTable },
  ];
}

/** Game ▾ → Realistic mode. */
export function realismModeItem(): CtxMenuItem {
  const { mode: now, unavailable } = useRealism.getState();
  const choice = (mode: Mode, label: string) => ({ label: `${now === mode ? '✓ ' : ''}${label}`, action: () => setMode(mode) });
  return {
    label: 'Realistic mode',
    children: [
      ...(unavailable && now !== 'off'
        ? [{ label: `Show it again (hidden: ${unavailable})`, action: () => useRealism.setState({ unavailable: null }) }]
        : []),
      choice('off', 'Off'),
      choice('snacks', 'Props only — cards stay out of it'),
      choice('full', 'Full — cards get wet, and can be thrown'),
    ],
  };
}
