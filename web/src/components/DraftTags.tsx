import { useEffect, useState } from 'react';
import type { DraftView, PickedCard } from '@playmat/shared';
import { cardRoles, draftRoles, primaryRole, roleNames, type Corrections, type RoleIndex } from '../draftRoles';

type Edits = Record<string, Corrections>;
function saved(key: string): Edits {
  try { return JSON.parse(localStorage.getItem(key) ?? '{}') ?? {}; }
  catch { return {}; }
}

export function useDraftTags(view: DraftView, seat: number, visible: boolean) {
  const key = `playmat-tags:${view.config.draftId}:${seat}`;
  const [edits, setEdits] = useState(() => saved(key));
  const [editing, edit] = useState<PickedCard | null>(null);
  const [index, setIndex] = useState<RoleIndex>();
  const [failed, setFailed] = useState(false);
  const codes = view.config.setCodes?.join(',') ?? '';
  const enabled = visible || !!editing;
  useEffect(() => {
    if (!codes || !enabled || index) return;
    let active = true;
    draftRoles(codes.split(',')).then(data => {
      if (active) setIndex(data);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [codes, enabled, index]);

  const status = index ? 'Scryfall + card text' : !codes || failed ? 'Card text' : 'Loading Scryfall roles…';
  const roles = (p: PickedCard) => cardRoles(view.catalog.get(p.k)!, index, edits[p.id]);
  const role = (p: PickedCard) => primaryRole(roles(p), edits[p.id]);
  const update = (id: string, change?: Corrections) => {
    const next = { ...edits };
    if (change) next[id] = change;
    else delete next[id];
    setEdits(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Session only. */ }
  };

  const editor = editing && (() => {
    const id = editing.id;
    const selected = role(editing);
    const suggested = cardRoles(view.catalog.get(editing.k)!, index);
    const options = [...new Set([...suggested, ...roleNames, ...Object.values(edits).flatMap(e => [...e.add, ...e.remove]), 'Untagged'])];
    const choose = (name: string) => {
      const old = edits[id] ?? { add: [], remove: [] };
      const add = new Set(old.add);
      if (!roleNames.includes(name) && name !== 'Untagged') add.add(name);
      update(id, { primary: name, add: [...add], remove: old.remove.filter(t => t !== name) });
    };
    return (
      <div className="modal-backdrop" onClick={() => edit(null)} onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape') edit(null);
      }}>
        <div className="modal draft-tags" role="dialog" aria-modal="true" aria-label="Edit tags" onClick={e => e.stopPropagation()}>
          <h3>{view.catalog.get(editing.k)!.sf.name}</h3>
          <span className="subtle">{status} · Saved for this copy in this browser</span>
          <span>Choose one role. Suggested roles are marked ★.</span>
          <div className="tag-options">
            {options.map(name => (
              <button key={name} aria-pressed={selected === name} className={selected === name ? 'primary' : ''}
                onClick={() => choose(name)}>{suggested.includes(name) && <span aria-hidden="true">★ </span>}{name}</button>
            ))}
          </div>
          <form onSubmit={e => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem('tag') as HTMLInputElement;
            const value = input.value.trim();
            const name = options.find(t => t.toLowerCase() === value.toLowerCase()) ?? value;
            if (!name || name.toLowerCase() === 'untagged') return;
            choose(name);
            input.value = '';
          }}>
            <input autoFocus name="tag" maxLength={32} placeholder="New tag" aria-label="New tag" />
            <button>Add tag</button>
          </form>
          <div className="modal-head">
            <button className="small" onClick={() => update(id)}>Reset to automatic</button>
            <button className="primary" onClick={() => edit(null)}>Done</button>
          </div>
        </div>
      </div>
    );
  })();
  return { editor, edit, role, status };
}
