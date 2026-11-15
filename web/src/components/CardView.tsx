/**
 * The one way a card is displayed anywhere outside the battlefield — hand,
 * piles, modals, previews, drag ghosts — so every card render goes through
 * crucible's MtgCard. This also means custom tokens show their real crucible
 * face everywhere instead of falling back to a card back. TableCard keeps its
 * own MtgCard wiring for battlefield menus and rotation.
 *
 * With no `rotations` in the display data and all menu items hidden, MtgCard's
 * own click/context-menu behavior stays inert and events bubble, so parents
 * keep their click handlers and custom context menus.
 */
import { memo, useEffect } from 'react';
import { MtgCard, type MtgCardMenuItem } from 'mtg-crucible/react';
import type { PoolCard } from '@playmat/shared';
import { cardSearchText, displayDataFor, peekStateAt, peekStates, useCustomDisplay, useSleeveUrl } from '../cards';
import { useUI } from '../uiStore';
import { CARD_W, liveView } from '../view';

const NO_CARD: PoolCard = { guid: '', ownerId: '' };

/**
 * Crucible's card menu closes itself after its BUILT-IN items, but runs
 * extraMenuItems' actions with the menu left open — its only other close path
 * is a document-level pointerdown (crucible ≥0.4.16). Dispatch one after the
 * action so picking an item dismisses the menu like you'd expect. (Worth
 * fixing upstream too.)
 */
export function withMenuClose(items: (MtgCardMenuItem & { keepOpen?: boolean })[]): MtgCardMenuItem[] {
  return items.map((m) => ({
    label: m.label,
    action: () => {
      m.action();
      // Steppers (counter ▲/▼) leave it open for repeat clicks; crucible
      // re-renders the open menu, so their labels track the new count.
      if (!m.keepOpen) document.dispatchEvent(new PointerEvent('pointerdown'));
    },
  }));
}

export interface CardViewProps {
  /** Pool entry to display; omit (or pass null) for a plain card back. */
  pool?: PoolCard | null;
  /** Whose sleeve a pool-less card back wears (e.g. a library pile). */
  ownerId?: string;
  rotIndex?: number;
  faceDown?: boolean;
  /** Swap Scryfall /normal/ images for /large/ (hover preview). */
  large?: boolean;
  /** Right-click menu (crucible's own), e.g. the opening hand's keep/bottom/exile. */
  menuItems?: MtgCardMenuItem[];
  /**
   * Off-battlefield views: a multi-state card (double-faced, split, battle…)
   * gets a rotate button that flips/turns it for me only. The display stays
   * pinned to one state per render, same as everywhere else.
   */
  peekable?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

/** Memoized: hands/piles re-render on every store change; unchanged cards
 * (stable pool ref + scalar props) skip their whole MtgCard subtree. */
export const CardView = memo(function CardView({
  pool,
  ownerId,
  rotIndex = 0,
  faceDown = false,
  large = false,
  menuItems,
  peekable = false,
  className,
  style,
}: CardViewProps) {
  const p = pool ?? NO_CARD;
  const canPeek = peekable && !!p.sf && !faceDown && peekStates(p).length > 1;
  const peek = useUI((s) => (canPeek ? s.peek[p.guid] ?? 0 : 0));
  // A card that leaves this view comes back front side up.
  useEffect(() => {
    if (!canPeek) return;
    return () => useUI.getState().clearPeek(p.guid);
  }, [canPeek, p.guid]);
  const state = canPeek ? peekStateAt(p, rotIndex, peek) : null;
  if (state) rotIndex = state.rotIndex;
  // Sideways states shrink to stay inside the card's own box.
  const turn = state?.z
    ? `rotate(${state.z}deg)${Math.abs(state.z) % 180 === 90 ? ' scale(0.714)' : ''}`
    : undefined;
  const customDisplay = useCustomDisplay(p);
  const back = useSleeveUrl(p.ownerId || ownerId);
  let display =
    p.custom && !faceDown
      ? // Card back while crucible is still drawing the custom face; the hook
        // holds the previous face across prop changes, so live edits (token
        // preview) never flash back to it.
        customDisplay ?? displayDataFor(p, rotIndex, true, back)
      : displayDataFor(p, rotIndex, faceDown, back);
  if (large) display = { ...display, frontFaceImageUrl: display.frontFaceImageUrl.replace('/normal/', '/large/') };
  const card = (
    <MtgCard
      card={display}
      cardText={faceDown ? undefined : cardSearchText(p, rotIndex)}
      className={className}
      style={canPeek ? { ...style, transform: turn, transition: 'transform 200ms ease' } : style}
      hideMenuItems="all"
      extraMenuItems={menuItems && withMenuClose(menuItems)}
    />
  );
  if (!canPeek) return card;
  return (
    <div className="peek-wrap">
      {card}
      <button
        className="peek-btn"
        title="Flip / rotate — only you see this"
        aria-label="Flip or rotate card"
        // Hand cards start a drag on pointerdown; this isn't one.
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          useUI.getState().cyclePeek(p.guid);
        }}
      >
        ⟳
      </button>
    </div>
  );
});

/**
 * Pointer-following ghost for drags out of the hand or a pile, sized to the
 * battlefield's current zoom so the card lands at the size it was dragged.
 *
 * `position: fixed` must ride the style prop: MtgCard sets an inline
 * `position: relative` on its root, and only the style spread wins over it —
 * a CSS class cannot.
 */
export function DragGhost({
  pool,
  ownerId,
  rotIndex = 0,
  faceDown = false,
  x,
  y,
  w,
}: {
  pool?: PoolCard | null;
  ownerId?: string;
  rotIndex?: number;
  faceDown?: boolean;
  x: number;
  y: number;
  /** Override width — e.g. hand-card size while hovering the hand strip. */
  w?: number;
}) {
  const width = w ?? Math.max(56, Math.min(240, CARD_W * liveView.current.k));
  const h = (width * 7) / 5;
  return (
    <CardView
      className="card-ghost"
      pool={pool}
      ownerId={ownerId}
      rotIndex={rotIndex}
      faceDown={faceDown}
      style={{ position: 'fixed', width, left: x - width / 2, top: y - h / 2, transition: 'width 120ms ease' }}
    />
  );
}
