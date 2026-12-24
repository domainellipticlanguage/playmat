import { isLand, type DraftCard } from '@playmat/shared';

const queries = {
  Ramp: 'ramp', Draw: 'draw', 'Targeted removal': 'spot-removal', 'Board wipes': 'board-wipe',
  Protection: 'protection', Recursion: 'recursion', Tutors: 'tutor',
};
export const roleNames = [...Object.keys(queries), 'Mana fixing', 'Lands'];
export type RoleIndex = Record<string, string[]>;
export type Corrections = { add: string[]; remove: string[]; primary?: string };

// A saved choice wins, including manual tags from before single-role grouping.
export function primaryRole(roles: string[], edits?: Corrections): string {
  if (edits?.primary) return edits.primary;
  const manual = edits?.add.at(-1);
  if (manual && roles.includes(manual)) return manual;
  const priority = ['Lands', 'Board wipes', 'Targeted removal', 'Ramp', 'Draw', 'Protection', 'Recursion', 'Tutors', 'Mana fixing'];
  return priority.find(role => roles.includes(role)) ?? roles[0] ?? 'Untagged';
}

// Cubes, older drafts and offline players can still organize their picks.
export function cardRoles(card: DraftCard, index?: RoleIndex, edits?: Corrections): string[] {
  const text = card.sf.faces.map(f => f.oracle ?? '').join(' ');
  const land = isLand(card);
  const result = new Set<string>(index?.[card.sf.name]);
  if (land) result.add('Lands');
  if (/mana of any (one )?color|mana in any combination of colors|search your library for (?:up to two |a |two )?basic land/i.test(text)
    || (land && (card.ci.length > 1 || /add .*?\{[WUBRG]\}.*?\{[WUBRG]\}/i.test(text)))) result.add('Mana fixing');
  if (!index) {
    if (!land && (/\{T\}: Add |create .*treasure token/i.test(text) || /search your library for .*land.*onto the battlefield/i.test(text))) result.add('Ramp');
    if (/draws? (?:a|one|two|three|four|X|that many) cards?/i.test(text)) result.add('Draw');
    if (/(destroy|exile) (up to \w+ )?target/i.test(text)) result.add('Targeted removal');
    if (/(destroy|exile) all (?:\w+ )?(creatures|permanents|artifacts|enchantments)/i.test(text)) result.add('Board wipes');
    if (/hexproof|indestructible|protection from/i.test(text)) result.add('Protection');
    if (/return .*from your graveyard/i.test(text)) result.add('Recursion');
    if (/search your library for/i.test(text)) result.add('Tutors');
  }
  for (const tag of edits?.remove ?? []) result.delete(tag);
  for (const tag of edits?.add ?? []) result.add(tag);
  return [...result];
}

const pending = new Map<string, Promise<RoleIndex>>();
async function lookup(code: string): Promise<RoleIndex> {
  const key = 'playmat-roles-v1:' + code;
  try {
    const cached = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (cached?.expires > Date.now()) return cached.index;
  } catch { /* Cache miss. */ }
  const index: RoleIndex = Object.create(null);
  for (const [role, tag] of Object.entries(queries)) {
    const query = encodeURIComponent(`set:${code} otag:${tag}`);
    for (let page = 1; ; page++) {
      await new Promise(resolve => setTimeout(resolve, 200));
      const res = await fetch(`https://api.scryfall.com/cards/search?q=${query}&page=${page}`, { signal: AbortSignal.timeout(12000) });
      if (res.status === 404) break;
      if (!res.ok) throw new Error('Tag search failed');
      const json = await res.json();
      for (const card of json.data) (index[card.name] ??= []).push(role);
      if (!json.has_more) break;
    }
  }
  try {
    localStorage.setItem(key, JSON.stringify({ index, expires: Date.now() + 7 * 86400000 }));
  } catch { /* The in-memory index still works. */ }
  return index;
}

// A mixed-set draft loads each set once, sequentially, without blocking picks.
export async function draftRoles(codes: string[]): Promise<RoleIndex> {
  const index: RoleIndex = Object.create(null);
  for (const code of codes) {
    if (!/^[a-z0-9]{2,8}$/i.test(code)) throw new Error('Invalid set');
    if (!pending.has(code)) pending.set(code, lookup(code).catch(err => {
      pending.delete(code);
      throw err;
    }));
    Object.assign(index, await pending.get(code));
  }
  return index;
}
