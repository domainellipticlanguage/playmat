// Run against a fresh Vite server. Advance Rapier synchronously to compare
// identical drags with the blade folded and extended.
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
    const { useEarned } = await import('/src/achievements.ts');
    const { Engine } = await import('/src/realism/engine.ts');
    const { place, removeProps, useRealism, props } = await import('/src/realism/sync.ts');
    const canvas = document.createElement('canvas');
    const engine = await Engine.create(document.body, canvas);
    engine.resize(760, 400);
    engine.setView({ cx: 380, cy: 200, k: 1.1, theta: 0 });
    const item = (id, kind, p, wear = 0) => ({ id, kind, p, wear, fill: 1, q: [0, 0, 0, 1], v: [0, 0, 0] });
    place([item('test', 'knife', [12, -12, 0.25])]);
    const knife = engine.entities.get('test');
    let now = performance.now();
    function run(count) {
      for (let i = 0; i < count; i++) {
        now += 1000 / 120;
        engine.step(1 / 120);
        engine.settle(1 / 120, now);
        engine.whittle(now);
      }
    }
    function menu(label) {
      engine.openMenu(knife, 0, 0);
      const { items } = useUI.getState().ctxMenu;
      if (items.some(item => item.label === 'Slide marshmallows off')) throw new Error('Unexpected slide action');
      const action = items.find(item => item.label === label);
      if (!action) throw new Error('Missing menu action ' + label);
      action.action();
      useUI.getState().openCtxMenu(null);
    }
    function drag() {
      const at = engine.against(knife.shownP);
      const start = { x: 380 + (at.x - 1200) * 1.1, y: 200 + (at.y - 1200) * 1.1 };
      const h = engine.grab(knife, knife.shownP.clone(), new PointerEvent('pointerdown', { pointerType: 'mouse' }), start);
      h.moved = true;
      for (let i = 0; i < 80; i++) {
        h.at = { x: start.x + i * 2, y: start.y };
        run(1);
      }
      engine.letGo(true);
      run(90);
      return useRealism.getState().cuts.length;
    }
    function snapshot() {
      engine.r.setClearColor('#302b25', 1);
      engine.draw();
      return canvas.toDataURL();
    }
    run(75);
    const open = snapshot();
    place([item('one', 'marshmallow', [6, -5, 1]), item('two', 'marshmallow', [9, -5, 1])]);
    const sweets = ['one', 'two'].map(id => engine.entities.get(id));
    for (const sweet of sweets) engine.skewer(knife, sweet.shownP);
    run(1);
    const loaded = snapshot();
    const [inner, outer] = sweets;
    const fits = inner.mount.x - inner.model.half > 0.36
      && Math.abs(outer.mount.x - inner.mount.x - inner.model.half - outer.model.half) < 1e-6
      && outer.mount.x < knife.model.tip.x;
    if (useEarned.getState().includes('disarm')) throw Error('Premature Disarm');
    menu('Fold Blade');
    if (!useEarned.getState().includes('disarm')) throw Error('Missing Disarm');
    const released = sweets.every(e => !props.get(e.rec.id)?.skewer && e.body.isEnabled());
    removeProps(['one', 'two']);
    run(16);
    const mid = knife.model.blade.rotation.z;
    run(60);
    const folded = snapshot();
    const closed = [props.get('test').wear, knife.body.collider(1).isEnabled(), drag()];
    menu('Unfold blade');
    run(60);
    const reopened = [props.get('test').wear, knife.body.collider(1).isEnabled(), drag()];
    place([item('restored', 'knife', [5, -6, 0.25], 1)]);
    const restored = engine.entities.get('restored');
    const restoredClosed = !restored.body.collider(1).isEnabled() && restored.model.blade.rotation.z === -Math.PI;
    engine.dispose();
    return { open, loaded, fits, folded, mid, closed, reopened, released, restoredClosed };
  });
  if (process.env.KNIFE_PREVIEW) {
    for (const key of ['open', 'loaded', 'folded']) await writeFile(process.env.KNIFE_PREVIEW + '-' + key + '.png', Buffer.from(result[key].split(',')[1], 'base64'));
  }
  assert.ok(result.fits);
  assert.ok(result.mid < 0 && result.mid > -Math.PI);
  assert.deepEqual(result.closed, [1, false, 0]);
  assert.deepEqual(result.reopened.slice(0, 2), [0, true]);
  assert.ok(result.reopened[2] > 0);
  assert.ok(result.released);
  assert.ok(result.restoredClosed);
  console.log('Knife folding, safe carry, cutting, marshmallow release and restored state passed.');
} finally {
  await browser.close();
}
