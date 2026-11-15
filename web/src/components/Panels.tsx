import { useEffect, useRef, useState } from 'react';
import { useGame } from '../store';
import { useUI } from '../uiStore';
import { faceAt, effectivePT, peekStateAt, zRotation } from '../cards';
import { CardView } from './CardView';

/** Big readable card preview (README: hover → expanded card). Corner-pinned
 * with a small delay so it never chases or blocks the pointer. */
export function HoverPreview() {
  const hover = useUI((s) => s.hover);
  const dragging = useUI((s) => s.dragging);
  const enabled = useGame((s) => s.prefs.hoverPreview);
  const peek = useUI((s) => s.peek);
  const [shown, setShown] = useState<typeof hover>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!hover || dragging) {
      setShown(null);
      return;
    }
    timer.current = setTimeout(() => setShown(hover), 280);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [hover, dragging]);

  if (!shown || !enabled) return null;
  // A peekable view (hand, opening hand) follows the card's local flip state.
  const rotIndex =
    shown.peekable && shown.pool.sf
      ? peekStateAt(shown.pool, shown.rotIndex, peek[shown.pool.guid] ?? 0).rotIndex
      : shown.rotIndex;
  const face = shown.pool.sf ? faceAt(shown.pool, rotIndex) : null;
  const sideways = Math.abs(zRotation(shown.pool, rotIndex)) % 180 === 90;
  const pt = effectivePT(face, shown.counters ?? {});
  const hasCounterDelta = shown.counters && ((shown.counters['+1/+1'] ?? 0) || (shown.counters['-1/-1'] ?? 0));
  return (
    <div
      className={`hover-preview${sideways ? ' sideways' : ''}${shown.modalSide ? ` over-modal ${shown.modalSide}` : ''}`}
    >
      <CardView pool={shown.pool} rotIndex={rotIndex} large />
      {pt && hasCounterDelta ? <div className="oracle">Effective P/T: {pt.p}/{pt.t}</div> : null}
    </div>
  );
}

export function LogPanel({ onClose }: { onClose: () => void }) {
  const log = useGame((s) => s.log);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [log.length]);
  return (
    <div className="side-panel">
      <header>
        Event log
        <button className="small" onClick={onClose}>×</button>
      </header>
      <div className="log-list" ref={listRef}>
        {log.map((entry, i) => (
          <div key={i} className={entry.kind}>
            <time>
              {new Date(entry.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </time>
            {entry.text}
          </div>
        ))}
        {log.length === 0 && <div style={{ color: 'var(--ink-dim)' }}>Nothing yet.</div>}
      </div>
    </div>
  );
}

/**
 * "X passed the turn to you" — shown only on the recipient's client. The
 * room subject's seq tracks who published it, which is how a pass TO me is
 * told apart from me taking the turn myself (and a stale marker on rejoin:
 * the previous holder starts as null there, which skips the toast).
 */
export function TurnToast() {
  const turnPlayerId = useGame((s) => s.room?.turnPlayerId ?? null);
  const roomBy = useGame((s) => s.seqs['room']?.by);
  const me = useGame((s) => s.session?.playerId);
  const players = useGame((s) => s.players);
  const [msg, setMsg] = useState<string | null>(null);
  const prevHolder = useRef<string | null>(null);

  useEffect(() => {
    const prev = prevHolder.current;
    prevHolder.current = turnPlayerId;
    if (!me || turnPlayerId !== me || prev === me || prev === null) return;
    if (!roomBy || roomBy === me) return;
    const passer = players.find((p) => p.playerId === roomBy)?.name ?? 'Someone';
    setMsg(`${passer} passed the turn to you`);
    const t = setTimeout(() => setMsg(null), 4000);
    return () => clearTimeout(t);
  }, [turnPlayerId]);

  if (!msg) return null;
  return (
    <div className="turn-toast">
      <span className="turn-badge">▶ your turn</span> {msg}
    </div>
  );
}

/** Animated die/coin result — driven by log events so every client sees it. */
export function DiceOverlay() {
  const log = useGame((s) => s.log);
  const lastRoll = useUI((s) => s.lastRoll);
  const seenTs = useRef(0);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const tail = log[log.length - 1];
    if (!tail || (tail.kind !== 'roll' && tail.kind !== 'coin')) return;
    if (tail.ts <= seenTs.current || Date.now() - tail.ts > 5000) return;
    seenTs.current = tail.ts;
    useUI.getState().showRoll({ die: tail.die, result: tail.result ?? '?', text: tail.text });
  }, [log]);

  useEffect(() => {
    if (!lastRoll) return;
    setVisible(true);
    const t = setTimeout(() => setVisible(false), 2600);
    return () => clearTimeout(t);
  }, [lastRoll?.key]);

  if (!visible || !lastRoll) return null;
  const isCoin = lastRoll.die === undefined;
  return (
    <div className="dice-overlay" key={lastRoll.key}>
      <div className={`die${isCoin ? ' coin' : ''}`}>{isCoin ? (lastRoll.result === 'heads' ? 'HEADS' : 'TAILS') : lastRoll.result}</div>
      <div className="die-caption">{lastRoll.text}</div>
    </div>
  );
}
