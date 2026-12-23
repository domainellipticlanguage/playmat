// Run against a fresh Vite dev server. Stage a seated player locally, without
// connecting to a room. Use fixed throws so this also exercises Rapier.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', err => { console.error(err.message); errors.push(err.message); });
  page.setDefaultTimeout(6000);
  async function seat() {
    await page.goto(process.env.PLAYMAT_URL ?? 'http://localhost:5173/');
    await page.waitForFunction(() => window.__playmat);
    await page.evaluate(() => window.__playmat.useGame.setState({
      session: { seat: 0, playerId: 'P', name: 'Test', roomCode: 'TEST' },
    }));
    // The trophy comes and goes with realism mode. Let the table's own engine
    // load first, so that the ones made below take over from it.
    const trophy = page.getByRole('button', { name: 'Achievements' });
    assert.equal(await trophy.count(), 0);
    await page.evaluate(async () => {
      const { useRealism, engineHooks } = await import('/src/realism/sync.ts');
      useRealism.setState({ mode: 'on' });
      while (!engineHooks.props) await new Promise(r => setTimeout(r, 20));
    });
    await trophy.waitFor();
  }

  await seat();
  const trophy = page.getByRole('button', { name: 'Achievements' });
  await trophy.click();
  if (process.env.FEAT_SCREENSHOT) await page.screenshot({ path: process.env.FEAT_SCREENSHOT });
  await page.getByRole('button', { name: /^Locked/ }).click();
  await page.getByLabel('Find a goal or item').fill('Fireball');
  assert.match(await page.locator('.feat-list').innerText(), /Requires/);
  await page.getByRole('button', { name: /^Ready/ }).click();
  const goal = page.getByText('Throw or drop a card off the table.');
  assert.equal(await goal.isVisible(), false);
  await page.getByText('Hint', { exact: true }).first().click();
  await page.getByText('Reveal goal', { exact: true }).first().click();
  assert.equal(await goal.isVisible(), true);
  await page.getByText('Cast a spell').click();
  await page.getByLabel('Secret phrase').fill('Omniscience');
  await page.getByRole('button', { name: 'Cast', exact: true }).click();
  assert.equal(await page.evaluate(async () => (await import('/src/achievements.ts')).available('honors')), false);
  await page.getByText('End for everyone').click();
  await page.keyboard.press('Escape');

  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { spawn, useRealism } = await import('/src/realism/sync.ts');
    const { putHereItems } = await import('/src/realism/menu.ts');
    const { useGame, useUI } = window.__playmat;
    const { throwCards } = await import('/src/realism/throw.ts');
    const { available } = await import('/src/achievements.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    useRealism.setState({ mode: 'on' });
    if (putHereItems({ x: 800, y: 800 }).length) throw Error('Unexpected starting menu');
    const c = { guid: 'test', zone: 'battlefield', x: 500, y: 500 };
    useGame.setState({ cards: { test: c, die: { ...c, guid: 'die', die: { kind: 'die' } } } });
    throwCards([{ ...c, x: 700 }]);
    throwCards([{ ...c, guid: 'die', x: -100 }]);
    if (available('cheeto')) throw Error('Wrong floor trigger');
    throwCards([{ ...c, x: -100 }]);
    spawn('pizza', { x: 800, y: 800 });
    if (engine.entities.size) throw Error('Pizza should still be locked');
    spawn('cheeto', { x: 800, y: 800 });
    engine.openMenu([...engine.entities.values()][0], 10, 10);
    useUI.getState().ctxMenu.items.find(i => i.label === 'Eat it').action();
    useUI.getState().openCtxMenu(null);
    if (!available('water') || available('napkin')) throw Error('Wrong Cheeto reward');
    useRealism.setState({ mode: 'on' });
    useUI.getState().setDragging('test');
    useUI.getState().setDragging(null);
    if (!available('napkin') || !useRealism.getState().stains.test?.dust) throw Error('Missing dust');
    useGame.setState({ cards: {} });
    engine.dispose();
  });
  assert.match(await page.locator('.feat-toast').innerText(), /Falling Star/);
  const backs = page.locator('.feat-back');
  assert.equal(await backs.count(), 2);
  const bottoms = await page.locator('.feat-toast, .feat-back').evaluateAll(cards =>
    cards.map(card => card.getBoundingClientRect().bottom));
  assert.ok(bottoms[2] > bottoms[1] && bottoms[1] > bottoms[0]);
  await page.locator('.feat-toast').click();
  const detail = page.getByRole('dialog', { name: 'Falling Star' });
  assert.match(await detail.innerText(), /You unlocked[\s\S]*Throw or drop[\s\S]*Cheeto/);
  await page.keyboard.press('Escape');
  await page.locator('.feat-toast').filter({ hasText: 'Cheatyface' }).waitFor();
  assert.equal(await backs.count(), 1);
  await page.mouse.move(0, 0);
  const nextCard = await backs.first().elementHandle();
  await page.waitForFunction(card => document.querySelector('.feat-leaving') &&
    card.matches('.feat-toast') && card.getAnimations().some(animation =>
      animation.transitionProperty === 'transform'), nextCard);
  await page.locator('.feat-leaving').waitFor({ state: 'detached' });
  assert.match(await page.locator('.feat-toast').innerText(), /Sticky Fingers/);
  await seat();
  const total = await page.evaluate(async () => (await import('/src/achievements.ts')).ids.length);
  assert.ok((await trophy.innerText()).includes('3/' + total));
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { spawn, useRealism } = await import('/src/realism/sync.ts');
    const { useEarned } = await import('/src/achievements.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    const settle = () => {
      for (let i = 0; i < 90; i++) {
        engine.step(1 / 120);
        engine.settle(1 / 120, performance.now());
        engine.squirm(1 / 120, performance.now());
      }
    };
    const spot = { x: 900, y: 900 };
    spawn('napkin', spot);
    settle();
    spawn('water', { x: 1650, y: 900 });
    settle();
    if (useEarned.getState().includes('coaster')) throw Error('Drink beside napkin counted');
    spawn('water', spot);
    settle();
    if (!useEarned.getState().includes('coaster')) throw Error('Missing coaster achievement');
    const glasses = [...engine.entities.values()].filter(e => e.rec.kind === 'water');
    const [bare, protectedGlass] = glasses;
    const lift = glass => {
      engine.sweat(glass, performance.now());
      if (!glass.stood) throw Error('Glass never stood upright');
      engine.sweat(glass, glass.stood.since + 12000, true);
    };
    lift(protectedGlass);
    if (useRealism.getState().rings.length) throw Error('Coaster left a ring');
    lift(bare);
    if (useRealism.getState().rings.length !== 1) throw Error('Bare felt should have a ring');
    const { useUI } = window.__playmat;
    for (const kind of ['pretzel', 'pizza']) {
      spawn(kind, { x: 800, y: 800 });
      const prop = [...engine.entities.values()].find(e => e.rec.kind === kind);
      engine.openMenu(prop, 10, 10);
      if (kind !== 'pizza') useUI.getState().ctxMenu.items.find(i => i.label === 'Eat it').action();
    }
    const bite = useUI.getState().ctxMenu.items.find(i => i.label === 'Take a bite').action;
    for (let i = 0; i < 5; i++) bite();
    useUI.getState().openCtxMenu(null);
    engine.dispose();
  });
  assert.match(await page.locator('.feat-toast').innerText(), /Circle of Protection/);
  await seat();
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { place } = await import('/src/realism/sync.ts');
    const { useEarned } = await import('/src/achievements.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    const { JUMP, poseOf } = await import('/src/realism/cat.ts');
    place([{ id: 'cat', kind: 'cat', p: [12, -12, 1], q: [0, 0, 0, 1], wear: 0, fill: 0.5, v: [0, 0, 0] }]);
    const cat = engine.entities.get('cat');
    const spray = (mine, offset) => {
      const p = cat.shownP.clone();
      p.y += offset;
      const previous = p.clone();
      previous.x -= 3;
      engine.drops = [{ p, previous, sprayFrom: previous.clone(), mine, mixer: 1, contents: { clubsoda: 1 } }];
      engine.landDrops(performance.now());
    };
    spray(false, 0);
    spray(true, 3);
    if (useEarned.getState().includes('washAway')) throw Error('Other player or missed spray counted');
    spray(true, 0);
    if (!useEarned.getState().includes('washAway')) throw Error('Direct spray missed');
    engine.drops = []; // The synthetic hit has no continuing spray.
    const run = id => {
      let jumped = false;
      for (let i = 0; i < 360; i++) {
        const e = engine.entities.get(id);
        if (!e) return jumped;
        engine.step(1 / 120);
        engine.settle(1 / 120, performance.now());
        if (poseOf(e.rec.wear) === JUMP && e.shownP.z > 2.5 && (id !== 'cat' || e.shownP.x > 20)) jumped = true;
      }
      return false;
    };
    if (!run('cat')) throw Error('Sprayed cat did not jump off the far edge');
    place([{ id: 'flipCat', kind: 'cat', p: [12, -12, 1.5], q: [0, 0, 0, 1], wear: 0, fill: 0.5, v: [0, 0, 0] }]);
    engine.flip(true);
    if (!run('flipCat')) throw Error('Cat failed to leap clear of flip');
    engine.dispose();
  });
  assert.match(await page.locator('.feat-toast').innerText(), /Wash Away/);
  await seat();
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { place } = await import('/src/realism/sync.ts');
    const { useEarned } = await import('/src/achievements.ts');
    const { useGame } = window.__playmat;
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    place(['rum', 'gin'].map((kind, i) => ({ id: kind, kind, p: [5 + 5 * i, -5, 2], v: [0, 0, 0], fill: 1, wear: 0, q: [0, 0, 0, 1] })));
    const card = { guid: 'elk', zone: 'battlefield', x: 1200, y: 1200, faceDown: false };
    const { cards, pool } = useGame.getState();
    useGame.setState({ pool: { elk: { sf: { name: 'Marath, Will of the Wild', faces: [] } } }, cards: { elk: card } });
    function spill(source, mine = true, x = 12) {
      const p = engine.eye.clone().set(x, -12, 0);
      engine.drops = [{ source, contents: { [source]: 1 }, mine, p, previous: p.clone(), v: p.clone().setScalar(0), amount: 520, proof: 0.5, spirit: 0.6, absorb: [0.5, 1.35, 2.6] }];
      engine.landDrops(performance.now());
    }
    spill('gin');
    spill('rum', false);
    spill('rum', true, 18);
    useGame.setState({ cards: { elk: { ...card, faceDown: true } } });
    spill('rum');
    useGame.setState({ cards: { elk: card, cover: { ...card, guid: 'cover', z: 1 } } });
    spill('rum');
    if (useEarned.getState().includes('marum')) throw Error('Incorrect Marum unlock');
    useGame.setState({ cards: { elk: card } });
    spill('rum');
    if (!useEarned.getState().includes('marum')) throw Error('Rum missed Marath');
    for (const [source, name, type, goal] of [
      ['wine', 'Badlands', 'Land — Swamp Mountain', 'bloodMoon'],
      ['ginger', 'Gingerbrute', 'Artifact Creature — Food Golem', 'ginger'],
    ]) {
      useGame.setState({ pool: { elk: { custom: { name, typeLine: type } } } });
      spill(source);
      if (!useEarned.getState().includes(goal)) throw Error('Missing ' + goal);
    }
    useGame.setState({ cards, pool });
    engine.dispose();
  });
  await seat();
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { place } = await import('/src/realism/sync.ts');
    const { useEarned } = await import('/src/achievements.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    place(['gin', 'solo', 'worm', 'worm', 'worm'].map((kind, i) => ({
      id: String(i), kind, fill: i === 1 ? 0 : 1, wear: 0, p: [5 + i * 4, -10, 2.5], q: [0, 0, 0, 1], v: [0, 0, 0],
    })));
    const [bottle, cup, plain, mixed, soaked] = engine.entities.values();
    const now = performance.now();
    cup.rec.fill = 1;
    engine.swell(plain, cup, 40, now);
    cup.rec.fill = 0;
    bottle.shownQ.setFromAxisAngle(bottle.shownP.clone().set(1, 0, 0), Math.PI);
    engine.pour(bottle, 0.1, now);
    const drop = engine.drops[0];
    if (drop?.gin !== 1) throw Error('Gin source missing');
    const lip = cup.shownP.clone();
    lip.z += cup.model.vessel.zLip;
    engine.drops = [{ ...drop, amount: cup.model.vessel.volume, previous: lip.clone().addScalar(0.1), p: lip.clone().subScalar(0.1) }];
    engine.landDrops(now);
    if (cup.rec.gin !== 1) throw Error('Lost gin in cup');
    engine.swell(mixed, cup, 10, now);
    engine.swell(mixed, { ...cup, rec: { ...cup.rec, gin: 0 } }, 30, now);
    engine.swell(soaked, cup, 30, now);
    if (useEarned.getState().includes('swell')) throw Error('Premature gin achievement');
    engine.swell(soaked, cup, 10, now);
    if (!useEarned.getState().includes('swell')) throw Error('Missing gin achievement');
    engine.dispose();
  });
  await seat();
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { place } = await import('/src/realism/sync.ts');
    const { useEarned } = await import('/src/achievements.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    const now = performance.now();
    const add = (kind, x, fill = 1) => {
      place([{ id: kind, kind, fill, wear: 0, p: [x, -10, 3], q: [0, 0, 0, 1], v: [0, 0, 0] }]);
      return engine.entities.get(kind);
    };
    // Use the actual source liquid, steering just one drop through the mouth.
    const pour = (kind, cup) => {
      const source = engine.entities.get(kind) ?? add(kind, 22);
      source.shownQ.setFromAxisAngle(engine.eye.clone().set(1, 0, 0), Math.PI);
      engine.pour(source, 0.05, now);
      const drop = engine.drops[0];
      const lip = cup.shownP.clone();
      lip.z += cup.model.vessel.zLip;
      drop.previous.copy(lip).z += 0.1;
      drop.p.copy(lip).z -= 0.1;
      engine.drops = [drop];
      engine.landDrops(now);
    };
    const stein = add('stein', 4, 0);
    pour('lager', stein);
    pour('lager', stein);
    if (useEarned.getState().includes('flight')) throw Error('Two lagers counted as a flight');
    pour('pils', stein);
    const pint = add('stout', 9, 0.5);
    pour('lager', pint);
    const glass = add('water', 14, 0);
    for (const soda of ['lime', 'rootbeer', 'orange']) pour(soda, glass);
    const rum = add('rum', 18, 0.5);
    pour('cola', rum);
    if (useEarned.getState().includes('cuba')) throw Error('Cuba Libre without ice');
    const cube = add('ice', 18);
    engine.floatIce(cube, 1 / 120);
    pour('fireball', rum);
    for (const goal of ['flight', 'blackTan', 'citrus', 'cuba', 'cinnamon']) {
      if (!useEarned.getState().includes(goal)) throw Error('Missing ' + goal);
    }
    engine.dispose();
  });
  await seat();
  await page.evaluate(async () => {
    const { Engine } = await import('/src/realism/engine.ts');
    const { spawn, removeProps, props } = await import('/src/realism/sync.ts');
    const { available, earn, useEarned } = await import('/src/achievements.ts');
    const { useUI } = window.__playmat;
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    removeProps([...props.keys()]);
    for (const goal of ['sip', 'refill', 'citrus']) earn(goal);
    const put = (kind, x) => spawn(kind, { x, y: 1000 });
    put('cola', 400);
    put('lime', 800);
    put('cola', 1200);
    if (available('moxe')) throw Error('Duplicate cans counted for metalcraft');
    put('energy', 1600);
    if (!available('moxe')) throw Error('Three different soft drink cans missed Mox Opal');
    put('moxe', 2000);
    const can = [...engine.entities.values()].find(e => e.rec.kind === 'moxe');
    engine.openMenu(can, 10, 10);
    useUI.getState().ctxMenu.items.find(i => i.label === 'Take a sip').action();
    useUI.getState().openCtxMenu(null);
    if (!useEarned.getState().includes('maine') || can.rec.fill >= 1) throw Error('Mox-E sip failed');
    engine.dispose();
  });
  await seat();
  const volume = await page.evaluate(async () => {
    const { ids, earn, available } = await import('/src/achievements.ts');
    const { Engine } = await import('/src/realism/engine.ts');
    const { place, useRealism } = await import('/src/realism/sync.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    ids.filter(id => id !== 'fireball' && id !== 'stout').forEach(earn);
    const drop = (kind, p, v) => place([{ id: kind, kind, p, v, fill: 1, wear: 0, q: [0, 0, 0, 1] }]);
    if (!available('stout') || available('honors')) throw Error('Incorrect stein progression');
    drop('stout', [20, -18, 3], [0, 0, 0]);
    const { useGame, useUI } = window.__playmat;
    const pint = engine.entities.get('stout');
    engine.openMenu(pint, 10, 10);
    useUI.getState().ctxMenu.items.find(i => i.label === 'Take a sip').action();
    useUI.getState().openCtxMenu(null);
    const { useEarned } = await import('/src/achievements.ts');
    if (useEarned.getState().includes('stout')) throw Error('Sip counted as Dark Ritual');
    const { cards, pool } = useGame.getState();
    useGame.setState({
      cards: { swamp: { guid: 'swamp', zone: 'battlefield', x: 1200, y: 1200, faceDown: false, rotIndex: 0 } },
      pool: { swamp: { sf: { id: 'swamp', name: 'Swamp', faces: [{ name: 'Swamp', type: 'Basic Land — Swamp' }] } } },
    });
    pint.shownQ.setFromAxisAngle(pint.shownP.clone().set(1, 0, 0), Math.PI);
    engine.pour(pint, 0.05, performance.now());
    const spill = engine.drops[0];
    spill.p.set(12, -12, 0);
    engine.drops = [spill];
    engine.landDrops(performance.now());
    useGame.setState({ cards, pool });
    if (!useEarned.getState().includes('stout')) throw Error('Stout missed Swamp');
    if (available('honors')) throw Error('Premature stein');
    drop('solo', [10, -10, 2.46], [0, 0, 0]);
    drop('pong', [5, -10, 4.6], [10, 0, -55]);
    useRealism.setState({ fires: { pong: Date.now() } });
    if (available('fireball')) throw Error('Premature reward');
    for (let i = 0; i < 100; i++) engine.step(1 / 120);
    if (!available('fireball') || !available('honors')) throw Error('Missing reward');
    drop('honors', [20, -10, 2.5], [0, 0, 0]);
    const stein = engine.entities.get('honors');
    if (!stein.model.vessel.cup || stein.rec.fill !== 1) throw Error('Missing prize vessel');
    drop('fireball', [15, -10, 2], [0, 0, 0]);
    const volume = engine.entities.get('fireball').model.vessel.volume;
    engine.dispose();
    return volume;
  });
  assert.equal(volume, 50000);
  assert.match(await page.locator('.finale').innerText(), /Fireball Nips[\s\S]*Planeswalker[\s\S]*Maine Phase Honors Stein/);
  await page.locator('.finale').press('Enter');
  assert.match(await page.locator('.feat-detail').innerText(), /Bounce a burning[\s\S]*Fireball Nips[\s\S]*Planeswalker[\s\S]*Maine Phase Honors Stein/);
  await page.getByLabel('Close achievement details').click();
  await seat();
  await page.evaluate(async () => (await import('/src/achievements.ts')).announce('lotus', 'Alice', false, false));
  await page.locator('.feat-toast').click();
  assert.match(await page.locator('.feat-detail').innerText(), /Alice unlocked[\s\S]*Black Lotus/);
  await seat();
  await page.evaluate(async () => {
    const { useRealism } = await import('/src/realism/sync.ts');
    const card = (guid, x) => ({ guid, x, y: 1200, zone: 'battlefield', ownerId: 'P', controllerId: 'P',
      tapped: false, faceDown: false, rotIndex: 0, counters: {}, order: 0 });
    window.__playmat.useGame.setState({ cards: { edge: card('edge', -150), middle: card('middle', 1200) } });
    useRealism.setState({ mode: 'on' });
  });
  await page.locator('.tcard.on-floor').waitFor({ state: 'attached' });
  await page.evaluate(async () => {
    const { flipWorld } = await import('/src/realism/flip.ts');
    const host = document.querySelector('.battlefield-viewport');
    const floor = host.querySelector('[data-guid="edge"]');
    const middle = host.querySelector('[data-guid="middle"]');
    const rect = el => JSON.stringify(el.getBoundingClientRect());
    const before = [rect(floor), rect(middle)];
    flipWorld(host);
    for (const a of host.getAnimations({ subtree: true })) {
      a.pause();
      a.currentTime = 420;
    }
    if (rect(floor) !== before[0] || rect(middle) === before[1]) throw Error('Wrong cards moved in flip');
  });
  assert.deepEqual(errors, []);
  console.log('Achievements, persistence, burning bank shot and final rewards passed.');
} finally {
  await browser.close();
}
