/**
 * A draft event room: setup → booster draft → deckbuilding → Swiss
 * tournament. Matches are played at ordinary tables (one room per match,
 * handed out by the event); results are reported back here.
 */
import { useEffect, useMemo, useState } from 'react';
import {
  type Color,
  type DraftCard,
  type DraftView,
  type Match,
  type PickedCard,
  type PoolCard,
  COLORS,
  MAX_DRAFT_SEATS,
  autoBuild,
  draftKey,
  isLand,
  packRemaining,
  passDirection,
  picksOf,
  queueFor,
  remainingCards,
  roundComplete,
  standings,
  suggestBasics,
  tournamentFinished,
} from '@playmat/shared';
import { useGame } from '../store';
import { stopSession } from '../connection';
import { persisted } from '../session';
import { manaSymbolUrl } from '../cards';
import * as draft from '../draft';
import { CardView } from './CardView';
import { useDraftTags } from './DraftTags';
import { LogPanel } from './Panels';

// Stable PoolCard per catalog key, so memo'd CardViews skip re-rendering.
const poolCache = new Map<string, PoolCard>();
function asPool(card: DraftCard): PoolCard {
  let p = poolCache.get(card.k);
  if (!p || p.sf !== card.sf) {
    p = { guid: card.k, ownerId: '', sf: card.sf };
    poolCache.set(card.k, p);
  }
  return p;
}

type Hover = { card: DraftCard; right: boolean } | null;
type SetHover = (h: Hover) => void;

/** Hover handlers: the preview shows on the side away from the pointer. */
const hoverProps = (card: DraftCard | undefined, setHover: SetHover) => ({
  onPointerEnter: (e: React.PointerEvent) => {
    if (card && e.pointerType === 'mouse') setHover({ card, right: e.clientX < window.innerWidth / 2 });
  },
  onPointerLeave: () => setHover(null),
});

function Preview({ hover }: { hover: Hover }) {
  if (!hover) return null;
  return (
    <div className={`hover-preview draft-preview${hover.right ? ' right' : ''}`}>
      <CardView pool={asPool(hover.card)} large />
    </div>
  );
}

function seatName(view: DraftView, id: string): string {
  return view.config.seats.find((s) => s.id === id)?.name ?? '?';
}

