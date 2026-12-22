import { useEffect, useRef, useState } from 'react';
import { useGame } from '../store';
import { castBasics, pinGoal, resetAchievements, shareHint, setTableSpell } from '../realism/sync';
import { type Notice, useParty, union, useTableSpell, tableSpell, parseSpell, available, feats, ids, itemName, prize, rewards, setCheat, useCheat, useEarned, useNotices } from '../achievements';
import './achievements.css';

function Spellbook() {
  const personal = useCheat();
  const table = useTableSpell(tableSpell);
  const seated = useGame(s => s.session?.seat != null);
  const [shared, setShared] = useState(false);
  const [result, setResult] = useState('');
  const spell = table ?? personal;
  if (spell) return <div className="feat-cheat" role="status">
    <strong>{table && 'Table '}Omniscience</strong> · All items and goals revealed.
    {' '}Progress paused {table ? 'for everyone' : 'in this tab'}.
    {table ? seated && <button className="small" onClick={() => setTableSpell(null)}>End for everyone</button> : <>
      {seated && <button className="small" onClick={() => setTableSpell(spell)}>Share with table</button>}
      <button className="small" onClick={() => setCheat(null)}>End cheat mode</button>
    </>}
  </div>;
  return <details className="feat-spell">
    <summary>Cast a spell</summary>
    {seated && <label><input type="checkbox" checked={shared} onChange={e => setShared(e.target.checked)} />
      Cast for everyone (pauses table progress)
    </label>}
    <form onSubmit={e => {
      e.preventDefault();
      const input = e.currentTarget.elements.namedItem('spell') as HTMLInputElement;
      const valid = parseSpell(input.value);
      setResult(valid && (seated || valid === 'all') ? '' : 'Countered. Try another phrase.');
      if (valid === 'basics') {
        if (seated) {
          const skipped = castBasics();
          setResult(skipped ? `Back to Basics. Skipped ahead ${skipped} achievements: the original items are unlocked.` : 'Back to Basics. You already have all the original items.');
        }
      } else if (valid) {
        if (seated && shared) setTableSpell(valid);
        else setCheat(input.value);
        setShared(false);
      }
      input.value = '';
    }}>
      <input name="spell" placeholder="Secret phrase" aria-label="Secret phrase" autoComplete="off" required onChange={() => setResult('')} />
      <button className="small">{seated && shared ? 'Cast for table' : 'Cast'}</button>
    </form>
    {result && <p role="status">{result}</p>}
  </details>;
}

