import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MtgCard } from 'mtg-crucible/react';
import type { MtgCardDisplayData } from 'mtg-crucible';
import type { CardState, PoolCard } from '@playmat/shared';
import {
  cardRotations,
  cardSearchText,
  displayDataFor,
  backFaceProps,
  useSleeveUrl,
  effectivePT,
  isCreatureNow,
  printedPT,
  hasRotationStates,
  useCustomDisplay,
  sideShowing,
  tapRotation,
  zRotation,
} from '../cards';
import { CARD_H, CARD_W, seatAngle, viewRotation } from '../view';
import { useUI } from '../uiStore';
import * as actions from '../actions';
import { useGame } from '../store';
import { withMenuClose } from './CardView';
import { askBallot } from './TableDie';
import { Beads } from '../realism/Beads';
import { sideName } from '../realism/carve';
import { CardCuts, useCardMishaps } from '../realism/RealismLayer';
import { dryingSince, useRealism } from '../realism/sync';

export interface TableCardProps {
  card: CardState;
  pool: PoolCard | undefined;
  seatOfController: number;
  /** Local in-flight drag position (world coords), overrides card.x/y. */
  dragPos: { x: number; y: number } | null;
  remoteDrag: { x: number; y: number } | null;
  /** Size of the current selection when this card is in it, else 0. >1 swaps
   * the context menu for the group menu. */
  selCount: number;
  /** World-space rotation all cards get when pref "face me" is on. */
  faceAngleOverride: number | null;
  ownerColor: string;
}

function menuItemsFor(card: CardState, pool: PoolCard | undefined) {
  const items: { label: string; action: () => void; keepOpen?: boolean }[] = [];
  const g = card.guid;
  items.push({ label: card.tapped ? 'Untap' : 'Tap', action: () => actions.tapCards([g], !card.tapped) });
  if (card.faceDown) {
    // Local-only look at a face-down card, so checking your own morph doesn't
    // force a table-wide reveal. Deliberately NOT gated on ownership — same
    // honor system as every other verb here.
    items.push({ label: 'Peek (only you see it)', action: () => useUI.getState().openModal({ kind: 'card', guid: g }) });
    items.push({
      label: card.manifest ? 'Un-manifest (no P/T)' : 'Manifest (2/2 creature)',
      action: () => actions.setManifest(g, !card.manifest),
    });
  }
  if (!card.faceDown) {
    items.push({ label: 'Creature & P/T…', action: () => useUI.getState().openModal({ kind: 'creature', guid: g }) });
  }
  if (pool && hasRotationStates(pool)) {
    const n = cardRotations(pool).length;
    items.push({ label: 'Turn / transform', action: () => actions.setRotIndex(g, (card.rotIndex + 1) % n) });
  }
  items.push({
    label: card.faceDown ? 'Turn face up' : 'Turn face down',
    action: () => actions.setFaceDown(g, !card.faceDown),
  });
  items.push({
    label: '+1/+1 counter',
    action: () => actions.setCounter(g, '+1/+1', (card.counters['+1/+1'] ?? 0) + 1),
  });
  items.push({
    label: '−1/−1 counter',
    action: () => actions.setCounter(g, '-1/-1', (card.counters['-1/-1'] ?? 0) + 1),
  });
  items.push({
    label: 'Counters…',
    action: () => useUI.getState().openModal({ kind: 'counters', guid: g, guids: [g] }),
  });
  // Quick steppers for every counter already on the card (not commander tax).
  // `card` is this render's — the open menu re-renders with each change, so
  // repeat clicks count from the live value.
  for (const [label, n] of Object.entries(card.counters)) {
    if (label === 'tax') continue;
    items.push({ label: `▲ ${label} (${n})`, keepOpen: true, action: () => actions.setCounter(g, label, n + 1) });
    items.push({ label: `▼ ${label} (${n})`, keepOpen: true, action: () => actions.setCounter(g, label, n - 1) });
  }
  // Dice and markers sit ON the card: they ride with it and leave with it.
  items.push({ label: 'Put a die on this', action: () => actions.addDie(card, {}, g) });
  const goad = Object.values(useGame.getState().cards).find((c) => c.die?.on === g && c.die.glyph === 'goad');
  items.push(
    goad
      ? { label: 'Remove goaded marker', action: () => actions.removeDice([goad.guid]) }
      : { label: 'Mark as goaded', action: () => actions.addDie(card, { kind: 'marker', label: 'Goaded', glyph: 'goad' }, g) }
  );
  items.push({
    label: 'Put a face-down ballot on this…',
    action: () => {
      const text = askBallot();
      if (text != null) actions.addBallot(card, text, g);
    },
  });
  items.push({ label: pool?.isToken ? 'Copy token' : 'Copy as token', action: () => actions.copyCardAsToken(g, { x: card.x + 40, y: card.y + 20 }) });
  items.push({ label: 'To hand', action: () => actions.moveCard(g, { zone: 'hand' }) });
  items.push({ label: 'To graveyard  (G)', action: () => actions.moveCard(g, { zone: 'graveyard' }) });
  items.push({ label: 'To exile', action: () => actions.moveCard(g, { zone: 'exile' }) });
  items.push({ label: 'To library (top)', action: () => actions.moveCard(g, { zone: 'library', pos: 'top' }) });
  items.push({ label: 'To library (bottom)', action: () => actions.moveCard(g, { zone: 'library', pos: 'bottom' }) });
  items.push({ label: 'To command zone', action: () => actions.moveCard(g, { zone: 'command' }) });
  if (pool?.isToken) items.push({ label: 'Remove token', action: () => actions.removeToken(g) });
  return items;
}

