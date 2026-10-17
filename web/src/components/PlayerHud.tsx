import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PlayerState, PoolCard, SeatRecord, ZoneName } from '@playmat/shared';
import { useGame } from '../store';
import { useUI } from '../uiStore';
import * as actions from '../actions';
import { liveView, relativeEdge, screenToWorld } from '../view';
import { paletteColor } from '../colors';
import { CardView, DragGhost } from './CardView';
import { LinkIcon } from './icons';
import { takeOverLink, takeOverSeat } from '../connection';

const PLAYER_COUNTERS = ['poison', 'energy', 'experience'];

/** Where a pile drag ended up. */
type PileDropTarget =
  | { kind: 'zone'; zone: ZoneName; zoneOwnerId?: string }
  | { kind: 'battlefield'; x: number; y: number };

type PileDropFn = (target: PileDropTarget, shiftKey: boolean) => void;

/** What the drag ghost shows: a pool card, or (empty) a face-down card back. */
type PileGhostCard = { pool?: PoolCard; rotIndex?: number };

/**
 * Drag-from-pile plumbing: piles are drag sources as well as drop targets.
 * Below the movement threshold the gesture stays a click (draw / open modal);
 * past it a ghost follows the pointer and the drop function fires on release.
 */
function usePileDrag() {
  const [ghost, setGhost] = useState<(PileGhostCard & { x: number; y: number }) | null>(null);
  const dragRef = useRef<{ startX: number; startY: number; moved: boolean; card: PileGhostCard; drop: PileDropFn } | null>(null);
  const suppressClick = useRef(false);

  const start = (card: PileGhostCard, drop: PileDropFn) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    dragRef.current = { startX: e.clientX, startY: e.clientY, moved: false, card, drop };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    // Without this the browser starts a native HTML5 image drag, fires
    // pointercancel, and our pointerup never arrives.
    e.preventDefault();
  };

  const cancel = () => {
    dragRef.current = null;
    setGhost(null);
    useUI.getState().setDragging(null);
  };

  const move = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 6) {
      d.moved = true;
      // The real guid when we know it, so drop targets can gate on ownership;
      // 'pile' is the fallback sentinel (e.g. a face-down library top).
      useUI.getState().setDragging(d.card.pool?.guid ?? 'pile');
    }
    if (d.moved) setGhost({ ...d.card, x: e.clientX, y: e.clientY });
  };

  const end = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    setGhost(null);
    useUI.getState().setDragging(null);
    if (!d?.moved) return; // plain click — let onClick handle it
    suppressClick.current = true;
    // The hand strip is pointer-events:none so it can't swallow clicks on
    // things beneath it — which also hides it from elementFromPoint. Detect
    // hand drops by geometry instead (same inflated top as Hand's tracker).
    const strip = document.querySelector('.hand-strip')?.getBoundingClientRect();
    if (
      strip &&
      e.clientX >= strip.left && e.clientX <= strip.right &&
      e.clientY >= strip.top - 24 && e.clientY <= strip.bottom
    ) {
      const me = useGame.getState().session?.playerId;
      if (me) d.drop({ kind: 'zone', zone: 'hand', zoneOwnerId: me }, e.shiftKey);
      return;
    }
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const zoneEl = el?.closest('[data-drop]') as HTMLElement | null;
    if (zoneEl) {
      const [zone, zoneOwnerId] = zoneEl.dataset.drop!.split(':');
      d.drop({ kind: 'zone', zone: zone as ZoneName, zoneOwnerId: zoneOwnerId || undefined }, e.shiftKey);
      return;
    }
    const bf = el?.closest('.battlefield-viewport');
    if (bf) {
      const r = bf.getBoundingClientRect();
      const w = screenToWorld(liveView.current, e.clientX - r.left, e.clientY - r.top);
      d.drop({ kind: 'battlefield', x: w.x, y: w.y }, e.shiftKey);
    }
  };

  /** Wrap a pile's onClick so a completed drag doesn't also count as a click. */
  const guardClick = (onClick: () => void) => () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    onClick();
  };

  return { ghost, start, move, end, cancel, guardClick };
}

