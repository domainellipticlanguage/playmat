// Run against a fresh Vite dev server. Cook, slice and play quarters with Rapier props.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(process.env.PLAYMAT_URL ?? 'http://localhost:5173/');
  await page.waitForFunction(() => window.__playmat);
  const result = await page.evaluate(async () => {
    const { useGame, useUI } = window.__playmat;
    useGame.setState({ session: { seat: 0, playerId: 'P', name: 'Test', roomCode: 'TEST' } });
    const { Engine } = await import('/src/realism/engine.ts');
    const { place, removeProps, useRealism } = await import('/src/realism/sync.ts');
    const { played } = await import('/src/realism/sound.ts');
    const { useEarned, available } = await import('/src/achievements.ts');
    const canvas = document.createElement('canvas');
    const engine = await Engine.create(document.body, canvas);
    useRealism.setState({ mode: 'on' });
    engine.resize(920, 510);
    engine.setView({ cx: 460, cy: 255, k: 1, theta: 0 });
    const add = (kind, x, y, z) => {
      place([{ id: kind, kind, p: [x, y, z], wear: 0, fill: 1, q: [0, 0, 0, 1], v: [0, 0, 0] }]);
      if (!engine.entities.has(kind)) throw Error('Missing ' + kind + JSON.stringify(useGame.getState().session));
      return engine.entities.get(kind);
    };
    let now = performance.now();
    function run(count) {
      for (let i = 0; i < count; i++) {
        now += 1000 / 120;
        engine.step(1 / 120);
        engine.settle(1 / 120, now);
        engine.squirm(1 / 120, now);
        engine.checkCards(now);
      }
    }
    function shot() {
      engine.r.setClearColor('#28263a', 1);
      engine.draw();
      return canvas.toDataURL();
    }
    const menu = (e, label) => {
      engine.openMenu(e, 10, 10);
      useUI.getState().ctxMenu.items.find(item => item.label === label).action();
      useUI.getState().openCtxMenu(null);
    };
    const heat = (e, seconds) => {
      for (let i = 0; i < seconds * 60; i++) {
        now += 1000 / 60;
        engine.roast(e, 1 / 60, now, [{ ...engine.against(e.shownP), heat: 1, r: 15 }]);
      }
      run(2);
    };
    const pour = (e, kind) => {
      const p = e.shownP.clone();
      engine.drops.push({ source: 'glass', contents: { [kind]: 1 }, mine: true, p,
        previous: p.clone().setZ(p.z + 1), v: p.clone().set(0, 0, -2), mixer: 0, amount: 10 });
      engine.landDrops(now);
      engine.drops.length = 0;
    };
    const knife = add('knife', 9.7, -12, 0.5);
    const sweet = add('marshmallow', 6, -12, 0.7);
    const link = add('sausage', 14, -12, 0.6);
    run(100);
    const shots = [shot()];
    engine.skewer(knife, sweet.shownP);
    heat(sweet, 3.8);
    if (!available('sausage')) throw Error('No sausage after toast');
    pour(link, 'wine');
    engine.skewer(knife, link.shownP);
    run(20);
    if (engine.onBlade(knife).length !== 2 || link.rec.fill !== 0.5) throw Error('Mixed grill or wine failed');
    heat(link, 3.7);
    if (played.includes('pop') || engine.puffs.length) throw Error('Early doneness cue');
    heat(link, 0.5);
    if (played.filter(noise => noise === 'pop').length !== 1 || engine.puffs.length !== 5) throw Error('Missing or repeated doneness cue');
    if (engine.drops.some(d => d.grease)) throw Error('Casing split before overcooking');
    menu(knife, 'Slide food off');
    removeProps(['marshmallow']);
    run(110);
    shots.push(shot());
    if (link.rec.skewer || link.rec.wear < 0.4) throw Error('Cooked link did not slide off');
    const across = link.shownP.clone().set(0, 1, 0).applyQuaternion(link.shownQ).setZ(0).normalize().multiplyScalar(0.52);
    across.set(across.y, -across.x, 0);
    const grip = engine.grab(knife, knife.shownP.clone(), new PointerEvent('pointerdown', { pointerType: 'mouse' }), { x: 300, y: 255 });
    grip.moved = true;
    knife.shownQ.copy(engine.knifeGrip());
    // Touch the link near the heel of the blade, keeping the tip beyond the meat.
    const middle = knife.model.tip.clone().set(0.75, -0.22, 0).applyQuaternion(knife.shownQ);
    const stroke = offset => {
      knife.shownP.copy(link.shownP).sub(middle).addScaledVector(across, offset);
      now += 1000 / 60;
      engine.whittle(now);
    };
    stroke(0);
    stroke(0);
    if (!engine.entities.has('sausage') || link.rec.skewer) throw Error('Resting the blade changed the sausage');
    stroke(0.85);
    engine.letGo(true);
    removeProps(['knife']);
    run(100);
    const coins = [...engine.entities.values()].filter(e => e.rec.kind === 'medallion');
    if (coins.length !== 4 || engine.entities.has('sausage')) throw Error('Bad cut');
    shots.push(shot());
    const coin = coins[0];
    menu(coin, 'Flip it');
    run(15);
    if (coin.shownP.z < 2 || coin.body.angvel().x < 5) throw Error('Flip failed');
    menu(coin, 'Eat it');
    if (engine.entities.has(coin.rec.id)) throw Error('Coin was not edible');
    const cat = add('cat', coins[1].shownP.x - 3, coins[1].shownP.y, 1.5);
    Object.assign(cat.whim, { mode: 'eat', prey: coins[1].rec.id, until: 0 });
    engine.think(cat, cat.whim, 1/120, performance.now());
    if (engine.entities.has(coins[1].rec.id)) throw Error('Cat did not eat the slice');
    removeProps(['cat', ...coins.slice(2).map(c => c.rec.id)]);
    const beer = add('sausage', 12, -12, 0.6);
    run(60);
    pour(beer, 'lager');
    const lighter = add('lighter', 9, -12, 0.5);
    lighter.shownP.copy(beer.shownP).sub(lighter.model.tip);
    for (let i = 0; i < 378; i++) {
      now += 1000 / 60;
      lighter.hitAt = now;
      engine.burn(1 / 60, now);
    }
    removeProps(['lighter']);
    if (!engine.drops.some(d => d.grease)) throw Error('No grease after split');
    heat(beer, 1.5);
    if (!useRealism.getState().fires[beer.rec.id]) throw Error('Sausage did not ignite');
    removeProps([beer.rec.id]);
    const rawCoin = add('medallion', 12, -12, 0.3);
    // The sound limiter needs to see the same elapsed time as the simulation.
    const pops = () => played.filter(noise => noise === 'pop').length;
    const before = pops();
    performance.now = () => now;
    try {
      heat(rawCoin, 2.6);
      if (rawCoin.rec.wear < 0.4 || pops() !== before + 1) throw Error('Missing done pop');
      heat(rawCoin, 1.3);
      if (pops() !== before + 1) throw Error('Early overdone pop');
      heat(rawCoin, 0.2);
      if (pops() !== before + 2) throw Error('Missing overdone pop');
      heat(rawCoin, 0.4);
      if (pops() !== before + 2) throw Error('Repeated overdone pop');
    } finally {
      delete performance.now;
    }
    removeProps([rawCoin.rec.id]);
    const cup = add('solo', 16, -12, 2.6);
    const disc = add('medallion', 7, -12, 0.22);
    run(100);
    if (!engine.ringSpot({ prop: disc })) throw Error('No aim ring');
    const hand = engine.grab(disc, disc.shownP.clone(), new PointerEvent('pointerdown'), {x: 460, y: 255}, 'bounce');
    hand.moved = true;
    hand.at = {x: 110, y: 255};
    hand.sling.hop = 8;
    run(90);
    const random = Math.random;
    Math.random = () => 0.5; // Take a clean bounce, without random edge deflection.
    engine.letGo(true);
    run(180);
    Math.random = random;
    const earned = useEarned.getState();
    if (!earned.includes('foodFight')) throw Error('Missed cup ' + JSON.stringify([disc.shownP, cup.shownP, disc.bounced]));
    engine.dispose();
    return { shots, earned };
  });
  if (process.env.SAUSAGE_PREVIEW) {
    for (const [i, data] of result.shots.entries()) await writeFile(process.env.SAUSAGE_PREVIEW + i + '.png', Buffer.from(data.split(',')[1], 'base64'));
  }
  console.log(result.earned);
  for (const goal of ['roast', 'brat', 'mixedGrill', 'sear', 'glaze', 'beerBrat', 'charred', 'coins', 'foodFight', 'feast']) assert.ok(result.earned.includes(goal), goal);
  assert.ok(!result.earned.includes('double') && !result.earned.includes('bank'));
} finally {
  await browser.close();
}
