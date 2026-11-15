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
  | { kind: 'peek'; count: number; mode: 'scry' | 'surveil' | 'peek' }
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
  /** Someone's hand, shown only to me (private peek answered by its owner). */
  | { kind: 'handPeek'; ownerId: string; hand: string[] }
  | { kind: 'openingHand' };

export interface CtxMenuItem {
  label: string;
  action?: () => void;
  sep?: boolean;
  /** Flyout submenu (one level deep), Archidekt-style. */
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
  cyclePeek(guid: string): void;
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
  cyclePeek: (guid) => set((s) => ({ peek: { ...s.peek, [guid]: (s.peek[guid] ?? 0) + 1 } })),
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