/** How long a life change's running total lingers after the last change. */
const LIFE_DELTA_MS = 3000;

/**
 * Running total of recent life changes (life-tracker style): −1, −1, −3
 * shows "−5", refreshed on each change and gone LIFE_DELTA_MS after the
 * last. Starts only from a published life total (no "+40" on join) and
 * resets with the game.
 */
function useLifeDelta(life: number | undefined, gameId: string | undefined): number | null {
  const [delta, setDelta] = useState<number | null>(null);
  const prev = useRef(life);
  const base = useRef<number | null>(null);
  const game = useRef(gameId);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const was = prev.current;
    prev.current = life;
    if (game.current !== gameId || life == null || was == null) {
      game.current = gameId;
      base.current = null;
      setDelta(null);
      return;
    }
    if (life === was) return;
    if (base.current == null) base.current = was;
    setDelta(life - base.current);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      base.current = null;
      setDelta(null);
    }, LIFE_DELTA_MS);
  }, [life, gameId]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return delta;
}

const fmtDelta = (d: number) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0');
const deltaClass = (d: number) => (d > 0 ? 'up' : d < 0 ? 'down' : '');

export function PlayerHud({ player }: { player: SeatRecord }) {
  const session = useGame((s) => s.session);
  const ps = useGame((s) => s.playerStates[player.playerId]);
  const pool = useGame((s) => s.pool);
  const cards = useGame((s) => s.cards);
  const presence = useGame((s) => s.presence);
  const room = useGame((s) => s.room);
  const hidden = useGame((s) => s.hidden);
  const prefs = useGame((s) => s.prefs);

  const isMe = session?.playerId === player.playerId;
  const edge = relativeEdge(player.seat, session?.seat ?? null);
  const pid = player.playerId;

  const lifeDelta = useLifeDelta(ps?.life, room?.gameId);
  const state: PlayerState = ps ?? {
    playerId: pid,
    seat: player.seat,
    name: player.name,
    life: room?.startingLife ?? prefs.defaultLife,
    counters: {},
    commanderDamage: {},
    handCount: 0,
    libraryCount: 0,
    topRevealed: null,
  };

  // My own row shows the REAL transport status — it's the only connectivity
  // indicator (the topbar one was redundant). Peers go by their heartbeat.
  const connStatus = useGame((s) => s.connStatus);
  const lastSeen = presence[pid] ?? 0;
  const presenceClass = isMe
    ? connStatus === 'connected'
      ? 'connected'
      : connStatus === 'connecting' || connStatus === 'reconnecting'
        ? 'away'
        : 'dead'
    : Date.now() - lastSeen < 25_000
      ? 'connected'
      : lastSeen
        ? 'away'
        : '';
  const presenceTitle = isMe
    ? connStatus === 'connecting' || connStatus === 'reconnecting'
      ? `${connStatus}…`
      : connStatus === 'connected'
        ? 'connected'
        : 'disconnected'
    : presenceClass || 'not seen yet';

  const pileDrag = usePileDrag();

  /**
   * Drag the top of a library: battlefield = play, hand = draw, graveyard = mill.
   * Works on anyone's library — my own order is local, a peer's rides along on
   * their PlayerState.
   */
  const dropFromLibrary: PileDropFn = (target, shift) => {
    const top = isMe ? useGame.getState().hidden.library[0] : state.library?.[0];
    if (!top) return;
    if (target.kind === 'battlefield') {
      actions.moveCard(top, { zone: 'battlefield', x: target.x, y: target.y, faceDown: shift });
    } else if (target.zone === 'hand' && (target.zoneOwnerId ?? pid) === pid) {
      // To the owner's own hand, this is a draw.
      if (isMe) actions.drawCards(1);
      else actions.moveCard(top, { zone: 'hand' });
    } else if (target.zone !== 'library' && actions.canPlaceIn(top, target.zone, target.zoneOwnerId)) {
      actions.moveCard(top, { zone: target.zone });
    }
  };

  /** Drag the top card of a public pile (graveyard/exile/command) anywhere. */
  const dropFromPileCard =
    (guid: string): PileDropFn =>
    (target, shift) => {
      if (target.kind === 'battlefield') {
        actions.moveCard(guid, { zone: 'battlefield', x: target.x, y: target.y, faceDown: shift });
      } else if (actions.canPlaceIn(guid, target.zone, target.zoneOwnerId)) {
        // Dropping on someone else's pile is refused, not rerouted: a card only
        // ever enters its own owner's zones.
        actions.moveCard(guid, {
          zone: target.zone,
          libPos: target.zone === 'library' ? 'top' : undefined,
        });
      }
    };

  // Zone piles: cards whose zone-owner is this player.
  const piles = useMemo(() => {
    const gy: typeof cards[string][] = [];
    const exile: typeof cards[string][] = [];
    const command: typeof cards[string][] = [];
    const revealed: typeof cards[string][] = [];
    for (const c of Object.values(cards)) {
      const zo = c.zoneOwnerId ?? c.ownerId;
      if (zo !== pid) continue;
      if (c.zone === 'graveyard') gy.push(c);
      else if (c.zone === 'exile') exile.push(c);
      else if (c.zone === 'command') command.push(c);
      else if (c.zone === 'hand' && c.revealed) revealed.push(c);
    }
    const byOrder = (a: { order: number }, b: { order: number }) => b.order - a.order;
    gy.sort(byOrder);
    exile.sort(byOrder);
    command.sort(byOrder);
    return { gy, exile, command, revealed };
  }, [cards, pid]);

  // Opposing commanders that could deal damage to this player.
  const enemyCommanders = useMemo(
    () => Object.values(pool).filter((p) => p.commander && p.ownerId !== pid),
    [pool, pid]
  );

  const libraryCount = isMe ? hidden.library.length : state.libraryCount;
  const handCount = isMe ? hidden.hand.length : state.handCount;
  const topRevealedPool = state.topRevealed ? pool[state.topRevealed] : null;

  /**
   * Right-click menus for the public piles (Archidekt parity). Browsing works
   * on anyone's; bulk operations only on your own (cards route to their
   * owner's zones anyway — this just keeps the menu honest).
   */
  const pileMenu = (zone: 'graveyard' | 'exile' | 'command') => (e: React.MouseEvent) => {
    e.preventDefault();
    const ui = useUI.getState();
    const list = zone === 'graveyard' ? piles.gy : zone === 'exile' ? piles.exile : piles.command;
    const whose = isMe ? '' : `${player.name}'s `;
    const items: NonNullable<Parameters<typeof ui.openCtxMenu>[0]>['items'] = [];
    if (zone === 'command' && isMe) {
      for (const c of list) {
        const name = pool[c.guid]?.sf?.name ?? 'commander';
        const tax = (c.counters['tax'] ?? 0) * 2;
        items.push({
          label: `Play ${name}${tax > 0 ? ` (tax +${tax})` : ''}`,
          action: () =>
            actions.moveCard(c.guid, { zone: 'battlefield', ...actions.autoPlayPosition(c.guid) }),
        });
      }
      if (list.length === 1) {
        const c = list[0];
        const tax = c.counters['tax'] ?? 0;
        items.push({
          label: `Command tax: +${tax * 2} (raise)`,
          action: () => actions.setCounter(c.guid, 'tax', tax + 1),
        });
      }
      if (items.length) items.push({ sep: true, label: '' });
    }
    items.push({
      label: `View ${whose}${zone === 'command' ? 'command zone' : zone} (${list.length})`,
      action: () => ui.openModal({ kind: 'zone', zone, zoneOwnerId: pid }),
    });
    if (zone === 'graveyard' && isMe && list.length > 0) {
      items.push({ sep: true, label: '' });
      items.push({
        label: 'Exile all',
        action: () => {
          for (const c of piles.gy) actions.moveCard(c.guid, { zone: 'exile' });
        },
      });
      items.push({
        label: 'Shuffle into library',
        action: () => {
          for (const c of piles.gy) actions.moveCard(c.guid, { zone: 'library', libPos: 'top' });
          actions.shuffleLibrary();
        },
      });
    }
    ui.openCtxMenu({ x: e.clientX, y: e.clientY, items });
  };

  const libraryMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const ui = useUI.getState();
    if (!isMe) {
      // Library order is published, so a peer's deck has the same reach as
      // their graveyard. Reordering stays with the owner: only their client
      // holds the authoritative array, so a shuffle from here wouldn't stick.
      ui.openCtxMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            label: `Search ${player.name}'s library`,
            action: () => ui.openModal({ kind: 'search', ownerId: pid }),
          },
          {
            label: 'Mill  (M on hover)',
            children: [
              ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({
                label: `Mill ${n} card${n > 1 ? 's' : ''}`,
                action: () => actions.millTheirCards(pid, n),
              })),
              {
                label: 'Mill X cards…',
                action: () => {
                  const n = Number(prompt(`Mill how many of ${player.name}'s cards?`, '12'));
                  if (n > 0) actions.millTheirCards(pid, n);
                },
              },
            ],
          },
        ],
      });
      return;
    }
    ui.openCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: 'Draw 1  (D)', action: () => actions.drawCards(1) },
        { label: 'Shuffle', action: () => actions.shuffleLibrary() },
        { sep: true, label: '' },
        { label: 'Scry / look at top…', action: () => {
            const n = Number(prompt('Look at how many cards?', '3'));
            if (n > 0) ui.openModal({ kind: 'peek', count: n, mode: 'scry' });
          } },
        { label: 'Search library', action: () => ui.openModal({ kind: 'search' }) },
        {
          label: 'Mill  (M)',
          children: [
            ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({
              label: `Mill ${n} card${n > 1 ? 's' : ''}`,
              action: () => actions.millCards(n),
            })),
            {
              label: 'Mill X cards…',
              action: () => {
                const n = Number(prompt('Mill how many cards?', '12'));
                if (n > 0) actions.millCards(n);
              },
            },
          ],
        },
        { sep: true, label: '' },
        { label: state.topRevealed ? 'Stop playing with top revealed' : 'Play with top revealed',
          action: () => actions.setTopRevealed(!state.topRevealed) },
      ],
    });
  };

  /**
   * Teaching mode: this player opened their hand to the table, so anyone may
   * act on it. Every move below routes to THEIR zones automatically — moveCard
   * resolves the destination from the card's owner, not from who clicked.
   */
  const canActOnHand = !isMe && !!state.showHandToTable;

  const revealedHandMenu = (guid: string) => (e: React.MouseEvent) => {
    e.preventDefault();
    useUI.getState().openCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: `Play for ${player.name}`,
          // Slots into the OWNER's rows — lands by their edge, spells centered.
          action: () => actions.moveCard(guid, { zone: 'battlefield', ...actions.autoPlayPosition(guid) }),
        },
        { sep: true, label: '' },
        { label: 'Discard', action: () => actions.moveCard(guid, { zone: 'graveyard' }) },
        { label: 'Exile', action: () => actions.moveCard(guid, { zone: 'exile' }) },
        { label: 'To library (top)', action: () => actions.moveCard(guid, { zone: 'library', libPos: 'top' }) },
        { label: 'To library (bottom)', action: () => actions.moveCard(guid, { zone: 'library', libPos: 'bottom' }) },
      ],
    });
  };

  const lifeAdjust = (delta: number) => actions.setLife(pid, state.life + delta);

  /** Seat recovery: take this seat over, or hand someone a link that does. */
  const seatMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const code = session?.roomCode;
    if (!code) return;
    const copyLink = () => {
      void navigator.clipboard?.writeText(takeOverLink(code, pid));
      useGame.getState().appendLog({
        kind: 'zone',
        text: isMe
          ? 'Copied your seat link — open it on another device to continue there'
          : `Copied ${player.name}'s seat link — send it to them to pick up where they left off`,
        ts: Date.now(),
      });
    };
    useUI.getState().openCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: isMe
        ? [{ label: 'Copy my seat link (continue on another device)', action: copyLink }]
        : [
            { label: `Copy ${player.name}'s seat link (to send them)`, action: copyLink },
            {
              label: `Take over ${player.name}'s seat`,
              action: () =>
                void takeOverSeat(code, pid).catch((err) =>
                  useGame.getState().appendLog({ kind: 'zone', text: `Take over failed: ${err.message ?? err}`, ts: Date.now() })
                ),
            },
          ],
    });
  };

  // Client-only: fold the tray down to a stat line so it stops hiding the
  // battlefield. Piles aren't drop targets while collapsed — expand to drop.
  // Phones start collapsed: an expanded tray buries half the hand strip.
  const [collapsed, setCollapsed] = useState(
    () => window.matchMedia('(max-width: 700px)').matches
  );
  // Client-only too: fold a big revealed hand (20 cards!) down to one chip.
  const [revealCollapsed, setRevealCollapsed] = useState(false);

  if (collapsed) {
    return (
      <div
        className={`hud collapsed pos-${edge}${room?.turnPlayerId === pid ? ' turn' : ''}`}
        title="Tap to expand player tray"
        onClick={() => setCollapsed(false)}
        onContextMenu={seatMenu}
      >
        <button className="hud-collapse" title="Expand player tray" onClick={() => setCollapsed(false)}>
          ▸
        </button>
        <div className="hud-mini">
          <span className={`presence ${presenceClass}`} title={presenceTitle}>
            <LinkIcon slashed={presenceClass !== 'connected'} size={12} />
          </span>
          <span className="player-chip" style={{ background: paletteColor(state.color, player.seat).hex }} />
          <b>{player.name}</b>
          {room?.turnPlayerId === pid && <span className="turn-badge">▶ turn</span>}
          <span className="mini-stat" title="life">
            ♥ {state.life}
            {lifeDelta != null && <span className={`life-delta-inline ${deltaClass(lifeDelta)}`}> {fmtDelta(lifeDelta)}</span>}
          </span>
          <span className="mini-stat" title="cards in hand">✋ {handCount}</span>
          <span className="mini-stat" title="cards in library">🂠 {libraryCount}</span>
        </div>
      </div>
    );
  }

  return (
    <div className={`hud pos-${edge}${room?.turnPlayerId === pid ? ' turn' : ''}`}>
      <button className="hud-collapse" title="Collapse player tray" onClick={() => setCollapsed(true)}>
        ▾
      </button>
      {/* Full-width header row: a long name overlays the piles' column instead
          of stretching a dead-space column of its own. */}
      <div className="name" title="Tap to collapse player tray" onClick={() => setCollapsed(true)} onContextMenu={seatMenu}>
        <span className={`presence ${presenceClass}`} title={presenceTitle}>
          <LinkIcon slashed={presenceClass !== 'connected'} size={12} />
        </span>
        <span
          className="player-chip"
          title={`${player.name}'s color — their playmat and card rings`}
          style={{ background: paletteColor(state.color, player.seat).hex }}
        />
        <span className="name-text">
          {player.name} {isMe && <span style={{ color: 'var(--ink-dim)' }}>(you)</span>}
        </span>
        {room?.turnPlayerId === pid && (
          <span className="turn-badge" title={isMe ? 'Your turn' : `${player.name}'s turn`}>
            ▶ turn
          </span>
        )}
        <button
          className="small seat-menu"
          title={isMe ? 'Seat link' : 'Seat recovery: take over or send a link'}
          onClick={seatMenu}
        >
          ⋯
        </button>
      </div>
      <div className="hud-body">
        <div className="who">
          <div className="life">
            <div className="stack">
              <button className="small" onClick={() => lifeAdjust(-1)}>−1</button>
              <button className="small" onClick={() => lifeAdjust(-5)}>−5</button>
            </div>
            <div
              className="total"
              title="Click to set exactly"
              onClick={() => {
                const v = Number(prompt(`${player.name}'s life:`, String(state.life)));
                if (Number.isFinite(v)) actions.setLife(pid, v);
              }}
            >
              {state.life}
              {lifeDelta != null && (
                <span key={lifeDelta} className={`life-delta ${deltaClass(lifeDelta)}`}>{fmtDelta(lifeDelta)}</span>
              )}
            </div>
            <div className="stack">
              <button className="small" onClick={() => lifeAdjust(1)}>+1</button>
              <button className="small" onClick={() => lifeAdjust(5)}>+5</button>
            </div>
          </div>
          <div className="pcounters">
            {/* Standard counters first, then whatever custom ones this player has. */}
            {[...PLAYER_COUNTERS, ...Object.keys(state.counters).filter((n) => !PLAYER_COUNTERS.includes(n))].map(
              (name) => {
                const v = state.counters[name] ?? 0;
                if (!v && name !== 'poison') return null;
                const symbol =
                  name === 'poison' ? '☠' : name === 'energy' ? '⚡' : name === 'experience' ? '★' : '◆';
                return (
                  <span
                    key={name}
                    className="pcounter"
                    title={`${name}: click +1, right-click −1`}
                    onClick={() => actions.setPlayerCounter(pid, name, v + 1)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      actions.setPlayerCounter(pid, name, v - 1);
                    }}
                  >
                    {symbol} {v}
                  </span>
                );
              }
            )}
            <span
              className="pcounter"
              title="Add a counter (energy, experience, or your own)"
              onClick={(e) => {
                e.preventDefault();
                useUI.getState().openCtxMenu({
                  x: e.clientX, y: e.clientY,
                  items: [
                    ...PLAYER_COUNTERS.map((name) => ({
                      label: `+1 ${name}`,
                      action: () => actions.setPlayerCounter(pid, name, (state.counters[name] ?? 0) + 1),
                    })),
                    { sep: true, label: '' },
                    {
                      label: '+1 custom…',
                      action: () => {
                        const name = prompt('Counter name (e.g. rad, monarch, storm):')?.trim();
                        if (name) actions.setPlayerCounter(pid, name, (state.counters[name] ?? 0) + 1);
                      },
                    },
                  ],
                });
              }}
            >
              +
            </span>
          </div>
          {enemyCommanders.length > 0 && (
            <div className="cmdr-dmg">
              {enemyCommanders.map((cmdr) => {
                const dmg = state.commanderDamage[cmdr.guid] ?? 0;
                const label = cmdr.sf?.name?.split(',')[0] ?? 'Commander';
                return (
                  <div key={cmdr.guid} className="row" title={`Commander damage from ${cmdr.sf?.name} (ticks life too)`}>
                    <button className="small" onClick={() => actions.dealCommanderDamage(pid, cmdr.guid, -1)}>−</button>
                    <span style={{ minWidth: 18, textAlign: 'center', fontWeight: dmg >= 21 ? 'bold' : undefined, color: dmg >= 21 ? 'var(--danger)' : undefined }}>{dmg}</span>
                    <button className="small" onClick={() => actions.dealCommanderDamage(pid, cmdr.guid, 1)}>+</button>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 90 }}>{label}</span>
                  </div>
                );
              })}
            </div>
          )}
          {piles.revealed.length > 0 && revealCollapsed && (
            <button
              className="small revealed-collapsed"
              onClick={() => setRevealCollapsed(false)}
              title="Show the revealed cards"
            >
              ▸ {piles.revealed.length} revealed
            </button>
          )}
          {piles.revealed.length > 0 && !revealCollapsed && (
            <div
              className={`revealed-strip${canActOnHand ? ' actionable' : ''}`}
              title={
                canActOnHand
                  ? `${player.name} is showing their hand — right-click a card to act on it`
                  : 'Revealed from hand'
              }
            >
              <button className="small rev-collapse" onClick={() => setRevealCollapsed(true)} title="Collapse the revealed cards">
                ▾
              </button>
              {piles.revealed.map((c) => {
                const p = pool[c.guid];
                return (
                  <div
                    key={c.guid}
                    className="rev-card"
                    onContextMenu={canActOnHand ? revealedHandMenu(c.guid) : undefined}
                    onMouseEnter={() => p && useUI.getState().setHover({ pool: p, rotIndex: 0 })}
                    onMouseLeave={() => useUI.getState().setHover(null)}
                  >
                    <CardView pool={p} />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="piles">
          <div
            className="pile"
            data-drop={`library:${pid}`}
            title={
              isMe
                ? 'Click: draw · drag top card out · right-click: library actions'
                : `${player.name}'s library — click to search · drag top card out`
            }
            onClick={pileDrag.guardClick(() =>
              isMe
                ? actions.drawCards(1)
                : useUI.getState().openModal({ kind: 'search', ownerId: pid })
            )}
            onContextMenu={libraryMenu}
            onPointerDown={
              libraryCount > 0
                ? pileDrag.start(topRevealedPool ? { pool: topRevealedPool } : {}, dropFromLibrary)
                : undefined
            }
            onPointerMove={pileDrag.move}
            onPointerUp={pileDrag.end}
            onPointerCancel={pileDrag.cancel}
            onMouseEnter={() =>
              topRevealedPool && useUI.getState().setHover({ pool: topRevealedPool, rotIndex: 0 })
            }
            onMouseLeave={() => useUI.getState().setHover(null)}
          >
            {libraryCount > 0 && <CardView pool={topRevealedPool} ownerId={pid} />}
            <span className="pile-count">{libraryCount}</span>
            <span className="pile-label">library</span>
          </div>

          <div
            className="pile"
            data-drop={`graveyard:${pid}`}
            onContextMenu={pileMenu('graveyard')}
            onClick={pileDrag.guardClick(() =>
              useUI.getState().openModal({ kind: 'zone', zone: 'graveyard', zoneOwnerId: pid })
            )}
            title="Graveyard (click to expand · drag top card out)"
            onPointerDown={
              piles.gy[0]
                ? pileDrag.start(
                    { pool: pool[piles.gy[0].guid], rotIndex: piles.gy[0].rotIndex },
                    dropFromPileCard(piles.gy[0].guid)
                  )
                : undefined
            }
            onPointerMove={pileDrag.move}
            onPointerUp={pileDrag.end}
            onPointerCancel={pileDrag.cancel}
            onMouseEnter={() =>
              piles.gy[0] && pool[piles.gy[0].guid] &&
              useUI.getState().setHover({ pool: pool[piles.gy[0].guid], rotIndex: piles.gy[0].rotIndex })
            }
            onMouseLeave={() => useUI.getState().setHover(null)}
          >
            {piles.gy[0] && <CardView pool={pool[piles.gy[0].guid]} rotIndex={piles.gy[0].rotIndex} />}
            <span className="pile-count">{piles.gy.length}</span>
            <span className="pile-label">grave</span>
          </div>

          <div
            className="pile"
            data-drop={`exile:${pid}`}
            onContextMenu={pileMenu('exile')}
            onClick={pileDrag.guardClick(() =>
              useUI.getState().openModal({ kind: 'zone', zone: 'exile', zoneOwnerId: pid })
            )}
            title="Exile (click to expand · drag top card out)"
            onPointerDown={
              piles.exile[0]
                ? pileDrag.start(
                    { pool: pool[piles.exile[0].guid], rotIndex: piles.exile[0].rotIndex },
                    dropFromPileCard(piles.exile[0].guid)
                  )
                : undefined
            }
            onPointerMove={pileDrag.move}
            onPointerUp={pileDrag.end}
            onPointerCancel={pileDrag.cancel}
            onMouseEnter={() =>
              piles.exile[0] && pool[piles.exile[0].guid] &&
              useUI.getState().setHover({ pool: pool[piles.exile[0].guid], rotIndex: piles.exile[0].rotIndex })
            }
            onMouseLeave={() => useUI.getState().setHover(null)}
          >
            {piles.exile[0] && <CardView pool={pool[piles.exile[0].guid]} rotIndex={piles.exile[0].rotIndex} />}
            <span className="pile-count">{piles.exile.length}</span>
            <span className="pile-label">exile</span>
          </div>

          <div
            className="pile"
            data-drop={`command:${pid}`}
            onContextMenu={pileMenu('command')}
            onClick={pileDrag.guardClick(() =>
              useUI.getState().openModal({ kind: 'zone', zone: 'command', zoneOwnerId: pid })
            )}
            title="Command zone (drag commander to battlefield to cast)"
            onPointerDown={
              piles.command[0]
                ? pileDrag.start({ pool: pool[piles.command[0].guid] }, dropFromPileCard(piles.command[0].guid))
                : undefined
            }
            onPointerMove={pileDrag.move}
            onPointerUp={pileDrag.end}
            onPointerCancel={pileDrag.cancel}
            onMouseEnter={() =>
              piles.command[0] && pool[piles.command[0].guid] &&
              useUI.getState().setHover({ pool: pool[piles.command[0].guid], rotIndex: 0 })
            }
            onMouseLeave={() => useUI.getState().setHover(null)}
          >
            {piles.command[0] && <CardView pool={pool[piles.command[0].guid]} />}
            {(piles.command[0]?.counters['tax'] ?? 0) > 0 && (
              <span className="pile-tax" title="Commander tax: extra mana to cast it from the command zone">
                tax +{piles.command[0].counters['tax'] * 2}
              </span>
            )}
            <span className="pile-count">{piles.command.length}</span>
            <span className="pile-label">command</span>
          </div>

          <div className="pile" data-drop={`hand:${pid}`} title={`${player.name}'s hand · right-click: reveal`}
            onContextMenu={(e) => {
              e.preventDefault();
              const open = !!state.showHandToTable;
              useUI.getState().openCtxMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  ...(isMe || open
                    ? [{ label: `Search ${isMe ? 'my' : `${player.name}'s`} hand…`, action: () => useUI.getState().openModal({ kind: 'hand', ownerId: pid }) }]
                    : []),
                  ...(piles.revealed.length > 0
                    ? [{ label: revealCollapsed ? 'Expand revealed-hand preview' : 'Collapse revealed-hand preview', action: () => setRevealCollapsed((v) => !v) }]
                    : []),
                  ...(isMe
                    ? []
                    : [{ label: `Peek at ${player.name}'s hand (only you see it)`, action: () => actions.peekHand(pid) }]),
                  {
                    label: open
                      ? `Stop revealing ${isMe ? 'my' : `${player.name}'s`} hand`
                      : `Reveal ${isMe ? 'my' : `${player.name}'s`} hand to the table (stays open)`,
                    action: () => actions.setHandOpen(pid, !open),
                  },
                ],
              });
            }}
            style={{ borderStyle: 'solid' }}>
            {/* Card first, like the other piles: count + label paint over it. */}
            {handCount > 0 ? (
              <CardView ownerId={pid} />
            ) : (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 26, color: 'var(--ink-dim)' }}>🂠</div>
            )}
            <span className="pile-count">{handCount}</span>
            <span className="pile-label">hand</span>
          </div>
        </div>
      </div>
      {pileDrag.ghost &&
        // Portal: the ghost is position:fixed, but a transformed ancestor
        // (.hud.pos-top's translateX) would become its containing block and
        // offset it by the tray's position. From <body> it tracks the pointer.
        createPortal(
          <DragGhost
            pool={pileDrag.ghost.pool}
            ownerId={pid}
            rotIndex={pileDrag.ghost.rotIndex ?? 0}
            faceDown={!pileDrag.ghost.pool}
            x={pileDrag.ghost.x}
            y={pileDrag.ghost.y}
          />,
          document.body
        )}
    </div>
  );
}
