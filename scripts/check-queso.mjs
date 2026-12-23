// Run against a fresh Vite dev server. Drag real Rapier props into a cup.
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
    const { place, removeProps, spawn } = await import('/src/realism/sync.ts');
    const { useEarned, earn, available } = await import('/src/achievements.ts');
    const canvas = document.createElement('canvas');
    const engine = await Engine.create(document.body, canvas);
    engine.resize(920, 510);
    engine.setView({ cx: 460, cy: 255, k: 1, theta: 0 });
    const add = (kind, x, y, z) => {
      place([{ id: kind, kind, p: [x, y, z], wear: 0, fill: 1, q: [0, 0, 0, 1], v: [0, 0, 0] }]);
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
    if (available('tortilla') || available('queso')) throw Error('Snack branch started open');
    earn('clean');
    spawn('tortilla', { x: 1300, y: 1200 });
    const first = [...engine.entities.values()][0];
    engine.openMenu(first, 10, 10);
    useUI.getState().ctxMenu.items.find(i => i.label === 'Eat it').action();
    useUI.getState().openCtxMenu(null);
    if (!available('queso')) throw Error('Eating a tortilla chip did not unlock queso');
    const cup = add('queso', 10, -12, 0.68);
    const shots = [];
    const dips = [];
    for (const kind of ['tortilla', 'cheeto', 'chip', 'pretzel']) {
      const snack = add(kind, 13.8, -12, 0.4);
      run(100);
      if (kind === 'tortilla') shots.push(shot());
      const at = engine.against(snack.shownP);
      const start = { x: 460 + at.x - 1200, y: 255 + at.y - 1200 };
      const hand = engine.grab(snack, snack.shownP.clone(), new PointerEvent('pointerdown', { pointerType: 'mouse' }), start);
      hand.moved = true;
      for (let i = 1; i <= 84; i++) {
        hand.at = { x: start.x - (start.x - 260) * i / 84, y: 255 };
        run(1);
      }
      run(120);
      if (kind === 'tortilla') shots.push(shot());
      if (kind === 'chip') {
        if (snack.body.collider(1).isEnabled() || snack.model.chipTip.geometry.drawRange.count) throw Error('Chip stayed whole');
        const piece = [...engine.entities.values()].find(o => o !== snack && o.rec.kind === 'chip');
        if (!piece || piece.shownP.distanceTo(cup.shownP) > 1.6 || snack.model.dip.coating.visible) throw Error('Missing broken piece');
      }
      dips.push([kind, snack.rec.wear, Math.round(cup.rec.fill * 6)]);
      hand.at = { x: 650, y: 255 };
      run(7);
      if (kind === 'tortilla') shots.push(shot());
      run(90);
      if (kind === 'chip' && snack.shownP.distanceTo(cup.shownP) < 3) throw Error('Held half stuck to cup');
      engine.letGo(true);
      run(110);
      shots.push(shot());
      removeProps([kind]);
    }
    const tilt = engine.grab(cup, cup.shownP.clone(), new PointerEvent('pointerdown', { pointerType: 'mouse' }), { x: 260, y: 255 });
    tilt.moved = true;
    tilt.tipping = 1;
    run(80);
    tilt.tipping = 0;
    run(155);
    shots.push(shot());
    const spill = [...engine.entities.values()].find(o => o.rec.kind === 'dollop');
    const spilled = !!spill;
    // Turn the cup past horizontal to dislodge solids caught behind the rim.
    tilt.tipping = 1;
    run(50);
    tilt.tipping = 0;
    run(120);
    tilt.at = { x: 490, y: 255 };
    run(100);
    const chips = [...engine.entities.values()].filter(o => o.rec.kind === 'chip');
    if (chips.length !== 1 || chips[0].shownP.distanceTo(cup.shownP) < 1.6 || chips[0].body.collider(1).isEnabled()) throw Error('Broken half did not spill');
    if (spill) {
      engine.letGo(true);
      removeProps(['queso', chips[0].rec.id]);
      run(70);
      const paper = add('napkin', spill.shownP.x, spill.shownP.y, 0.8);
      run(160);
      if (!paper.model.cloth.g.attributes.color.array.some(value => value < 0.75)) throw Error('No cheese stain');
    }
    engine.dispose();
    return { shots, dips, spilled, earned: useEarned.getState() };
  });
  if (process.env.QUESO_PREVIEW) {
    for (const [i, data] of result.shots.entries()) await writeFile(process.env.QUESO_PREVIEW + i + '.png', Buffer.from(data.split(',')[1], 'base64'));
  }
  console.log(result.dips, result.earned);
  assert.deepEqual(result.dips, [['tortilla', 1, 5], ['cheeto', 1, 4], ['chip', 1, 3], ['pretzel', 1, 2]]);
  assert.ok(result.spilled);
  for (const id of ['dip', 'crumble', 'doubleCheese', 'fondue', 'wipeDip']) assert.ok(result.earned.includes(id), id);
} finally {
  await browser.close();
}