export function Achievements() {
  const book = useRef<HTMLDialogElement>(null);
  const saved = useEarned();
  const seated = useGame(s => s.session?.seat != null);
  const { shared, pin, hints, era } = useParty();
  const earned = !seated ? [] : era ? shared : saved;
  const goals = union(earned, shared);
  const personal = useCheat();
  const table = useTableSpell(tableSpell);
  const spell = table ?? personal;
  const cheat = spell === 'all';
  const notice = useNotices(q => q[0]);
  const [detail, setDetail] = useState<Notice | null>(null);
  const [bookOpen, setBookOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const [hovered, setHovered] = useState(false);
  const paused = bookOpen || !!detail || focused || hovered;
  const full = goals.length === ids.length;
  const [filter, setFilter] = useState('Ready');
  const [search, setSearch] = useState('');
  const missing = (kind: string) => !available(kind, goals, spell);
  const groups = {
    Ready: ids.filter(id => !goals.includes(id) && !feats[id].needs.some(missing)),
    Locked: ids.filter(id => !goals.includes(id) && feats[id].needs.some(missing)),
    Shared: goals.filter(id => !earned.includes(id)),
    Earned: earned,
  };
  const visible = search.trim() ? ids.filter(id =>
    [feats[id].name, prize(id), ...feats[id].needs.map(itemName)].join(' ').toLowerCase().includes(search.toLowerCase().trim())
  ) : groups[filter as keyof typeof groups];
  // Nor should anything that queued up while this was hidden pop up now.
  useEffect(() => {
    useNotices.setState([], true);
    return () => { useNotices.setState([], true); };
  }, []);
  useEffect(() => {
    if (!notice || paused) return;
    const timer = window.setTimeout(() => useNotices.setState(q => q.slice(1), true), notice.complete ? 8000 : 3600);
    return () => clearTimeout(timer);
  }, [notice, paused]);

  return <>
    <button className="small" title="Achievements" aria-label="Achievements" onClick={() => {
      setFilter(!full ? 'Ready' : groups.Shared.length ? 'Shared' : 'Earned');
      setSearch('');
      setHovered(false);
      setFocused(false);
      setBookOpen(true);
      book.current?.showModal();
    }}>
      🏆 {table ? 'Table ∞' : cheat ? '∞' : goals.length + '/' + ids.length}
      {pin && <span className="feat-focus"> ⚑ {feats[pin].name}</span>}
    </button>
    <dialog className="feat-book" ref={book} aria-labelledby="feat-title" onClose={() => setBookOpen(false)}
      onKeyDown={e => e.stopPropagation()} onClick={e => { if (e.target === e.currentTarget) book.current?.close(); }}>
      <section>
        <header>
          <h2 id="feat-title">Achievements</h2>
          <button aria-label="Close achievements" onClick={() => book.current?.close()}>×</button>
        </header>
        <progress max={ids.length} value={goals.length} aria-label="Table achievements" />
        <div className="feat-counts">
          <strong>Table · {goals.length}/{ids.length}</strong>
          <span>{seated ? `${era ? 'Room was reset · ' : ''}Saved here · ${saved.length}/${ids.length}` : 'Spectating'}</span>
        </div>
        {pin && <button className="small feat-pin" onClick={() => setSearch(feats[pin].name)}>⚑ Table goal · {feats[pin].name}</button>}
        <Spellbook />
        <nav aria-label="Achievement filters">
          {Object.entries(groups).map(([name, list]) => <button className="small" key={name}
            aria-pressed={!search.trim() && filter === name}
            onClick={() => { setFilter(name); setSearch(''); }}>{name} {list.length}</button>)}
        </nav>
        <input type="search" placeholder="Find a goal or item" aria-label="Find a goal or item" value={search}
          onChange={e => setSearch(e.target.value)} />
        {!search && filter === 'Shared' && <p>Other players brought these goals. Repeat one together to save it for everyone seated.</p>}
        <div className="feat-list" key={filter + spell}>
          {visible.map(id => {
            const { name, hint, task, needs } = feats[id];
            const done = earned.includes(id);
            const sharedOnly = !done && goals.includes(id);
            const locked = needs.filter(missing);
            return <article key={id} className={done ? 'earned' : sharedOnly ? 'shared' : ''}>
              <strong>{done ? '✦' : sharedOnly ? '◈' : locked.length ? '◆' : '◇'} {name}</strong>
              {sharedOnly && <small>Shared by the table</small>}
              {done || sharedOnly || cheat ? <p>{task}</p> : locked.length ? <p>Requires {locked.map(kind => {
                const source = rewards.get(kind)!;
                return itemName(kind) + ' (' + feats[source].name + ')';
              }).join(', ')}</p> : <details open={hints.includes(id)} onToggle={e => {
                if (e.currentTarget.open && seated) shareHint(id);
              }}>
                <summary title="Reveal this hint for the table">Hint</summary>
                <p>{hint}</p>
                <details><summary>Reveal goal</summary><p>{task}</p></details>
              </details>}
              {prize(id) && <small>{done || sharedOnly || cheat ? 'Unlocked' : 'Unlocks'} · {prize(id)}</small>}
              {seated && (!done || pin === id) && <button className="small feat-pin" aria-pressed={pin === id}
                onClick={() => pinGoal(pin === id ? null : id)}>{pin === id ? 'Unpin' : 'Pin for table'}</button>}
            </article>;
          })}
          {!visible.length && <p>{search.trim() ? 'No matching achievements.' : 'No goals in this group.'}</p>}
        </div>
        {seated && (goals.length > 0 || hints.length > 0) && <details className="feat-reset">
          <summary>Reset for this room</summary>
          <p>Everyone here starts again from zero, and items lock until you earn them together. Nobody loses what they’ve saved: it counts again in your next room.</p>
          <button className="small danger" onClick={e => {
            e.currentTarget.closest('details')!.open = false;
            resetAchievements();
            setFilter('Ready');
            setSearch('');
          }}>Reset for everyone</button>
        </details>}
        <footer>✦ {full ? `Planeswalker · ${itemName('honors')} unlocked` : 'New discoveries save for everyone seated. Hints reveal for the table.'}</footer>
      </section>
    </dialog>
    {detail && <AchievementDetail notice={detail} onClose={() => setDetail(null)} />}
    <div role="status" className="feat-status">
      {notice && !detail && !bookOpen && <button type="button" key={notice.id + notice.name}
        className={'feat-toast' + (notice.complete ? ' finale' : '')}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(true); }}
        onPointerLeave={() => setHovered(false)}
        onKeyDown={e => e.stopPropagation()}
        onClick={() => {
          setDetail(notice);
          setFocused(false);
          setHovered(false);
          useNotices.setState(q => q[0] === notice ? q.slice(1) : q, true);
        }}>
        <span>{notice.mine ? 'You' : notice.name} {notice.joined ? 'shared' : 'unlocked'}</span>
        <strong>{feats[notice.id].name}</strong>
        {prize(notice.id) && <span>Table reward · {prize(notice.id)}</span>}
        {notice.complete && <>
          <b>✦ Planeswalker ✦</b>
          All {ids.length} achievements · {itemName('honors')} unlocked
          {Array.from({ length: 36 }, (_, i) => <i aria-hidden key={i} style={{ left: (i * 37 % 100) + '%', animationDelay: (i % 9) * 0.16 + 's' }}>✦</i>)}
        </>}
        <small>View details ›</small>
      </button>}
    </div>
  </>;
}

function AchievementDetail({ notice, onClose }: { notice: Notice; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const { id, mine, name, complete } = notice;
  const goal = feats[id];
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="feat-book feat-detail" aria-labelledby="feat-detail-title"
    onClose={onClose} onKeyDown={e => e.stopPropagation()}
    onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
    <section>
      <header>
        <h2 id="feat-detail-title">{goal.name}</h2>
        <button aria-label="Close achievement details" onClick={() => dialog.current?.close()}>×</button>
      </header>
      <strong>{mine ? 'You' : name} {notice.joined ? 'shared' : 'unlocked'} this achievement for the table</strong>
      <p>{goal.task}</p>
      {prize(id) && <div>Reward · {prize(id)}</div>}
      {complete && <footer>✦ Planeswalker · All {ids.length} achievements · {itemName('honors')} unlocked</footer>}
    </section>
  </dialog>;
}
