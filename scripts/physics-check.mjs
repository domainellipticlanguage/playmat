// Run through realism-smoke.mjs --physics. Advance the real engine synchronously
// so idle frames, GPU speed and network timing cannot hide slow drift.
export async function physicsCheck(page, check) {
  await page.evaluate(async () => {
    const { spawn } = await import(window.__syncUrl);
    spawn('lager', { x: 350, y: 400 });
  });
  await page.waitForFunction(() => window.__engine?.entities.size);
  const result = await page.evaluate(async () => {
    const { place, spawn } = await import(window.__syncUrl);
    const { putHereItems } = await import(performance.getEntriesByType('resource').findLast(r => r.name.includes('/src/realism/menu.ts'))?.name ?? '/src/realism/menu.ts');
    const engine = window.__engine;
    const all = () => [...engine.entities.values()];
    for (const [i, kind] of ['water', 'wine', 'cola', 'stein'].entries()) spawn(kind, { x: 720 + i * 420, y: 400 });
    const item = (id, kind, p, q = [0, 0, 0, 1]) => ({ id, kind, p, q, fill: 0, wear: 0, v: [0, 0, 0] });
    place([
      item('side', 'lager', [3, -15, 1.2], [Math.SQRT1_2, 0, 0, Math.SQRT1_2]),
      item('knife', 'knife', [20, -15, 0.5]),
      item('edge', 'lighter', [10, -9, 1.4], [0, Math.SQRT1_2, 0, Math.SQRT1_2]),
      ...Array.from({ length: 5 }, (_, i) => item('block' + i, 'd6', [20, -10, 0.55 + i * 1.01])),
    ]);
    const knife = engine.entities.get('knife');
    const spawnZ = engine.placeFor([10, -9, 0], knife.model).z;
    putHereItems({ x: 1200, y: 1600 }).at(-1).children.at(-1).action();
    const cups = all().filter(e => e.rec.kind === 'solo');
    const spacing = Math.min(...cups.flatMap(a => cups.filter(b => b !== a).map(b => a.shownP.distanceTo(b.shownP))));
    const entries = all().filter(e => e.model.vessel && e.rec.id !== 'side');
    const starts = entries.map(e => e.body.translation());
    let drift = 0, lean = 0, jitter = 0, penetration = 0;
    const start = performance.now();
    for (let i = 0; i < 960; i++) {
      engine.step(1 / 120);
      if (i % 2) engine.settle(1 / 60, start + i * 1000 / 120);
      entries.forEach((e, j) => {
        const p = e.body.translation(), q = e.body.rotation();
        drift = Math.max(drift, Math.hypot(p.x - starts[j].x, p.y - starts[j].y));
        lean = Math.max(lean, Math.hypot(q.x, q.y) * 2);
        penetration = Math.max(penetration, e.model.half - p.z);
        if (i > 480) {
          const v = e.body.linvel();
          jitter = Math.max(jitter, Math.hypot(v.x, v.y, v.z));
        }
      });
    }
    const stack = all().filter(e => e.rec.kind === 'd6');
    const top = stack.at(-1);
    const lager = entries[0];
    const rot = lager.shownQ.clone().setFromAxisAngle(lager.shownP.clone().set(0, 0, 1), 0.6).multiply(lager.shownQ);
    lager.body.setRotation(rot, true);
    return { spacing, drift, lean, penetration, jitter, spawnZ, count: entries.length,
      stackHeight: top.shownP.z, expected: top.model.half * 9, rotationDetected: !engine.still(lager),
      elapsed: performance.now() - start };
  });
  console.log(result);
  check('new props clear an upright lighter', result.spawnZ > 3.1 && result.spawnZ < 3.2);
  check('rack rims start clear', result.spacing >= 3.52);
  check('glasses stay upright and in place', result.count === 11 && result.drift < 0.06 && result.lean < 0.04);
  check('feet stay above the wood', result.penetration < 0.02);
  check('quiet glasses stay still', result.jitter < 0.05);
  check('five dice stand without sinking', Math.abs(result.stackHeight - result.expected) < 0.06);
  check('rotation wakes a settled prop', result.rotationDetected);
}
