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
    const { place, props, useRealism, removeProps, engineHooks } = await import('/src/realism/sync.ts');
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
    const ball = (id, n, y) => ({ ...prop(id, 'billiard', [12, -y, 0.93]), wear: n / 15 });
    const shoot = (id, pull) => {
      const e = engine.entities.get(id);
      const start = pointer(e);
      const h = engine.grab(e, e.shownP.clone(), new PointerEvent('pointerdown'), start, 'lob');
      h.moved = true;
      h.at = { x: start.x, y: start.y + pull * 50 };
      run(25);
      const len = engine.path(h, h.sling).down.distanceTo(e.shownP);
      engine.letGo(true);
      return len;
    };
    const earned = id => useGame.getState().log.some(e => e.achievement?.id === id);
    const clear = () => removeProps([...props.keys()]);
    const pocket = (direct) => {
      place([{ ...prop('glass', 'rum', [12, -6, 1.54]), fill: 0, q: [Math.SQRT1_2,0,0,Math.SQRT1_2] },
        ball('eight', 8, 12), ...direct ? [] : [ball('cue', 0, 17)]]);
      run(180);
      shoot(direct ? 'eight' : 'cue', direct ? 1.6 : 2.6);
      let inside = false;
      for (let i = 0; i < 200; i++) {
        run(1);
        const e = engine.entities.get('eight');
        if (e && engine.glassAround(e.shownP, e)) inside = true;
      }
      const goal = earned('sidePocket');
      clear();
      return { inside, goal };
    };
    const gains = [];
    const playHit = engineHooks.clack;
    engineHooks.clack = (id, gain, rack) => {
      gains.push(gain);
      playHit(id, gain, rack);
    };
    for (const pull of [1, 2.5, 5]) {
      place([ball('target' + pull, 3, 10), ball('striker' + pull, 2, 14)]);
      run(120);
      shoot('striker' + pull, pull);
      run(90);
      clear();
    }
    const levels = gains.slice();
    const direct = pocket(true);
    const indirect = pocket(false);
    const { diamond } = await import('/src/realism/billiards.ts');
    const rack = diamond(12, 8.5, Math.PI/2, 24);
    place(rack.map(({ n,x,y }) => ({ ...ball('b'+n,n,y), p:[x,-y,0.93] })));
    run(120);
    const length = shoot('b0',5);
    run(100);
    const moved = rack.filter(({n,x,y}) => {
      const e = engine.entities.get('b'+n);
      return n && (!e || Math.hypot(e.shownP.x-x,e.shownP.y+y)>2);
    }).length;
    const { played } = await import('/src/realism/sound.ts');
    const sounds = played.slice();
    engine.dispose();
    return { direct, indirect, length, moved, sounds, levels };
  });
  console.log(result);
  const [soft, medium, hard] = result.levels;
  assert.ok(soft > 0 && soft < 0.25 && soft < medium && medium < hard && hard > 0.8);
  assert.equal(result.direct.inside, true);
  assert.equal(result.direct.goal, false);
  assert.ok(result.sounds.includes('break') && result.sounds.includes('clack'));
  assert.equal(result.indirect.goal, true);
  assert.ok(result.length > 10 && result.length < 12);
  assert.ok(result.moved >= 5);
} finally {
  await browser.close();
}
