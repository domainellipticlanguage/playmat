#!/usr/bin/env node
/**
 * Realistic mode, are we looking at the same table? (Headless; needs
 * `npm run dev`.) Two players, one room; one of them loses the connection,
 * misses messages or has the window covered up while things happen. Afterward
 * both tables must match: things, where they are, spills, cards, cuts, fires.
 */
import { chromium } from 'playwright';

const BASE = process.env.PLAYMAT_URL ?? 'http://localhost:5173';
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok ? ` — ${JSON.stringify(detail)}` : ''}`);
};
const browser = await chromium.launch({ args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors = [];

async function player(name, code) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } });
  await ctx.addInitScript(() => {
    localStorage.setItem('playmat-realism-quality', '1');
    // A window that can be covered up: no frames, and it says it's hidden.
    let covered = false;
    let waiting = [];
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (f) => (covered ? (waiting.push(f), -1) : raf(f));
    Object.defineProperty(document, 'hidden', { get: () => covered });
    Object.defineProperty(document, 'visibilityState', { get: () => (covered ? 'hidden' : 'visible') });
    window.__cover = (on) => {
      covered = on;
      document.dispatchEvent(new Event('visibilitychange'));
      if (!on) for (const f of waiting.splice(0)) raf(f);
    };
  });
  const page = await ctx.newPage();
  const net = (page.net = { down: false, lose: 0, links: new Set(), fx: 0 });
  await page.routeWebSocket(/^ws.*(event|realtime|8787|8788)/, (ws) => {
    if (net.down) return ws.close();
    const server = ws.connectToServer();
    net.links.add(ws);
    const lost = (m) => net.down || (String(m).includes('\\"t\\":\\"fx\\"') && Math.random() < net.lose);
    ws.onMessage((m) => {
      if (String(m).includes('\\"t\\":\\"fx\\"')) net.fx++;
      if (!lost(m)) server.send(m);
    });
    server.onMessage((m) => { if (!lost(m)) ws.send(m); });
  });
  net.cut = async () => {
    net.down = true;
    for (const ws of net.links) await ws.close().catch(() => {});
    net.links.clear();
  };
  page.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  await page.goto(code ? `${BASE}/?room=${code}` : BASE);
  await page.getByPlaceholder('Your display name').fill(name);
  await page.getByRole('button', { name: code ? /^Join/ : 'Create a room' }).first().click();
  await page.locator('.battlefield-viewport').waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => window.__game.getState().synced);
  if (!code) {
    await page.waitForTimeout(800);
    await page.locator('textarea').fill('12 Forest');
    await page.getByRole('button', { name: 'Resolve decklist' }).click();
    const choose = page.getByRole('button', { name: /Choose this deck/ });
    const keep = page.getByRole('button', { name: /^Keep/ });
    await choose.or(keep).first().waitFor({ timeout: 25_000 });
    if (await choose.isVisible().catch(() => false)) await choose.click();
    await keep.click({ timeout: 15_000 });
  }
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const was = Engine.prototype.draw;
    Engine.prototype.draw = function () { window.__engine = this; return was.call(this); };
  });
  return page;
}
const R = (page, f, arg) =>
  page.evaluate(async ([src, a]) => new Function('s', 'a', `return (${src})(s, a)`)(await import('/src/realism/sync.ts'), a), [f.toString(), arg]);

const ann = await player('Ann');
const bob = await player('Bob', await ann.evaluate(() => window.__game.getState().session.roomCode));
await ann.evaluate(async () => {
  const g = window.__game.getState();
  const me = g.session.playerId;
  const { sendState } = await import('/src/connection.ts');
  const mk = (guid, n, x, y) => [
    { t: 'pool', g: g.room.gameId, by: me, seq: Date.now(), chunk: 900 + n, nChunks: 1, cards: [{ guid, ownerId: me, isToken: true, custom: { name: guid, typeLine: 'Token Creature — Goblin', power: '1', toughness: '1' } }] },
    { t: 'card', g: g.room.gameId, by: me, seq: 1, card: { guid, zone: 'battlefield', ownerId: me, controllerId: me, x, y, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 } },
  ];
  sendState([...mk('tokA', 0, 1200, 1250), ...mk('tokB', 1, 700, 1800)]);
});
await R(ann, (s) => s.setMode('on'));
for (const p of [ann, bob]) await p.waitForFunction(() => window.__engine, null, { timeout: 30_000 });

/** All there is to see, as this one sees it. */
const look = (page) => R(page, async (s) => {
  const e = window.__engine;
  const st = s.useRealism.getState();
  const at = e.fluid?.present ? await e.fluid.sample() : null;
  const wet = [];
  if (at) for (let y = 100; y < 2400; y += 50) for (let x = 100; x < 2400; x += 50) if (at(x, y)) wet.push(`${x},${y}`);
  return {
    mode: st.mode,
    things: Object.fromEntries([...e.entities.values()].map((o) => [o.rec.id, { kind: o.rec.kind, state: o.rec.state, fill: o.rec.fill, p: o.shownP.toArray(), up: 1 - 2 * (o.shownQ.x ** 2 + o.shownQ.y ** 2), q: o.shownQ.toArray() }])),
    cards: Object.entries(st.stains).flatMap(([g, t]) => ['wet', 'dust', 'burnt'].filter((k) => t[k]).map((k) => `${g} ${k}`)).sort(),
    cuts: st.cuts.map((c) => c.id).sort(),
    fires: Object.keys(st.fires).sort(),
    wet,
  };
});
/** What differs, in words. */
async function differs() {
  const [a, b] = [await look(ann), await look(bob)];
  const out = [];
  if (a.mode !== b.mode) out.push(`mode ${a.mode}/${b.mode}`);
  for (const id of new Set([...Object.keys(a.things), ...Object.keys(b.things)])) {
    const [x, y] = [a.things[id], b.things[id]];
    if (!x || !y) { out.push(`${(x ?? y).kind} only ${x ? 'Ann' : 'Bob'} has`); continue; }
    if (['cat'].includes(x.kind)) continue;
    const off = Math.hypot(...x.p.map((v, i) => v - y.p[i]));
    const turn = 2 * Math.acos(Math.min(1, Math.abs(x.q.reduce((n, v, i) => n + v * y.q[i], 0))));
    if (off > 0.15 || turn > 0.15) out.push(`${x.kind} ${off.toFixed(2)} apart, turned ${turn.toFixed(2)}`);
    if (Math.abs(x.fill - y.fill) > 0.1) out.push(`${x.kind} ${x.fill.toFixed(2)}/${y.fill.toFixed(2)} full`);
  }
  for (const k of ['cards', 'cuts', 'fires']) if (a[k].join() !== b[k].join()) out.push(`${k}: ${a[k].join(' ') || 'none'} / ${b[k].join(' ') || 'none'}`);
  // Two screens' spills are never quite the same shape.
  const [wa, wb] = [new Set(a.wet), new Set(b.wet)];
  const both = a.wet.filter((c) => wb.has(c)).length;
  const any = new Set([...wa, ...wb]).size;
  if (any > 12 && both / any < 0.45) out.push(`spills ${wa.size}/${wb.size} wet, ${both} in common`);
  return out;
}
const agree = async (name, ms = 12_000) => {
  const t = Date.now();
  let d;
  do {
    await ann.waitForTimeout(700);
    d = await differs();
  } while (d.length && Date.now() - t < ms);
  check(name, !d.length, d);
  if (process.env.TIMES) console.log(`      ${((Date.now() - t) / 1000).toFixed(1)} s`);
};
const clean = async () => {
  for (const p of [ann, bob]) { p.net.lose = 0; await R(p, (s) => s.clearTable()); }
  await ann.waitForTimeout(800);
};
const tip = (page, kind) => R(page, (s, kind) => {
  const e = window.__engine;
  const o = [...e.entities.values()].find((o) => o.rec.kind === kind);
  e.claim(o);
  o.body.setLinvel({ x: 3, y: 2, z: 10 }, true);
  o.body.setAngvel({ x: -6, y: 8, z: 0 }, true);
}, kind);
const set = (page) => R(page, (s) => {
  s.spawn('solo', { x: 1000, y: 900 });
  s.spawn('rum', { x: 1500, y: 900 });
  s.spawn('stein', { x: 900, y: 1500 });
  s.spawn('pretzel', { x: 1500, y: 1500 });
});

// --- nothing wrong ---
await set(ann);
await ann.waitForTimeout(3000);
await tip(ann, 'solo');
await tip(bob, 'stein');
await ann.waitForTimeout(6000);
await agree('two players knocking drinks over see the same table');

// --- one of them drops out, and it all happens without them ---
const without = async () => {
  await tip(ann, 'solo');
  await ann.waitForTimeout(5000);
  await R(ann, (s) => {
    s.stain('wet', ['tokB']);
    s.stain('clean', ['tokA']);
    s.carve([300, 300, 600, 420, 700, 300]);
    s.douse(['tokA']);
    const of = (k) => [...s.props.values()].find((p) => p.kind === k)?.id;
    s.removeProps([of('pretzel')]);
    s.spawn('gin', { x: 1800, y: 1300 });
  });
  await ann.waitForTimeout(4000);
};
const before = async () => {
  await clean();
  await set(ann);
  await R(ann, (s) => { s.stain('wet', ['tokA']); s.ignite(['tokA']); });
  await ann.waitForTimeout(3500);
};
await before();
await bob.net.cut();
await without();
bob.net.down = false;
await bob.waitForFunction(() => window.__game.getState().connStatus === 'open' || window.__game.getState().connStatus === 'connected', null, { timeout: 40_000 }).catch(() => {});
await agree('back from a lost connection, it all matches', 25_000);

// --- mopped up and cleared while away ---
await before();
await R(ann, (s) => s.carve([300, 300, 600, 420, 700, 300]));
await tip(ann, 'stein');
await ann.waitForTimeout(5000);
await bob.net.cut();
await R(ann, (s) => s.clearTable());
await ann.waitForTimeout(1000);
bob.net.down = false;
await agree('…and so does a table cleared in the meantime', 25_000);

// --- both fiddle while apart ---
await before();
await bob.net.cut();
await tip(ann, 'solo');
await tip(bob, 'rum');
await R(bob, (s) => { s.spawn('lager', { x: 1900, y: 700 }); s.stain('dust', ['tokB']); });
await ann.waitForTimeout(6000);
bob.net.down = false;
await agree('what both did while apart ends up the same for both', 25_000);

// --- the window's covered up ---
await before();
await bob.evaluate(() => window.__cover(true));
await without();
await bob.evaluate(() => window.__cover(false));
await agree('uncovering a window that was behind another', 25_000);

// --- a cat whose window is covered up still knows a fish, a flame or a bang ---
for (const what of ['fish', 'flame', 'bang']) {
  await clean();
  await R(bob, (s) => s.spawn('cat', { x: 1200, y: 1200 }));
  const cat = () => R(ann, (s) => {
    const o = [...window.__engine.entities.values()].find((o) => o.whim);
    return o && { x: o.shownP.x, y: o.shownP.y, state: o.rec.state, by: o.rec.by, mine: window.__engine.mine(o) };
  });
  let sat;
  for (let i = 0; i < 100 && !((sat = await cat())?.state === 1); i++) await ann.waitForTimeout(150);
  await bob.evaluate(() => window.__cover(true));
  await ann.waitForTimeout(600);
  sat = await cat();
  const theirs = !sat.mine && sat.state === 1;
  await R(ann, async (s, [what, at]) => {
    if (what === 'fish') s.spawn('fish', { x: at.x * 100 + 450, y: -at.y * 100 });
    if (what === 'flame') {
      s.spawn('joint', { x: at.x * 100 + 250, y: -at.y * 100 });
      s.ignite([[...s.props.values()].find((p) => p.kind === 'joint').id]);
    }
    if (what === 'bang') s.sendBlast([], [[at.x + 3, at.y, 0.3]]);
  }, [what, sat]);
  let went = false;
  for (let i = 0; i < (what === 'fish' ? 160 : 60) && !went; i++) {
    await ann.waitForTimeout(150);
    const now = await cat();
    went = what === 'fish'
      ? i > 10 && !(await R(ann, (s) => [...s.props.values()].some((p) => p.kind === 'fish')))
      : !now || Math.hypot(now.x - sat.x, now.y - sat.y) > 1.5;
  }
  check(`a cat minded by a covered window still minds a ${what}`, theirs && went, [sat, await cat()]);
  await bob.evaluate(() => window.__cover(false));
  await ann.waitForTimeout(2500);
  const both = await Promise.all([ann, bob].map((p) => R(p, () => [...window.__engine.entities.values()].filter((o) => o.whim).map((o) => [o.rec.by, ...o.shownP.toArray()]))));
  check('…and once uncovered, it is in one place and has one minder', both[0].length === both[1].length && both[0].every((c, i) => c[0] === both[1][i][0] && Math.hypot(c[1] - both[1][i][1], c[2] - both[1][i][2]) < 1.5), both);
}

// --- messages go missing ---
await before();
bob.net.lose = 0.5;
await without();
await tip(ann, 'stein');
await ann.waitForTimeout(5000);
bob.net.lose = 0;
await agree('half the messages lost, and nobody the wiser', 45_000);

// --- quarters: everyone has to see the same shot go in, or not ---
await clean();
const odd = [];
const sunk = { in: 0, out: 0 };
for (let i = 0; i < 14; i++) {
  await R(ann, (s) => { s.clearTable(); s.spawn('rum', { x: 1200, y: 1000 }); });
  const shooter = i % 2 ? bob : ann;
  const g = await shooter.evaluate(async () => {
    const id = crypto.randomUUID();
    const { addDie } = await import('/src/actions.ts');
    addDie({ x: 1200, y: 1600 }, { value: 2, sides: 2 }, undefined, id);
    return id;
  });
  await ann.waitForTimeout(1500);
  // As if pulled back just so; luck sees to the rest.
  await shooter.evaluate((g) => {
    const e = window.__engine;
    e.setRolling(g);
    const c = [...e.entities.values()].find((o) => o.rec.id.includes(g));
    const cup = [...e.entities.values()].find((o) => o.rec.kind === 'rum');
    c.body.setTranslation({ x: 12, y: -16, z: 3.2 }, true);
    // Whichever pull comes down nearest the middle of it.
    let best = [Infinity, null];
    const flat = { rayFrom: (o) => o, onPlane: (o) => c.shownP.clone().set(0, o.y, 0) };
    for (let pull = 1; pull < 4; pull += 0.01) {
      const v = e.shot.call(flat, { start: { y: 0 }, at: { y: -pull }, prop: c }, { how: 'bounce', hop: 5.5 });
      const { pts, bounce } = e.path.call({ shot: () => v.clone(), overTable: () => true }, { prop: c }, { how: 'bounce' });
      const rim = cup.shownP.z + cup.model.vessel.zLip;
      const at = pts.findIndex((p, i) => i > bounce && pts[i - 1].z >= rim && p.z < rim);
      const miss = at > 0 ? Math.abs((pts[at].y + pts[at - 1].y) / 2 - cup.shownP.y) : Infinity;
      if (miss < best[0]) best = [miss, v];
    }
    c.body.setLinvel(best[1], true);
    c.bank = best[1].z;
  }, g);
  await ann.waitForTimeout(4500);
  const [a, b] = await Promise.all([ann, bob].map((p) => p.evaluate((g) => !!window.__engine.dice.get(g)?.cup, g)));
  sunk[a ? 'in' : 'out']++;
  if (a !== b) odd.push([i, a, b]);
  await ann.evaluate(async (g) => (await import('/src/actions.ts')).removeDice([g]), g);
}
check(`everyone agrees whether a quarter went in (${sunk.in} in, ${sunk.out} out)`, !odd.length && sunk.in > 0 && sunk.out > 0, odd);

// --- a refresh ---
await before();
await tip(ann, 'stein');
await ann.waitForTimeout(6000);
await bob.reload();
await bob.locator('.battlefield-viewport').waitFor({ timeout: 15_000 });
await bob.evaluate(async () => {
  const { Engine } = await import('/src/realism/engine.ts');
  const was = Engine.prototype.draw;
  Engine.prototype.draw = function () { window.__engine = this; return was.call(this); };
});
await bob.waitForFunction(() => window.__engine, null, { timeout: 30_000 });
await agree('after a refresh, spills and all', 25_000);

// --- and it costs next to nothing ---
await ann.waitForTimeout(8000);
ann.net.fx = bob.net.fx = 0;
await ann.waitForTimeout(60_000);
check('a minute of nothing happening says next to nothing', ann.net.fx + bob.net.fx <= 8, [ann.net.fx, bob.net.fx]);
check('no errors', !errors.length, errors);
await browser.close();
const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} failed` : `\nAll ${results.length} passed`);
process.exit(failed ? 1 : 0);
