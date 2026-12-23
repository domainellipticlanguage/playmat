#!/usr/bin/env node
/**
 * Realism mode check (headless; needs `npm run dev`): two players, one room.
 * Mode, props, spills, wet cards, thrown cards, carvings and dice reach the
 * other side; a latecomer is told what's on the table; a settled table goes
 * quiet on the wire. SHOT=<dir> saves screenshots.
 */
import { chromium } from 'playwright';

const BASE = process.env.PLAYMAT_URL ?? 'http://localhost:5173';
const SHOT = process.env.SHOT;
const trayOnly = process.argv.includes('--tray');
const scorchOnly = process.argv.includes('--scorch');
const sliceOnly = process.argv.includes('--slice');
const roastOnly = sliceOnly || process.argv.includes('--roast');
const physicsOnly = process.argv.includes('--physics');
const heatOnly = process.argv.includes('--heat');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok && detail !== '' ? ` — ${JSON.stringify(detail)}` : ''}`);
};

const browser = await chromium.launch({ args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const errors = [];
async function player(name, code) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: Number(process.env.DPR ?? 1) });
  // Software rendering is slow; don't let the speed governor bow out.
  await ctx.addInitScript((q) => localStorage.setItem('playmat-realism-quality', q), process.env.QUALITY ?? '1');
  await ctx.addInitScript(() => performance.setResourceTimingBufferSize(3000));
  const page = await ctx.newPage();
  page.fx = 0;
  page.on('pageerror', (e) => errors.push(`${name}: ${e}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${name}: ${m.text()}`);
    if (m.text().startsWith('[wire] ⇡ send ephemeral/fx')) page.fx++;
  });
  await page.goto(code ? `${BASE}/?room=${code}` : BASE);
  await page.getByPlaceholder('Your display name').fill(name);
  await page.getByRole('button', { name: code ? /^Join/ : 'Create a room' }).first().click();
  await page.locator('.battlefield-viewport').waitFor({ timeout: 15_000 });
  await page.waitForFunction(() => window.__game.getState().synced);
  await page.waitForTimeout(800);
  if (!code && !heatOnly && !physicsOnly && !roastOnly && !trayOnly && !scorchOnly) {
    await page.locator('textarea').fill('12 Forest\n1 Ruin Crab');
    await page.getByRole('button', { name: 'Resolve decklist' }).click();
    const choose = page.getByRole('button', { name: /Choose this deck/ });
    const keep = page.getByRole('button', { name: /^Keep/ });
    await choose.or(keep).first().waitFor({ timeout: 25_000 });
    if (await choose.isVisible().catch(() => false)) await choose.click();
    await keep.click({ timeout: 15_000 });
  }
  await page.keyboard.press('Escape');
  return page;
}
const R = (page, f, arg) =>
  page.evaluate(async ([src, a]) => {
    const sync = await import(window.__syncUrl ??= performance.getEntriesByType('resource')
      .findLast(r => r.name.includes('/src/realism/sync.ts'))?.name ?? '/src/realism/sync.ts');
    const view = await import('/src/view.ts');
    return new Function('sync', 'view', 'game', 'a', `return (${src})(sync, view, game, a)`)(sync, view, window.__game, a);
  }, [f.toString(), arg]);
const propsOf = (page) => R(page, (sync) => [...sync.props.values()]);
const until = async (f, ms = 15_000) => {
  const t = Date.now();
  let v;
  while (Date.now() - t < ms) {
    v = await f();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 200));
  }
  return v;
};
const shot = async (page, name) => SHOT && page.screenshot({ path: `${SHOT}/${name}.png` });
const toScreen = (page, x, y) =>
  R(page, (sync, view, game, a) => {
    const r = document.querySelector('.battlefield-viewport').getBoundingClientRect();
    const p = view.worldToScreen(view.liveView.current, a[0], a[1]);
    return { x: p.x + r.left, y: p.y + r.top };
  }, [x, y]);

const ann = await player('Ann');
const code = await ann.evaluate(() => window.__game.getState().session.roomCode);
const bob = await player('Bob', code);

const engineOf = (page) => page.evaluate(async () => {
  // Match the loaded Vite revision after a hot update.
  const module = performance.getEntriesByType('resource').findLast(r => r.name.includes('/src/realism/engine.ts'));
  const { Engine } = await import(module?.name ?? '/src/realism/engine.ts');
  if (Engine.prototype.seen) return;
  const was = Engine.prototype.draw;
  Engine.prototype.seen = true;
  Engine.prototype.draw = function () { window.__engine = this; return was.call(this); };
});
// --heat runs without deck resolution. Supply repeatable knife contacts and
// flame locations, then let the two real engines simulate and exchange state.
if (heatOnly || physicsOnly || roastOnly || trayOnly || scorchOnly) {
  await R(ann, s => s.setMode('on'));
  await until(() => R(bob, s => s.useRealism.getState().mode === 'on'));
  await until(() => R(ann, s => s.useRealism.getState().drawing));
  await engineOf(ann);
  if (scorchOnly) {
    await engineOf(bob);
    const marks = page => R(page, s => s.useRealism.getState().scorches);
    const near = (list, x, y, d = 80) => list.filter(m => Math.hypot(m.x - x, m.y - y) < d);
    const item = (id, kind, x, y, z, more = {}) => ({ id, kind, p: [x / 100, -y / 100, z], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0, ...more });
    const put = list => R(ann, (s, v, g, l) => s.place(l), list);
    // Start each fire from the engine, as a flame would: it's whoever lit it who says what it marked.
    const light = ids => ann.evaluate(ids => { window.__engine.light(ids); window.__engine.wake(); }, ids);
    const token = (guid, x, y) => ann.evaluate(async ([guid, x, y]) => {
      const actions = await import('/src/actions.ts');
      const ownerId = window.__game.getState().session.playerId;
      actions.createTokens([{ guid, ownerId, isToken: true, custom: { name: guid, typeLine: 'Token' } }], { x, y });
      actions.moveCardsGroup([{ guid, x, y }]);
    }, [guid, x, y]);

    // On bare wood in the middle, and on Ann's mat.
    const mat = await R(ann, (s, v, g) => v.matRect(g.getState().session.seat, q => g.getState().players.some(p => p.seat === q)));
    const cloth = { x: Math.round((mat.x0 + mat.x1) / 2), y: Math.round((mat.y0 + mat.y1) / 2) };
    await put([item('wood', 'pizza', 1200, 1200, 0.3), item('cloth', 'pizza', cloth.x, cloth.y, 0.3)]);
    await token('kindling', 1200, 800);
    await until(async () => (await propsOf(ann)).every(p => p.state === 1), 4000);
    await ann.waitForTimeout(500);
    await light(['wood', 'cloth', 'kindling']);
    check('food that burns scorches the wood and the mat, on both screens', await until(async () => {
      const m = await marks(bob);
      return near(m, 1200, 1200)[0]?.heat > 0.85 && near(m, cloth.x, cloth.y)[0]?.heat > 0.85;
    }, 30_000), await marks(bob));
    check('so does a card', near(await marks(bob), 1200, 800)[0]?.heat === 1, await marks(bob));
    await until(async () => !(await propsOf(ann)).length, 12_000);
    await ann.evaluate(async () => (await import('/src/actions.ts')).moveCardsGroup([{ guid: 'kindling', x: 1200, y: 480 }]));

    // Something burning on a card marks the card, not the table.
    const count = (await marks(ann)).length;
    await token('shield', 1600, 1200);
    await put([item('covered', 'cheeto', 1600, 1200, 0.5)]);
    await ann.waitForTimeout(1500);
    await R(ann, s => s.stain('wet', ['shield'], [0]));
    await light(['covered']);
    await ann.waitForTimeout(9000);
    check('a card takes the burn for the table', (await marks(ann)).length === count, await marks(ann));
    await ann.evaluate(async () => (await import('/src/actions.ts')).moveCardsGroup([{ guid: 'shield', x: 1600, y: 480 }]));

    await put([item('bang', 'lighter', 1650, 1200, 0.3, { wear: 0.97 })]);
    check('a lighter going off leaves a blast mark', await until(async () =>
      (await marks(bob)).some(m => m.kind === 'blast' && Math.hypot(m.x - 1650, m.y - 1200) < 250), 10_000), await marks(bob));

    // A puddle of spirits, as if poured.
    for (const page of [ann, bob]) {
      await page.evaluate(() => {
        const g = window.__engine;
        for (let i = 0; i < 40; i++) {
          const [x, y] = [750 + 90 * Math.cos(i), 1200 + 60 * Math.sin(i * 1.7)];
          const d = { amount: 1400, absorb: [0.07, 0.04, 0.03], proof: 0.5, spirit: 0.75, fizz: false, mine: false };
          g.fluid.splat({ x, y, vx: 0, vy: 0, ...d });
          g.pool(x, y, d, performance.now());
        }
        g.wake(1500);
      });
    }
    await ann.waitForTimeout(1500);
    await ann.evaluate(() => window.__engine.touchOff(750, 1200));
    check('burning spirits singe what they were on', await until(async () =>
      near(await marks(bob), 750, 1200, 200).some(m => m.kind === 'flash'), 9000), await marks(bob));
    await until(async () => !Object.keys(await R(ann, s => s.useRealism.getState().fires)).length, 20_000);

    const lit = { fill: 0, wear: 0.1 };
    await put([item('butt', 'joint', 1150, 1500, 0.25, lit)]);
    check('a lit joint left on the table marks it', await until(async () =>
      (await marks(bob)).some(m => m.w === 34), 40_000), await marks(bob));
    await R(ann, s => s.removeProps([...s.props.keys()]));

    // On a card, it goes through the card instead.
    const onCard = async (page, guid) => (await marks(page)).filter(m => m.on === guid);
    await token('coffee', 1600, 1750);
    await ann.waitForTimeout(800);
    const bare = (await marks(ann)).filter(m => !m.on).length;
    await put([item('ember', 'joint', 1600, 1750, 0.3, lit)]);
    check('a lit joint left on a card burns a hole in it', await until(async () => (await onCard(bob, 'coffee')).some(m => m.heat >= 0.6), 45_000), await marks(bob));
    check('…right through, on both screens', await until(async () => (await Promise.all([ann, bob].map(p => p.evaluate(() =>
      getComputedStyle(document.querySelector('.tcard[data-guid="coffee"] .cardframe')).maskImage.startsWith('url('))))).every(Boolean), 3000));
    check('…without setting it alight, or marking the table', !(await R(bob, s => s.useRealism.getState().fires.coffee || s.useRealism.getState().stains.coffee?.burnt))
      && (await marks(ann)).filter(m => !m.on).length === bare, await marks(ann));
    await R(ann, s => s.removeProps(['ember']));
    await token('flambe', 900, 1750);
    await R(ann, s => s.stain('wet', ['flambe'], [1]));
    await put([item('match', 'joint', 900, 1750, 0.3, lit)]);
    check('a card soaked in spirits it sets alight', await until(() => R(bob, s => !!s.useRealism.getState().fires.flambe), 20_000));
    await R(ann, s => { s.removeProps(['match']); s.douse(['flambe']); });

    // The shield's still wet.
    await put([item('damp', 'joint', 1600, 480, 0.3, lit)]);
    await ann.waitForTimeout(16_000);
    await R(ann, s => s.removeProps(['damp']));

    // Flick a lighter and hold it to the bare wood; first only in passing.
    await put([item('zippo', 'lighter', 900, 1000, 0.3)]);
    await until(async () => (await propsOf(ann)).every(p => p.state === 1), 4000);
    const grip = await ann.evaluate(() => { const g = window.__engine; return g.against(g.entities.get('zippo').shownP); });
    const move = async (x, y, steps = 8) => { const p = await toScreen(ann, x, y); await ann.mouse.move(p.x, p.y, { steps }); };
    const before = (await marks(ann)).length;
    await move(grip.x, grip.y);
    await ann.mouse.down();
    await move(1000, 900);
    await move(1100, 900, 14);
    check('carrying a lighter over the table does nothing', (await marks(ann)).length === before);
    check('holding it to one spot scorches it', await until(async () => (await marks(bob)).length > before, 9000), await marks(ann));
    const shield = (page) => R(page, s => ({ ...s.useRealism.getState().stains.shield, fire: s.useRealism.getState().fires.shield }));
    check('a joint does nothing to a soggy card', (await shield(bob)).wet && !(await shield(bob)).parched && !(await onCard(bob, 'shield')).length, await marks(bob));
    await move(1600, 560, 14);
    await ann.waitForTimeout(1500);
    check('a lighter doesn\'t light a soggy card', !(await shield(bob)).fire && !(await shield(bob)).parched, await shield(bob));
    check('…but it dries it out', await until(async () => (await shield(bob)).parched, 5000), await shield(bob));
    check('…still warped', await until(() => bob.locator('[data-guid=shield].soaked.parched').count(), 2000));
    await shot(bob, 'parched');
    check('…and then it catches', await until(async () => (await shield(bob)).fire, 5000), await shield(bob));
    await ann.mouse.up();
    await R(ann, s => s.douse(['shield']));
    await R(ann, s => s.removeProps([...s.props.keys()]));
    await ann.waitForTimeout(2500);
    await shot(ann, 'scorches');
    await shot(bob, 'scorches-bob');
    if (SHOT) {
      const crop = async (name, x, y) => {
        const p = await toScreen(ann, x, y);
        await ann.mouse.move(p.x, p.y);
        await ann.mouse.wheel(0, -700);
        await ann.waitForTimeout(400);
        await shot(ann, name);
        await ann.mouse.wheel(0, 700);
        await ann.waitForTimeout(300);
      };
      await crop('zoom-wood', 1200, 1200);
      await crop('zoom-cloth', cloth.x, cloth.y);
      await crop('zoom-card', 1200, 800);
      await crop('zoom-hole', 1600, 1750);
      await crop('zoom-blast', 1650, 1200);
      await crop('zoom-flash', 750, 1200);
    }

    const cat = await player('Cat', code);
    const ids = async page => (await marks(page)).map(m => m.id + m.n).join();
    check('someone who joins later sees the same marks', await until(async () => await ids(cat) === await ids(ann), 8000), await marks(cat));
    await cat.context().close();

    // Old marks fade, without anyone saying so.
    const ink = page => page.evaluate(() => {
      const c = document.querySelector('.scorched-table');
      if (!c) return 0;
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) n += d[i];
      return n;
    });
    const age = min => R(bob, (s, v, g, min) => s.useRealism.setState(o => ({ scorches: o.scorches.map(m => ({ ...m, n: (Date.now() - min * 60_000) * 10 })) })), min);
    const fresh = await ink(bob);
    await age(13);
    await bob.waitForTimeout(200);
    const faded = await ink(bob);
    await age(21);
    await bob.waitForTimeout(200);
    check('marks fade, and are gone after twenty minutes', fresh > 0 && faded > 0 && faded < fresh * 0.75 && await ink(bob) === 0, [fresh, faded, await ink(bob)]);

    await R(ann, s => s.dryEverything());
    check('…and mends the card', await until(() => bob.evaluate(() => getComputedStyle(document.querySelector('.tcard[data-guid="coffee"] .cardframe')).maskImage === 'none'), 3000));
    check('sanding the table takes them off', await until(async () => !(await marks(ann)).length && !(await marks(bob)).length, 3000));

    // Ice. One loose cube, one on a card; three more where they belong.
    await token('coaster', 1600, 1450);
    await put([item('cube', 'ice', 1100, 1300, 0.46), item('cold', 'ice', 1600, 1450, 0.5)]);
    await R(ann, s => s.spawn('water', { x: 700, y: 1300 }));
    await ann.waitForTimeout(2500);
    const wetAt = (page, x, y) => page.evaluate(async ([x, y]) => {
      const at = await window.__engine.fluid.sample();
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (at(x + i * 25, y + j * 25)) return true;
      return false;
    }, [x, y]);
    check('no puddle before it melts', !await wetAt(ann, 1100, 1300));
    for (const wear of [0.2, 0.4, 0.6]) {
      await ann.evaluate(wear => {
        const g = window.__engine;
        for (const e of g.entities.values()) if (e.model.ice) {
          e.rec = { ...e.rec, wear };
          g.publish(e, e.rec.state, performance.now());
        }
        g.wake();
      }, wear);
      await ann.waitForTimeout(1500);
    }
    check('melting ice leaves a puddle, on both screens', await until(async () => await wetAt(ann, 1100, 1300) && await wetAt(bob, 1100, 1300), 5000));
    check('and wets the card it was on', await until(() => R(bob, s => !!s.useRealism.getState().stains.coaster?.wet), 4000));
    check('but not from inside a glass', !await wetAt(ann, 700, 1300) && !await wetAt(bob, 700, 1300));
    await shot(ann, 'ice-puddle');
    check('no browser errors', !errors.length, errors);
    await browser.close();
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  if (trayOnly) {
    const menu = () => ann.getByRole('button', { name: '🍺 ▾' }).click();
    await menu();
    await ann.locator('.ctx-menu .item.has-sub', { hasText: 'Smokeables' }).hover();
    const smokeables = ann.locator('.ctx-menu.sub:visible .item');
    await smokeables.filter({ hasText: 'Ashtray' }).click({ timeout: 3000 });
    check('ashtray is the seventh smokeable', await smokeables.count() === 7 &&
      await until(async () => (await propsOf(bob)).some(p => p.kind === 'ashtray'), 2000));
    await ann.keyboard.press('Escape');
    await R(ann, s => s.clearTable());
    await R(ann, s => s.place([
      { id: 'tray', kind: 'ashtray', p: [12, -12, 0.51], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 },
      { id: 'joint', kind: 'joint', p: [7, -12, 0.25], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 0, wear: 0.1 },
    ]));
    const prop = async id => (await propsOf(bob)).find(p => p.id === id);
    const point = async id => {
      const p = await ann.evaluate(id => {
        const g = window.__engine;
        return g.against(g.entities.get(id).shownP);
      }, id);
      return toScreen(ann, p.x, p.y);
    };
    await until(async () => (await prop('joint'))?.state === 1 && (await prop('tray'))?.state === 1, 3500);
    await shot(ann, 'empty-tray');
    const from = await point('joint'), to = await point('tray');
    await ann.mouse.move(from.x, from.y);
    await ann.mouse.down();
    await ann.mouse.move(to.x, to.y, { steps: 14 });
    await ann.waitForTimeout(450);
    await ann.mouse.up();
    await ann.waitForTimeout(1200);
    const rested = await prop('joint');
    check('a lit joint settles in the grooves and drops ash', rested?.fill === 0 && rested.p[2] > 0.7 &&
      rested.p[2] < 1.1 && (await prop('tray')).wear > 0, await propsOf(ann));
    await shot(ann, 'resting-joint');
    const joint = await point('joint');
    await ann.mouse.click(joint.x, joint.y, { button: 'right' });
    await ann.locator('.ctx-menu .item', { hasText: 'Stub it out' }).click({ timeout: 2500 });
    check('stubbing out leaves more ash on both screens', await until(async () =>
      (await prop('joint')).fill === 1 && (await prop('tray')).wear > 0.15, 2500), await propsOf(ann));
    const spark = () => ann.evaluate(async () => {
      const g = window.__engine;
      const e = g.entities.get('joint');
      const buzz = await import('/src/realism/buzz.ts');
      buzz.soberUp();
      const was = e.rec.wear;
      for (let i = 0; i < 8; i++) g.holdFlame(g.against(g.spot(e, e.model.tip)), 0.1);
      return { lit: e.rec.fill < 0.5, used: e.rec.wear - was, high: buzz.buzzed() };
    });
    await ann.waitForTimeout(2600);
    const inTray = await spark();
    check('sparking it in the tray lights it, and is nobody\'s hit', inTray.lit && inTray.used < 0.03 && !inTray.high, inTray);
    check('…on both screens', await until(async () => (await prop('joint')).fill === 0, 2000));
    await R(ann, s => s.removeProps(['joint']));
    await ann.waitForTimeout(300);
    await R(ann, s => s.place([{ id: 'joint', kind: 'joint', p: [7, -12, 0.25], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 }]));
    await ann.waitForTimeout(1500);
    const out = await spark();
    check('out of it, it\'s a hit like always', out.lit && out.used > 0.05 && out.high, out);
    await ann.evaluate(async () => (await import('/src/realism/buzz.ts')).soberUp());
    // A stub of one, lit: too short to reach across, so it's the one notch.
    await R(ann, s => s.removeProps(['joint']));
    await ann.waitForTimeout(300);
    await R(ann, s => s.place([{ id: 'stub', kind: 'joint', p: [7, -12, 0.25], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 0, wear: 0.45 }]));
    await ann.waitForTimeout(2000);
    const take = async () => {
      const a = await point('stub');
      await ann.mouse.move(a.x, a.y);
      await ann.mouse.down();
      await ann.mouse.move(to.x, to.y, { steps: 14 });
      await ann.waitForTimeout(450);
    };
    await take();
    await ann.mouse.up();
    await ann.waitForTimeout(4000);
    const perched = await prop('stub');
    check('a short lit joint balances on one notch', perched.fill === 0 && perched.p[2] > 0.7 && perched.p[2] < 1.1 &&
      Math.hypot(perched.p[0] - 12, perched.p[1] + 12) < 0.6 && Math.abs(perched.q[0]) + Math.abs(perched.q[1]) < 0.15, perched);
    await shot(ann, 'one-notch');
    await take();
    check('carrying it over doesn\'t put it out', (await prop('stub')).fill === 0);
    for (let i = 0; i < 6; i++) {
      await ann.mouse.move(to.x + (i % 2 ? -14 : 14), to.y, { steps: 5 });
      await ann.waitForTimeout(60);
    }
    check('rubbing it in the tray does', await until(async () => (await prop('stub')).fill === 1, 2000), await prop('stub'));
    await ann.mouse.up();
    await R(ann, s => s.removeProps(['stub']));

    // An empty lighter is still plastic.
    await R(ann, s => s.place([{ id: 'early', kind: 'lighter', p: [8, -9.2, 0.3], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 }, { id: 'husk', kind: 'lighter', p: [8, -8, 0.3], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 0, wear: 0, damage: 2 }]));
    await ann.waitForTimeout(1000);
    await ann.evaluate(() => {
      const g = window.__engine, e = g.entities.get('husk'), cook = g.cook;
      g.cook = function (dt, now, out) {
        if (e.rec.damage < 4) out.push({ ...g.against(e.shownP), r: 17, heat: 0.8, smoke: 0.1 });
        else window.__caught ??= g.entities.get('early').rec.wear;
        g.busyUntil = now + 200;
        return cook.call(this, dt, now, out);
      };
      g.wake();
    });
    check('an empty lighter held in a flame catches', await until(async () => (await prop('husk')).damage >= 4, 12_000), await prop('husk'));
    check('…and shrivels, slowly, for everyone', await until(async () => (await prop('husk')).damage > 4.1, 10_000) && (await prop('husk')).damage < 4.5, await prop('husk'));
    // Whichever was there first.
    check('…and cooks a full one beside it', await until(async () => {
      const full = await prop('early');
      return !full || full.wear > await ann.evaluate(() => window.__caught) + 0.15;
    }, 12_000), await prop('early'));
    await R(ann, s => { s.removeProps(['early']); s.place([{ id: 'snack', kind: 'cheeto', p: [8, -9.1, 0.4], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 }]); });
    check('…and sets light to a snack, like any fire', await until(() => R(bob, s => !!s.useRealism.getState().fires.snack), 12_000), await propsOf(bob));
    await R(ann, s => s.removeProps(['snack']));
    await ann.evaluate(() => { const g = window.__engine; g.quench(g.entities.get('husk')); });
    check('…until somebody puts it out', await until(async () => (await prop('husk')).damage >= 5, 2000), await prop('husk'));
    await R(ann, s => { s.removeProps(['husk']); });

    // Smoked, ground, packed again.
    await R(ann, s => s.place([
      { id: 'bong', kind: 'bong', p: [16, -8, 4], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 },
      { id: 'bowl', kind: 'bowl', p: [8, -15, 0.5], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 },
      { id: 'mill', kind: 'grinder', p: [7, -11, 0.5], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 },
    ]));
    await ann.waitForTimeout(2000);
    const hits = async (id) => {
      for (let i = 0; i < 12; i++) {
        const was = JSON.stringify([(await prop(id)).wear, (await prop(id)).damage]);
        await ann.evaluate(id => { const g = window.__engine, e = g.entities.get(id); e.hitAt = -1e9; g.takeHit(e); }, id);
        if (!await until(async () => JSON.stringify([(await prop(id)).wear, (await prop(id)).damage]) !== was, 1200)) return i;
      }
    };
    const smoked = [await hits('bowl'), await hits('bong')];
    check('a bowl and a bong run out', smoked[0] === 4 && smoked[1] === 3, smoked);
    const dirty = (await prop('bong')).wear;
    const bowlAt = async (id) => {
      const p = await ann.evaluate(id => { const g = window.__engine, e = g.entities.get(id); return g.against(g.spot(e, e.model.tip)); }, id);
      return toScreen(ann, p.x, p.y);
    };
    const put = async (id, at) => {
      const a = await point(id);
      await ann.mouse.move(a.x, a.y);
      await ann.mouse.down();
      await ann.mouse.move(at.x, at.y, { steps: 14 });
      await ann.waitForTimeout(500);
      if (SHOT) await shot(ann, `over-${id.length > 5 ? 'bowl' : id}`);
      await ann.mouse.up();
    };
    for (const [i, into] of ['bowl', 'bong'].entries()) {
      await R(ann, (s, v, g, i) => s.place([{ id: `bud${i}`, kind: 'bud', p: [10, -5, 0.5], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 }]), i);
      await ann.waitForTimeout(1500);
      await put(`bud${i}`, await point('mill'));
      const heap = async () => (await propsOf(bob)).find(p => p.kind === 'ground' && p.state === 1);
      check('bud dropped on the grinder comes out ground', await until(async () => await heap() && !await prop(`bud${i}`), 6000), await propsOf(bob));
      await shot(ann, 'ground');
      const { id } = await heap();
      await put(id, await bowlAt(into));
      check(`…and packs the ${into} again`, await until(async () => !await prop(id) && !(into === 'bong' ? (await prop('bong')).damage : (await prop('bowl')).wear), 3000), await propsOf(bob));
    }
    for (const id of ['bowl', 'bong']) {
      await hits(id);
      const b = await bowlAt(id);
      await ann.mouse.click(b.x, b.y, { button: 'right' });
      const pack = ann.locator('.ctx-menu .item', { hasText: 'Pack it again' });
      const offered = await until(() => pack.count(), 2000) && !await ann.locator('.ctx-menu .item', { hasText: 'Take a hit' }).count();
      if (offered) await pack.click();
      check(`right-clicking the ${id} packs it too`, offered && await until(async () => !(id === 'bong' ? (await prop('bong')).damage : (await prop('bowl')).wear), 2000), await prop(id));
    }
    check('the bong water is as dirty as ever', dirty > 0.3 && (await prop('bong')).wear >= dirty, [dirty, (await prop('bong')).wear]);
    check('nothing got knocked over', (await Promise.all(['bong', 'bowl', 'mill'].map(prop))).every(p => p && Math.hypot(p.q[0], p.q[1]) < 0.2), await propsOf(bob));
    await R(ann, s => { s.removeProps(['bong', 'bowl', 'mill']); });
    await ann.evaluate(async () => (await import('/src/realism/buzz.ts')).soberUp());
    await shot(ann, 'ash-in-tray');
    await ann.mouse.move(to.x, to.y);
    await ann.mouse.down();
    await ann.mouse.wheel(0, 430);
    const spilled = page => R(page, s => s.useRealism.getState().rings.some(r => r.ash));
    check('tipping scatters ash across the table', await until(async () =>
      (await prop('tray')).wear === 0 && await spilled(ann) && await spilled(bob), 3000), await propsOf(ann));
    await ann.mouse.up();
    await shot(ann, 'spilled-ash');
    await ann.evaluate(async () => {
      const actions = await import('/src/actions.ts');
      const ownerId = window.__game.getState().session.playerId;
      const token = guid => ({ guid, ownerId, isToken: true, custom: { name: guid, typeLine: 'Token' } });
      actions.createTokens(['near', 'far', 'safe'].map(token), { x: 1200, y: 1600 });
      actions.moveCardsGroup([{ guid: 'near', x: 30, y: 750 }, { guid: 'far', x: 1500, y: 3100 }]);
    });
    check('both the edge and distant card are on the floor', await until(() => bob.evaluate(() =>
      window.__game.getState().cards.near?.x === 30 && window.__game.getState().cards.far?.y === 3100), 3500));
    await menu();
    await ann.locator('.ctx-menu .item', { hasText: 'fix the cards' }).click();
    check('fix the cards clears ash and retrieves only floor cards for everyone', await until(async () =>
      !await spilled(bob) && await bob.evaluate(() => {
        const { near, far, safe } = window.__game.getState().cards;
        return near.x === 95 && near.y === 750 && far.x === 1500 && far.y === 2305 && safe.x === 1260 && safe.y === 1624;
      }), 3000));
    await ann.keyboard.press('Control+z');
    check('one undo reverses both card moves', await until(() => bob.evaluate(() =>
      window.__game.getState().cards.near?.x === 30 && window.__game.getState().cards.far?.y === 3100), 3000));
    check('no browser errors', !errors.length, errors);
    await browser.close();
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  if (sliceOnly) {
    await R(ann, s => {
      const item = (id, kind, x, wear) => ({ id, kind, p: [x, -12, 0.8], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear });
      s.place([item('blade', 'knife', 9, 0), item('dinner', 'sausage', 13, 0)]);
    });
    await until(async () => (await propsOf(ann)).filter(p => p.state === 1).length === 2);
    const handle = await toScreen(ann, 790, 1200);
    await ann.mouse.move(handle.x, handle.y);
    await ann.mouse.down();
    const hand = { x: 900, y: 1400 };
    const start = await toScreen(ann, hand.x, hand.y);
    await ann.mouse.move(start.x, start.y, { steps: 10 });
    await ann.waitForTimeout(600);
    const aim = async (x, y) => {
      const tip = await ann.evaluate(() => {
        const g = window.__engine, knife = g.entities.get('blade');
        if (g.hold?.prop !== knife) throw Error('Knife was not grabbed');
        return g.against(g.spot(knife, knife.model.tip));
      });
      hand.x += x - tip.x;
      hand.y += y - tip.y;
      const p = await toScreen(ann, hand.x, hand.y);
      await ann.mouse.move(p.x, p.y);
      await ann.waitForTimeout(500);
    };
    await aim(1090, 1200);
    check('approaching the link leaves it whole', (await propsOf(ann)).some(p => p.id === 'dinner'));
    await aim(1510, 1200);
    const sliced = page => propsOf(page).then(list => list.filter(p => p.kind === 'medallion').length === 4 && !list.some(p => p.id === 'dinner'));
    check('one quick mouse stroke slices a raw link on both screens', await until(async () => await sliced(ann) && await sliced(bob), 3000), await propsOf(ann));
    await R(ann, s => {
      s.place([{ id: 'cooked', kind: 'sausage', p: [17, -12, 0.7], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0.47 }]);
    });
    await ann.waitForTimeout(500);
    for (let i = 1; i <= 10; i++) {
      const p = await toScreen(ann, hand.x + 19 * i, hand.y);
      await ann.mouse.move(p.x, p.y);
      await ann.waitForTimeout(75);
    }
    await ann.mouse.up();
    const loaded = page => propsOf(page).then(list => list.some(p => p.id === 'cooked' && p.skewer?.[0] === 'blade'));
    check('a slow push skewers a cooked link on both screens', await until(async () => await loaded(ann) && await loaded(bob), 3000), await propsOf(ann));
    check('no browser errors', !errors.length, errors);
    await browser.close();
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  if (roastOnly) {
    await R(ann, s => {
      const item = (id, kind, x, y) => ({ id, kind, p: [x, -y, 0.8], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 });
      s.place([item('blade', 'knife', 9, 16), item('one', 'marshmallow', 10, 10), item('two', 'marshmallow', 15, 10)]);
    });
    await until(async () => (await propsOf(ann)).filter(p => p.state === 1).length === 3);
    const move = async (x, y, steps = 1) => {
      const p = await toScreen(ann, x, y);
      await ann.mouse.move(p.x, p.y, { steps });
    };
    const at = (id, tip = false) => ann.evaluate(([id, tip]) => {
      const g = window.__engine;
      const e = g.entities.get(id);
      return g.against(tip ? g.spot(e, e.model.tip) : e.shownP);
    }, [id, tip]);
    const loaded = async page => (await propsOf(page)).filter(p => p.skewer?.[0] === 'blade');
    const size = () => ann.evaluate(() => {
      const mesh = window.__engine.entities.get('one').model.object.children[0];
      mesh.geometry.computeBoundingBox();
      return mesh.geometry.boundingBox.getSize(mesh.position.clone()).toArray();
    });
    const first = await at('one');
    await move(first.x, first.y);
    const before = await size();
    await ann.mouse.down();
    await ann.waitForTimeout(450);
    check('holding a marshmallow preserves its size', await ann.evaluate(() => window.__engine.hold?.prop.rec.id === 'one')
      && (await size()).every((value, i) => Math.abs(value - before[i]) < 0.02));
    await ann.mouse.up();
    await ann.waitForTimeout(650);
    const handle = await at('blade');
    await move(handle.x - 110, handle.y);
    await ann.mouse.down();
    let x = 850, y = 1450;
    await move(x, y, 10);
    await ann.waitForTimeout(450);
    for (const [i, id] of ['one', 'two'].entries()) {
      await ann.waitForTimeout(250);
      const tip = await at('blade', true);
      const target = await at(id);
      x += target.x - tip.x;
      y += target.y - tip.y;
      await move(x, y, 24);
      check('skewered ' + id, await until(async () => (await loaded(bob)).length === i + 1, 3000), await propsOf(ann));
    }
    await move(1100, 1500, 12);
    await ann.waitForTimeout(500);
    await ann.mouse.up();
    await ann.waitForTimeout(1200);
    await shot(ann, 'skewered');
    await ann.evaluate(() => {
      const g = window.__engine;
      const a = g.entities.get('one').shownP.clone().lerp(g.entities.get('two').shownP, 0.5);
      g.flares.push({ ...g.against(a), blue: 1, until: performance.now() + 16000 });
      g.wake();
    });
    check('both brown before ignition', await until(async () => (await loaded(bob)).filter(p => p.wear > 0.1 && p.wear < 0.4).length === 2, 6000));
    await shot(ann, 'roasting');
    const sweet = await at('two');
    await move(sweet.x, sweet.y);
    await ann.mouse.down();
    await move(1900, 1300, 25);
    await ann.waitForTimeout(450);
    await ann.mouse.up();
    check('pulling one off leaves the other attached', await until(async () => (await loaded(bob)).length === 1, 3000));
    check('left over heat it catches fire', await until(() => R(bob, s => !!s.useRealism.getState().fires.one), 13000));
    const shakeOut = async (held, snack) => {
      const lit = page => R(page, (s, v, g, id) => !!s.useRealism.getState().fires[id], snack);
      const start = await ann.evaluate(id => {
        const engine = window.__engine;
        const e = engine.entities.get(id);
        return engine.against(id === 'blade' ? engine.spot(e, e.shownP.clone().set(-1, 0, 0)) : e.shownP);
      }, held);
      await move(start.x, start.y);
      await ann.mouse.down();
      await move(1250, 1100, 10);
      await ann.waitForTimeout(250);
      check('carrying it leaves it burning', await lit(ann));
      for (const x of [1420, 1080, 1420, 1080, 1420]) {
        await move(x, 1100);
        await ann.waitForTimeout(55);
      }
      await ann.waitForTimeout(250);
      await ann.mouse.up();
      check('shaking ' + held + ' puts the fire out on both screens', await until(async () =>
        !(await lit(ann)) && !(await lit(bob)) && !!(await propsOf(bob)).find(p => p.id === snack), 2500));
    };
    await shakeOut('blade', 'one');
    await R(ann, s => s.ignite(['two']));
    check('loose marshmallow is burning', await until(() => R(bob, s => !!s.useRealism.getState().fires.two)));
    await shakeOut('two', 'two');
    await R(ann, s => s.removeProps(['blade']));
    check('removing the knife releases its snack', await until(async () => !(await loaded(bob)).length));
    await R(ann, s => {
      const item = (id, kind, x) => ({ id, kind, p: [x, -9, 0.8], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 });
      s.place([item('fork', 'knife', 6), { ...item('link', 'sausage', 10), fill: 0.5, skewer: ['fork', 1], wear: 0.45 }]);
    });
    check('a cooked wine sausage keeps its glaze and blade slot on the other screen', await until(async () =>
      (await propsOf(bob)).some(p => p.id === 'link' && p.skewer?.[0] === 'fork' && p.skewer[1] === 1 && p.fill === 0.5 && p.wear === 0.45)));
    check('no browser errors', !errors.length, errors);
    await browser.close();
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  if (physicsOnly) {
    await R(ann, s => {
      const item = (id, kind, x, y, z, fill = 1) => ({ id, kind, p: [x, y, z], q: [0, 0, 0, 1], v: [0, 0, 0], fill, wear: 0 });
      s.place([item('spray', 'clubsoda', 8, -12, 3.68), item('cup', 'solo', 13.5, -12, 2.55, 0),
        item('ginger', 'rootbeer', 18, -12, 3.83)]);
    });
    await until(async () => (await propsOf(ann)).filter(p => p.state === 1).length === 3, 5000);
    const bottle = await ann.evaluate(() => {
      const g = window.__engine;
      return g.against(g.entities.get('spray').shownP);
    });
    const grip = await toScreen(ann, bottle.x, bottle.y);
    await ann.mouse.move(grip.x, grip.y);
    await ann.mouse.down();
    await ann.waitForTimeout(450);
    await ann.keyboard.down('f');
    const fillOf = async (page, id) => (await propsOf(page)).find(p => p.id === id)?.fill;
    check('the spritzer fills an open cup on both screens', await until(async () =>
      await fillOf(bob, 'cup') > 0.08 && await fillOf(ann, 'cup') > 0.08, 3500), await propsOf(ann));
    check('an empty cup filled from the siphon contains soda', (await propsOf(bob)).some(p => p.id === 'cup' && p.wear > 0.99));
    await shot(ann, 'spritzer');
    await ann.keyboard.up('f');
    const left = await fillOf(ann, 'spray');
    await ann.mouse.wheel(0, 310);
    await ann.waitForTimeout(450);
    check('releasing F closes the valve and scrolling turns the nozzle', left < 1 && left === await fillOf(ann, 'spray')
      && await ann.evaluate(() => Math.abs(window.__engine.entities.get('spray').shownQ.z) > 0.4));
    await ann.mouse.up();
    // Keep the soda in the cup and pour gin through the same opening.
    await R(ann, s => {
      s.removeProps(['spray', 'ginger']);
      s.place([{ id: 'gin', kind: 'gin', p: [9, -12, 3.52], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 }]);
    });
    await until(async () => (await propsOf(ann)).some(p => p.id === 'gin' && p.state === 1), 3000);
    const gin = await ann.evaluate(() => {
      const g = window.__engine;
      return g.against(g.entities.get('gin').shownP);
    });
    const neck = await toScreen(ann, gin.x, gin.y);
    await ann.mouse.move(neck.x, neck.y);
    await ann.mouse.down();
    await ann.mouse.wheel(0, 420);
    await ann.waitForTimeout(500);
    const aim = await ann.evaluate(() => {
      const g = window.__engine;
      const b = g.entities.get('gin');
      const cup = g.entities.get('cup');
      const hand = g.hold.grip.clone().applyQuaternion(b.shownQ).add(b.shownP);
      const lip = b.shownP.clone().set(0, 0, b.model.vessel.zLip).applyQuaternion(b.shownQ).add(b.shownP);
      return g.against(hand.add(cup.shownP.clone().sub(lip).setZ(0)).addScaledVector(g.right, -0.6));
    });
    const target = await toScreen(ann, aim.x, aim.y);
    await ann.mouse.move(target.x, target.y, { steps: 6 });
    check('an ordinary gin pour tops up the same cup', await until(async () =>
      (await propsOf(bob)).some(p => p.id === 'cup' && p.wear < 0.9 && p.fill > 0.2), 3000), await propsOf(ann));
    await shot(ann, 'gin-pour');
    await ann.mouse.up();
    await R(ann, s => {
      s.clearTable();
      s.place([
        { id: 'cube', kind: 'ice', p: [14, -12, 0.46], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 },
        { id: 'cat', kind: 'cat', p: [10, -12, 1.5], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 0.5, wear: 0 },
      ]);
    });
    await until(async () => (await propsOf(ann)).some(p => p.id === 'cube' && p.state === 1), 3000);
    await ann.evaluate(() => {
      const g = window.__engine;
      Object.assign(g.entities.get('cat').whim, { mode: 'walk', prey: 'cube', until: performance.now() + 8000 });
      g.wake();
    });
    check('a cat laps loose ice and melts it on both screens', await until(async () =>
      (await propsOf(bob)).some(p => p.id === 'cube' && p.wear > 0.12), 5500), await propsOf(ann));
    await shot(ann, 'cat-ice');
    await R(ann, s => s.place([
      { id: 'siphon', kind: 'clubsoda', p: [5, -12, 3.68], q: [0, 0, 1, 0], v: [0, 0, 0], fill: 1, wear: 0 },
      { id: 'glass', kind: 'solo', p: [12, -17, 2.5], q: [0, 0, 0, 1], v: [0, 0, 0], fill: 0, wear: 0 },
    ]));
    await until(async () => (await propsOf(ann)).some(p => p.id === 'siphon' && p.state === 1), 2500);
    const pointAt = async (id, ring = false) => {
      const p = await ann.evaluate(([id, ring]) => {
        const g = window.__engine;
        const prop = g.entities.get(id);
        const at = prop.shownP.clone();
        if (ring) {
          at.copy(g.ringSpot({ prop }));
          at.y -= g.ringBand({ prop }).reduce((a, b) => a + b) / 2;
        } else if (prop.model.vessel?.cup) at.z += prop.model.vessel.zLip;
        return g.against(at);
      }, [id, ring]);
      const screen = await toScreen(ann, p.x, p.y);
      await ann.mouse.move(screen.x, screen.y);
      return p;
    };
    await pointAt('siphon');
    const start = await pointAt('siphon', true);
    const pullToward = async id => {
      const p = await ann.evaluate(id => {
        const g = window.__engine;
        return g.entities.get(id).shownP.clone().sub(g.entities.get('siphon').shownP).toArray();
      }, id);
      const at = await toScreen(ann, start.x - p[0] * 100 / 3.5, start.y + p[1] * 100 / 3.5);
      await ann.mouse.move(at.x, at.y);
    };
    check('the spritzer has a compact aiming ring at its foot', await until(() => ann.evaluate(() => {
      const g = window.__engine;
      return g.ring.visible && g.onRing && g.ringed?.prop?.rec.id === 'siphon' && g.ring.position.z < 0.4 && g.ring.scale.x < 1.9;
    }), 1000));
    await shot(ann, 'spray-ring');
    await ann.mouse.down();
    await pullToward('glass');
    check('pulling back the ring fills a distant cup without startling a nearby cat', await until(async () =>
      await fillOf(bob, 'glass') > 0.03 && await ann.evaluate(() => window.__engine.entities.get('cat').whim.mode === 'lap'), 2200), await propsOf(ann));
    await pullToward('cat');
    check('a direct spray interrupts lapping and sends the cat running on both screens', await until(async () =>
      await ann.evaluate(() => {
        const cat = window.__engine.entities.get('cat');
        return cat.whim.calmAt > performance.now() && !cat.whim.prey && cat.shownP.x > 14;
      }) && (await propsOf(bob)).some(p => p.id === 'cat' && p.p[0] > 14), 2500), await propsOf(ann));
    await ann.mouse.up();
    const remaining = await fillOf(ann, 'siphon');
    await ann.waitForTimeout(400);
    check('the valve closes on release and the bottle stays put', (await propsOf(ann)).some(p =>
      p.id === 'siphon' && p.fill === remaining && Math.hypot(p.p[0] - 5, p.p[1] + 12) < 0.2));
    await R(ann, s => s.clearTable());
    await R(ann, s => s.spawn('pong', { x: 1200, y: 1300 }));
    await until(async () => (await propsOf(ann)).some(p => p.kind === 'pong' && p.state === 1));
    const center = await ann.evaluate(() => {
      const g = window.__engine;
      return g.against([...g.entities.values()].find(e => e.model.ball).shownP);
    });
    const cursor = await toScreen(ann, center.x, center.y);
    await ann.mouse.move(cursor.x, cursor.y);
    check('hovering the ball shows its ring', await until(() => ann.evaluate(() => window.__engine.ring.visible)));
    await ann.evaluate(() => {
      const g = window.__engine;
      const ball = [...g.entities.values()].find(e => e.model.ball);
      ball.body.setLinvel({ x: 14, y: 0, z: 32 }, true);
      g.wake(700);
    });
    await ann.waitForFunction(() => {
      const g = window.__engine;
      const p = [...g.entities.values()].find(e => e.model.ball).shownP;
      return p.x > 15 && p.z > 2;
    }, null, { timeout: 3000 });
    check('the ring disappears when the ball flies away from a stationary pointer',
      await ann.evaluate(() => !window.__engine.ring.visible));
    await R(ann, s => s.clearTable());
    await R(ann, s => s.spawn('water', { x: 1200, y: 1200 }));
    const ice = async page => (await propsOf(page)).filter(p => p.kind === 'ice');
    check('three cubes float inside the glass', await until(async () => {
      const cubes = await ice(ann);
      return cubes.length === 3 && cubes.every(c => c.p[2] > 4.5 && c.p[2] < 5.3 && c.state === 1);
    }, 6000), await ice(ann));
    await shot(ann, 'floating');
    const [id, x, y] = await ann.evaluate(() => {
      const engine = window.__engine;
      const e = [...engine.entities.values()].find(e => e.model.ice);
      const at = engine.against(e.shownP);
      return [e.rec.id, at.x, at.y];
    });
    const mouse = async (x, y, steps = 1) => {
      const p = await toScreen(ann, x, y);
      await ann.mouse.move(p.x, p.y, { steps });
    };
    await mouse(x, y);
    await ann.mouse.down();
    await ann.waitForTimeout(300);
    await mouse(1800, 1200, 16);
    await ann.waitForTimeout(500);
    await ann.mouse.up();
    check('a mouse can pluck just one cube out on both screens', await until(async () => {
      const cubes = await ice(bob);
      return cubes.some(p => p.id === id && p.p[0] > 16 && p.p[2] < 0.6) && cubes.filter(p => p.p[2] > 4).length === 2;
    }, 6000), await ice(bob));
    await shot(ann, 'plucked');
    await ann.evaluate(() => {
      const engine = window.__engine;
      const glass = [...engine.entities.values()].find(e => e.rec.kind === 'water');
      glass.body.setAngvel({x: 0, y: -10, z: 0}, true);
      engine.wake();
    });
    check('ice can tumble out of a tipped glass', await until(async () => {
      const cubes = await ice(bob);
      return cubes.length === 3 && cubes.some(p => p.id !== id && p.p[2] < 0.65);
    }, 6000), await ice(bob));
    await shot(ann, 'tipped');
    await R(ann, s => s.clearTable());
    await R(ann, s => s.spawn('water', { x: 1200, y: 1200 }));
    await until(async () => (await ice(ann)).every(p => p.state === 1), 5000);
    // Turn the entire assembly upside down in the air. Release the cubes
    // in the same relative positions without pushing them through a wall.
    const ids = await ann.evaluate(() => {
      const engine = window.__engine;
      const all = [...engine.entities.values()];
      const glass = all.find(e => e.rec.kind === 'water');
      const cubes = all.filter(e => e.model.ice);
      const flip = glass.shownQ.clone().set(1, 0, 0, 0);
      const center = glass.shownP.clone();
      glass.body.setGravityScale(0, true);
      for (const e of [glass, ...cubes]) {
        const p = e.shownP.clone().sub(center).applyQuaternion(flip).add(center.clone().setZ(8));
        e.body.setTranslation(p, true);
        e.body.setRotation(flip.clone().multiply(e.shownQ), true);
        e.stillFor = 0;
      }
      engine.wake();
      return cubes.map(e => e.rec.id);
    });
    check('all three cubes fall clear of an inverted glass', ids.length === 3 && await until(async () => {
      const cubes = await ice(bob);
      return ids.every(id => cubes.some(p => p.id === id && p.p[2] < 1.6));
    }, 7000), await ice(bob));
    await R(ann, s => s.clearTable());
    const { physicsCheck } = await import('./physics-check.mjs');
    await physicsCheck(ann, check);
    check('no browser errors', !errors.length, errors);
    await browser.close();
    process.exit(results.every(Boolean) ? 0 : 1);
  }
  await R(ann, s => {
    s.spawn('water', { x: 700, y: 1200 });
    s.place([
      { id: 'case', kind: 'lighter', fill: 1, wear: 0, p: [15, -12, 0.35], q: [0, 0, 0, 1], v: [0, 0, 0] },
    ]);
  });
  await until(async () => (await propsOf(ann)).filter(p => p.state === 1).length === 5);
  await shot(ann, 'ice');
  const mallow = await ann.evaluate(async () => {
    const url = performance.getEntriesByType('resource').findLast(r => r.name.includes('/src/realism/menu.ts'))?.name;
    const { putHereItems } = await import(url ?? '/src/realism/menu.ts');
    const snacks = putHereItems({ x: 1200, y: 750 }).find(item => item.label === 'Put a snack here');
    snacks.children.find(item => item.label.includes('Marshmallow')).action();
    const s = await import(window.__syncUrl);
    return [...s.props.values()].find(p => p.kind === 'marshmallow').id;
  });
  check('a marshmallow lands on both tables', await until(async () =>
    (await propsOf(bob)).some(p => p.id === mallow && p.state === 1)));
  await R(ann, (s, v, g, id) => s.ignite([id]), mallow);
  check('the marshmallow catches fire on the other screen', await until(() =>
    R(bob, (s, v, g, id) => !!s.useRealism.getState().fires[id], mallow)));

  check('ice melts slowly at rest', (await propsOf(ann)).some(p => p.kind === 'ice' && p.wear > 0 && p.wear < 0.1));
  const findProp = async (id) => (await propsOf(bob)).find(p => p.id === id);
  const cutCase = y => ann.evaluate(y => {
    const engine = window.__engine;
    const e = engine.entities.get('case');
    const point = e.shownP.clone();
    point.y += y;
    engine.score(point, performance.now());
  }, y);
  await cutCase(0.4);
  check('a glancing cut scores the case', await until(async () => (await findProp('case'))?.damage === 1, 3000));
  await cutCase(0);
  check('a deeper cut pierces it and it moves', await until(async () => {
    const p = await findProp('case');
    return p?.damage === 2 && p.fill < 1 && p.p[0] > 15.05;
  }, 4000));
  await ann.evaluate(() => {
    const engine = window.__engine;
    const e = engine.entities.get('case');
    const at = engine.against(engine.spot(e, e.shownP.clone().set(-3, 0, 0)));
    engine.flares.push({ ...at, blue: 1, until: performance.now() + 900 });
  });
  check('a flame halfway along the stream ignites it', await until(async () => (await findProp('case'))?.damage === 3, 3000));
  await shot(ann, 'jet');
  check('the marshmallow toasts', await until(() => ann.evaluate(id => {
    const prop = window.__engine.entities.get(id);
    return prop?.model.object.children[0].geometry.attributes.color.getZ(200) < 0.5;
  }, mallow)));
  await shot(ann, 'toasted');
  check('a hot marshmallow spreads at its base', await until(() => ann.evaluate(id => {
    const prop = window.__engine.entities.get(id);
    if (!prop) return false;
    const p = prop.model.object.children[0].geometry.attributes.position;
    for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i), p.getY(i)) > 0.95) return true;
    return false;
  }, mallow), 7000));
  await shot(ann, 'gooey');
  check('an unheated case survives running dry', await until(async () => (await findProp('case'))?.fill === 0));
  await ann.evaluate(() => {
    const engine = window.__engine;
    const e = [...engine.entities.values()].find(e => e.rec.kind === 'water');
    engine.flares.push({ ...engine.against(e.shownP), blue: 1, until: performance.now() + 18000 });
    engine.wake();
  });
  check('heat melts the ice on both screens', await until(async () => !(await propsOf(bob)).some(p => p.kind === 'ice') && !(await propsOf(ann)).some(p => p.kind === 'ice'), 22000));
  await R(ann, s => {
    s.place([{ id: 'hot', kind: 'lighter', fill: 1, wear: 0.74, p: [8, -5, 0.3], q: [0, 0, 0, 1], v: [0, 0, 0] }]);
  });
  check('the marshmallow burns away', await until(async () =>
    !(await findProp(mallow)) && !(await propsOf(ann)).some(p => p.id === mallow)));
  check('hot case arrives', !!(await until(() => findProp('hot'))));
  await ann.evaluate(() => {
    const engine = window.__engine;
    engine.score(engine.entities.get('hot').shownP, performance.now());
  });
  check('cutting a hot case sets it off immediately', await until(async () => !(await findProp('hot')), 1200));
  check('no browser errors', !errors.length, errors);
  await browser.close();
  process.exit(results.every(Boolean) ? 0 : 1);
}

// Something to spill on: two tokens, through the real action.
const guids = await ann.evaluate(async () => {
  const g = window.__game.getState();
  const me = g.session.playerId;
  const { sendState } = await import('/src/connection.ts');
  const mk = (guid, x, y) => [
    { t: 'pool', g: g.room.gameId, by: me, seq: Date.now(), chunk: guid === 'tokA' ? 900 : 901, nChunks: 1, cards: [{ guid, ownerId: me, isToken: true, custom: { name: guid, typeLine: 'Token Creature — Goblin', power: '1', toughness: '1' } }] },
    { t: 'card', g: g.room.gameId, by: me, seq: 1, card: { guid, zone: 'battlefield', ownerId: me, controllerId: me, x, y, tapped: false, faceDown: false, faceIndex: 0, rotIndex: 0, counters: {}, order: 0 } },
  ];
  sendState([...mk('tokA', 1200, 1250), ...mk('tokB', 700, 1800)]);
  return ['tokA', 'tokB'];
});

// --- turn it on, through the menu ---
await ann.getByRole('button', { name: 'Game ▾' }).click();
await ann.locator('.ctx-menu .item', { hasText: 'Realism mode' }).click();
check('mode reaches the other player', await until(() => R(bob, (s) => s.useRealism.getState().mode === 'on')));
check('canvas shows for both', (await until(() => bob.locator('.realism-canvas').count())) === 1 && (await ann.locator('.realism-canvas').count()) === 1);
await ann.waitForTimeout(2500);

// --- put things down ---
const spread = [['pils', 900, 1500], ['stout', 1500, 1500], ['ipa', 1800, 1200], ['lager', 600, 1200], ['can', 500, 1650], ['stein', 1900, 1700], ['wine', 1200, 1900],
  ['pretzel', 1000, 800], ['cheeto', 1350, 750], ['cheeto', 1480, 820], ['chip', 1650, 800], ['pizza', 700, 700], ['napkin', 2050, 900]];
for (const s of spread) {
  await R(ann, (sync, v, g, a) => sync.spawn(a[0], { x: a[1], y: a[2] }), s);
  await ann.waitForTimeout(40);
}
const settled = await until(async () => {
  const p = await propsOf(bob);
  return p.length === spread.length && p.every((x) => x.state === 1) && p;
}, 25_000);
check('13 props land, settle and reach the other player', !!settled, (await propsOf(bob)).map((p) => [p.kind, p.state, p.p[2]]));
check('nothing sinks into the table', (await propsOf(ann)).every((p) => p.p[2] > 0.04), (await propsOf(ann)).map((p) => [p.kind, p.p[2]]));
const upright = (await propsOf(ann)).filter((p) => ['pils', 'stout', 'ipa', 'lager', 'can', 'stein', 'wine'].includes(p.kind));
check('glasses land on their feet', upright.every((p) => 1 - 2 * (p.q[0] ** 2 + p.q[1] ** 2) > 0.98 && p.fill > (p.kind === 'wine' ? 0.53 : 0.9)), upright.map((p) => [p.kind, p.fill, p.q]));
await shot(ann, '1-props');
await shot(bob, '1-props-bob');
await ann.waitForTimeout(1500);
// (A tall bottle can rock for a good few seconds first.)
let quiet = -1;
for (let i = 0; i < 6 && quiet !== ann.fx; i++) {
  quiet = ann.fx;
  await ann.waitForTimeout(3000);
}
check('a settled table sends nothing', ann.fx === quiet, ann.fx - quiet);

// --- pick up a pint and pour it over a card ---
const pint = (await propsOf(ann)).find((p) => p.kind === 'pils');
let at = await toScreen(ann, pint.p[0] * 100, -pint.p[1] * 100);
await ann.mouse.move(at.x, at.y - 8);
await ann.mouse.down();
const over = await toScreen(ann, 1080, 1230);
await ann.mouse.move(over.x, over.y, { steps: 12 });
await ann.waitForTimeout(500);
await ann.keyboard.down('e');
await ann.waitForTimeout(1300);
await shot(ann, '2-pouring');
await ann.waitForTimeout(1200);
await ann.keyboard.up('e');
check('tipping a pint empties it', await until(async () => (await propsOf(ann)).find((p) => p.id === pint.id).fill < 0.3), (await propsOf(ann)).find((p) => p.id === pint.id));
await ann.mouse.up();
check('the other player sees the card get wet', await until(() => bob.locator('[data-guid=tokA].soaked').count()));
await ann.waitForTimeout(3000);
await shot(ann, '3-puddle');
await shot(bob, '3-puddle-bob');

// --- throw a card off the table ---
const before = await ann.evaluate(() => window.__game.getState().cards.tokB);
at = await toScreen(ann, before.x, before.y);
await ann.mouse.move(at.x, at.y);
await ann.mouse.down();
await ann.mouse.move(at.x - 20, at.y, { steps: 2 });
for (let i = 1; i <= 6; i++) await ann.mouse.move(at.x - 20 - i * 28, at.y);
await ann.mouse.up();
await ann.waitForTimeout(1200);
const after = await bob.evaluate(() => window.__game.getState().cards.tokB);
check('a thrown card slides on and lands on the floor', after.x < 60, [before.x, after.x]);
check('…and shows as on the floor', (await bob.locator('[data-guid=tokB].on-floor').count()) === 1);
await ann.keyboard.press('Control+z');
check('…and undo brings it back', await until(() => bob.evaluate((x) => window.__game.getState().cards.tokB.x === x, before.x)));

// --- a light flick slides a little ---
await ann.waitForTimeout(400);
const dragged = 72 / ((await toScreen(ann, 1000, 0)).x - (await toScreen(ann, 0, 0)).x) * 1000;
let slid = 0;
// (On a busy machine the mouse can arrive late, and then it was no flick.)
for (let go = 0; go < 3 && slid < dragged + 30; go++) {
  if (go) {
    await ann.keyboard.press('Control+z');
    await ann.waitForTimeout(600);
  }
  await ann.mouse.move(at.x, at.y);
  await ann.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await ann.mouse.move(at.x + i * 9, at.y);
    await ann.waitForTimeout(14);
  }
  await ann.mouse.up();
  await ann.waitForTimeout(900);
  slid = (await ann.evaluate(() => window.__game.getState().cards.tokB.x)) - before.x;
}
check('a light flick carries a card a little further', slid > dragged + 30 && slid < dragged + 900, [dragged, slid]);
await ann.keyboard.press('Control+z');

// --- an ordinary drop stays put ---
await ann.waitForTimeout(400);
await ann.mouse.move(at.x, at.y);
await ann.mouse.down();
await ann.mouse.move(at.x + 60, at.y + 10, { steps: 10 });
await ann.waitForTimeout(120);
await ann.mouse.up();
await ann.waitForTimeout(300);
const placed = await ann.evaluate(() => window.__game.getState().cards.tokB);
const want = await toScreen(ann, placed.x, placed.y);
check('an ordinary drop lands where it was let go', Math.hypot(want.x - at.x - 60, want.y - at.y - 10) < 2, want);

// --- carve ---
const cutsOf = (page) => R(page, (s) => s.useRealism.getState().cuts);
const knifeTo = async (path) => {
  const [x, y] = (await propsOf(ann)).find((p) => p.kind === 'knife').p;
  // By the handle.
  const grip = await ann.evaluate(async ([x, y]) => [x * 100, -y * 100], [x, y]);
  let p0 = await toScreen(ann, ...grip);
  await ann.mouse.move(p0.x, p0.y);
  await ann.mouse.down();
  for (const q of path) {
    p0 = await toScreen(ann, ...q);
    await ann.mouse.move(p0.x, p0.y, { steps: 14 });
    await ann.waitForTimeout(120);
  }
  await ann.mouse.up();
};
// (Not with the pizza in the way: it knocks the knife aside.)
await R(ann, (s) => s.removeProps([...s.props.values()].filter((p) => p.kind === 'pizza').map((p) => p.id)));
await R(ann, (s) => s.spawn('knife', { x: 420, y: 350 }));
await ann.waitForTimeout(1500);
await until(async () => (await propsOf(ann)).find((p) => p.kind === 'knife').state === 1);
await knifeTo([[400, 900], [400, 700], [550, 800], [650, 700], [650, 900]]);
check('a knife carves the table, and the other player sees it', await until(async () => (await cutsOf(bob)).some((c) => !c.on)), (await cutsOf(ann)).length);
const victim = await ann.evaluate(() => { const c = Object.values(window.__game.getState().cards).find((c) => c.guid === 'tokA'); return [c.x, c.y]; });
await until(async () => (await propsOf(ann)).find((p) => p.kind === 'knife').state === 1);
await knifeTo([[victim[0] + 120, victim[1] + 180], [victim[0] - 60, victim[1] + 60], [victim[0] + 120, victim[1] + 20], [victim[0] - 30, victim[1] + 160]]);
check('…and a card', await until(async () => (await cutsOf(bob)).some((c) => c.on === 'tokA') && (await bob.locator('[data-guid=tokA] .card-cuts').count()) === 1), (await cutsOf(ann)).map((c) => c.on));
await shot(ann, 'carved');
await R(ann, (s) => s.removeProps([...s.props.values()].filter((p) => p.kind === 'knife').map((p) => p.id)));

// --- dice ---
await ann.getByRole('button', { name: 'Dice ▾' }).click();
await ann.locator('.ctx-menu .item', { hasText: 'Roll a d20' }).click();
const rolled = await until(() => bob.evaluate(() => window.__game.getState().log.map((l) => l.text).find((t) => /threw a d20/.test(t))), 20_000);
check('a thrown d20 is read out to everyone', !!rolled, rolled);
console.log(`    “${rolled}”`);
await shot(ann, '4-all');

const diceOf = (page) => page.evaluate(() => Object.values(window.__game.getState().cards).filter((c) => c.die).map((c) => [c.die.value, c.die.sides, Math.round(c.x), Math.round(c.y)]));
check('…and is an ordinary die on both screens', await until(async () => {
  const [a, b] = [await diceOf(ann), await diceOf(bob)];
  return a.length === 1 && (rolled.endsWith(`d20: ${a[0][0]}`) || /off the table/.test(rolled)) && JSON.stringify(a) === JSON.stringify(b);
}), [await diceOf(ann), await diceOf(bob)]);
const pocket = () => ann.evaluate(async () => {
  const a = await import('/src/actions.ts');
  a.removeDice(Object.values(window.__game.getState().cards).filter((c) => c.die?.sides === 2).map((c) => c.guid));
});
const called = (what) => bob.evaluate((w) => window.__game.getState().log.map((l) => l.text).filter((t) => new RegExp(w).test(t)), what);
let flipped;
// One in ten or so goes clean off the table, and says so. Flip again.
for (let i = 1; i <= 4 && !flipped; i++) {
  await ann.getByRole('button', { name: 'Dice ▾' }).click();
  await ann.locator('.ctx-menu .item', { hasText: 'Flip a coin' }).click();
  await until(async () => (await called('flipped a coin: (heads|tails)|a coin clean off')).length >= i, 20_000);
  [flipped] = await called('flipped a coin: (heads|tails)');
  if (!flipped) await pocket();
}
check('a flipped coin is called for everyone', !!flipped, flipped);
check('…and lies there showing it', await until(async () => {
  const coins = (await diceOf(bob)).filter((d) => d[1] === 2);
  return coins.length === 1 && flipped.endsWith(coins[0][0] === 1 ? 'heads' : 'tails');
}), await diceOf(bob));
await pocket();
check('…drawn as a solid', (await ann.locator('.tdie.solid').count()) === 1);
await ann.evaluate(async () => {
  const a = await import('/src/actions.ts');
  a.removeDice(Object.values(window.__game.getState().cards).filter((c) => c.die).map((c) => c.guid));
});

// --- spam pretzels and beer ---
const pretzels = async () => (await propsOf(ann)).filter((p) => p.kind === 'pretzel').length;
const had = await pretzels();
await ann.getByRole('button', { name: '🍺 ▾' }).click();
await ann.locator('.ctx-menu .item.has-sub', { hasText: 'Snacks' }).hover();
for (let i = 0; i < 6; i++) await ann.locator('.ctx-menu.sub .item', { hasText: 'Pretzel' }).click();
check('the snack menu stays open for seconds', (await pretzels()) === had + 6, (await pretzels()) - had);
await ann.keyboard.press('Escape');
check('…and Escape closes it', (await ann.locator('.ctx-menu').count()) === 0);
// All on one spot, as from the table's right-click menu.
for (let i = 0; i < 4; i++) {
  await R(ann, (sync) => { sync.spawn('pretzel', { x: 1900, y: 1900 }); sync.spawn('can', { x: 450, y: 450 }); });
  await ann.waitForTimeout(60);
}
const pile = async () => (await propsOf(ann)).slice(had).map((p) => [p.kind, p.state, p.fill, p.p]);
check('spammed props come to rest on the table', await until(async () => (await pile()).every((p) => p[1] === 1 && p[3][2] > 0.04), 25_000), await pile());
check('spammed beers are all still full', (await pile()).every((p) => p[0] !== 'can' || p[2] > 0.9), await pile());

// --- by the neck it stays up; pulled along by the base, it goes over ---
await R(ann, (s) => s.removeProps([...s.props.keys()]));
for (const [where, frac] of [['neck', 0.85], ['base', -0.8]]) {
  await R(ann, (s) => s.spawn('lager', { x: 1200, y: 1000 }));
  await ann.waitForTimeout(2500);
  const b = (await propsOf(ann)).find((p) => p.kind === 'lager');
  // Where that point of the glass is on screen: the eye is at (12, -29, 42).
  const k = 42 / (42 - 3.8 * (1 + frac));
  const q = await toScreen(ann, (12 + (b.p[0] - 12) * k) * 100, -(-29 + (b.p[1] - (frac < 0 ? 1.1 : 0.3) + 29) * k) * 100);
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  await ann.mouse.move(q.x + 100, q.y - 10, { steps: 10 });
  await ann.waitForTimeout(1500);
  await ann.mouse.up();
  await ann.waitForTimeout(2000);
  const after = (await propsOf(ann)).find((p) => p.id === b.id);
  check(`a bottle dragged by the ${where} ${frac > 0 ? 'stays full' : 'spills'}`, after && (frac > 0 ? after.fill > 0.95 : after.fill < 0.9), after);
  await R(ann, (s) => s.removeProps([...s.props.keys()]));
}

// --- smokeables ---
for (const [i, kind] of ['bong', 'joint', 'bowl', 'lighter', 'grinder', 'bud'].entries()) await R(ann, (s, v, g, a) => s.spawn(a[0], { x: a[1], y: 1000 }), [kind, 400 + i * 320]);
await R(ann, (s) => s.spawn('ipa', { x: 1200, y: 1500 }));
check('smokeables settle', await until(async () => { const p = await propsOf(bob); return p.length === 7 && p.every((x) => x.state === 1 && x.p[2] > 0.04); }, 25_000), (await propsOf(bob)).map((p) => [p.kind, p.state, p.p]));
await R(ann, (s) => [...s.props.values()].filter((p) => ['bong', 'lighter'].includes(p.kind)).forEach((p) => s.sendPuff(p.id)));
await ann.waitForTimeout(600);
await shot(bob, '5-smoke-bob');

// --- Bob grabs Ann's bottle ---
const bottle = (await propsOf(bob)).find((p) => p.kind === 'ipa');
at = await toScreen(bob, bottle.p[0] * 100, -bottle.p[1] * 100);
await bob.mouse.move(at.x, at.y - 8);
await bob.mouse.down();
await bob.mouse.move(at.x + 90, at.y - 40, { steps: 10 });
await bob.waitForTimeout(700);
await bob.mouse.up();
const moved = await until(async () => {
  const a = (await propsOf(ann)).find((p) => p.id === bottle.id);
  const b = (await propsOf(bob)).find((p) => p.id === bottle.id);
  return b && a && b.state === 1 && a.state === 1 && Math.hypot(a.p[0] - bottle.p[0], a.p[1] - bottle.p[1]) > 1 && Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) < 0.05;
}, 20_000);
check('another player can pick up my bottle, and we agree where it went', !!moved);

// --- latecomer, refresh ---
const cat = await player('Cat', code);
const n = (await propsOf(ann)).length;
check('a latecomer gets the whole table', await until(async () => (await propsOf(cat)).length === n && (await R(cat, (s) => s.useRealism.getState().cuts.length > 0 && !!s.useRealism.getState().stains.tokA))), [n, (await propsOf(cat)).length]);
await cat.reload();
check('…and again after a refresh', await until(async () => (await propsOf(cat).catch(() => [])).length === n));

// --- not for me, thanks ---
await cat.evaluate(() => window.__game.getState().setPrefs({ hideRealism: true }));
check('one player can hide it', await until(async () => (await cat.locator('.realism-canvas').count()) === 0 && (await cat.locator('.soaked').count()) === 0));
check('…without taking it from the rest', (await ann.locator('.realism-canvas').count()) === 1);

// --- fire
const state = (page) => R(page, (s) => {
  const r = s.useRealism.getState();
  return { fires: Object.keys(r.fires), burnt: Object.keys(r.stains).filter((g) => r.stains[g].burnt) };
});
await engineOf(ann);
await R(ann, (s) => { s.spawn('napkin', { x: 1200, y: 1150 }); s.spawn('joint', { x: 1600, y: 1150 }); });
await ann.waitForTimeout(1500);
const napkin = (await propsOf(ann)).filter((p) => p.kind === 'napkin').at(-1).id;
const tinder = 'tokA';
await R(ann, (s) => s.stain('wet', ['tokA']));
await R(ann, (s) => s.ignite(['tokA']));
check('a soaked card won\'t burn', await until(async () => !(await state(ann)).fires.length && !(await state(ann)).burnt.length), await R(ann, (s) => s.useRealism.getState().stains));
await R(ann, (s) => s.dryEverything());
await ann.waitForTimeout(500);
{
  // Soaked in what, though? (The other card: there's a napkin on this one.)
  const pour = (spirit, absorb, amount) => ann.evaluate(([spirit, absorb, amount]) => {
    const e = window.__engine;
    const c = window.__game.getState().cards.tokB;
    const like = e.eye;
    for (let i = 0; i < 24; i++) {
      const p = like.clone().set(c.x / 100 + (Math.random() - 0.5) * 0.6, -c.y / 100 + (Math.random() - 0.5) * 0.6, 0.5);
      e.drops.push({ source: '', contents: spirit ? { gin: 1 } : { water: 1 }, mixer: spirit ? 0 : 1, previous: p.clone(), p, v: like.clone().set(0, 0, 0), amount, absorb, mine: true, proof: 0, spirit, lit: false, fizz: false });
    }
    e.spilledUntil = performance.now() + 4000;
    e.wake();
  }, [spirit, absorb, amount]);
  const boozy = (page) => R(page, (s) => s.useRealism.getState().stains.tokB);
  await pour(1, [0.06, 0.04, 0.03], 900);
  check('a card soaked in Everclear knows it, on both screens', await until(async () => (await boozy(bob))?.booze > 0.9), await boozy(bob));
  await pour(0, [0.14, 0.05, 0.03], 4000);
  check('…and water rinses it out', await until(async () => { const b = await boozy(bob); return !!b?.wet && !b.booze; }), await boozy(bob));
  await R(ann, (s) => s.dryEverything());
  await ann.waitForTimeout(500);
  await pour(1, [0.06, 0.04, 0.03], 900);
  await until(async () => (await boozy(bob))?.booze > 0.9);
  await R(ann, (s) => s.ignite(['tokB']));
  await ann.waitForTimeout(1500);
  await shot(ann, 'flambe');
  check('…and left as it is, it burns', await until(async () => (await state(ann)).burnt.includes('tokB') && (await state(bob)).burnt.includes('tokB'), 30_000), [await state(ann), await state(bob)]);
  await R(ann, (s) => s.dryEverything());
  await ann.waitForTimeout(500);
}
await R(ann, (s, _v, _g, ids) => s.ignite(ids), [napkin, tinder]);
check('a fire shows on both screens', await until(async () => (await state(bob)).fires.length === 2), await state(bob));
check('…a napkin burns away', await until(async () => !(await propsOf(bob)).some((p) => p.id === napkin), 20000));
check('…a card chars, and stays in the game', await until(async () => (await state(ann)).burnt.includes(tinder) && (await state(bob)).burnt.includes(tinder), 30000), await state(bob));
check('…and is still there', await bob.evaluate((g) => window.__game.getState().cards[g]?.zone === 'battlefield', tinder));
await ann.evaluate((g) => import('/src/realism/sync.ts').then((s) => { s.dryEverything(); s.ignite([g]); }), tinder);
await until(async () => (await state(bob)).fires.length === 1);
await R(ann, (s, _v, _g, g) => s.douse([g]), tinder);
check('a fire can be put out in time', await until(async () => { const b = await state(bob); return !b.fires.length && !b.burnt.length; }), await state(bob));

// --- noise, rings, broken glass
const heard = (page) => page.evaluate(async () => (await import('/src/realism/sound.ts')).played.splice(0));
await heard(ann);
await heard(bob);
await R(ann, (s) => s.clearTable());
// Not on a card: those keep the table dry.
const bare = await ann.evaluate(() => {
  const cards = Object.values(window.__game.getState().cards).filter((c) => c.zone === 'battlefield');
  const [x, y] = [[1200, 1200], [700, 1200], [1700, 1200], [1200, 900], [1200, 1500]].find(([x, y]) => cards.every((c) => Math.abs(c.x - x) > 300 || Math.abs(c.y - y) > 300)) ?? [1200, 1200];
  return { x, y, clear: cards.map((c) => [Math.round(c.x), Math.round(c.y)]) };
});
await R(ann, (s, _v, _g, at) => s.spawn('stout', at), { x: bare.x, y: bare.y });
check('a glass set down makes a sound', await until(async () => (await heard(ann)).includes('glass')));
await ann.waitForTimeout(16_000);
const doomed = (await propsOf(ann)).find((p) => p.kind === 'stout');
at = await toScreen(ann, doomed.p[0] * 100, -doomed.p[1] * 100);
const brink = await toScreen(ann, 2700, 1200);
await ann.mouse.move(at.x, at.y - 8);
await ann.mouse.down();
await ann.mouse.move(brink.x, brink.y, { steps: 20 });
await ann.waitForTimeout(400);
await ann.mouse.up();
const ringCount = (page) => R(page, (s) => s.useRealism.getState().rings.length);
check('a cold drink leaves a ring, on both screens', await until(async () => (await ringCount(ann)) === 1 && (await ringCount(bob)) === 1), [await ringCount(ann), await ringCount(bob), doomed?.p, bare]);
check('over the edge, it smashes', await until(async () => (await heard(ann)).includes('shatter')));
check('…and the others hear it', await until(async () => (await heard(bob)).includes('shatter')));
await R(ann, (s) => s.dryEverything());
check('mopping up takes the ring with it', await until(async () => (await ringCount(bob)) === 0));

// --- cats, and the table going over
const kindsOf = async (page) => (await propsOf(page)).map((p) => p.kind).sort().join();
await R(ann, (s) => { s.clearTable(); s.spawn('cat', { x: 800, y: 800 }); s.spawn('cat', { x: 1500, y: 800 }); });
check('cats, plural, on both screens', await until(async () => (await kindsOf(bob)) === 'cat,cat'), await kindsOf(bob));
await ann.waitForTimeout(1500);
// They don't hold still to be clicked on.
for (let i = 0; i < 12; i++) {
  const [x, y] = (await propsOf(ann))[0].p;
  at = await toScreen(ann, x * 100, -y * 100);
  await ann.mouse.click(at.x, at.y - 4, { button: 'right' });
  if (await ann.getByText('Shoo!').click({ timeout: 800 }).then(() => true, () => false)) break;
  await ann.keyboard.press('Escape');
}
check('a cat can be shooed', await until(async () => (await kindsOf(ann)) === 'cat' && (await kindsOf(bob)) === 'cat'), await kindsOf(bob));
const kindling = { x: 1200, y: 1200 };
await R(ann, (s, _v, _g, at) => { s.clearTable(); s.spawn('cat', { x: at.x + 250, y: at.y }); s.spawn('pizza', at); }, kindling);
await ann.waitForTimeout(1200);
await R(ann, (s) => s.ignite([...s.props.values()].filter((p) => p.kind === 'pizza').map((p) => p.id)));
const fromFire = async () => {
  const all = await propsOf(ann);
  const [c, f] = ['cat', 'pizza'].map((k) => all.find((p) => p.kind === k)?.p);
  return c && f ? Math.hypot(c[0] - f[0], c[1] - f[1]) : 0;
};
check('cats run from fire', await until(async () => (await fromFire()) > 4.8, 8000), await fromFire());
// Bob holds the lighter; the cat is Ann's.
await R(ann, (s) => { s.clearTable(); s.spawn('cat', { x: 1200, y: 1200 }); });
await R(bob, (s) => s.spawn('lighter', { x: 1200, y: 1800 }));
await ann.waitForTimeout(1200);
const find = async (kind) => (await propsOf(bob)).find((p) => p.kind === kind)?.p;
const lighterAt = await find('lighter');
at = await toScreen(bob, lighterAt[0] * 100, -lighterAt[1] * 100);
await bob.mouse.move(at.x, at.y);
await bob.mouse.down();
let fled = 0;
for (let i = 0; i < 10 && fled < 4.8; i++) {
  const c = await find('cat');
  if (!c) break;
  const to = await toScreen(bob, c[0] * 100, -c[1] * 100 + 150);
  await bob.mouse.move(to.x, to.y, { steps: 6 });
  await bob.waitForTimeout(900);
  const [cat, flame] = [await find('cat'), await find('lighter')];
  if (cat && flame) fled = Math.hypot(cat[0] - flame[0], cat[1] - flame[1]);
}
await bob.mouse.up();
check('…and from a lighter in someone else\'s hand', fled >= 4.8, fled);
// Cats please themselves; loaded dice make these ones hungry, then thirsty.
const loaded = (on) => ann.evaluate((on) => { window.__rand ??= Math.random; Math.random = on ? () => 0.1 : window.__rand; }, on);
// Three cats and one fish, which only one of them can have.
await R(ann, (s) => { s.clearTable(); for (const x of [700, 1200, 1700]) s.spawn('cat', { x, y: 900 }); s.spawn('fish', { x: 1200, y: 1700 }); });
let crowd = 0;
check('one cat goes for a fish, not all of them', await until(async () => {
  const fish = (await propsOf(ann)).find((p) => p.kind === 'fish');
  if (!fish) return true;
  crowd = Math.max(crowd, await ann.evaluate((id) => [...window.__engine.entities.values()].filter((e) => e.whim?.prey === id).length, fish.id));
}, 30_000) && crowd === 1, crowd);
await R(ann, (s) => { s.clearTable(); s.spawn('cat', { x: 1200, y: 1000 }); s.spawn('cheeto', { x: 1700, y: 1000 }); });
await loaded(true);
check('a cat eats a Cheeto', await until(async () => (await kindsOf(bob)) === 'cat', 30_000), await kindsOf(bob));
await loaded(false);
await R(ann, (s) => { s.clearTable(); s.spawn('rum', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(1500);
const rumAt = (await propsOf(ann))[0].p;
at = await toScreen(ann, rumAt[0] * 100, -rumAt[1] * 100);
await ann.mouse.click(at.x, at.y, { button: 'right' });
await ann.getByText('Knock it over').click();
await ann.waitForTimeout(2500);
await R(ann, (s) => { s.removeProps([...s.props.keys()]); s.spawn('cat', { x: 700, y: 700 }); });
await loaded(true);
const sober = async () => (await propsOf(bob)).find((p) => p.kind === 'cat')?.fill;
check('…and drinks spilled rum, and it shows on both screens', await until(async () => (await sober()) < 0.3, 40_000), await sober());
if (process.env.SHOT) await shot(bob, 'drunk');
await loaded(false);
// A can doesn't spill as readily as a glass: hold it upside down.
await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('energy', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(1500);
for (let i = 0; i < 4 && ((await propsOf(ann))[0]?.fill ?? 0) > 0.6; i++) {
  const can = (await propsOf(ann))[0].p;
  at = await toScreen(ann, can[0] * 100, -can[1] * 100);
  await ann.mouse.click(at.x, at.y, { button: 'right' });
  await ann.getByText('Knock it over').click({ timeout: 2000 }).catch(() => ann.keyboard.press('Escape'));
  await ann.waitForTimeout(2500);
}
await R(ann, (s) => { s.removeProps([...s.props.keys()]); s.spawn('cat', { x: 700, y: 700 }); });
await loaded(true);
check('…and energy drink does the opposite', await until(async () => (await sober()) > 0.7, 40_000), await sober());
await loaded(false);
await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('everclear', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(1500);
await R(ann, (s) => s.ignite([...s.props.keys()]));
check('a shot of Everclear burns, on both screens', await until(async () => (await state(bob)).fires.length === 1), (await state(bob)).fires);
if (process.env.SHOT) { await ann.waitForTimeout(1500); await shot(ann, 'flaming'); }
check('…until it has burned off, and the glass is still there', await until(async () => {
  const glass = (await propsOf(bob))[0];
  return glass?.fill <= 0.01 && !(await state(bob)).fires.length && !(await state(ann)).fires.length;
}, 45_000), await propsOf(bob));
// A coin flipped over a glass stays in it; a heap of dice off the edge stays put.
{
  await R(ann, (s) => { s.clearTable(); s.spawn('solo', { x: 1200, y: 1200 }); });
  await ann.waitForTimeout(2000);
  const at = (await propsOf(ann))[0].p;
  const toss = (page, spots, v, sides) => page.evaluate(async ([spots, v, sides]) => {
    const s = await import('/src/realism/sync.ts');
    const a = await import('/src/actions.ts');
    return spots.map(([x, y]) => {
      const guid = crypto.randomUUID();
      a.addDie({ x, y }, { value: sides, sides }, undefined, guid);
      s.engineHooks.throwDie(guid, v, 0, sides);
      return guid;
    });
  }, [spots, v, sides]);
  const rolling = async () => (await propsOf(ann)).filter((p) => p.id.startsWith('die:') || ['coin', 'd6'].includes(p.kind)).length;
  const where = (guids) => ann.evaluate((ids) => ids.map((g) => window.__game.getState().cards[g]).map((c) => [c.x, c.y]), guids);
  const wipe = (guids) => ann.evaluate(async (ids) => (await import('/src/actions.ts')).removeDice(ids), guids);
  const coin = await toss(ann, [[at[0] * 100, -at[1] * 100]], 0, 2);
  await ann.waitForTimeout(4000);
  const cup = (await propsOf(ann)).find((p) => p.kind === 'solo');
  const [cx, cy] = (await where(coin))[0];
  check('a coin flipped over a cup settles, and the cup with it', !(await rolling()) && cup.state === 1 && cup.p[2] < 2.5, [cup, cx, cy]);
  await wipe(coin);
  await R(ann, (s) => { s.clearTable(); s.spawn('pong', { x: 1200, y: 1500 }); s.spawn('solo', { x: 1000, y: 1200 }); });
  await ann.waitForTimeout(3000);
  const b = (await propsOf(ann)).find((p) => p.kind === 'pong').p;
  const c = (await propsOf(ann)).find((p) => p.kind === 'solo').p;
  let q = await toScreen(ann, b[0] * 100, -b[1] * 100);
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  // Point at the mouth of the cup, as it looks from up here.
  q = await toScreen(ann, c[0] * 100, -c[1] * 100);
  await ann.mouse.move(q.x, q.y - 14, { steps: 12 });
  await ann.waitForTimeout(800);
  await shot(ann, 'pong-held');
  await ann.mouse.up();
  await ann.waitForTimeout(3500);
  const [b2, c2] = [(await propsOf(ann)).find((p) => p.kind === 'pong'), (await propsOf(ann)).find((p) => p.kind === 'solo')];
  check('a ping pong ball dropped over a cup goes in', b2 && Math.hypot(b2.p[0] - c2.p[0], b2.p[1] - c2.p[1]) < 1 && b2.p[2] < 4.5, [b2, c2]);

  // --- beer pong and quarters: pull back and let go ---
  const fires = () => ann.evaluate(async () => Object.keys((await import('/src/realism/sync.ts')).useRealism.getState().fires));
  /** Pull until the dots come down through the rim, like anyone would. */
  const shoot = async (from, target, shape) => {
    let s = await toScreen(ann, from.x, from.y);
    await ann.mouse.move(s.x, s.y);
    await ann.mouse.down();
    await ann.waitForTimeout(350);
    const t = (await propsOf(ann)).find((p) => p.id === target).p;
    const [dx, dy] = [t[0] - from.px, t[1] - from.py];
    const far = Math.hypot(dx, dy);
    const pull = async (f) => {
      s = await toScreen(ann, from.x - (dx / far) * f * 100, from.y + (dy / far) * f * 100);
      await ann.mouse.move(s.x, s.y);
      await ann.waitForTimeout(45);
      return ann.evaluate((id) => {
        const e = window.__engine;
        const c = e.entities.get(id);
        const rim = c.shownP.z + c.model.vessel.zLip;
        // All of it: what's drawn stops short, so as to leave me something to judge.
        const { pts } = (e.hold?.sling && e.path(e.hold, e.hold.sling)) ?? { pts: [] };
        let miss = Infinity;
        for (let i = 1; i < pts.length; i++) {
          const [a, b] = [pts[i - 1], pts[i]];
          if (a.z >= rim && b.z < rim) miss = Math.hypot((a.x + b.x) / 2 - c.shownP.x, (a.y + b.y) / 2 - c.shownP.y);
        }
        return miss;
      }, target);
    };
    let best = [Infinity, 0];
    for (let f = far / 5; f < far / 2.2; f += 0.07) best = [[await pull(f), f], best].sort((p, q) => p[0] - q[0])[0];
    await pull(best[1]);
    await shot(ann, shape);
    await ann.mouse.up();
    await ann.waitForTimeout(3000);
  };
  const ballAt = () => ann.evaluate(() => {
    const e = window.__engine;
    const o = [...e.entities.values()].find((p) => p.model.ball);
    return { ...e.against(o.shownP), px: o.shownP.x, py: o.shownP.y };
  });
  const aim = (to) => R(ann, (s, _v, _g, a) => s.useRealism.setState({ aim: a }), to);
  const sunk = async () => {
    const ps = await propsOf(bob);
    const ball = ps.find((p) => p.kind === 'pong');
    return !!ball && ps.some((c) => c.kind === 'solo' && Math.hypot(ball.p[0] - c.p[0], ball.p[1] - c.p[1]) < 1.2 && ball.p[2] < 4.6);
  };
  await R(ann, (s) => s.clearTable());
  await ann.getByRole('button', { name: /🍺/ }).click();
  await ann.locator('.ctx-menu .item', { hasText: 'Miscellaneous' }).first().hover();
  await ann.locator('.ctx-menu .item', { hasText: 'Rack of six' }).last().click();
  await ann.waitForTimeout(2500);
  const cups = (await propsOf(bob)).filter((p) => p.kind === 'solo');
  check('a rack of cups stands up, on both screens', cups.length === 6 && cups.every((c) => c.state === 1 && 1 - 2 * (c.q[0] ** 2 + c.q[1] ** 2) > 0.99), cups.map((c) => [c.state, c.p]));
  for (const how of ['lob', 'bounce']) {
    await R(ann, (s) => { s.clearTable(); s.spawn('pong', { x: 1200, y: 1600 }); s.spawn('solo', { x: 1300, y: 700 }); });
    await ann.waitForTimeout(2500);
    await aim({ pong: how });
    await shoot(await ballAt(), (await propsOf(ann)).find((p) => p.kind === 'solo').id, `aim-${how}`);
    check(`a well-judged ${how} lands in the cup, on both screens`, await sunk(), (await propsOf(bob)).map((p) => [p.kind, p.p]));
  }
  await aim({});
  await R(ann, (s) => { s.clearTable(); s.spawn('rum', { x: 1200, y: 1000 }); });
  const [quarter] = await toss(ann, [[1200, 1600]], 0, 2);
  await ann.waitForTimeout(4500);
  const lies = await ann.evaluate((g) => {
    const d = window.__engine.dice.get(g);
    return d && { ...window.__engine.against(d.p), px: d.p.x, py: d.p.y };
  }, quarter);
  // A coin is a gamble, however well it's aimed; so, without the luck.
  await ann.evaluate(() => { window.__luck = Math.random; Math.random = () => 0.5; });
  await ann.keyboard.down('Shift');
  await shoot(lies, (await propsOf(ann)).find((p) => p.kind === 'rum').id, 'aim-quarter');
  await ann.keyboard.up('Shift');
  await ann.evaluate(() => { Math.random = window.__luck; });
  check('shift-drag bounces a quarter into a glass', await ann.evaluate((g) => !!window.__engine.dice.get(g)?.cup, quarter), await where([quarter]));
  await wipe([quarter]);

  // --- no menu, no Shift: pull the ring back ---
  await R(ann, (s) => { s.clearTable(); s.spawn('pong', { x: 1200, y: 1400 }); });
  const [penny] = await toss(ann, [[1700, 1400]], 0, 2);
  await ann.waitForTimeout(5000);
  for (const [name, id] of [['ball', null], ['coin', penny]]) {
    const lying = () => ann.evaluate((g) => {
      const e = window.__engine;
      const p = g ? e.dice.get(g)?.p : [...e.entities.values()].find((o) => o.model.ball)?.shownP;
      return p && { ...e.against(p), band: e.ringBand() };
    }, id);
    const from = await lying();
    let s = await toScreen(ann, from.x, from.y);
    await ann.mouse.move(s.x - 120, s.y - 120);
    await ann.waitForTimeout(200);
    const before = await ann.evaluate(() => window.__engine.ring.visible);
    await ann.mouse.move(s.x, s.y);
    await ann.waitForTimeout(200);
    const shown = await ann.evaluate(() => window.__engine.ring.visible);
    s = await toScreen(ann, from.x, from.y + (from.band[0] + from.band[1]) * 50);
    await ann.mouse.move(s.x, s.y);
    // A click switches it, and moves nothing; another switches it back.
    const styled = () => ann.evaluate((k) => window.__engine.styleOf(k), name === 'ball' ? 'pong' : 'coin');
    const styles = [await styled()];
    for (let i = 0; i < 2; i++) {
      await ann.mouse.down();
      await ann.mouse.up();
      await ann.waitForTimeout(250);
      styles.push(await styled());
      if (!i) await shot(ann, `ring-${name}`);
    }
    const still = await lying();
    check(`clicking the ring around a ${name} switches between lob and bounce, and leaves it lying`,
      styles[0] !== styles[1] && styles[0] === styles[2] && Math.hypot(still.x - from.x, still.y - from.y) < 1, [styles, from, still]);
    await ann.mouse.down();
    await ann.mouse.move(s.x, s.y + 60, { steps: 8 });
    await ann.waitForTimeout(400);
    const how = () => ann.evaluate(() => window.__engine.hold?.sling?.how);
    const first = await how();
    // All the one dial: on past the lowest lob is a bounce, and the other way about.
    for (let i = 0; i < 16; i++) await ann.mouse.wheel(0, name === 'ball' ? 100 : -100);
    await ann.waitForTimeout(200);
    const then = await how();
    await ann.mouse.up();
    await ann.waitForTimeout(3500);
    // (A ball may well bounce clean off the far side.)
    const to = await lying() ?? (name === 'ball' ? { y: -Infinity } : null);
    check(`a ${name} has a ring to pull it back by, and the wheel goes from lob to bounce`,
      !before && shown && first === (name === 'ball' ? 'lob' : 'bounce') && then === (name === 'ball' ? 'bounce' : 'lob') && to && to.y < from.y - 250, [before, shown, first, then, from, to]);
  }
  await wipe([penny]);

  // --- what becomes of a lit joint ---
  const lay = (list) => R(ann, (s, _v, _g, l) => {
    s.clearTable();
    s.place(l.map(([kind, x, y, z, fill, back]) => ({ id: s.newId(), kind, fill, wear: fill ? 0 : 0.15, p: [x, y, z], q: back ? [0, 0, 1, 0] : [0, 0, 0, 1], v: [0, 0, 0] })));
  }, list);
  const joint = async () => (await propsOf(bob)).find((p) => p.kind === 'joint');
  const pushTo = async (dx, ms) => {
    const a = await ann.evaluate(() => {
      const e = window.__engine;
      return e.against([...e.entities.values()].find((o) => o.model.paperwork).shownP);
    });
    let s = await toScreen(ann, a.x, a.y);
    await ann.mouse.move(s.x, s.y);
    await ann.mouse.down();
    s = await toScreen(ann, a.x + dx, a.y);
    await ann.mouse.move(s.x, s.y, { steps: 25 });
    await ann.waitForTimeout(ms);
  };
  await lay([['joint', 10, -12, 0.4, 0], ['pils', 15, -12, 2.8, 1]]);
  await ann.waitForTimeout(1500);
  await pushTo(120, 500);
  check('a lit joint stays lit while it is carried', (await joint()).fill === 0);
  await ann.mouse.up();
  await ann.waitForTimeout(700);
  await pushTo(210, 900);
  await ann.mouse.up();
  await ann.waitForTimeout(400);
  check('…and goes out pressed against a glass, with most of it left', (await joint()).fill === 1 && (await joint()).wear < 0.3, await joint());
  await lay([['joint', 9, -12, 0.4, 0], ['rum', 15, -12, 1.8, 1]]);
  await ann.waitForTimeout(1500);
  await pushTo(330, 1600);
  await ann.mouse.up();
  check('held to a glass of rum, it lights that', (await fires()).length === 1, await fires());
  await lay([['joint', 12, -12, 0.4, 1], ['pizza', 13.8, -13.4, 0.5, 1]]);
  await ann.waitForTimeout(1500);
  await ann.evaluate(() => window.__engine.light([...window.__engine.entities.values()].filter((o) => o.rec.kind === 'pizza').map((o) => o.rec.id)));
  check('an unlit one lights off a fire beside it', await until(async () => (await joint())?.fill === 0, 8000), await joint());
  for (const [drink, then] of [['pils', 'beer spilled on it puts it out'], ['rum', 'rum spilled on it goes up']]) {
    await R(ann, (s) => s.dryEverything());
    await lay([['joint', 14.2, -12, 0.4, 0, true], [drink, drink === 'rum' ? 9.5 : 8.2, -12, 2.8, 1]]);
    await ann.waitForTimeout(1800);
    await ann.evaluate((k) => {
      const o = [...window.__engine.entities.values()].find((p) => p.rec.kind === k);
      o.body.setLinvel({ x: 3, y: 0, z: 12 }, true);
      o.body.setAngvel({ x: 0, y: k === 'rum' ? 14 : 10, z: 0 }, true);
      window.__engine.wake(500);
    }, drink);
    check(then, await until(async () => (drink === 'rum' ? (await fires()).some((f) => f.startsWith('spill')) : (await joint())?.fill === 1), 9000), [await joint(), await fires()]);
  }
  await R(ann, (s) => { s.clearTable(); s.dryEverything(); });
  await shot(ann, 'pong');
  await R(ann, (s) => s.clearTable());
  const heap = await toss(ann, Array.from({ length: 6 }, (_, i) => [2330, 1300 + i * 10]), 3000, 6);
  await ann.waitForTimeout(5000);
  const first = await where(heap);
  await ann.waitForTimeout(2500);
  check('dice that fall off are put back where they stay', !(await rolling()) && JSON.stringify(first) === JSON.stringify(await where(heap)) && first.every(([x]) => x < 2200), [first, await where(heap)]);
  await wipe(heap);
}
// Where on screen a prop (or its tip) appears, from up here.
const looks = async (page, kind, tip = false) => page.evaluate(([kind, tip]) => {
  const g = window.__engine;
  const e = [...g.entities.values()].find((o) => o.rec.kind === kind);
  const p = g.against(tip ? g.spot(e, e.model.tip) : e.shownP);
  return [p.x, p.y];
}, [kind, tip]);
await engineOf(ann);
// Jello: crushed out of its cup, cut, and bitten. And a worm.
{
  const kinds = async (page, kind) => (await propsOf(page)).filter((p) => p.kind === kind);
  await R(ann, (s) => { s.clearTable(); s.spawn('jelloshot', { x: 1200, y: 1300 }); s.spawn('worm', { x: 800, y: 1300 }); s.spawn('fish', { x: 800, y: 1600 }); });
  await ann.waitForTimeout(1800);
  await shot(ann, 'jelloshot');
  const spot = async (kind) => { const { p } = (await kinds(ann, kind))[0]; return [p[0] * 100, -p[1] * 100]; };
  let q = await toScreen(ann, ...(await spot('jelloshot')));
  await ann.mouse.click(q.x, q.y, { button: 'right' });
  await ann.getByText('Crush the cup').click();
  check('a jello shot is squeezed out of its cup, on both screens', await until(async () => (await kinds(bob, 'jello')).length === 1 && (await kinds(bob, 'papercup')).length === 1 && !(await kinds(bob, 'jelloshot')).length));
  await ann.waitForTimeout(1500);
  await R(ann, (s) => s.spawn('knife', { x: 1700, y: 1700 }));
  await ann.waitForTimeout(1500);
  // The point leads the hand, so find out by how much: sweep across in rows.
  const [jx, jy] = await spot('jello');
  q = await toScreen(ann, ...(await spot('knife')));
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  for (let i = 0; i < 8 && (await kinds(ann, 'jello')).length < 2; i++) {
    for (const x of i % 2 ? [jx + 400, jx - 250] : [jx - 250, jx + 400]) {
      q = await toScreen(ann, x, jy + 30 + i * 35);
      await ann.mouse.move(q.x, q.y, { steps: 25 });
    }
    await ann.waitForTimeout(150);
  }
  await ann.mouse.up();
  check('a knife cuts jello in two', await until(async () => (await kinds(bob, 'jello')).length >= 2), await kinds(ann, 'jello'));
  {
    // Once it has landed; and on a whole one, whatever the last cut went through.
    await R(ann, (s) => { s.removeProps([...s.props.values()].filter((p) => p.kind === 'worm').map((p) => p.id)); s.spawn('worm', { x: 800, y: 1300 }); });
    await ann.waitForTimeout(1500);
    await until(async () => (await kinds(ann, 'knife'))[0].state === 1);
    q = await toScreen(ann, ...(await looks(ann, 'knife')));
    await ann.mouse.move(q.x, q.y);
    await ann.mouse.down();
    q = await toScreen(ann, 1600, 1600);
    await ann.mouse.move(q.x, q.y, { steps: 10 });
    await ann.waitForTimeout(500);
    const [tx, ty] = await looks(ann, 'knife', true);
    // Square across the middle of it, however it's lying.
    const [x, y, dx, dy] = await ann.evaluate(() => {
      const { p } = [...window.__engine.entities.values()].find((o) => o.rec.kind === 'worm').model.worm;
      const l = Math.hypot(p[7].x - p[5].x, p[7].y - p[5].y);
      return [p[6].x * 100, -p[6].y * 100, -(p[7].y - p[5].y) / l, -(p[7].x - p[5].x) / l];
    });
    for (const d of [-250, 250]) {
      q = await toScreen(ann, x + dx * d + 1600 - tx, y + dy * d + 1600 - ty);
      await ann.mouse.move(q.x, q.y, { steps: 25 });
      await ann.waitForTimeout(300);
    }
    await ann.mouse.up();
    await ann.waitForTimeout(1200);
    const bits = async (page) => (await kinds(page, 'worm')).map((w) => `${w.id} ${w.wear.toFixed(3)}`).sort().join();
    check('…and a worm, the same on both screens', (await kinds(ann, 'worm')).length >= 2 && await until(async () => (await bits(ann)) === (await bits(bob))), [await bits(ann), await bits(bob)]);
    await shot(ann, 'worm-cut');
    await R(ann, (s) => { s.removeProps([...s.props.values()].filter((p) => p.kind === 'worm').map((p) => p.id)); s.spawn('worm', { x: 800, y: 1300 }); });
  }
  await R(ann, (s) => s.removeProps([...s.props.values()].filter((p) => p.kind === 'knife').map((p) => p.id)));
  await ann.waitForTimeout(1500);
  q = await toScreen(ann, ...(await spot('jello')));
  await ann.mouse.click(q.x, q.y, { button: 'right' });
  await ann.getByText('Take a bite').click();
  await ann.keyboard.press('Escape');
  check('…and a bite shows on both screens', await until(async () => (await kinds(bob, 'jello')).some((p) => p.fill < 0.8)), await kinds(bob, 'jello'));
  await shot(ann, 'jello');
  // Dumped out: the wheel turns it over in the hand.
  await R(ann, (s) => s.spawn('jelloshot', { x: 1700, y: 1200 }));
  await ann.waitForTimeout(1500);
  const before = (await kinds(ann, 'jello')).length;
  q = await toScreen(ann, ...(await looks(ann, 'jelloshot')));
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  await ann.mouse.move(q.x + 40, q.y - 40, { steps: 6 });
  for (let i = 0; i < 14; i++) { await ann.mouse.wheel(0, 100); await ann.waitForTimeout(80); }
  check('a jello shot turned over falls out of its cup', await until(async () => (await kinds(bob, 'jello')).length === before + 1 && (await kinds(bob, 'jelloshot')).some((p) => p.fill === 0), 6000), [await kinds(ann, 'jelloshot'), before]);
  await shot(ann, 'dumped');
  await ann.mouse.move(q.x + 40, q.y + 120, { steps: 10 });
  await ann.waitForTimeout(400);
  await ann.mouse.up();
  await ann.waitForTimeout(1500);
  await shot(ann, 'dumped2');
  q = await toScreen(ann, ...(await spot('worm')));
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  const w = await toScreen(ann, 1200, 1000);
  await ann.mouse.move(w.x, w.y, { steps: 15 });
  await shot(ann, 'worm');
  await ann.mouse.up();
  await until(async () => (await propsOf(ann)).every((p) => p.state === 1));
  check('soft things settle', (await propsOf(ann)).every((p) => p.state === 1 && p.p[2] > 0), await propsOf(ann));
}
// Into a cup and out again, without taking the cup along.
for (const kind of ['worm', 'pong']) {
  const one = async (k) => (await propsOf(ann)).find((p) => p.kind === k);
  const point = async (p, dy = 0) => toScreen(ann, p[0] * 100, -p[1] * 100).then((q) => ({ x: q.x, y: q.y - dy }));
  const carry = async (from, to) => {
    await ann.mouse.move(from.x, from.y);
    await ann.mouse.down();
    await ann.mouse.move(to.x, to.y, { steps: 15 });
    await ann.waitForTimeout(600);
    await ann.mouse.up();
    await ann.waitForTimeout(2500);
  };
  await R(ann, (s, _v, _g, kind) => { s.clearTable(); s.spawn('solo', { x: 1200, y: 1200 }); s.spawn(kind, { x: 1200, y: 1700 }); }, kind);
  await ann.waitForTimeout(2000);
  const cup = (await one('solo')).p;
  // A worm's middle can be beside the worm. Take it by a bead.
  const on = await ann.evaluate((kind) => {
    const g = window.__engine;
    const e = [...g.entities.values()].find((o) => o.rec.kind === kind);
    const p = g.against(e.model.worm ? e.model.worm.p[6] : e.shownP);
    return [p.x, p.y];
  }, kind);
  await carry(await toScreen(ann, ...on), await point(cup, 8));
  const inCup = await one(kind);
  const was = Math.hypot(inCup.p[0] - cup[0], inCup.p[1] - cup[1]);
  await shot(ann, `${kind}-in`);
  await carry(await toScreen(ann, ...(await looks(ann, kind))), await toScreen(ann, 1700, 1700));
  const [out, after] = [await one(kind), await one('solo')];
  const went = Math.hypot(out.p[0] - cup[0], out.p[1] - cup[1]);
  check(`a ${kind} goes in a cup and comes out of it`, was < 1.6 && went > 3 && Math.hypot(after.p[0] - cup[0], after.p[1] - cup[1]) < 1 && after.p[2] < 2.6, { was, went, cup, after: after.p });
}
// A cat and a ball.
await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('cat', { x: 1200, y: 1200 }); s.spawn('pong', { x: 1500, y: 1400 }); });
check('a cat plays with a ping pong ball', await until(async () => {
  // Off the table already? Here's another.
  if (!(await propsOf(ann)).some((p) => p.kind === 'pong')) await R(ann, (s) => s.spawn('pong', { x: 1500, y: 1400 }));
  return ann.evaluate(() => [...window.__engine.entities.values()].some((e) => e.whim?.bats >= 2 && window.__engine.entities.get(e.whim.prey)?.model.ball));
}, 60_000), await propsOf(ann));
// Fish beats ball.
await R(ann, (s) => s.spawn('fish', { x: 600, y: 600 }));
check('…until there is a fish', await until(async () => !(await propsOf(ann)).some((p) => p.kind === 'fish'), 20_000), await propsOf(ann));
// Three cats, three balls: one each.
await R(ann, (s) => { s.clearTable(); for (const x of [700, 1200, 1700]) { s.spawn('cat', { x, y: 900 }); s.spawn('pong', { x, y: 1500 }); } });
let shared = 0;
let playing = 0;
for (let i = 0; i < 100; i++) {
  const on = await ann.evaluate(() => {
    const { entities } = window.__engine;
    return [...entities.values()].map((e) => e.whim?.prey).filter((id) => entities.get(id)?.model.ball);
  });
  playing = Math.max(playing, new Set(on).size);
  shared = Math.max(shared, on.length - new Set(on).size);
  await ann.waitForTimeout(200);
}
check('cats take a ball each', playing >= 2 && !shared, { playing, shared });
// A worm in a drink swells, and then everything comes to rest.
await R(ann, (s) => {
  s.clearTable();
  s.spawn('pils', { x: 900, y: 1200 });
});
await ann.waitForTimeout(1500);
await R(ann, (s) => s.place([{ id: 'soaker', kind: 'worm', fill: 0.15, wear: 0, p: [9, -12, 4], q: [0, 0, 0, 1], v: [0, 0, 0] }]));
check('a gummy worm soaks up beer', await until(async () => (await propsOf(bob)).find((p) => p.id === 'soaker')?.fill === 0 && (await propsOf(bob)).find((p) => p.kind === 'pils').fill < 0.99, 20_000), await propsOf(bob));
check('…and the engine goes to sleep, bubbles and all', await until(() => ann.evaluate(async () => {
  const e = window.__engine;
  let n = 0;
  const { draw } = e;
  e.draw = function () { n++; return draw.call(this); };
  await new Promise((r) => setTimeout(r, 1000));
  delete e.draw;
  return n < 5;
}), 70_000));
// Drinks flung with the table don't come down on it.
await R(ann, (s) => { s.clearTable(); s.dryEverything(); for (const x of [700, 1000, 1300, 1600]) s.spawn('energy', { x, y: 1200 }); });
await ann.waitForTimeout(2000);
await R(ann, (s) => s.flipTable());
await ann.waitForTimeout(4500);
check('a flipped table comes back dry', await ann.evaluate(() => !window.__engine.puddles.length && !window.__engine.fluid?.present));
// Spill some, then light the spill.
await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('rum', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(1500);
{
  const p = (await propsOf(ann))[0].p;
  const at = await toScreen(ann, p[0] * 100, -p[1] * 100);
  await ann.mouse.click(at.x, at.y, { button: 'right' });
  await ann.getByText('Knock it over').click();
  await ann.waitForTimeout(3000);
  await R(ann, (s) => { s.removeProps([...s.props.keys()]); s.spawn('lighter', { x: 500, y: 1900 }); });
  await ann.waitForTimeout(1200);
  const l = (await propsOf(ann)).find((q) => q.kind === 'lighter').p;
  let q = await toScreen(ann, l[0] * 100, -l[1] * 100);
  await ann.mouse.move(q.x, q.y);
  await ann.mouse.down();
  // All over, until it takes.
  const lit = async () => (await state(bob)).fires.some((id) => id.startsWith('spill:'));
  let took = false;
  let hand = [l[0] * 100, -l[1] * 100];
  for (let i = 0; i < 25 && !took; i++) {
    const [tx, ty] = await looks(ann, 'lighter', true);
    const to = await ann.evaluate((i) => { const ps = window.__engine.puddles; const p = ps[i % ps.length]; return p && [p.x, p.y]; }, i >> 1);
    if (!to) break;
    hand = [hand[0] + to[0] - tx, hand[1] + to[1] - ty];
    q = await toScreen(ann, ...hand);
    await ann.mouse.move(q.x, q.y, { steps: 5 });
    await ann.waitForTimeout(650);
    took = await lit();
  }
  check('a puddle of rum can be set alight, on both screens', took, (await state(ann)).fires);
  await ann.waitForTimeout(900);
  await shot(ann, 'blaze');
  await shot(bob, 'blaze-bob');
  await ann.mouse.up();
  await R(ann, (s) => s.removeProps([...s.props.keys()]));
  check('…and burns itself out', await until(async () => !(await state(ann)).fires.length && !(await state(bob)).fires.length, 30_000), [(await state(ann)).fires, (await state(bob)).fires]);
}
// Lighters, and what heat does to them.
{
  const lighters = async (page) => (await propsOf(page)).filter((p) => p.kind === 'lighter');
  await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('lighter', { x: 1200, y: 1200 }); s.spawn('lighter', { x: 1330, y: 1290 }); s.spawn('pizza', { x: 1200, y: 1200 }); s.spawn('cheeto', { x: 1200, y: 900 }); });
  await ann.waitForTimeout(2000);
  const board = await ann.evaluate(() => JSON.stringify(Object.values(window.__game.getState().cards).map((c) => [c.guid, c.zone, c.x, c.y])));
  await R(ann, (s) => s.ignite([...s.props.values()].filter((p) => p.kind === 'pizza').map((p) => p.id)));
  check('a lighter in a fire swells up, on both screens', await until(async () => (await lighters(bob)).some((p) => p.wear > 0.4)), (await lighters(bob)).map((p) => p.wear));
  await heard(bob);
  check('…and goes off', await until(async () => (await lighters(bob)).length < 2, 25_000) && (await until(async () => (await heard(bob)).includes('blast'))), (await lighters(ann)).map((p) => p.wear));
  check('…and the other one after it', await until(async () => (await lighters(bob)).length === 0, 20_000), (await lighters(ann)).map((p) => [p.wear, ...p.p]));
  check('…and the game is as it was', (await ann.evaluate(() => JSON.stringify(Object.values(window.__game.getState().cards).map((c) => [c.guid, c.zone, c.x, c.y])))) === board);
  await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.douse(Object.keys(s.useRealism.getState().fires)); });
}
// --- the napkin ---
const hand = async (x, y, steps = 12) => { const q = await toScreen(ann, x, y); await ann.mouse.move(q.x, q.y, { steps }); };
await R(ann, (s) => { s.clearTable(); });
await ann.waitForTimeout(400);
await R(ann, (s) => { s.spawn('napkin', { x: 900, y: 1300 }); s.spawn('rum', { x: 1500, y: 1300 }); });
await ann.waitForTimeout(2500);
const cloths = async (page) => (await propsOf(page)).filter((p) => p.kind === 'napkin');
{
  const [n] = await cloths(ann);
  await hand(n.p[0] * 100, -n.p[1] * 100);
  await ann.mouse.down();
  await hand(1200, 1000, 20);
  const rim = await ann.evaluate(() => {
    const e = window.__engine;
    const g = [...e.entities.values()].find((o) => o.rec.kind === 'rum');
    const at = e.against(g.shownP.clone().setZ(g.shownP.z + g.model.vessel.zLip));
    return [at.x, at.y];
  });
  await hand(...rim, 14);
  await ann.waitForTimeout(700);
  await ann.mouse.up();
  await ann.waitForTimeout(4000);
}
const flat = (await ann.evaluate(() => {
  const c = [...window.__engine.entities.values()].find((e) => e.model.cloth)?.model.cloth;
  return c && c.still > 0.4;
}));
check('…and lies still there', flat);
const draped = (await cloths(bob))[0]?.p;
check('a napkin laid over a glass stays there, on both screens', draped && draped[2] > 1.5, draped);
await R(ann, (s) => { s.clearTable(); });
await ann.waitForTimeout(400);
await R(ann, (s) => { s.spawn('napkin', { x: 1200, y: 1300 }); });
await ann.waitForTimeout(2500);
{
  const [n] = await cloths(ann);
  await hand(n.p[0] * 100, -n.p[1] * 100);
  await ann.mouse.down();
  await hand(70, 1300, 25);
  await ann.waitForTimeout(300);
  await ann.mouse.up();
  await ann.waitForTimeout(3000);
  // Nothing under the table coming up through it, so nothing folded back over.
  const tucked = await ann.evaluate(() => {
    const c = [...window.__engine.entities.values()].find((e) => e.model.cloth)?.model.cloth;
    if (!c) return null;
    const w = Math.max(...c.p.filter((_, i) => i % 3 === 0)) - Math.min(...c.p.filter((_, i) => i % 3 === 0));
    return { wide: w, inside: c.on.filter((_, i) => c.p[i * 3 + 2] < -0.1 && c.p[i * 3] > 0.15).length, still: c.still };
  });
  check('a napkin hangs over the edge of the table in one piece', tucked && tucked.wide > 2.6 && !tucked.inside && tucked.still > 0.4, tucked);
  await R(ann, (s) => { s.clearTable(); s.spawn('napkin', { x: 1200, y: 1300 }); });
  await ann.waitForTimeout(2500);
}
// Dry, it's flat again wherever it goes; soaked, it stays in a heap.
for (const soaked of [false, true]) {
  const covers = await (async () => {
    if (soaked) await ann.evaluate(() => { const c = [...window.__engine.entities.values()].find((e) => e.model.cloth).model.cloth; void c.soaked; c.wet.fill(1); });
    const [n] = await cloths(ann);
    await hand(n.p[0] * 100, -n.p[1] * 100);
    await ann.mouse.down();
    for (const x of [1700, 800, 1200]) await hand(x, 1300, 15);
    await ann.mouse.up();
    await ann.waitForTimeout(2000);
    return ann.evaluate(() => {
      const { p, tris: t } = [...window.__engine.entities.values()].find((e) => e.model.cloth).model.cloth;
      let a = 0;
      for (let i = 0; i < t.length; i += 3) {
        const [q, w, e] = [t[i] * 3, t[i + 1] * 3, t[i + 2] * 3];
        a += ((p[w] - p[q]) * (p[e + 1] - p[q + 1]) - (p[w + 1] - p[q + 1]) * (p[e] - p[q])) / 2;
      }
      return Math.abs(a);
    });
  })();
  check(soaked ? '…but a soaked one stays bunched up' : 'a dry napkin flattens out again', soaked ? covers < 7 : covers > 9.5, covers);
}
await engineOf(ann);
await engineOf(bob);
await R(ann, (s) => { s.clearTable(); s.spawn('napkin', { x: 1200, y: 1300 }); });
await ann.waitForTimeout(2500);
const stroke = (page, from, to) => page.evaluate(([a, b]) => {
  const e = window.__engine;
  const V = e.eye.constructor;
  for (let i = 0; i <= 40; i++) e.snip(new V(a[0] + ((b[0] - a[0]) * i) / 40, a[1] + ((b[1] - a[1]) * i) / 40, 0.1));
}, [from, to]);
// The pieces are where they should be from the first time they're drawn.
for (const page of [ann, bob]) await page.evaluate(() => {
  const e = window.__engine;
  const { draw } = e;
  const seen = new Set();
  window.__astray = 0;
  e.draw = function () {
    for (const o of e.entities.values()) {
      if (!o.model.cloth || seen.has(o.rec.id)) continue;
      seen.add(o.rec.id);
      if (o.model.object.position.distanceTo(o.shownP) > 0.5 || o.model.object.position.length() < 5) window.__astray++;
    }
    return draw.call(this);
  };
});
await ann.evaluate(() => {
  // As the knife does it: late in a frame, with only the drawing left to do.
  const e = window.__engine;
  const V = e.eye.constructor;
  for (let i = 0; i <= 40; i++) e.snip(new V(9 + (6 * i) / 40, -12.8 - (0.4 * i) / 40, 0.1));
  e.draw();
});
check('a knife right across a napkin makes two, on both screens', await until(async () => (await cloths(ann)).length === 2 && (await cloths(bob)).length === 2));
await ann.waitForTimeout(1500);
check('…without either turning up somewhere else first', await ann.evaluate(() => !window.__astray) && await bob.evaluate(() => !window.__astray));
for (const page of [ann, bob]) await page.evaluate(() => { delete window.__engine.draw; });
await stroke(ann, [12.1, -10], [11.9, -16]);
check('…and the pieces cut again', await until(async () => (await cloths(bob)).length === 4), (await cloths(bob)).map((p) => p.id));
await ann.waitForTimeout(1500);
await stroke(ann, [11.2, -11.6], [11.4, -11.9]);
check('…but a nick does nothing', (await cloths(ann)).length === 4);

// --- eating and drinking ---
const pick = async (kind, label, times = 1, crust = false) => {
  const p = (await propsOf(ann)).find((o) => o.kind === kind)?.p;
  if (!p) return false;
  const at = crust ? await ann.evaluate(() => {
    const e = window.__engine;
    const o = [...e.entities.values()].find((x) => x.rec.kind === 'pizza');
    const a = e.against(e.spot(o, o.shownP.clone().set(0, 2.02, 0.2)));
    return [a.x, a.y];
  }) : [p[0] * 100, -p[1] * 100];
  const q = await toScreen(ann, ...at);
  await ann.mouse.click(q.x, q.y, { button: 'right' });
  const item = ann.getByText(label, { exact: true });
  const there = await until(() => item.count(), 3000);
  for (let i = 0; there && i < times; i++) {
    if (i) await ann.waitForTimeout(250);
    if (await item.count()) await item.first().click();
  }
  await ann.keyboard.press('Escape');
  await ann.waitForTimeout(350);
  return !!there;
};
const buzz = (page) => page.evaluate(async () => (await import('/src/realism/buzz.ts')).feeling());
const swims = (page) => page.evaluate(() => document.querySelector('.battlefield-viewport').style.filter.includes('#buzz'));
await R(ann, (s) => { s.clearTable(); s.dryEverything(); s.spawn('pizza', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(2000);
await pick('pizza', 'Take a bite');
const slice = async (page) => (await propsOf(page)).find((p) => p.kind === 'pizza')?.fill;
check('a bite of pizza leaves the rest, on both screens', await until(async () => Math.abs((await slice(bob)) - 7 / 8) < 0.01), [await slice(ann), await slice(bob)]);
await pick('pizza', 'Take a bite', 4);
check('…down to the crust', await until(async () => Math.abs((await slice(bob)) - 3 / 8) < 0.01, 4000), await slice(bob));
// (By the crust: there's nothing left in the middle to point at.)
await pick('pizza', 'Take a bite', 3, true);
check('…and then that too', await until(async () => !(await propsOf(bob)).length), (await propsOf(bob)).length);
const before0 = await buzz(ann);
await R(ann, (s) => s.spawn('everclear', { x: 1200, y: 1200 }));
await ann.waitForTimeout(1500);
for (let i = 0; i < 3; i++) {
  await pick('everclear', 'Chug it');
  await pick('everclear', 'Refill');
}
check('Everclear goes to your head', !before0.drunk && await until(async () => (await buzz(ann)).drunk > 0.3 && swims(ann), 20_000), [before0, await buzz(ann)]);
check('…and to nobody else’s', !(await buzz(bob)).drunk && !(await swims(bob)));
await R(ann, (s) => { s.clearTable(); s.spawn('joint', { x: 1200, y: 1200 }); });
await ann.waitForTimeout(1500);
await pick('joint', 'Take a hit');
check('a hit makes you high', await until(async () => (await buzz(ann)).high > 0.03, 15_000), await buzz(ann));
await ann.evaluate(async () => (await import('/src/realism/buzz.ts')).soberUp());
check('…until you sober up', await until(async () => !(await swims(ann)) && !(await buzz(ann)).drunk, 3000));

const gameNow = (page) => page.evaluate(() => JSON.stringify(Object.values(window.__game.getState().cards).map((c) => [c.guid, c.zone, c.x, c.y, c.tapped])));
const gameWas = await gameNow(ann);
await R(ann, (s) => s.spawn('pils', { x: 1800, y: 1000 }));
await ann.waitForTimeout(1500);
await R(ann, (s) => s.flipTable());
check('flipping the table clears it, cat and all', await until(async () => (await kindsOf(ann)) === '' && (await kindsOf(bob)) === '', 25_000), await kindsOf(bob));
check('…and the game is as it was', (await gameNow(ann)) === gameWas && (await gameNow(bob)) === gameWas);

// --- a machine that can't: the context dies, the game doesn't ---
await bob.evaluate(() => document.querySelector('.realism-canvas').getContext('webgl2').getExtension('WEBGL_lose_context').loseContext());
check('losing the GPU just hides it', await until(async () => (await bob.locator('.realism-canvas').count()) === 0 && (await bob.locator('[data-guid=tokA]').count()) === 1));

// --- put it all away ---
await R(bob, (s) => s.clearTable());
check('clearing the table clears it for everyone', await until(async () => (await propsOf(ann)).length === 0 && (await propsOf(cat)).length === 0));
await R(ann, (s) => s.setMode('off'));
// Off the table is a fine place for a card; it comes back when asked.
await ann.evaluate(async () => (await import('/src/actions.ts')).moveCardsGroup([{ guid: 'tokB', x: -3000, y: 1500 }]));
await ann.evaluate(async () => (await import('/src/actions.ts')).retrieveStrays());
check('a stray card comes back to the table when asked', await until(() => bob.evaluate(() => window.__game.getState().cards.tokB.x === 95)));
check('off is off', await until(async () => (await ann.locator('.realism-canvas').count()) === 0));
check('no errors', errors.length === 0, errors.slice(0, 5));

await browser.close();
const failed = results.filter((r) => !r).length;
console.log(failed ? `\n${failed} failed` : `\nAll ${results.length} passed`);
process.exit(failed ? 1 : 0);
