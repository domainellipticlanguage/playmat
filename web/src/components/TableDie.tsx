/**
 * A die or marker on the battlefield (CardState.die). Not a card — no
 * crucible, no pool entry — but it carries data-guid, so the battlefield's
 * drag / marquee / stacking machinery treats it like one.
 */
import { memo } from 'react';
import type { CardState, DieState } from '@playmat/shared';
import { BALLOT_H, BALLOT_W, DIE } from '../view';
import * as actions from '../actions';
import { inkFor } from '../colors';
import { aimItems, rollDieFor, useRealism } from '../realism/sync';
import { useGame } from '../store';
import type { CtxMenuItem } from '../uiStore';

export interface TableDieProps {
  card: CardState;
  die: DieState;
  dragPos: { x: number; y: number } | null;
  remoteDrag: { x: number; y: number } | null;
  selected: boolean;
  /** Its owner's player color. */
  color: string;
  /** Degrees that cancel the viewer's table rotation, so it reads upright. */
  upright: number;
  /** I put it down (a face-down ballot shows its text to me alone). */
  mine: boolean;
  ownerName: string;
}

/** Ask for a ballot's text. Null = cancelled. */
export function askBallot(current = ''): string | null {
  const raw = prompt('Write your ballot — it stays face down until someone reveals it:', current);
  return raw == null ? null : raw.trim();
}

/** Marker presets offered in the menus. */
export const MARKERS: { label: string; glyph?: string }[] = [
  { label: 'Goaded', glyph: 'goad' },
  { label: 'Monarch', glyph: 'crown' },
  { label: 'Initiative' },
  { label: 'City’s Blessing' },
];

/** Which of the 3×3 cells hold a pip, per face. */
const PIPS: Record<number, number[]> = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

export type DieShape = 'coin' | 'd6' | 'd10' | 'd20' | 'round';

/**
 * The die that would show this number: a d6 up to 6, a d10 up to 10, a d20
 * up to 20, and past that a plain round counter. Never smaller than the die
 * it was last rolled as.
 */
export function dieShape(die: Pick<DieState, 'value' | 'sides'>): DieShape {
  if (actions.isCoin(die)) return 'coin';
  const n = Math.max(die.value, die.sides ?? 0);
  return n <= 6 ? 'd6' : n <= 10 ? 'd10' : n <= 20 ? 'd20' : 'round';
}

/**
 * The polyhedral dice, as true orthographic projections of the solids (100×100
 * box), not sketches: the d10 is a pentagonal trapezohedron seen 24° above its
 * equator with a kite face toward the viewer; the d20 is an icosahedron seen
 * straight down a face. The number sits on that front face.
 */
const POLY = {
  d10: {
    outline: '3,39 50,5.1 97,39 97,61 50,94.9 3,61',
    front: '50,5.1 21,61.5 50,74.8 79,61.5',
    edges: 'M50 94.9 50 74.8M3 61 21 61.5M79 61.5 97 61M50 5.1 79 61.5M50 74.8 79 61.5M50 74.8 21 61.5M50 5.1 21 61.5',
  },
  d20: {
    outline: '9.3,26.5 50,3 90.7,26.5 90.7,73.5 50,97 9.3,73.5',
    front: '50,21 75.2,64.5 24.8,64.5',
    edges:
      'M50 21 75.2 64.5M50 21 90.7 26.5M75.2 64.5 24.8 64.5M24.8 64.5 9.3 73.5M75.2 64.5 50 97M50 21 9.3 26.5M50 21 24.8 64.5M75.2 64.5 90.7 26.5M24.8 64.5 9.3 26.5M50 21 50 3M75.2 64.5 90.7 73.5M24.8 64.5 50 97',
  },
};

