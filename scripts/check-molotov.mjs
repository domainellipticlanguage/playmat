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
    const { place, props, useRealism, ignite, douse, removeProps } = await import('/src/realism/sync.ts');
    const engine = await Engine.create(document.body, document.createElement('canvas'));
    engine.resize(760, 400);
    engine.setView({ cx: 380, cy: 200, k: 0.5, theta: 0 });
    useRealism.setState({ mode: 'on' });
    let now = performance.now();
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
    // Age the shared flame to test partial burns and expiry without a wall-clock delay.
    place([{ ...prop('slow', 'molotov', [12, -12, 3.5]), fill: 0.45 }]);
    run(180);
    const slow = engine.entities.get('slow');
    const age = ms => {
      ignite(['slow']);
      useRealism.setState({ fires: { slow: Date.now() - ms } });
      run(1);
    };
    const start = slow.model.tip.x;
    age(5000);
    douse(['slow']);
    run(1);
    const partial = slow.model.tip.x < start && slow.rec.damage >= 0.5;
    age(5200);
    const expired = props.get('slow').kind === 'gin' && !!slow.model.vessel && !slow.model.sealed
      && slow.rec.fill === 0.45 && !useRealism.getState().fires.slow && !engine.blasts.length;
    removeProps(['slow']);
    place([prop('paper', 'napkin', [6,-12,0.2]), prop('drink', 'gin', [12,-12,3.6])]);
    run(240);
    const grab = (item, how) => engine.grab(item, item.shownP.clone(), new PointerEvent('pointerdown'), pointer(item), how);
    const paper = grab(engine.entities.get('paper'));
    paper.at = pointer(engine.entities.get('drink'));
    paper.moved = true;
    run(60);
    const lifted = paper.prop.shownP.z > 7 && !engine.mark.visible;
    engine.letGo(true);
    run(180);
    const bottle = [...engine.entities.values()].find(e => e.rec.kind === 'molotov');
    const made = props.size === 1 && !!bottle && !useRealism.getState().fires[bottle.rec.id];
    const earned = id => useGame.getState().log.some(e => e.achievement?.id === id);
    const awarded = earned('engineer') && !earned('bombardment');
    const baseRing = engine.ringSpot({ prop: bottle }).z < 0.3;
    const carried = !grab(bottle).sling;
    engine.letGo(true);
    run(90);
    const choose = label => {
      engine.openMenu(bottle, 0, 0);
      window.__playmat.useUI.getState().ctxMenu.items.find(i => i.label.includes(label)).action();
      return !!useRealism.getState().fires[bottle.rec.id];
    };
    const toggled = choose('Light fuse') && !choose('Put it out');
    const tip = engine.against(engine.spot(bottle, bottle.model.tip));
    engine.holdFlame(tip, 0.4);
    const burning = !!useRealism.getState().fires[bottle.rec.id];
    grab(bottle, 'lob');
    engine.letGo(true, false);
    run(90);
    const cancelled = props.has(bottle.rec.id) && !engine.blasts.length && !earned('bombardment');
    const hold = grab(bottle, 'lob');
    hold.at = { x: hold.start.x - 95, y: hold.start.y };
    hold.moved = true;
    run(45);
    const target = engine.path(hold, hold.sling).down;
    useGame.setState({
      cards: { card: { guid: 'card', zone: 'battlefield', x: target.x * 100, y: -target.y * 100 } },
      pool: { card: { sf: { name: 'Seize the Day' } } },
    });
    engine.letGo(true);
    run(200);
    const state = useRealism.getState();
    const outcome = {
      partial, expired, made, lifted, awarded, baseRing, carried, toggled, burning, cancelled, bursts: engine.blasts.length, consumed: !props.has(bottle.rec.id),
      lit: !!state.fires.card, scorched: state.scorches.some(s => s.kind === 'flash'),
      bombardment: earned('bombardment'), lighterGoal: earned('flashback'),
    };
    engine.dispose();
    return outcome;
  });
  assert.deepEqual(result, { partial: true, expired: true, made: true, lifted: true, awarded: true, baseRing: true, carried: true, toggled: true, burning: true, cancelled: true, bursts: 1, consumed: true, lit: true, scorched: true, bombardment: true, lighterGoal: false });
  console.log('Partial burn, expiry, craft, carry, ignition, cancelled throw, aimed impact and fire passed.');
} finally {
  await browser.close();
}
