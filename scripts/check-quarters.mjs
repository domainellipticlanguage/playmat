// Local realism check against Vite, with the physics clock stepped explicitly.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(process.env.PLAYMAT_URL ?? 'http://localhost:5173/');
  await page.waitForFunction(() => window.__playmat);
  const result = await page.evaluate(async () => {
    const { useGame } = window.__playmat;
    useGame.setState({ session: { seat: 0, playerId: 'P', name: 'Test', roomCode: 'TEST' } });
    const { Engine } = await import('/src/realism/engine.ts');
    const { place, props, useRealism, removeProps } = await import('/src/realism/sync.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    engine.resize(760, 400);
    engine.setView({ cx: 380, cy: 200, k: 0.5, theta: 0 });
    useRealism.setState({ mode: 'on' });
    let now = performance.now();
    // Collision audio uses the same cooldown clock as real-time play.
    performance.now = () => now;
    function run(count) {
      for (let i = 0; i < count; i++) {
        now += 1000 / 120;
        engine.step(1 / 120);
        engine.settle(1 / 120, now);
      }
    }
    const { worldToScreen } = await import('/src/view.ts');
    const pointer = e => {
      const p = engine.against(e.shownP);
      return worldToScreen(engine.view, p.x, p.y);
    };
    const prop = (id, kind, p) => ({ id, kind, p, q: [0, 0, 0, 1], v: [0, 0, 0], fill: 1, wear: 0 });
    const { available } = await import('/src/achievements.ts');
    const won = () => useGame.getState().log.some(e => e.achievement?.id === 'quarters');
    place([prop('cup', 'solo', [12,-12,2.5])]);
    run(140);
    place([prop('drop', 'coin', [12,-12,7])]);
    run(150);
    const dropped = won();
    removeProps(['drop']);
    place([prop('quarter', 'coin', [5,-12,0.1])]);
    const coin = engine.entities.get('quarter');
    const start = pointer(coin);
    const hand = engine.grab(coin, coin.shownP.clone(), new PointerEvent('pointerdown'), start, 'bounce');
    hand.moved = true;
    hand.at = {x:start.x-135,y:start.y};
    hand.sling.hop = 10;
    run(65);
    // A centered rebound without the coin's random sideways spin.
    const random = Math.random;
    Math.random = () => 0.5;
    engine.letGo(true);
    run(150);
    Math.random = random;
    const outcome = { dropped, bounced: won(), unlocked: available('pong') };
    engine.dispose();
    return outcome;
  });
  console.log(result);
  assert.deepEqual(result, { dropped: false, bounced: true, unlocked: true });
} finally {
  await browser.close();
}
