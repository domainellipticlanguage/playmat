import { Achievements } from './Achievements';
import { useEffect, useRef, useState } from 'react';
import { inDeck, newGuid, type ZoneName } from '@playmat/shared';
import { useGame } from '../store';
import { useUI, type CtxMenuItem } from '../uiStore';
import * as actions from '../actions';
import { stopSession } from '../connection';
import { persisted } from '../session';
import { backToEvent, reportFromTable } from '../draft';
import { Battlefield } from './Battlefield';
import { Hand } from './Hand';
import { PlayerHud } from './PlayerHud';
import { ModalHost } from './Modals';
import { ContextMenuHost } from './ContextMenu';
import { voteMenuItem } from './TableDie';
import { DiceOverlay, HoverPreview, LogPanel, TurnToast } from './Panels';
import { realismModeItems, snackItems, tableCoin, tableRoll } from '../realism/menu';
import { useRealism } from '../realism/sync';
import { TABLE, liveView, screenToWorld } from '../view';

function centerDropSpot() {
  const w = screenToWorld(liveView.current, window.innerWidth / 2, window.innerHeight / 2);
  return { x: Math.min(Math.max(w.x, 100), TABLE - 100), y: Math.min(Math.max(w.y, 100), TABLE - 100) };
}

export function Table() {
  const session = useGame((s) => s.session);
  const players = useGame((s) => s.players);
  const synced = useGame((s) => s.synced);
  const room = useGame((s) => s.room);
  const pool = useGame((s) => s.pool);
  const realismOn = useRealism((s) => s.mode !== 'off' && !s.unavailable);
  const realismHidden = useGame((s) => s.prefs.hideRealism);
  const [showLog, setShowLog] = useState(false);
  const [copied, setCopied] = useState(false);

  const me = session?.playerId;
  const spectator = session?.seat === null;
  const iHaveDeck = Object.values(pool).some((p) => p.ownerId === me && inDeck(p));

  // Keyboard shortcuts. Where it makes sense they're HOVER-TARGETED: the key
  // acts on what's under the cursor (M mills the library you're pointing at,
  // P plays the hand card you're pointing at), falling back to your own stuff.
  useEffect(() => {
    const mouse = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const onMove = (e: PointerEvent) => {
      mouse.x = e.clientX;
      mouse.y = e.clientY;
    };
    let typed = { guid: '', text: '', ts: 0 };
    const under = (selector: string) =>
      (document.elementFromPoint(mouse.x, mouse.y)?.closest(selector) ?? null) as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (useUI.getState().modal.kind !== 'none') return;
      if (spectator) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault();
        if (e.shiftKey) actions.redoLast();
        else actions.undoLast();
        return;
      }
      if (mod && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        actions.redoLast();
        return;
      }
      // Single-letter shortcuts must not shadow browser combos (⌘D etc.).
      if (mod || e.altKey) return;
      // A die under the cursor takes +/−, a typed number, and Delete.
      const dieGuid = under('[data-die]')?.dataset.guid;
      const die = dieGuid ? useGame.getState().cards[dieGuid]?.die : undefined;
      if (dieGuid && die) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          actions.removeDice([dieGuid]);
          return;
        }
        if (die.kind === 'die') {
          if (e.key === '+' || e.key === '=') return actions.bumpDie(dieGuid, 1);
          if (e.key === '-' || e.key === '_') return actions.bumpDie(dieGuid, -1);
          if (/^\d$/.test(e.key)) {
            // Digits typed in quick succession build one number: 1, 2 → 12.
            const now = Date.now();
            const more = typed.guid === dieGuid && now - typed.ts < 1200 && typed.text.length < 4;
            typed = { guid: dieGuid, text: (more ? typed.text : '') + e.key, ts: now };
            return actions.setDie(dieGuid, { value: Number(typed.text) });
          }
        }
      }
      if (e.key === 'd' || e.key === 'D') actions.drawCards(1);
      else if (e.key === 'm' || e.key === 'M') {
        // Hovering a peer's library mills THEM (mill decks: point and M-M-M).
        const drop = under('[data-drop]')?.dataset.drop?.split(':') ?? [];
        const myId = useGame.getState().session?.playerId;
        actions.millCards(1, drop[0] === 'library' && drop[1] ? drop[1] : myId);
      } else if (e.key === 'p' || e.key === 'P') {
        const guid = under('[data-guid]')?.dataset.guid;
        const c = guid ? useGame.getState().cards[guid] : undefined;
        if (guid && c?.zone === 'hand' && c.ownerId === useGame.getState().session?.playerId) {
          const at = actions.autoPlayPosition(guid, e.shiftKey);
          actions.playFromHand(guid, at.x, at.y, e.shiftKey);
        }
      } else if (e.key === 'g' || e.key === 'G') {
        // Hovered card to its owner's graveyard — the whole selection if the
        // hovered card is part of it.
        const guid = under('[data-guid]')?.dataset.guid;
        const st = useGame.getState();
        const c = guid ? st.cards[guid] : undefined;
        if (!guid || !c || c.die || c.zone === 'graveyard') return;
        const guids = st.selection.includes(guid) ? st.selection : [guid];
        const moving = guids.filter((g) => st.cards[g] && !st.cards[g].die && st.cards[g].zone !== 'graveyard');
        actions.withUndo(moving.length > 1 ? `move ${moving.length} cards` : 'to graveyard', () => {
          for (const g of moving) actions.moveCard(g, { zone: 'graveyard' });
        });
        if (moving.length > 1) st.setSelection([]);
      } else if (e.key === 'u' || e.key === 'U') actions.untapAll();
      else if (e.key === 't' || e.key === 'T') {
        const sel = useGame.getState().selection;
        if (sel.length) {
          const first = useGame.getState().cards[sel[0]];
          actions.tapCards(sel, !(first?.tapped ?? false));
        }
      } else if (e.key === 'Escape') useGame.getState().setSelection([]);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('keydown', onKey);
    };
  }, [spectator]);

  // Clicking a button leaves it focused, and the browser then treats a later
  // Space/Enter as pressing it again — so Space (the pan quasimode) could
  // draw a card via a focused "Draw" button. Drop button focus once the
  // click has landed; keyboard (Tab) focus is untouched.
  useEffect(() => {
    const blurButtons = () => {
      const el = document.activeElement;
      if (el instanceof HTMLButtonElement) el.blur();
    };
    window.addEventListener('pointerup', blurButtons);
    return () => window.removeEventListener('pointerup', blurButtons);
  }, []);

  // Light the pile under a live drag, matching the hand strip's confirmation.
  // The dragging component holds pointer capture, so piles never get their own
  // pointer events — track at window level and toggle the class straight on
  // the DOM (no re-renders at pointer rate).
  const dragging = useUI((s) => s.dragging);
  useEffect(() => {
    if (!dragging) return;
    let lit: HTMLElement | null = null;
    const relight = (el: HTMLElement | null) => {
      if (el === lit) return;
      lit?.classList.remove('droptarget');
      lit = el;
      lit?.classList.add('droptarget');
    };
    const onMove = (e: PointerEvent) => {
      let el = (document
        .elementFromPoint(e.clientX, e.clientY)
        ?.closest('.pile[data-drop]') ?? null) as HTMLElement | null;
      if (el && dragging !== 'pile') {
        // Only promise drops that will land: someone else's pile refuses.
        const [zone, zoneOwnerId] = el.dataset.drop!.split(':');
        if (!actions.canPlaceIn(dragging, zone as ZoneName, zoneOwnerId || undefined)) el = null;
      }
      relight(el);
    };
    window.addEventListener('pointermove', onMove);
    return () => {
      window.removeEventListener('pointermove', onMove);
      relight(null);
    };
  }, [dragging]);

  // Fresh arrival with no deck: open the deck picker for them. Gated on the
  // snapshot so a returning player (whose pool just hasn't loaded yet) isn't
  // flashed a picker they don't need; the ref makes it once per visit, so
  // closing it without choosing isn't nagged.
  const autoOpenedPicker = useRef(false);
  useEffect(() => {
    if (!synced || spectator || iHaveDeck || autoOpenedPicker.current) return;
    if (useUI.getState().modal.kind !== 'none') return;
    autoOpenedPicker.current = true;
    // A tournament match table: the deck I registered at the draft is the
    // deck — choose it for me (draft games play at 20 life).
    const link = session && persisted.matchLink(session.roomCode);
    if (link?.deck?.length) {
      const me = session!.playerId;
      actions.importDeck(link.deck.map((c) => ({ ...c, guid: newGuid(), ownerId: me })), { startingLife: 20 });
      persisted.setMatchLink(session!.roomCode, { ...link, deck: undefined });
      return;
    }
    useUI.getState().openModal({ kind: 'import' });
  }, [synced, spectator, iHaveDeck]);
  const matchLink = session ? persisted.matchLink(session.roomCode) : undefined;

  if (!session) return null;

  const copyInvite = () => {
    void navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${session.roomCode}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  /**
   * Navigate home to the lobby. Pushes a history entry, so the browser's back
   * arrow returns to the table — the session stays saved for the return trip.
   */
  const goHome = () => {
    stopSession();
    useGame.getState().setSession(null);
    history.pushState(null, '', location.pathname);
  };

  /** Leave for real: also forget the saved session, so back won't auto-rejoin. */
  const leaveTable = () => {
    persisted.patch({ lastSession: undefined });
    goHome();
  };

  const ui = useUI.getState();

  /** Open a topbar dropdown, anchored under the button that was clicked. */
  const dropdown =
    (items: NonNullable<Parameters<typeof ui.openCtxMenu>[0]>['items']) => (e: React.MouseEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      ui.openCtxMenu({ x: r.left, y: r.bottom + 6, items });
    };

  const sep = { sep: true, label: '' };
  const tokenItem = {
    label: 'Create token…',
    action: () => ui.openModal({ kind: 'tokens', at: centerDropSpot() }),
  };
  const diceItems = [
    { label: 'Roll a d6', action: () => tableRoll(6) },
    { label: 'Roll a d10', action: () => tableRoll(10) },
    { label: 'Roll a d20', action: () => tableRoll(20) },
    {
      label: 'Roll a dN…',
      action: () => {
        const n = Number(prompt('Roll a die with how many sides?', '10'));
        if (n > 1) tableRoll(n);
      },
    },
    { label: 'Flip a coin', action: tableCoin },
  ];
  const gameItems: CtxMenuItem[] = [
    { label: 'Mulligan — hand back, draw 7', action: () => actions.mulligan() },
    sep,
    voteMenuItem(),
    ...(actions.hiddenBallotCount() > 0
      ? [{ label: `Reveal all face-down ballots (${actions.hiddenBallotCount()})`, action: () => actions.revealBallots() }]
      : []),
    sep,
    { label: iHaveDeck ? 'Change deck…' : 'Choose deck…', action: () => ui.openModal({ kind: 'import' }) },
    ...realismModeItems(),
    sep,
    {
      label: 'New game…',
      action: () =>
        ui.openModal({
          kind: 'confirm',
          title: 'New game?',
          body: 'Every card returns to its owner’s library and everyone shuffles up. Life totals reset.',
          onConfirm: () => actions.resetGame(),
        }),
    },
  ];
  // Tournament table: the match ends here, and the result goes back to the
  // event (the session switches over and reports it).
  const match = matchLink?.match;
  if (matchLink && match?.b) {
    const report = (mine: number, theirs: number, draws = 0) => () =>
      void reportFromTable(matchLink.eventCode, match, mine, theirs, draws);
    gameItems.push(sep, {
      label: 'Match over — report result',
      children: [
        { label: 'I won 2–0', action: report(2, 0) },
        { label: 'I won 2–1', action: report(2, 1) },
        { label: 'I lost 1–2', action: report(1, 2) },
        { label: 'I lost 0–2', action: report(0, 2) },
        { label: 'Draw 1–1', action: report(1, 1) },
        { label: 'I won 1–0 (out of time)', action: report(1, 0) },
        { label: 'I lost 0–1 (out of time)', action: report(0, 1) },
      ],
    });
  }

  return (
    <div className={spectator ? 'table-root spectating' : 'table-root'}>
      <div className="topbar">
        <div className="room-info">
          <img
            src="/favicon.svg"
            alt="Playmat"
            className="home-logo"
            title="Back to lobby"
            onClick={goHome}
          />
          <span className="code" title="Click to copy invite link" onClick={copyInvite}>
            {session.roomCode} {copied && <span style={{ fontSize: 11 }}>copied!</span>}
          </span>
          {matchLink && (
            <button
              className="small"
              title="Back to the draft event (report your result there)"
              onClick={() => void backToEvent(matchLink.eventCode)}
            >
              ← {matchLink.label}
            </button>
          )}
          {(room?.turn ?? 0) > 0 && (
            <span
              className="turn-count"
              title={`Turn ${room!.turn} — ${players.find((p) => p.playerId === room?.turnPlayerId)?.name ?? 'unclaimed'}`}
            >
              Turn {room!.turn}
            </span>
          )}
          {spectator && (
            <span
              className="status"
              style={{ color: 'var(--warn)' }}
              title="To play a seat (e.g. someone who dropped), use ⋯ on their tray → Take over"
            >
              spectating
            </span>
          )}
        </div>
        {!spectator && (
          <>
            {!iHaveDeck && (
              <button className="small primary" onClick={() => ui.openModal({ kind: 'import' })}>
                Choose deck
              </button>
            )}
            <button className="small" disabled={!iHaveDeck} onClick={() => actions.drawCards(1)} title="Draw (D)">
              Draw
            </button>
            <button className="small" disabled={!iHaveDeck} onClick={() => actions.untapAll()} title="Untap all (U)">
              Untap
            </button>
            {/* Free-for-all by design: anyone may take the turn at any time.
                Taking it swaps the button to "Pass turn", which only moves
                the marker — the recipient still sees "Take turn" until they
                untap/draw themself. */}
            {room?.turnPlayerId === me && room?.turnStarted !== false ? (
              <button
                className="small"
                onClick={() => actions.passTurn()}
                title="Hand the turn to the next player (they still untap and draw themselves)"
              >
                Pass turn ▸
              </button>
            ) : (
              <button
                // Gold like the turn-holder's tray: the turn was passed to me
                // and is waiting to be taken.
                className={`small${room?.turnPlayerId === me ? ' turn-pending' : ''}`}
                onClick={() => actions.takeTurn()}
                title="Untap, upkeep, draw — claims the turn"
              >
                Take turn ▸
              </button>
            )}
            <button className="small bar-wide" onClick={() => ui.openModal({ kind: 'tokens', at: centerDropSpot() })}>
              Token
            </button>
            <button className="small bar-wide" onClick={dropdown(diceItems)}>
              🎲 Dice ▾
            </button>
            <button className="small bar-wide" onClick={dropdown(gameItems)}>
              Game ▾
            </button>
            {realismOn && !realismHidden && (
              <button
                className="small"
                title="Realism mode: things to put on the table"
                onClick={(e) => dropdown(snackItems())(e)}
              >
                🍺 ▾
              </button>
            )}
            <button
              className="small bar-narrow"
              title="Tokens, dice, and game actions"
              onClick={dropdown([tokenItem, sep, ...diceItems, sep, ...gameItems])}
            >
              ☰ More
            </button>
          </>
        )}
        <span className="spacer" />
        {realismOn && !realismHidden && <Achievements />}
        <button className="small" onClick={() => setShowLog((v) => !v)}>Log</button>
        <button className="small" onClick={() => ui.openModal({ kind: 'prefs' })} title="Preferences">⚙</button>
        <button className="small" onClick={leaveTable} title="Leave table (your seat stays reserved)">
          Leave
        </button>
      </div>
      <div className="table-main">
        <Battlefield />
        {players.map((p) => (
          <PlayerHud key={p.playerId} player={p} />
        ))}
        {!spectator && <Hand />}
        {showLog && <LogPanel onClose={() => setShowLog(false)} />}
        <HoverPreview />
        <DiceOverlay />
        <TurnToast />
      </div>
      <ModalHost />
      <ContextMenuHost />
    </div>
  );
}