/**
 * The selection at click time, so the menu never acts on a stale render:
 * falls back to just this card if the selection moved on without it.
 */
function liveGroup(guid: string): string[] {
  const { selection, cards } = useGame.getState();
  // Card verbs only: dice caught in the same marquee are left alone.
  const sel = selection.filter((g) => !cards[g]?.die);
  return sel.includes(guid) && sel.length > 1 ? sel : [guid];
}

/** Menu when the right-clicked card is part of a multi-card selection:
 * every action applies to the whole selection (Archidekt behavior). */
function groupMenuItemsFor(card: CardState, pool: PoolCard | undefined, n: number) {
  // One withUndo batch per menu pick, so "Undo" reverts the whole group.
  const each = (undoLabel: string, f: (c: CardState) => void) => {
    actions.withUndo(undoLabel, () => {
      const s = useGame.getState();
      for (const g of liveGroup(card.guid)) {
        const c = s.cards[g];
        if (c) f(c);
      }
    });
  };
  const items: { label: string; action: () => void }[] = [
    { label: `Tap ${n} selected`, action: () => actions.tapCards(liveGroup(card.guid), true) },
    { label: `Untap ${n} selected`, action: () => actions.tapCards(liveGroup(card.guid), false) },
    {
      label: card.faceDown ? `Turn ${n} face up` : `Turn ${n} face down`,
      action: () => each(`flip ${n} cards`, (c) => actions.setFaceDown(c.guid, !card.faceDown)),
    },
    {
      label: '+1/+1 counter on each',
      action: () =>
        each(`counters on ${n} cards`, (c) => actions.setCounter(c.guid, '+1/+1', (c.counters['+1/+1'] ?? 0) + 1)),
    },
    {
      label: '−1/−1 counter on each',
      action: () =>
        each(`counters on ${n} cards`, (c) => actions.setCounter(c.guid, '-1/-1', (c.counters['-1/-1'] ?? 0) + 1)),
    },
    {
      label: 'Counters on each…',
      action: () => useUI.getState().openModal({ kind: 'counters', guid: card.guid, guids: liveGroup(card.guid) }),
    },
    {
      label: `Copy ${n} as tokens`,
      action: () => each(`copy ${n} cards`, (c) => actions.copyCardAsToken(c.guid, { x: c.x + 40, y: c.y + 20 })),
    },
    { label: `Move ${n} to hand`, action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'hand' })) },
    {
      label: `Move ${n} to graveyard`,
      action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'graveyard' })),
    },
    { label: `Move ${n} to exile`, action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'exile' })) },
    {
      label: `Move ${n} to library (top)`,
      action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'library', pos: 'top' })),
    },
    {
      label: `Move ${n} to library (bottom)`,
      action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'library', pos: 'bottom' })),
    },
    {
      label: `Move ${n} to command zone`,
      action: () => each(`move ${n} cards`, (c) => actions.moveCard(c.guid, { zone: 'command' })),
    },
  ];
  if (pool?.isToken) {
    items.push({
      label: 'Remove selected tokens',
      action: () => {
        const s = useGame.getState();
        each('remove tokens', (c) => {
          if (s.pool[c.guid]?.isToken) actions.removeToken(c.guid);
        });
      },
    });
  }
  return items;
}

