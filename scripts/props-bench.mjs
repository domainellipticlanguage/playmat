// Run with npm run dev. SHOT=/tmp/props.png saves the same view for visual checks.
import { chromium } from 'playwright';

const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1200, height: 720 } });
  await page.addInitScript(() => performance.setResourceTimingBufferSize(3000));
  await page.goto(process.env.PLAYMAT_URL ?? 'http://localhost:5173');
  await page.waitForLoadState('networkidle');
  const stats = await page.evaluate(async () => {
    const { buildModel, disposeModel } = await import('/src/realism/models.ts');
    const three = performance.getEntriesByType('resource').find(r => r.name.includes('/deps/three.js'));
    const T = await import(three.name);
    const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setSize(1200, 720);
    document.body.replaceChildren(renderer.domElement);
    const scene = new T.Scene();
    scene.background = new T.Color('#403535');
    const light = new T.DirectionalLight(0xfff5dd, 2.5);
    light.position.set(-4, -3, 8);
    scene.add(light, new T.HemisphereLight(0xffffff, 0xffddcc, 1.6));
    const camera = new T.OrthographicCamera(-13, 13, 7.8, -7.8, 0.1, 100);
    camera.position.set(0, -17, 32);
    camera.lookAt(0, 0, 0);
    const models = ['cat','cat','energy','lager','pizza','pretzel','bud','grinder'].map((kind, i) => {
      const m = buildModel(kind, String(i));
      m.object.position.set((i % 4 - 1.5) * 6, i < 4 ? 4 : -4, 0);
      if (m.cat) m.object.rotation.z = -1.2;
      if (kind === 'lager') m.object.rotation.x = 1.2;
      scene.add(m.object);
      return m;
    });
    const pixels = new Uint8Array(4);
    const gl = renderer.getContext();
    const samples = [];
    for (let i = 0; i < 36; i++) {
      const start = performance.now();
      for (const m of models) m.cat?.update(1/60, {speed: 1, pose: 0, held: false, content: false, drunk: 0, wired: 0});
      renderer.render(scene, camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      if (i >= 5) samples.push(performance.now() - start);
    }
    const { calls, triangles } = renderer.info.render;
    models.forEach(disposeModel);
    return { calls, triangles, medianMs: samples.sort((a,b) => a-b)[15] };
  });
  console.log(stats);
  if (process.env.SHOT) await page.locator('canvas').screenshot({path: process.env.SHOT});
} finally {
  await browser.close();
}
