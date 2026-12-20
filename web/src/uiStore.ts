/**
 * Purely local UI state (never synced): hover preview, open modals, drag in
 * progress, context menu.
 */
import { create } from 'zustand';
import type { PoolCard } from '@playmat/shared';

export interface HoverInfo {
  pool: PoolCard;
  rotIndex: number;
  counters?: Record<string, number>;
  /**
   * Hovered inside a modal: the preview draws above the backdrop, on the side
   * of the screen away from the pointer so it never covers the hovered card.
   */
  modalSide?: 'left' | 'right';
  /** The hovered view is peekable: follow the card's local peek state. */
  peekable?: boolean;
}

export type ModalState =
  | { kind: 'none' }
  | { kind: 'peek'; count: number; mode: 'scry' | 'surveil' | 'peek'; ownerId?: string }
  /** Browse/search a library. Omit ownerId for your own. */
  | { kind: 'search'; ownerId?: string }
  /** Browse/search a hand: mine, or one its owner opened to the table. */
  | { kind: 'hand'; ownerId: string }
  | { kind: 'tokens'; at: { x: number; y: number } }
  | { kind: 'zone'; zone: 'graveyard' | 'exile' | 'command'; zoneOwnerId: string }
  /** Local-only look at one card (e.g. peeking a face-down card). */
  | { kind: 'card'; guid: string }
  /** Edit counters on one card, or set them on every card of a selection.
   * `guid` is the card whose counters seed the editor. */
  | { kind: 'counters'; guid: string; guids: string[] }
  /** Creature status + base P/T. */
  | { kind: 'creature'; guid: string }
  | { kind: 'confirm'; title: string; body: string; onConfirm: () => void }
  | { kind: 'import' }
  | { kind: 'prefs' }
  | { kind: 'revealed'; playerId: string }
  | { kind: 'openingHand' };

export interface CtxMenuItem {
  label: string;
  action?: () => void;
  sep?: boolean;
  /** A heading over the ones that follow. For sheets: one with any is
   * laid out flat, in columns. */
  head?: boolean;
  /** In such a menu: one of several side by side, not a row to itself. */
  cell?: boolean;
  /** Stay open after a click, for things you'd do several times running. */
  keepOpen?: boolean;
  /** Submenu (one level deep): a flyout, Archidekt-style, or on a phone the next page of the sheet. */
  children?: CtxMenuItem[];
}

export interface CtxMenuState {
  x: number;
  y: number;
  items: CtxMenuItem[];
}

interface UIStore {
  hover: HoverInfo | null;
  modal: ModalState;
  ctxMenu: CtxMenuState | null;
  /** guid being dragged locally (battlefield or from hand). */
  dragging: string | null;
  lastRoll: { die?: number; result: number | string; text: string; key: number } | null;
  /**
   * Client-only flip/rotate steps per card guid, for cards looked at off the
   * battlefield (see cards.ts peekStates). Never synced — it's me turning a
   * card over in my hand.
   */
  peek: Record<string, number>;
  setPeek(guid: string, steps: number): void;
  clearPeek(guid: string): void;
  setHover(h: HoverInfo | null): void;
  openModal(m: ModalState): void;
  closeModal(): void;
  openCtxMenu(m: CtxMenuState | null): void;
  setDragging(guid: string | null): void;
  showRoll(r: { die?: number; result: number | string; text: string }): void;
}

export const useUI = create<UIStore>((set) => ({
  hover: null,
  modal: { kind: 'none' },
  ctxMenu: null,
  dragging: null,
  lastRoll: null,
  peek: {},
  setPeek: (guid, steps) => set((s) => ({ peek: { ...s.peek, [guid]: steps } })),
  clearPeek: (guid) =>
    set((s) => {
      if (!(guid in s.peek)) return s;
      const { [guid]: _, ...peek } = s.peek;
      return { peek };
    }),
  setHover: (hover) => set({ hover }),
  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: { kind: 'none' } }),
  openCtxMenu: (ctxMenu) => set({ ctxMenu }),
  setDragging: (dragging) => set({ dragging }),
  showRoll: (r) => set({ lastRoll: { ...r, key: Date.now() } }),
}));