/** Half a flip: up onto its edge, or back down again. Crucible's timing. */
const HALF_FLIP_MS = 250;

/**
 * Turning a card over, the way crucible's MtgCard does: one smooth turn about
 * one axis, even when the card also ends up rotated (a battle transforming
 * turns about its diagonal). The old face turns edge-on, the faces swap where
 * you can't see it, and the new one carries on round. Only ever one face in
 * the DOM: showing both takes a 3D rendering context per card, which .tcard
 * flattens on purpose (styles.css). Returns the face to show right now.
 */
function useFlip(
  el: React.RefObject<HTMLElement>,
  side: string | null,
  /** How far .tcard is rotated, in degrees. */
  angle: number,
  display: MtgCardDisplayData | null
): MtgCardDisplayData | null {
  const shown = useRef({ side, display });
  const [, rerender] = useState(0);
  const flipping = useRef(false);
  // Not a flip: the card's data just arrived, or it has only been re-sleeved.
  if (!flipping.current && (side === shown.current.side || !shown.current.side || !side)) shown.current = { side, display };
  const latest = useRef({ side, display });
  latest.current = { side, display };
  const lastAngle = useRef(angle);

  useLayoutEffect(() => {
    const node = el.current;
    const from = lastAngle.current;
    lastAngle.current = angle;
    if (!node || side === shown.current.side || flipping.current) return;
    flipping.current = true;
    // Have the other side ready by the time it's needed.
    if (display?.frontFaceImageUrl) new Image().src = display.frontFaceImageUrl;

    // The flip includes whatever rotation came with it, so .tcard goes straight
    // to its new angle instead of animating there separately.
    const card = node.parentElement;
    if (card && from !== angle) {
      card.style.transition = 'none';
      void card.offsetWidth;
      card.style.transition = '';
    }
    // A flip plus a rotation is a half turn about the line midway between.
    const mid = ((from + angle) / 2) * (Math.PI / 180);
    const at = (turned: number, face: number) =>
      `rotate(${-angle}deg) perspective(1100px) rotate3d(${-Math.sin(mid)}, ${Math.cos(mid)}, 0, ${turned}deg) rotate(${face}deg)`;
    // The two halves of ease-in-out, so it doesn't falter in the middle.
    // The owner's outline goes round with it.
    const parts = [node, node.nextElementSibling].filter((x): x is HTMLElement => !!x);
    const turns = parts.map((x) => x.animate([{ transform: at(0, from) }, { transform: at(90, from) }], {
      duration: HALF_FLIP_MS, easing: 'cubic-bezier(0.42, 0, 0.71, 0.5)', fill: 'forwards',
    }));
    turns[0].onfinish = () => {
      shown.current = latest.current;
      flipping.current = false;
      rerender((n) => n + 1);
      for (const x of parts) {
        x.animate([{ transform: at(-90, angle) }, { transform: at(0, angle) }], {
          duration: HALF_FLIP_MS, easing: 'cubic-bezier(0.29, 0.5, 0.58, 1)',
        });
      }
      for (const t of turns) t.cancel();
    };
    // Only `side` starts a flip; a flip in progress lands on whatever is latest.
  }, [side, angle]);

  return shown.current.display;
}