function Polyhedron({ shape, color }: { shape: 'd10' | 'd20'; color: string }) {
  const p = POLY[shape];
  return (
    <svg className="poly" viewBox="0 0 100 100">
      <polygon points={p.outline} fill={color} stroke="rgba(0,0,0,0.55)" strokeWidth="3" strokeLinejoin="round" />
      <polygon points={p.front} fill="rgba(255,255,255,0.14)" />
      <path d={p.edges} fill="none" stroke="rgba(0,0,0,0.3)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

function Glyph({ name }: { name: string }) {
  if (name === 'goad') {
    // The "anger vein": four brackets bulging toward the middle.
    return (
      <svg viewBox="0 0 24 24" fill="none" stroke="#ff4d4d" strokeWidth="3" strokeLinecap="round">
        <path d="M10 3.5Q10 10 3.5 10M14 3.5Q14 10 20.5 10M3.5 14Q10 14 10 20.5M20.5 14Q14 14 14 20.5" />
      </svg>
    );
  }
  if (name === 'crown') {
    return (
      <svg viewBox="0 0 24 24" fill="#d4a843" stroke="#d4a843" strokeWidth="1.5" strokeLinejoin="round">
        <path d="M3 18.5 3 7.5 8 12 12 5 16 12 21 7.5 21 18.5Z" />
      </svg>
    );
  }
  return null;
}

/** Right-click / long-press menu for a die or marker. */
/** "Hold a secret vote" for the topbar's Game menu and the table menu. */
export function voteMenuItem(): CtxMenuItem {
  return {
    label: 'Hold a secret vote',
    children: [
      { label: 'Everyone gets a ballot', action: () => actions.holdVote('all') },
      { label: 'My opponents get a ballot', action: () => actions.holdVote('opponents') },
    ],
  };
}

export function dieMenuItems(guid: string): CtxMenuItem[] {
  const st = useGame.getState();
  const die = st.cards[guid]?.die;
  if (!die) return [];
  const items: CtxMenuItem[] = [];
  if (die.kind === 'ballot') {
    const mine = st.cards[guid]?.ownerId === st.session?.playerId;
    const down = actions.hiddenBallotCount();
    items.push(
      die.hidden
        ? { label: 'Reveal this ballot', action: () => actions.revealBallots([guid]) }
        : { label: 'Turn face down', action: () => actions.hideBallot(guid) }
    );
    if (down > 1 || (down === 1 && !die.hidden)) {
      items.push({ label: `Reveal all face-down ballots (${down})`, action: () => actions.revealBallots() });
    }
    // Only the author rewrites — and only they can read it to do so.
    if (mine || !die.hidden) {
      items.push({
        label: 'Rewrite…',
        action: () => {
          const text = askBallot(die.label);
          if (text != null) actions.writeBallot(guid, text);
        },
      });
    }
    items.push(
      { sep: true, label: '' },
      { label: 'Remove  (Del)', action: () => actions.removeDice([guid]) },
      { label: 'Remove all ballots', action: () => actions.removeAllBallots() }
    );
    return items;
  }
  const coin = die.kind === 'die' && actions.isCoin(die);
  if (coin) items.push({ label: 'Flip it', action: () => rollDieFor(guid, 2) }, ...aimItems('coin'));
  else if (die.kind === 'die') {
    items.push(
      {
        label: `Set value… (${die.value})`,
        action: () => {
          const raw = prompt('Die value:', String(die.value));
          if (raw != null && raw.trim() !== '' && Number.isFinite(Number(raw))) actions.setDie(guid, { value: Number(raw) });
        },
      },
      { label: '+5', action: () => actions.bumpDie(guid, 5) },
      { label: '−5', action: () => actions.bumpDie(guid, -5) }
    );
  }
  items.push({
    label: die.label ? `Rename… (${die.label})` : 'Label…',
    action: () => {
      const raw = prompt('Label (e.g. Treasure, Storm) — empty for none:', die.label ?? '');
      if (raw != null) actions.setDie(guid, { label: raw });
    },
  });
  if (die.kind === 'die' && !coin) {
    items.push(
      { sep: true, label: '' },
      { label: 'Roll it as a d6', action: () => rollDieFor(guid, 6) },
      { label: 'Roll it as a d10', action: () => rollDieFor(guid, 10) },
      { label: 'Roll it as a d20', action: () => rollDieFor(guid, 20) }
    );
  }
  items.push({ sep: true, label: '' }, { label: 'Duplicate', action: () => actions.copyDie(guid) });
  // Part of a selection: one pick clears every die and marker in it.
  const others = st.selection.includes(guid) ? st.selection.filter((g) => st.cards[g]?.die) : [];
  if (others.length > 1) {
    items.push({ label: `Remove ${others.length} selected dice/markers`, action: () => actions.removeDice(others) });
  }
  items.push({ label: 'Remove  (Del)', action: () => actions.removeDice([guid]) });
  return items;
}

export const TableDie = memo(function TableDie({
  card,
  die,
  dragPos,
  remoteDrag,
  selected,
  color,
  upright,
  mine,
  ownerName,
}: TableDieProps) {
  const pos = dragPos ?? remoteDrag ?? { x: card.x, y: card.y };
  const drawing = useRealism((s) => s.drawing);
  if (die.kind === 'ballot') {
    const readable = !die.hidden || mine;
    return (
      <div
        className={`tdie ballot${die.hidden ? ' down' : ''}${dragPos ? ' dragging' : ''}${remoteDrag ? ' remote-drag' : ''}${selected ? ' selected' : ''}`}
        data-guid={card.guid}
        data-die="ballot"
        title={
          die.hidden
            ? mine
              ? `Your ballot (face down): ${die.label ?? 'blank'} — click to write, right-click to reveal`
              : `${ownerName}'s ballot, face down — right-click to reveal`
            : `${ownerName}: ${die.label ?? ''}`
        }
        style={{
          width: BALLOT_W,
          height: BALLOT_H,
          transform: `translate(${pos.x - BALLOT_W / 2}px, ${pos.y - BALLOT_H / 2}px) rotate(${upright}deg)`,
          zIndex: 50000 + (card.z ?? 0) + (dragPos || remoteDrag ? 100000 : 0),
        }}
      >
        <div className="die-face" style={{ borderColor: color }}>
          {readable ? (
            <span className="ballot-text">{die.label || (die.hidden ? 'click to write' : '(blank)')}</span>
          ) : (
            // Others can tell a ballot has been filled in — never what it says.
            <span className="ballot-q">{die.label ? '?' : '…'}</span>
          )}
        </div>
        <div className="die-label">
          {ownerName}
          {die.hidden && mine ? ' · face down' : ''}
        </div>
      </div>
    );
  }
  const isDie = die.kind === 'die';
  const shape = isDie ? dieShape(die) : null;
  // In realistic mode the engine draws it, as a solid; this is what you click.
  const solid = drawing && isDie && shape !== 'round' && die.value > 0;
  const poly = shape === 'd10' || shape === 'd20' ? shape : null;
  const coin = shape === 'coin';
  const pips = shape === 'd6' ? PIPS[die.value] : undefined;
  // A marker with no artwork IS its label: a pill as wide as the words.
  const pill = !isDie && !die.glyph;
  return (
    <div
      className={`tdie ${isDie ? `cube ${shape}` : 'marker'}${pill ? ' pill' : ''}${solid ? ' solid' : ''}${dragPos ? ' dragging' : ''}${remoteDrag ? ' remote-drag' : ''}${selected ? ' selected' : ''}`}
      data-guid={card.guid}
      data-die={die.kind}
      title={
        coin
          ? `${die.value === 1 ? 'Heads' : 'Tails'} · click to turn it over · right-click to flip it`
          : isDie
          ? 'Click +1 · shift-click −1 · hover and type a number · right-click for more'
          : 'Drag onto a card to mark it · right-click for more'
      }
      style={{
        width: DIE,
        height: DIE,
        transform: `translate(${pos.x - DIE / 2}px, ${pos.y - DIE / 2}px) rotate(${upright}deg)`,
        // Always above the cards (a die never gets lost under one), in their
        // own stacking order; an in-flight drag rides above everything.
        zIndex: 50000 + (card.z ?? 0) + (dragPos || remoteDrag ? 100000 : 0),
      }}
    >
      <div
        className="die-face"
        style={
          coin ? undefined : isDie ? { background: poly ? undefined : color, color: inkFor(color) } : { borderColor: color }
        }
      >
        {poly && <Polyhedron shape={poly} color={color} />}
        {isDie ? (
          pips ? (
            <div className="pips">
              {Array.from({ length: 9 }, (_, i) => (
                <span key={i} className={pips.includes(i) ? 'pip' : undefined} />
              ))}
            </div>
          ) : (
            <span className={`num n${String(die.value).length}`}>{coin ? (die.value === 1 ? 'H' : 'T') : die.value}</span>
          )
        ) : die.glyph ? (
          <Glyph name={die.glyph} />
        ) : (
          <span className="pill-text">{die.label ?? 'Marker'}</span>
        )}
      </div>
      {die.label && !pill && <div className="die-label">{die.label}</div>}
    </div>
  );
});
