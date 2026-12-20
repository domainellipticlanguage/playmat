#!/usr/bin/env node
/**
 * Phone-viewport smoke test with REAL touch input.
 *
 * Drives headless Chromium at Pixel dimensions and dispatches CDP touch
 * events, so Chrome runs its genuine gesture arbitration (touch-action,
 * pointercancel, scroll claiming). A drag that only works with a mouse
 * FAILS here — the class of bug desktop testing structurally cannot catch.
 *
 * Prereq: dev servers running (`npm run dev`).
 * Usage:  node scripts/mobile-smoke.mjs   [PLAYMAT_URL=... to override]
 */
import { chromium } from 'playwright';

const BASE = process.env.PLAYMAT_URL ?? 'http://localhost:5173';

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 412, height: 915 }, // Pixel 7-ish
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
});
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const cdp = await ctx.newCDPSession(page);
/** One finger, pressed down, dragged, released — via the browser's own input pipeline. */
async function touchDrag(from, to, steps = 14) {
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
  for (let i = 1; i <= steps; i++) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [
        { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps },
      ],
    });
    await page.waitForTimeout(25);
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}
const center = async (locator) => {
  const b = await locator.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

try {
  // ---- Lobby → room ----
  await page.goto(BASE);
  await page.getByPlaceholder('Your display name').fill('SmokeBot');
  await page.getByRole('button', { name: 'Create a room' }).tap();

  // ---- Deck picker auto-opens; paste a small deck ----
  await page.getByRole('heading', { name: 'Choose a deck' }).waitFor({ timeout: 10_000 });
  await page.locator('textarea').fill('12 Forest\n1 Ruin Crab');
  await page.getByRole('button', { name: 'Resolve decklist' }).tap();
  const chooseBtn = page.getByRole('button', { name: /Choose this deck/ });
  const keepBtn = page.getByRole('button', { name: /^Keep/ });
  await chooseBtn.or(keepBtn).first().waitFor({ timeout: 25_000 });
  if (await chooseBtn.isVisible().catch(() => false)) await chooseBtn.tap();

  // ---- Opening hand → keep ----
  await keepBtn.tap({ timeout: 15_000 });
  await page.locator('.hand-card').first().waitFor();
  check('create room, choose deck, keep hand — all by touch', true);

  // ---- Layout: the page must fit the phone exactly ----
  const fit = await page.evaluate(() => ({
    x: document.documentElement.scrollWidth - window.innerWidth,
    y: document.documentElement.scrollHeight - window.innerHeight,
  }));
  check('no horizontal page overflow', fit.x <= 0, `${fit.x}px over`);
  check('no vertical page overflow', fit.y <= 0, `${fit.y}px over`);

  // ---- Tray: collapsed by default; expandable; chevron reachable ----
  const collapsed = page.locator('.hud.collapsed');
  check('tray starts collapsed on a phone', (await collapsed.count()) === 1);
  await collapsed.tap();
  const chev = page.locator('.hud.pos-bottom .hud-collapse');
  await chev.waitFor();
  const cb = await chev.boundingBox();
  const vp = page.viewportSize();
  check(
    'expanded tray keeps its collapse chevron on-screen',
    !!cb && cb.x >= 0 && cb.y >= 0 && cb.x + cb.width <= vp.width && cb.y + cb.height <= vp.height,
    JSON.stringify(cb)
  );
  // Playwright refuses to tap a covered element, so this also proves the
  // hand strip no longer eats the chevron's clicks.
  await chev.tap();
  check('chevron tap collapses the tray', (await collapsed.count()) === 1);
  await collapsed.tap();
  await page.locator('.hud .name').tap();
  check('header tap collapses the tray', (await collapsed.count()) === 1);
  await collapsed.tap(); // leave expanded: piles must be visible to drag from

  // ---- Touch drags out of piles and hand ----
  const lib = page.locator('.hud.pos-bottom .pile[data-drop^="library"]');
  const before = await page.locator('.tcard').count();
  await touchDrag(await center(lib), { x: 206, y: 420 });
  await page.waitForTimeout(500);
  check('touch-drag library → battlefield', (await page.locator('.tcard').count()) === before + 1);

  await touchDrag(await center(page.locator('.hand-card').first()), { x: 270, y: 420 });
  await page.waitForTimeout(500);
  check('touch-drag hand → battlefield', (await page.locator('.tcard').count()) === before + 2);

  // ---- Menus: sheets that fit, opened by holding ----
  const shots = process.env.SHOT;
  const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
  const hold = async (at, ms = 750) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await page.waitForTimeout(ms);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(350);
  };
  const menuFits = async (sel) => {
    const b = await page.locator(sel).boundingBox();
    const row = await page.locator(`${sel} > div:not(.sep, .head)`).first().boundingBox();
    return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= vp.width && b.y + b.height <= vp.height + 1 && row.height >= 44;
  };
  const away = async () => {
    await page.touchscreen.tap(206, 80);
    await page.waitForTimeout(200);
  };
  const markers = await page.locator('[data-die]').count();

  await page.getByRole('button', { name: /More/ }).tap();
  await page.waitForTimeout(250);
  check('☰ menu fits, with rows to tap', await menuFits('.ctx-menu'));
  await shot('menu-more');
  await away();
  check('tapping outside closes it', (await page.locator('.ctx-menu').count()) === 0);

  await hold({ x: 100, y: 560 });
  check('holding the table opens its menu', (await page.locator('.ctx-menu').count()) === 1 && (await menuFits('.ctx-menu')));
  await shot('menu-table');
  await page.locator('.ctx-menu .item', { hasText: 'Add marker here' }).tap();
  check('a submenu opens in its place', (await page.locator('.ctx-menu .back').count()) === 1 && (await menuFits('.ctx-menu')));
  await shot('menu-sub');
  await page.locator('.ctx-menu .back').tap();
  check('…and goes back', (await page.locator('.ctx-menu .item', { hasText: 'Untap all' }).count()) === 1);
  await page.locator('.ctx-menu .item', { hasText: 'Add marker here' }).tap();
  await page.locator('.ctx-menu .item:not(.back)').first().tap();
  await page.waitForTimeout(300);
  check('…and its items work', (await page.locator('[data-die]').count()) === markers + 1 && (await page.locator('.ctx-menu').count()) === 0);

  await hold(await center(lib));
  check('holding the library opens its menu', (await page.locator('.ctx-menu').count()) === 1 && (await menuFits('.ctx-menu')));
  await away();
  const inHand = await page.locator('.hand-card').count();
  // Low on the screen: the sheet comes up right under the finger.
  await hold(await center(page.locator('.hand-card').last()));
  check('holding a hand card opens its menu, and picks nothing', (await page.locator('.ctx-menu').count()) === 1 && (await page.locator('.hand-card').count()) === inHand);
  await away();

  await hold(await center(page.locator('.tcard').first()));
  check("holding a card opens crucible's menu, as a sheet", (await page.locator('.mtg-card-menu').count()) === 1 && (await menuFits('.mtg-card-menu')));
  await shot('menu-card');
  await away();
  check('tapping outside closes that too', (await page.locator('.mtg-card-menu').count()) === 0);

  // ---- The snack menu: you stay in it while you put things down ----
  await page.getByRole('button', { name: /More/ }).tap();
  await page.locator('.ctx-menu .item', { hasText: 'Realistic mode' }).tap();
  await page.getByRole('button', { name: /🍺/ }).tap({ timeout: 15_000 });
  const things = page.locator('.ctx-menu .cell');
  check('everything is on one page, under headings', (await things.count()) > 25 && (await page.locator('.ctx-menu .has-sub').count()) === 0 && (await page.locator('.ctx-menu .head').count()) === 6);
  check('…two abreast, with nothing cut off', await page.evaluate(() => {
    const cells = [...document.querySelectorAll('.ctx-menu .cell')];
    const menu = document.querySelector('.ctx-menu');
    return new Set(cells.map((c) => Math.round(c.getBoundingClientRect().x))).size === 2 && menu.scrollWidth <= menu.clientWidth && cells.every((c) => c.scrollWidth <= c.clientWidth);
  }));
  await shot('menu-realism');
  await things.nth(0).tap();
  await page.locator('.ctx-menu .cell', { hasText: 'Napkin' }).tap();
  check('it scrolls, and stays for another', (await things.count()) > 25 && (await menuFits('.ctx-menu')));
  check('…under the heading it belongs to', await page.evaluate(() => {
    const top = document.querySelector('.ctx-menu').getBoundingClientRect().top;
    return [...document.querySelectorAll('.ctx-menu .head')].some((h) => Math.abs(h.getBoundingClientRect().top - top) < 12);
  }));
  await page.waitForTimeout(1500);
  await shot('menu-realism-scrolled');
  await away();

  // ---- Beer pong by finger: hold the ball for its menu, then pull back ----
  await page.evaluate(async () => {
    const r = await import('/src/realism/sync.ts');
    r.clearTable();
    r.spawn('pong', { x: 1200, y: 1200 });
  });
  await page.waitForTimeout(2500);
  const ball = () => page.evaluate(async () => {
    const { props } = await import('/src/realism/sync.ts');
    const { liveView, worldToScreen } = await import('/src/view.ts');
    const [x, y] = [...props.values()].find((p) => p.kind === 'pong').p;
    const r = document.querySelector('.battlefield-viewport').getBoundingClientRect();
    const at = worldToScreen(liveView.current, x * 100, -y * 100);
    return { x: at.x + r.left, y: at.y + r.top, world: -y * 100 };
  });
  const was = await ball();
  await hold(was);
  await page.locator('.ctx-menu .item', { hasText: 'Pull back to lob it' }).tap();
  await page.waitForTimeout(600);
  const now = await ball();
  await touchDrag(now, { x: now.x, y: now.y + 34 });
  await page.waitForTimeout(400);
  check('a ball pulled back flies the other way', (await ball()).world < now.world - 250, JSON.stringify([now, await ball()]));

  // ---- And with no menu: a tap brings up its ring, and that pulls back ----
  await page.evaluate(async () => {
    const r = await import('/src/realism/sync.ts');
    const { Engine } = await import('/src/realism/engine.ts');
    const { draw } = Engine.prototype;
    Engine.prototype.draw = function () { window.__engine = this; return draw.call(this); };
    r.useRealism.setState({ aim: {} });
    r.clearTable();
    r.spawn('pong', { x: 1200, y: 1200 });
  });
  await page.waitForTimeout(2500);
  const there = await ball();
  await page.touchscreen.tap(there.x, there.y);
  await page.waitForTimeout(3000);
  await shot('ring');
  const lies = await ball();
  const out = await page.evaluate(() => {
    const e = window.__engine;
    const [from, to] = e.ringBand();
    return { up: e.ring.visible, px: ((from + to) / 2) * 100 * e.view.k };
  });
  await page.touchscreen.tap(lies.x, lies.y + out.px);
  await page.waitForTimeout(300);
  await shot('ring-bounce');
  check('tapping the ring switches it to a bounce', await page.evaluate(() => window.__engine.styleOf('pong')) === 'bounce');
  await touchDrag({ x: lies.x, y: lies.y + out.px }, { x: lies.x, y: lies.y + out.px + 34 });
  await page.waitForTimeout(400);
  check('a tapped ball shows a ring, and pulling that shoots it', out.up && (await ball()).world < lies.world - 250, JSON.stringify([out, lies, await ball()]));

  check('no console or page errors', errors.length === 0, errors[0]);
} catch (e) {
  check(`aborted: ${String(e.message ?? e).split('\n')[0]}`, false);
  await page.screenshot({ path: 'mobile-smoke-failure.png' }).catch(() => {});
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} check(s) FAILED` : '\nAll mobile checks passed');
process.exit(failed ? 1 : 0);