/**
 * The sheen on a sleeve sweeps off as its card is picked up and back on as it's
 * put down. Either way the card has just been mounted afresh (dragged cards
 * live in an overlay), so this is how far in to start for it to carry on from
 * where it was. Works because the sweep's easing is symmetrical.
 */
const GLINT_MS = 900;
const glints = new Map<string, { up: boolean; since: number; skip: number }>();
function glintSkip(guid: string, up: boolean): number {
  const was = glints.get(guid);
  if (was?.up === up) return was.skip;
  const now = performance.now();
  const skip = was ? GLINT_MS - Math.min(GLINT_MS, now - was.since) : 0;
  glints.set(guid, { up, since: now - skip, skip });
  return skip;
}

export const TableCard = memo(function TableCard({
  card,
  pool,
  seatOfController,
  dragPos,
  remoteDrag,
  selCount,
  faceAngleOverride,
  ownerColor,
}: TableCardProps) {
  const pos = dragPos ?? remoteDrag ?? { x: card.x, y: card.y };
  const spectator = useGame((s) => s.session?.seat === null);
  const mySeat = useGame((s) => s.session?.seat ?? null);
  const baseAngle = faceAngleOverride ?? seatAngle(seatOfController);
  const angle = baseAngle + (card.tapped ? tapRotation(pool, card.rotIndex) : 0) + (pool ? zRotation(pool, card.rotIndex) : 0);
  const customDisplay = useCustomDisplay(pool);
  const creatureNow = !card.faceDown && isCreatureNow(card, pool, card.rotIndex);
  const base = card.basePT ?? printedPT(pool, card.rotIndex);
  const pt = card.faceDown
    ? card.manifest
      ? effectivePT({ name: '', img: '', power: '2', toughness: '2' }, card.counters)
      : null
    : creatureNow
      ? // Animated with no P/T given yet: show ?/? rather than nothing.
        effectivePT({ name: '', img: '', power: base?.p ?? '?', toughness: base?.t ?? '?' }, card.counters)
      : null;
  const mishaps = useCardMishaps(card);
  const fire = useRealism((s) => s.fires[card.guid]);
  // Picked up, it's mounted afresh: carry on charring from where it was.
  const burnSkip = useMemo(() => (fire ? fire - Date.now() : 0), [fire]);
  const wet = useRealism((s) => s.stains[card.guid]?.wet);
  const soakSkip = useMemo(() => {
    const since = wet ?? dryingSince(card.guid);
    return since ? since - Date.now() : 0;
  }, [wet, card.guid]);
  const back = useSleeveUrl(card.ownerId);
  const faceNow =
    pool?.custom && !card.faceDown
      ? customDisplay
      : pool
        ? displayDataFor(pool, card.rotIndex, card.faceDown, back)
        : null;

  const sideKey = card.faceDown ? 'back' : sideName((pool && sideShowing(pool, card.rotIndex, false)) || 'front');
  const frame = useRef<HTMLDivElement>(null);
  const display = useFlip(frame, pool ? sideShowing(pool, card.rotIndex, card.faceDown) : null, angle, faceNow);
  const backFace = backFaceProps(display, undefined, { width: '100%', height: '100%' });

  return (
    <div
      className={`tcard${dragPos ? ' dragging' : ''}${remoteDrag ? ' remote-drag' : ''}${selCount > 0 ? ' selected' : ''}${mishaps}`}
      data-guid={card.guid}
      data-side={mishaps ? sideKey : undefined}
      style={{
        width: CARD_W,
        height: CARD_H,
        transform: `translate(${pos.x - CARD_W / 2}px, ${pos.y - CARD_H / 2}px) rotate(${angle}deg)`,
        ...(mishaps && {
          // So that two wet cards side by side aren't twins.
          '--soak': `${(card.guid.charCodeAt(0) % 5) * 25}% ${(card.guid.charCodeAt(1) % 5) * 25}%`,
          '--soak-skip': `${soakSkip}ms`,
          '--burn-skip': `${burnSkip}ms`,
          '--glint-skip': `${-glintSkip(card.guid, !!dragPos)}ms`,
          '--glint': `${47 + 11 * Math.sin((pos.x + pos.y) / 420)}%`,
          '--glint-angle': `${115 - angle}deg`,
        }),
        // Stacking: per-card z, and an in-flight drag rides above everything
        // while keeping a multi-drag group's internal order.
        zIndex: 10 + (card.z ?? 0) + (dragPos || remoteDrag ? 100000 : 0),
      }}
      onMouseEnter={() =>
        pool && !card.faceDown &&
        useUI.getState().setHover({ pool, rotIndex: card.rotIndex, counters: card.counters })
      }
      onMouseLeave={() => useUI.getState().setHover(null)}
    >
      <div ref={frame} className="cardframe" style={{ width: '100%', height: '100%' }}>
        {display ? (
          <MtgCard
            card={backFace.card ?? display}
            cardText={pool && !card.faceDown ? cardSearchText(pool, card.rotIndex) : undefined}
            className={backFace.className}
            style={backFace.style}
            rotateWidgetStyle={{ display: 'none' }}
            hideMenuItems="all"
            // Spectators look, never touch: no card menu at all.
            extraMenuItems={
              spectator
                ? undefined
                : withMenuClose(selCount > 1 ? groupMenuItemsFor(card, pool, selCount) : menuItemsFor(card, pool))
            }
          />
        ) : (
          <div style={{ width: '100%', height: '100%', background: '#333' }} />
        )}
        {mishaps && <CardCuts guid={card.guid} side={sideKey} />}
      </div>
      <div className="owner-ring" style={{ borderColor: ownerColor }} />
      {mishaps.includes(' soaked') && (
        <Beads
          guid={card.guid}
          side={pool ? sideShowing(pool, card.rotIndex, card.faceDown) : null}
          lifted={!!(dragPos ?? remoteDrag)}
          down={-(angle + viewRotation(mySeat))}
        />
      )}
      {Object.keys(card.counters).some((k) => k !== 'tax') && (
        <div className="counter-badges">
          {/* Commander tax rides along on the card but isn't a counter on the permanent. */}
          {Object.entries(card.counters).filter(([label]) => label !== 'tax').map(([label, n]) => (
            <span
              key={label}
              className={`counter-badge${spectator ? '' : ' clickable'}`}
              title={spectator ? undefined : `Click +1 · right-click −1 ${label}`}
              // The badge is a stepper, not a handle: no drag, pan or select.
              onPointerDown={spectator ? undefined : (e) => e.stopPropagation()}
              onClick={
                spectator
                  ? undefined
                  : (e) => {
                      e.stopPropagation();
                      actions.setCounter(card.guid, label, n + (e.shiftKey ? -1 : 1));
                    }
              }
              // Right-click steps down instead of opening a menu.
              onContextMenu={
                spectator
                  ? undefined
                  : (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      actions.setCounter(card.guid, label, n - 1);
                    }
              }
            >
              {label === '+1/+1' || label === '-1/-1' ? `${n > 0 ? '' : ''}${label} ×${n}` : `${label}: ${n}`}
            </span>
          ))}
        </div>
      )}
      {pt && <span className="pt-badge">{pt.p}/{pt.t}</span>}
      {card.creature === false && !card.faceDown && (
        <span className="pt-badge noncreature" title="Not a creature right now — no power/toughness">
          non-creature
        </span>
      )}
    </div>
  );
});