export function DraftEvent() {
  const session = useGame((s) => s.session);
  const players = useGame((s) => s.players);
  const synced = useGame((s) => s.synced);
  const view = draft.useDraftView();
  const [showLog, setShowLog] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hover, setHover] = useState<Hover>(null);
  const [editDeck, setEditDeck] = useState(false);

  // Every change to the draft might hand a bot a pack.
  const subjects = useGame((s) => s.draft);
  useEffect(() => draft.kickBots(), [subjects]);
  useEffect(() => () => draft.stopBots(), []);
  useEffect(() => setHover(null), [view?.round, view?.config.phase]);

  if (!session) return null;

  const copyInvite = () => {
    void navigator.clipboard.writeText(`${location.origin}${location.pathname}?room=${session.roomCode}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const goHome = () => {
    stopSession();
    useGame.getState().setSession(null);
    history.pushState(null, '', location.pathname);
  };
  const leave = () => {
    persisted.patch({ lastSession: undefined });
    goHome();
  };

  let phase: string;
  let body: React.ReactNode;
  if (!synced) {
    phase = '';
    body = <div className="draft-wait">Loading…</div>;
  } else if (!view) {
    phase = 'Setting up';
    body = <DraftSetup />;
  } else if (!view.catalogComplete) {
    phase = 'Opening packs';
    body = <div className="draft-wait">Opening packs…</div>;
  } else if (view.config.phase === 'tournament' && !editDeck) {
    phase = 'Tournament';
    body = <Tournament view={view} setHover={setHover} onEditDeck={() => setEditDeck(true)} />;
  } else if (!view.draftDone) {
    phase = `Pack ${view.round + 1} of ${view.config.rounds}`;
    body = <Drafting view={view} setHover={setHover} />;
  } else {
    phase = editDeck ? 'Sideboarding' : 'Deckbuilding';
    body = <DeckBuilder view={view} setHover={setHover} onDone={editDeck ? () => setEditDeck(false) : undefined} />;
  }

  return (
    <div className="table-root draft-root">
      <div className="topbar">
        <div className="room-info">
          <img src="/favicon.svg" alt="Playmat" className="home-logo" title="Back to lobby" onClick={goHome} />
          <span className="code" title="Click to copy invite link" onClick={copyInvite}>
            {session.roomCode} {copied && <span style={{ fontSize: 11 }}>copied!</span>}
          </span>
          <span className="draft-title">
            {view ? `${view.config.title} draft` : 'Draft'}
            {phase && <span className="subtle"> · {phase}</span>}
          </span>
          {session.seat === null && <span className="status" style={{ color: 'var(--warn)' }}>spectating</span>}
        </div>
        <span className="spacer" />
        <span className="subtle draft-roster" title={players.map((p) => p.name).join(', ')}>
          {players.length} here
        </span>
        <button className="small" onClick={() => setShowLog((v) => !v)}>Log</button>
        {view && session.seat !== null && (view.config.phase !== 'tournament' || tournamentFinished(view)) && (
          <AbandonButton finished={tournamentFinished(view)} />
        )}
        <button className="small" onClick={leave} title="Leave (your seat stays reserved)">Leave</button>
      </div>
      <div className="draft-main">{body}</div>
      {showLog && <LogPanel onClose={() => setShowLog(false)} />}
      <Preview hover={hover} />
    </div>
  );
}

function AbandonButton({ finished }: { finished: boolean }) {
  const [sure, setSure] = useState(false);
  useEffect(() => {
    if (!sure) return;
    const t = setTimeout(() => setSure(false), 3000);
    return () => clearTimeout(t);
  }, [sure]);
  return (
    <button
      className={`small${sure ? ' danger' : ''}`}
      title={finished ? 'Set up another draft in this room' : 'Throw this draft away and go back to setup (for everyone)'}
      onClick={() => (sure || finished ? draft.abandonDraft() : setSure(true))}
    >
      {finished ? 'New draft' : sure ? 'Really abandon?' : 'Abandon draft'}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function DraftSetup() {
  const players = useGame((s) => s.players);
  const session = useGame((s) => s.session);
  const [sets, setSets] = useState<draft.DraftSet[] | null>(null);
  const [setsError, setSetsError] = useState<string | null>(null);
  const [source, setSource] = useState<'set' | 'cube'>('set');
  /** Set code per pack round (index = pack number − 1). */
  const [packSets, setPackSets] = useState<string[]>([]);
  const [cubeName, setCubeName] = useState('Cube');
  const [cubeText, setCubeText] = useState(() => localStorage.getItem('playmat-cube') ?? '');
  const [seatsWanted, setSeatsWanted] = useState(8);
  const [commander, setCommander] = useState(false);
  const [packCount, setRounds] = useState(3);
  const rounds = commander ? 3 : packCount;
  const [cubePackSize, setCubePackSize] = useState(15);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    draft
      .fetchDraftSets()
      .then((list) => {
        setSets(list);
        setPackSets((cur) => (cur.length ? cur : Array(4).fill(list[0]?.code ?? '')));
      })
      .catch((err) => setSetsError(String(err.message ?? err)));
  }, []);

  const humans = players.length;
  const totalSeats = Math.max(humans, commander ? 4 : Math.min(MAX_DRAFT_SEATS, seatsWanted));
  const bots = totalSeats - humans;
  const spectator = session?.seat === null;
  const packSize = commander ? 20 : source === 'set' ? draft.SET_PACK_SIZE : cubePackSize;
  /** Changing pack 1 carries along every later pack that matched it. */
  const choosePackSet = (round: number, code: string) =>
    setPackSets((cur) => cur.map((c, i) => (i === round || (round === 0 && c === cur[0]) ? code : c)));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      let src: draft.DraftSource;
      if (source === 'set') {
        const chosen = packSets.slice(0, rounds).map((code) => sets?.find((s) => s.code === code));
        if (chosen.some((x) => !x)) throw new Error('Pick a set for every pack.');
        src = { kind: 'set', sets: chosen.map((x) => ({ code: x!.code, name: x!.name })) };
      } else {
        setStatus('Resolving the cube list via Scryfall…');
        localStorage.setItem('playmat-cube', cubeText);
        const { cards, notFound } = await draft.resolveCube(cubeText);
        if (notFound.length) setStatus(`Skipping ${notFound.length} unknown: ${notFound.slice(0, 5).join(', ')}${notFound.length > 5 ? '…' : ''}`);
        src = { kind: 'cube', name: cubeName.trim() || 'Cube', cards };
      }
      await draft.startDraft({ source: src, bots, rounds, packSize, commander, onStatus: setStatus });
    } catch (err) {
      setError(String((err as Error).message ?? err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="draft-setup">
      <section className="draft-panel">
        <h3>Drafters</h3>
        <ol className="draft-roster-list">
          {players.map((p) => (
            <li key={p.playerId}>
              {p.name}
              {p.playerId === session?.playerId && <span className="subtle"> (you)</span>}
            </li>
          ))}
          {Array.from({ length: bots }, (_, i) => (
            <li key={`bot${i}`} className="subtle">Bot {i + 1}</li>
          ))}
        </ol>
        <div className="subtle">
          Share the room code to invite up to {commander ? 4 : MAX_DRAFT_SEATS} drafters including you.
          Bots fill empty draft seats and don’t play games.
        </div>
      </section>

      <section className="draft-panel">
        <h3>Draft</h3>
        <div className="seg">
          <button className={!commander ? 'primary' : ''} onClick={() => setCommander(false)}>Swiss tournament</button>
          <button className={commander ? 'primary' : ''} onClick={() => setCommander(true)}>Commander Draft</button>
        </div>
        {commander && <span className="subtle">
          Four seats · Three 20-card packs · Pick two before passing.
          Build a 60-card deck including your commander, then play together at 40 life.
        </span>}
        {commander && humans > 4 && <div className="error">Commander Draft supports up to four players.</div>}
        <div className="seg">
          <button className={source === 'set' ? 'primary' : ''} onClick={() => setSource('set')}>Set boosters</button>
          <button className={source === 'cube' ? 'primary' : ''} onClick={() => setSource('cube')}>Cube (your own card list)</button>
        </div>
        {source === 'set' ? (
          sets ? (
            Array.from({ length: rounds }, (_, r) => (
              <label key={r} className="field">
                <span>{rounds === 1 ? 'Set' : `Pack ${r + 1}`}</span>
                <select value={packSets[r] ?? ''} onChange={(e) => choosePackSet(r, e.target.value)}>
                  {sets.map((s) => (
                    <option key={s.code} value={s.code}>
                      {s.name} ({s.code.toUpperCase()}, {s.released.slice(0, 4)}){s.unreleased ? ' · unreleased' : ''}
                    </option>
                  ))}
                </select>
                {sets.find((s) => s.code === packSets[r])?.unreleased && (
                  <span className="chip warn">This set has not been released yet and may be incomplete</span>
                )}
              </label>
            ))
          ) : (
            <span className="subtle">{setsError ?? 'Loading sets from Scryfall…'}</span>
          )
        ) : (
          <>
            <span className="subtle">
              A cube is a card pool you curate — often one copy each of favorites or powerful cards.
              Paste the list; packs are dealt from it at random.
            </span>
            <label className="field">
              <span>Name</span>
              <input value={cubeName} maxLength={40} onChange={(e) => setCubeName(e.target.value)} />
            </label>
            <textarea
              rows={8}
              placeholder={'One card per line (counts OK):\nLightning Bolt\nCounterspell\n2 Llanowar Elves'}
              value={cubeText}
              onChange={(e) => setCubeText(e.target.value)}
              style={{ fontFamily: 'monospace', fontSize: 13 }}
            />
            <span className="subtle">
              Needs {totalSeats * rounds * packSize} cards ({totalSeats} × {rounds} packs × {packSize}).
            </span>
          </>
        )}
        <div className="field-row">
          <label className="field">
            <span>Seats</span>
            <select disabled={commander} value={totalSeats} onChange={(e) => setSeatsWanted(Number(e.target.value))}>
              {Array.from({ length: MAX_DRAFT_SEATS - Math.max(humans, 2) + 1 }, (_, i) => Math.max(humans, 2) + i).map((n) => (
                <option key={n} value={n}>{n}{n > humans ? ` (${n - humans} bot${n - humans === 1 ? '' : 's'})` : ''}</option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Packs</span>
            <select disabled={commander} value={rounds} onChange={(e) => setRounds(Number(e.target.value))}>
              {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {!commander && source === 'cube' && (
            <label className="field">
              <span>Cards per pack</span>
              <select value={cubePackSize} onChange={(e) => setCubePackSize(Number(e.target.value))}>
                {[8, 9, 10, 11, 12, 13, 14, 15].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
        </div>
        {!commander && source === 'set' && (
          <span className="subtle">
            14-card packs like a Play Booster: 1 rare (mythic 1 in 8), 3 uncommons, 10 commons.
            Everyone opens the same pack at the same time.
          </span>
        )}
        <button
          className="primary"
          disabled={busy || spectator || (commander && humans > 4) || (source === 'set' ? !packSets[0] : !cubeText.trim())}
          onClick={() => void start()}
        >
          {busy ? 'Opening packs…' : 'Start the draft'}
        </button>
        {status && <div className="subtle">{status}</div>}
        {error && <div className="error">{error}</div>}
        <div className="subtle">
          Anyone at the table can start it once everyone's here — latecomers can watch, but can't
          join a draft in progress.
        </div>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Drafting
// ---------------------------------------------------------------------------

function Pod({ view }: { view: DraftView }) {
  const me = mySeatId();
  const n = view.config.seats.length;
  const dir = passDirection(view.round);
  return (
    <div className="pod" title={`Passing ${dir === 1 ? 'left' : 'right'}`}>
      <span className="pod-dir">{dir === 1 ? 'passing →' : '← passing'}</span>
      {view.config.seats.map((s, i) => {
        const q = queueFor(view, i).length;
        const done = picksOf(view, i).length;
        return (
          <div key={s.id} className={`pod-seat${s.id === me ? ' me' : ''}${s.bot ? ' bot' : ''}${q > 0 ? ' busy' : ''}`}>
            <span className="pod-name">{s.name}</span>
            <span className="pod-stat" title={`${done} picks · ${q} pack${q === 1 ? '' : 's'} waiting`}>
              {q > 0 ? `${q} ▣` : '·'}
            </span>
            {!s.bot && s.id !== me && q > 1 && mySeatId() && <AutopickButton seat={i} name={s.name} />}
          </div>
        );
      })}
      <span className="subtle pod-count">{n} seats</span>
    </div>
  );
}

function AutopickButton({ seat, name }: { seat: number; name: string }) {
  const [sure, setSure] = useState(false);
  return (
    <button
      className={`small${sure ? ' danger' : ''}`}
      title={`${name} is holding up the table — make a bot pick for them`}
      onClick={() => {
        if (!sure) return setSure(true);
        draft.autopick(seat);
        setSure(false);
      }}
      onPointerLeave={() => setSure(false)}
    >
      {sure ? 'pick for them?' : '⏩'}
    </button>
  );
}

function mySeatId(): string | undefined {
  return useGame.getState().session?.playerId;
}

function Drafting({ view, setHover }: { view: DraftView; setHover: SetHover }) {
  const seat = draft.mySeat(view);
  const front = seat >= 0 ? queueFor(view, seat)[0] : undefined;
  const [selected, setSelected] = useState<number | null>(null);
  useEffect(() => setSelected(null), [front?.key, front?.picks.length]);

  const pick = (idx: number) => {
    if (front && draft.pickCard(front.key, idx)) {
      setSelected(null);
      setHover(null);
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && selected !== null && !(e.target instanceof HTMLElement && e.target.closest('button, select, input, [role=dialog]'))) pick(selected);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const n = view.config.seats.length;
  const upstream = seat >= 0 ? view.config.seats[(seat - passDirection(view.round) + n) % n] : undefined;
  const queued = seat >= 0 ? queueFor(view, seat).length : 0;

  return (
    <div className="drafting">
      <Pod view={view} />
      {seat < 0 ? (
        <div className="draft-wait">You're watching this draft.</div>
      ) : front ? (
        <>
          <div className="pack-head">
            <b>
              Pack {front.round + 1} · Pick {front.picks.length + 1}
              {view.config.commander && (front.picks.length % 2 ? ' · Second pick, then pass' : ' · First of two')}
            </b>
            <span className="subtle">
              {packRemaining(front)} cards{queued > 1 ? ` · ${queued - 1} more pack${queued > 2 ? 's' : ''} waiting` : ''}
            </span>
            <span className="spacer" />
            <span className="subtle">Click to select, click again (or Enter) to pick</span>
            <button className="primary" disabled={selected === null} onClick={() => selected !== null && pick(selected)}>
              Pick
            </button>
          </div>
          <div className="pack-grid">
            {remainingCards(front).map(({ idx, k }) => {
              const card = view.catalog.get(k);
              return (
                <div
                  key={`${front.key}:${idx}`}
                  className={`pack-card${selected === idx ? ' selected' : ''}`}
                  onClick={() => (selected === idx ? pick(idx) : setSelected(idx))}
                  onDoubleClick={() => pick(idx)}
                  {...hoverProps(card, setHover)}
                >
                  {card ? <CardView pool={asPool(card)} /> : <CardView />}
                </div>
              );
            })}
          </div>
        </>
      ) : (
        <div className="draft-wait">
          {view.round < view.config.rounds && holderPending(view)
            ? `Waiting for ${upstream?.name ?? 'the table'} to pass you a pack…`
            : 'Waiting for the rest of the table to finish this pack…'}
        </div>
      )}
      {seat >= 0 && <PicksStrip view={view} seat={seat} setHover={setHover} />}
    </div>
  );
}

/** Is any pack of the current round still moving? */
function holderPending(view: DraftView): boolean {
  return view.packs.some((p) => p.round === view.round && packRemaining(p) > 0);
}

const groupings = ['Mana value', 'Color identity', 'Card type', 'Rarity', 'Pack', 'Role'] as const;
type Grouping = typeof groupings[number] | 'Newest first' | 'Name';
const pickOrders: readonly Grouping[] = ['Newest first', 'Name', ...groupings];

function useCardOrder(area: string, orders: readonly Grouping[]) {
  const key = 'playmat-draft-order:' + area;
  const [order, setOrder] = useState<Grouping>(() => {
    try { return orders.find(o => o === localStorage.getItem(key)) ?? orders[0]; }
    catch { return orders[0]; }
  });
  const control = (
    <select aria-label={area} value={order} onChange={e => {
      const value = e.target.value as Grouping;
      setOrder(value);
      try { localStorage.setItem(key, value); } catch { /* Session only. */ }
    }}>
      {orders.map(o => <option key={o}>{o}</option>)}
    </select>
  );
  return { order, control };
}

const types = ['Creature', 'Instant', 'Sorcery', 'Enchantment', 'Artifact', 'Planeswalker', 'Battle'];
function groupLabel(c: DraftCard, p: PickedCard, order: Grouping): string {
  switch (order) {
    case 'Pack': return 'Pack ' + (p.round + 1);
    case 'Mana value': return CMC_COLS[cmcCol(c)];
    case 'Rarity': return c.r.charAt(0).toUpperCase() + c.r.slice(1);
    case 'Card type': {
      const line = c.sf.faces[0]?.type?.split(' — ')[0] ?? '';
      return isLand(c) ? 'Land' : types.find(t => line.includes(t)) ?? 'Other';
    }
    case 'Color identity':
      if (c.ci.length > 1) return 'Multicolor';
      return colorLabels[c.ci[0]] ?? 'Colorless';
    default: return '';
  }
}

const colorLabels: Record<string, string> = { W: 'White', U: 'Blue', B: 'Black', R: 'Red', G: 'Green' };
function groupPicks(cards: PickedCard[], view: DraftView, order: Grouping, roles: (p: PickedCard) => string[]) {
  const groups = new Map<string, PickedCard[]>();
  for (const p of cards) {
    const card = view.catalog.get(p.k);
    if (!card) continue;
    const labels = order === 'Role' ? roles(p) : [groupLabel(card, p, order)];
    if (!labels.length) labels.push('Untagged');
    for (const label of labels) {
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(p);
    }
  }
  for (const group of groups.values()) {
    if (order === 'Newest first') group.reverse();
    else if (order !== 'Pack') group.sort((a, b) => view.catalog.get(a.k)!.sf.name.localeCompare(view.catalog.get(b.k)!.sf.name));
  }
  const labels = order === 'Color identity' ? [...Object.values(colorLabels), 'Multicolor', 'Colorless']
    : order === 'Rarity' ? ['Mythic', 'Rare', 'Uncommon', 'Common', 'Special', 'Basic']
    : order === 'Card type' ? [...types, 'Land', 'Other'] : [];
  return [...groups].sort(([a], [b]) => labels.length ? labels.indexOf(a) - labels.indexOf(b) : a.localeCompare(b));
}

function PicksStrip({ view, seat, setHover }: { view: DraftView; seat: number; setHover: SetHover }) {
  const picks = picksOf(view, seat);
  const { order, control } = useCardOrder('Sort picks', pickOrders);
  const tags = useDraftTags(view, seat, order === 'Role');
  return (
    <div className="picks-strip">
      {tags.editor}
      <div className="subtle picks-label">
        Your picks ({picks.length}) {control} · Click a pick to edit tags
        {order === 'Role' && <span>{tags.status} · Cards can appear in multiple roles</span>}
      </div>
      {groupPicks(picks, view, order, tags.roles).map(([label, group]) => (
        <div key={label}>
          {label && <div className="subtle stack-label">{label} ({group.length})</div>}
          <div className="picks-row">
            {group.map(p => {
              const card = view.catalog.get(p.k)!;
              return (
                <button key={p.id} className="pick-thumb" aria-label={`Edit tags for ${card.sf.name}`}
                  onClick={() => { setHover(null); tags.edit(p); }} {...hoverProps(card, setHover)}>
                  <CardView pool={asPool(card)} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Deckbuilding
// ---------------------------------------------------------------------------

interface Build {
  commanders?: string[];
  junk?: string[];
  main: string[];
  basics: Partial<Record<Color, number>>;
}

const buildKey = (view: DraftView, me: string) => `playmat-build:${view.config.draftId}:${me}`;

function loadBuild(view: DraftView, me: string, pool: PickedCard[]): Build {
  try {
    const raw = localStorage.getItem(buildKey(view, me));
    if (raw) return JSON.parse(raw);
  } catch {
    /* fall through */
  }
  // Seed from a submitted deck (another device): match keys to physical picks.
  const sub = view.decks[me];
  if (sub) {
    const free = [...pool];
    const main: string[] = [];
    for (const k of sub.main) {
      const i = free.findIndex((p) => p.k === k);
      if (i >= 0) main.push(free.splice(i, 1)[0].id);
    }
    return { main, basics: sub.basics, commanders: sub.commanderIndices?.map(i => main[i]) };
  }
  return { main: [], basics: {} };
}

const CMC_COLS = ['0–1', '2', '3', '4', '5', '6+', 'Lands'];
function cmcCol(card: DraftCard): number {
  if (isLand(card)) return 6;
  return Math.min(5, Math.max(0, Math.floor(card.cmc) - 1));
}

const COLOR_FILTERS: { id: string; label: string }[] = [
  ...COLORS.map((c) => ({ id: c, label: c })),
  { id: 'C', label: 'C' },
  { id: 'M', label: 'Multi' },
];

function matchesFilter(card: DraftCard, filter: Set<string>): boolean {
  if (filter.size === 0) return true;
  if (card.ci.length === 0) return filter.has('C');
  if (card.ci.length > 1 && filter.has('M')) return true;
  return card.ci.some((c) => filter.has(c));
}

type Zone = 'main' | 'side' | 'junk';

/**
 * Click or drag between zones with mouse or touch. A press that doesn't
 * travel is a click. A drag drops on whichever zone is
 * under the pointer. Touch uses pan-y on the cards, so a vertical swipe
 * still scrolls the page while a sideways start picks the card up.
 */
function useBuilderDrag(move: (id: string, to: Zone) => void, junkMode: boolean, setHover: SetHover) {
  const [drag, setDrag] = useState<{ id: string; from: Zone; x: number; y: number; over: Zone | null } | null>(null);
  const start = (id: string, from: Zone) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let moved = false;
    const zoneAt = (x: number, y: number) =>
      ((document.elementFromPoint(x, y)?.closest('[data-builder-zone]') as HTMLElement | null)?.dataset.builderZone ?? null) as Zone | null;
    const onMove = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
      if (!moved) setHover(null);
      moved = true;
      setDrag({ id, from, x: ev.clientX, y: ev.clientY, over: zoneAt(ev.clientX, ev.clientY) });
    };
    const finish = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      setDrag(null);
      if (ev.type === 'pointercancel') return;
      const clickTarget = from === 'side' ? (junkMode || ev.shiftKey ? 'junk' : 'main') : 'side';
      const to = moved ? zoneAt(ev.clientX, ev.clientY) : clickTarget;
      if (to && to !== from) {
        setHover(null);
        move(id, to);
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };
  return { drag, start };
}

function CardColumns({
  tags,
  tagging,
  order,
  cards,
  view,
  zone,
  onPress,
  dragging,
  setHover,
  empty,
}: {
  tags: ReturnType<typeof useDraftTags>;
  tagging: boolean;
  order: Grouping;
  cards: PickedCard[];
  view: DraftView;
  zone: Zone;
  onPress: (id: string, from: Zone) => (e: React.PointerEvent) => void;
  dragging: string | null;
  setHover: SetHover;
  empty: string;
}) {
  if (cards.length === 0) return <div className="subtle builder-empty">{empty}</div>;
  return (
    <div className="stack-cols">
      {groupPicks(cards, view, order, tags.roles).map(([label, col]) => (
          <div key={label} className="stack-col">
            <div className="subtle stack-label">
              {label} <span>({col.length})</span>
            </div>
            {col.map((p) => {
              const card = view.catalog.get(p.k)!;
              return (
                <div
                  key={p.id}
                  className={`stack-card${dragging === p.id ? ' lifted' : ''}`}
                  onPointerDown={tagging ? undefined : onPress(p.id, zone)}
                  onClick={tagging ? () => { setHover(null); tags.edit(p); } : undefined}
                  {...hoverProps(card, setHover)}
                >
                  <CardView pool={asPool(card)} />
                </div>
              );
            })}
          </div>
        )
      )}
    </div>
  );
}

function DeckBuilder({ view, setHover, onDone }: { view: DraftView; setHover: SetHover; onDone?: () => void }) {
  const me = useGame((s) => s.session?.playerId) ?? '';
  const seat = draft.mySeat(view);
  const pool = useMemo(() => (seat >= 0 ? picksOf(view, seat) : []), [view, seat]);
  const [build, setBuild] = useState<Build>(() => loadBuild(view, me, pool));
  const [filter, setFilter] = useState<Set<string>>(new Set());
  const deckOrder = useCardOrder('Group deck', groupings);
  const sideOrder = useCardOrder('Group sideboard', groupings);
  const [tagging, setTagging] = useState(false);
  const byRole = deckOrder.order === 'Role' || sideOrder.order === 'Role';
  const tags = useDraftTags(view, seat, byRole || tagging);
  const [junkMode, setJunkMode] = useState(false);
  const [showJunk, setShowJunk] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(buildKey(view, me), JSON.stringify(build));
    } catch {
      /* non-fatal */
    }
  }, [build]);

  const move = (id: string, to: Zone) =>
    setBuild(b => ({
      ...b,
      commanders: b.commanders?.filter(x => x !== id),
      main: to === 'main' ? [...b.main, id] : b.main.filter(x => x !== id),
      junk: to === 'junk' ? [...(b.junk ?? []), id] : b.junk?.filter(x => x !== id),
    }));
  const { drag, start: startDrag } = useBuilderDrag(move, junkMode, setHover);
  const zoneClass = (zone: Zone) => {
    if (!drag || drag.from === zone) return 'builder-zone';
    return drag.over === zone ? 'builder-zone droppable over' : 'builder-zone droppable';
  };

  if (seat < 0) return <SubmissionStatus view={view} />;

  const commander = view.config.commander;
  const target = commander ? 60 : 40;
  const leaders = build.commanders ?? [];
  // Surface likely choices first, while leaving house rules to the table.
  const leaderOptions = commander ? pool.map(p => {
    const card = view.catalog.get(p.k)!;
    const type = card.sf.faces[0]?.type ?? '';
    return { ...p, name: card.sf.name, legend: /Legendary.*(Creature|Planeswalker|Background)/.test(type) };
  }).sort((a, b) => Number(b.legend) - Number(a.legend) || a.name.localeCompare(b.name)) : [];
  const chooseLeader = (slot: number, id: string) => {
    const next = [...leaders];
    next[slot] = id;
    setBuild({
      ...build,
      commanders: next.filter(Boolean),
      junk: build.junk?.filter(x => x !== id),
      main: id && !build.main.includes(id) ? [...build.main, id] : build.main,
    });
  };
  const mainSet = new Set(build.main);
  const main = pool.filter((p) => mainSet.has(p.id));
  const junkSet = new Set(build.junk);
  const junk = pool.filter(p => junkSet.has(p.id));
  const available = pool.filter(p => !junkSet.has(p.id));
  const side = available.filter(p => !mainSet.has(p.id) && matchesFilter(view.catalog.get(p.k)!, filter));
  const regular = main.filter(p => !leaders.includes(p.id));
  const colorSource = commander ? main.filter(p => leaders.includes(p.id)) : main;
  const colors = new Set(colorSource.flatMap(p => view.catalog.get(p.k)!.ci));
  const offColor = colorSource.length && (commander || colors.size)
    ? side.filter(p => view.catalog.get(p.k)!.ci.some(c => !colors.has(c)))
    : [];
  const nBasics = COLORS.reduce((t, c) => t + (build.basics[c] ?? 0), 0);
  const total = main.length + nBasics;
  const mainCards = main.map((p) => view.catalog.get(p.k)!);
  const lands = mainCards.filter(isLand).length + nBasics;
  const submitted = view.decks[me];
  const setBasic = (c: Color, n: number) => setBuild((b) => ({ ...b, basics: { ...b.basics, [c]: Math.max(0, n) } }));
  const submit = () => {
    const indices = leaders.map(id => main.findIndex(p => p.id === id));
    draft.submitDeck(main.map((p) => p.k), build.basics, commander ? indices : undefined);
    onDone?.();
  };

  return (
    <div className={tagging ? 'builder tagging' : 'builder'}>
      {tags.editor}
      <div className="builder-bar">
        <button aria-pressed={tagging} className={tagging ? 'primary' : ''} onClick={() => setTagging(!tagging)}>
          {tagging ? 'Finish tagging' : 'Edit tags'}
        </button>
        <b className={total < target ? 'warn' : ''}>{total} cards</b>
        <span className="subtle">
          {main.length} spells &amp; nonbasics · {lands} lands · {commander ? '60 minimum, including commanders' : '40 is standard'}
        </span>
        <button
          onClick={() => {
            const auto = autoBuild(available, view.catalog, leaders);
            const cards = pool.filter((p) => auto.includes(p.id)).map((p) => view.catalog.get(p.k)!);
            setBuild({ ...build, main: auto, basics: suggestBasics(cards, target) });
          }}
          disabled={commander && !leaders.length}
          title={commander ? 'Suggest cards in your commander’s colors' : 'Two best colors, 23 spells, 17 lands — a starting point'}
        >
          Suggest a deck
        </button>
        <span className="basics">
          {COLORS.map((c) => (
            <span key={c} className="basic">
              <img src={manaSymbolUrl(c)} alt={c} />
              <button className="small" onClick={() => setBasic(c, (build.basics[c] ?? 0) - 1)}>−</button>
              <span className="n">{build.basics[c] ?? 0}</span>
              <button className="small" onClick={() => setBasic(c, (build.basics[c] ?? 0) + 1)}>+</button>
            </span>
          ))}
          <button className="small" onClick={() => setBuild((b) => ({ ...b, basics: suggestBasics(mainCards, target) }))} title={`Fill to ${target} with basics, split by mana symbols`}>
            Auto lands
          </button>
        </span>
        <span className="spacer" />
        {onDone && <button onClick={onDone}>Cancel</button>}
        <button className="primary" disabled={main.length === 0 || (commander && (!leaders.length || total < target))} onClick={submit}>
          {submitted ? 'Update deck' : 'Register deck'}
        </button>
      </div>
      <SubmissionStatus view={view} />
      {(tagging || byRole) && <div className="subtle">
        {tagging && 'Click a card to edit its tags. '} {tags.status} · Cards in multiple roles count once toward your deck.
      </div>}
      {commander && (
        <section className="command-zone">
          <h4 className="builder-h">Command zone <span className="subtle">Included in your deck total</span></h4>
          <div className="command-slots">
            {['Commander', 'Partner or Background'].map((label, slot) => {
              const pick = main.find(p => p.id === leaders[slot]);
              const card = pick && view.catalog.get(pick.k);
              return (
                <div className="command-slot" key={label}>
                  {card && <div className="pick-thumb" {...hoverProps(card, setHover)}>
                    <CardView pool={asPool(card)} />
                  </div>}
                  <div>
                    <label>{label}
                      <select value={leaders[slot] ?? ''} disabled={slot === 1 && !leaders.length}
                        onChange={e => chooseLeader(slot, e.target.value)}>
                        <option value="">{slot ? 'Optional' : 'Choose from your picks'}</option>
                        {leaderOptions.map(p => (
                          <option key={p.id} value={p.id} disabled={leaders[1 - slot] === p.id}>{p.name}</option>
                        ))}
                      </select>
                    </label>
                    {pick && <button className="small" onClick={() => chooseLeader(slot, '')}>Move to deck</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <div data-builder-zone="main" className={zoneClass('main')}>
      <h4 className="builder-h">Deck {deckOrder.control} <span className="subtle">{tagging ? '— click a card to edit tags' : '— click or drag a card to move it to the sideboard'}</span></h4>
      <CardColumns tags={tags} tagging={tagging} order={deckOrder.order} cards={regular} view={view} zone="main" onPress={startDrag} dragging={drag?.id ?? null} setHover={setHover} empty="Click or drag cards from below, or try “Suggest a deck”." />
      </div>
      <div data-builder-zone="side" className={zoneClass('side')}>
      <h4 className="builder-h">
        Sideboard ({side.length}) {sideOrder.control}
        <span className="filters">
          {COLOR_FILTERS.map((f) => (
            <button
              key={f.id}
              className={`small${filter.has(f.id) ? ' primary' : ''}`}
              onClick={() =>
                setFilter((cur) => {
                  const next = new Set(cur);
                  if (next.has(f.id)) next.delete(f.id);
                  else next.add(f.id);
                  return next;
                })
              }
            >
              {(COLORS as readonly string[]).includes(f.id) ? <img src={manaSymbolUrl(f.id)} alt={f.id} /> : f.label}
            </button>
          ))}
        </span>
        {!tagging && <button className={junkMode ? 'small primary' : 'small'} aria-pressed={junkMode}
          title="Switch where sideboard clicks go. Shift-click always sends a sideboard card to Junk."
          onClick={() => setJunkMode(!junkMode)}>
          {junkMode ? 'Click sends to Junk' : 'Click sends to Deck'}
        </button>}
        {offColor.length > 0 && (
          <button className="small"
            title={`Move visible sideboard cards outside your ${commander ? 'commander’s' : 'deck’s'} colors to Junk`}
            onClick={() => setBuild({ ...build, junk: [...junkSet, ...offColor.map(p => p.id)] })}>
            Junk off-color ({offColor.length})
          </button>
        )}
      </h4>
      <CardColumns tags={tags} tagging={tagging} order={sideOrder.order} cards={side} view={view} zone="side" onPress={startDrag} dragging={drag?.id ?? null} setHover={setHover} empty={filter.size ? 'Nothing in those colors.' : 'Sideboard is empty.'} />
      </div>
      <div data-builder-zone="junk" className={zoneClass('junk')}>
        <h4 className="builder-h">
          <button className="small" aria-expanded={showJunk} onClick={() => setShowJunk(!showJunk)}>
            {showJunk ? '▾' : '▸'} Junk ({junk.length})
          </button>
          <span className="subtle">{tagging ? 'Click a card to edit tags.' : showJunk && junk.length ? 'Click a card to return it to the sideboard.' : 'Drag cards here or Shift-click them in the sideboard.'}</span>
          {junk.length > 0 && <button className="small" onClick={() => setBuild({ ...build, junk: [] })}>Restore all to sideboard</button>}
        </h4>
        {showJunk && <CardColumns tags={tags} tagging={tagging} order={sideOrder.order} cards={junk} view={view} zone="junk" onPress={startDrag} dragging={drag?.id ?? null} setHover={setHover} empty="No cards in Junk." />}
      </div>
      {drag && (() => {
        const card = view.catalog.get(pool.find((p) => p.id === drag.id)?.k ?? '');
        return card ? (
          <CardView
            className="card-ghost"
            pool={asPool(card)}
            style={{ position: 'fixed', width: 128, left: drag.x - 64, top: drag.y - 90 }}
          />
        ) : null;
      })()}
    </div>
  );
}

/** Who has registered a deck, and the start-tournament button. */
function SubmissionStatus({ view }: { view: DraftView }) {
  const humans = view.config.seats.filter((s) => !s.bot);
  const ready = humans.filter((s) => view.decks[s.id]);
  const me = useGame((s) => s.session?.playerId);
  const spectator = useGame((s) => s.session?.seat === null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (view.config.phase === 'tournament') return null;
  const mine = !!(me && view.decks[me]);
  const openTable = async (join: boolean) => {
    setBusy(true);
    try {
      setError('');
      await (join ? draft.joinCommanderTable() : draft.playtestDeck());
    } catch (err) {
      setError(String(err));
      setBusy(false);
    }
  };
  return (
    <div className="submissions">
      {humans.map((s) => (
        <span key={s.id} className={`chip${view.decks[s.id] ? ' ok' : ''}`}>
          {view.decks[s.id] ? '✓' : '…'} {s.name}
        </span>
      ))}
      <span className="spacer" />
      {mine && (
        <button disabled={busy} onClick={() => void openTable(false)} title="A private table to goldfish your registered deck">
          {busy ? 'Opening a table…' : 'Playtest my deck'}
        </button>
      )}
      {error && <span className="error">{error}</span>}
      {view.config.commander ? (
        humans.length === 1 ? <span className="subtle">Solo draft · Register your deck to playtest it.</span>
        : ready.length < humans.length ? <span className="subtle">Waiting for decks ({ready.length} of {humans.length}).</span>
        : mine && <button className="primary" disabled={busy || spectator} onClick={() => void openTable(true)}>
          Join Commander table ({ready.length} players)
        </button>
      ) : humans.length < 2 ? (
        // Solo draft: bots only draft — there's nobody to play a tournament against.
        <span className="subtle">Bots only draft, so a tournament needs a second player. Register your deck to playtest it.</span>
      ) : ready.length >= 2 ? (
        <button
          className={ready.length === humans.length ? 'primary' : ''}
          disabled={spectator}
          onClick={() => draft.startTournament()}
          title={ready.length < humans.length ? 'Players without a registered deck sit the tournament out' : undefined}
        >
          Start tournament ({ready.length} players)
        </button>
      ) : (
        <span className="subtle">Waiting for players to register decks ({ready.length} of {humans.length}).</span>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tournament
// ---------------------------------------------------------------------------

const pct = (x: number) => `${Math.round(x * 100)}%`;

function Tournament({ view, setHover, onEditDeck }: { view: DraftView; setHover: SetHover; onEditDeck: () => void }) {
  const me = useGame((s) => s.session?.playerId);
  const players = view.config.players ?? [];
  const table = standings(players, view);
  const current = view.pairings[view.pairings.length - 1];
  const totalRounds = view.config.swissRounds ?? 0;
  const complete = current ? roundComplete(view, current) : false;
  const finished = tournamentFinished(view);
  const myMatch = current?.matches.find((m) => m.a === me || m.b === me);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async (m: Match) => {
    setBusy(true);
    setError(null);
    try {
      await draft.goToMatch(current!.round, m);
    } catch (err) {
      setError(String((err as Error).message ?? err));
      setBusy(false);
    }
  };

  return (
    <div className="tournament">
      {finished && table[0] && (
        <div className="champion">
          🏆 <b>{seatName(view, table[0].playerId)}</b> wins the {view.config.title} draft
          <span className="subtle"> · {table[0].wins}–{table[0].losses}{table[0].draws ? `–${table[0].draws}` : ''}</span>
        </div>
      )}
      {current && !finished && (
        <section className="draft-panel">
          <div className="round-head">
            <h3>Round {current.round} of {totalRounds}</h3>
            <span className="spacer" />
            {complete && (
              <button className="primary" onClick={() => draft.pairNextRound()}>
                Pair round {current.round + 1}
              </button>
            )}
          </div>
          {myMatch && (
            <div className="my-match">
              {myMatch.b === null ? (
                <span>You have a bye this round (counts as a 2–0 win).</span>
              ) : (
                <>
                  <span>
                    You vs <b>{seatName(view, myMatch.a === me ? myMatch.b : myMatch.a)}</b> · table {myMatch.table} · best of three
                  </span>
                  <button className="primary" disabled={busy} onClick={() => void go(myMatch)}>
                    {busy ? 'Sitting down…' : 'Go to your table'}
                  </button>
                  <button onClick={onEditDeck} title="Swap cards with your sideboard">Edit deck</button>
                </>
              )}
              {error && <div className="error">{error}</div>}
            </div>
          )}
          <div className="matches">
            {current.matches.map((m) => (
              <MatchRow key={m.table} view={view} round={current.round} match={m} mine={m === myMatch} />
            ))}
          </div>
        </section>
      )}
      <section className="draft-panel">
        <h3>{finished ? 'Final standings' : 'Standings'}</h3>
        <table className="standings">
          <thead>
            <tr>
              <th>#</th>
              <th className="name">Player</th>
              <th title="Match points: 3 per win, 1 per draw">Pts</th>
              <th>W–L–D</th>
              <th title="Opponents' match-win %">OMW</th>
              <th title="Game-win %">GW</th>
              <th title="Opponents' game-win %">OGW</th>
            </tr>
          </thead>
          <tbody>
            {table.map((s, i) => (
              <tr key={s.playerId} className={s.playerId === me ? 'me' : ''}>
                <td>{i + 1}</td>
                <td className="name">
                  {seatName(view, s.playerId)}
                  <DeckPeek view={view} playerId={s.playerId} setHover={setHover} />
                </td>
                <td><b>{s.points}</b></td>
                <td>{s.wins}–{s.losses}–{s.draws}</td>
                <td>{s.matches - s.byes ? pct(s.omwp) : '—'}</td>
                <td>{s.gamesPlayed ? pct(s.gwp) : '—'}</td>
                <td>{s.matches - s.byes ? pct(s.ogwp) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {view.pairings.length > 1 && (
        <section className="draft-panel">
          <h3>Earlier rounds</h3>
          {view.pairings.slice(0, finished ? undefined : -1).map((p) => (
            <div key={p.round} className="matches past">
              <div className="subtle">Round {p.round}</div>
              {p.matches.map((m) => (
                <MatchRow key={m.table} view={view} round={p.round} match={m} mine={false} />
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/** One pairing with its result — and the report buttons until it has one. */
function MatchRow({ view, round, match, mine }: { view: DraftView; round: number; match: Match; mine: boolean }) {
  const me = useGame((s) => s.session?.playerId);
  const spectator = useGame((s) => s.session?.seat === null);
  const result = view.results[draftKey.result(round, match.table)];
  const [reporting, setReporting] = useState(false);
  const a = seatName(view, match.a);
  if (match.b === null) {
    return (
      <div className="match">
        <span className="tbl">{match.table}</span>
        <span>{a}</span>
        <span className="subtle">bye</span>
      </div>
    );
  }
  const b = seatName(view, match.b);
  // Buttons read from my side when it's my match ("2–1" = I won two).
  const flip = match.b === me;
  const scores: [number, number, number][] = [
    [2, 0, 0], [2, 1, 0], [1, 2, 0], [0, 2, 0], [1, 1, 0], [1, 0, 0], [0, 1, 0],
  ];
  const open = (mine && !result) || reporting;
  return (
    <div className={`match${mine ? ' mine' : ''}`}>
      <span className="tbl">{match.table}</span>
      <span className={result && result.a > result.b ? 'won' : ''}>{a}</span>
      <span className="score">{result ? `${result.a}–${result.b}${result.d ? `–${result.d}` : ''}` : 'vs'}</span>
      <span className={result && result.b > result.a ? 'won' : ''}>{b}</span>
      <span className="spacer" />
      {!spectator &&
        (open ? (
          <span className="report">
            <span className="subtle">{mine ? 'I went' : `${a}:`}</span>
            {scores.map(([x, y, d]) => (
              <button
                key={`${x}${y}`}
                className="small"
                onClick={() => {
                  if (flip) draft.reportResult(round, match, y, x, d);
                  else draft.reportResult(round, match, x, y, d);
                  setReporting(false);
                }}
              >
                {x}–{y}
              </button>
            ))}
            {reporting && <button className="small" onClick={() => setReporting(false)}>✕</button>}
          </span>
        ) : (
          <button className="small" onClick={() => setReporting(true)} title={result ? 'Correct the result' : 'Report this match'}>
            {result ? 'fix' : 'report'}
          </button>
        ))}
    </div>
  );
}

/** Registered decklist on hover-click — limited decks are open information here. */
function DeckPeek({ view, playerId, setHover }: { view: DraftView; playerId: string; setHover: SetHover }) {
  const [open, setOpen] = useState(false);
  const deck = view.decks[playerId];
  if (!deck) return null;
  const cards = deck.main.map((k) => view.catalog.get(k)).filter((c): c is DraftCard => !!c);
  const nBasics = COLORS.reduce((t, c) => t + (deck.basics[c] ?? 0), 0);
  return (
    <>
      <button className="small deck-peek" onClick={() => setOpen((v) => !v)}>
        {open ? 'hide deck' : 'deck'}
      </button>
      {open && (
        <div className="deck-list">
          {[...cards]
            .sort((x, y) => x.cmc - y.cmc || (x.sf.name < y.sf.name ? -1 : 1))
            .map((c, i) => (
              <span key={i} {...hoverProps(c, setHover)}>{c.sf.name}</span>
            ))}
          <span className="subtle">
            + {nBasics} basics ({COLORS.filter((c) => deck.basics[c]).map((c) => `${deck.basics[c]} ${c}`).join(', ')})
          </span>
        </div>
      )}
    </>
  );
}
