#!/usr/bin/env node
/**
 * Browser check for dice, markers and ballots (headless; needs `npm run dev`):
 * table menu → add die; click / shift-click / typed number / + key; a die
 * dropped on a card rides with it; die menu → remove; ballot written face
 * down, then revealed from its own menu.
 */
import { chromium } from 'playwright';

const BASE = process.env.PLAYMAT_URL ?? 'http://localhost:5173';
const SHOT = process.env.SHOT;
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
let answer = '';
page.on('dialog', (d) => d.accept(answer));

await page.goto(BASE);
await page.getByPlaceholder('Your display name').fill('DiceBot');
await page.getByRole('button', { name: 'Create a room' }).click();
await page.getByRole('heading', { name: 'Choose a deck' }).waitFor({ timeout: 10_000 });
await page.locator('textarea').fill('12 Forest\n1 Ruin Crab');
await page.getByRole('button', { name: 'Resolve decklist' }).click();
const chooseBtn = page.getByRole('button', { name: /Choose this deck/ });
const keepBtn = page.getByRole('button', { name: /^Keep/ });
await chooseBtn.or(keepBtn).first().waitFor({ timeout: 25_000 });
if (await chooseBtn.isVisible().catch(() => false)) await chooseBtn.click();
await keepBtn.click({ timeout: 15_000 });
await page.locator('.hand-card').first().waitFor();

const dice = () =>
  page.evaluate(() => Object.values(window.__game.getState().cards).filter((c) => c.die));
const center = async (loc) => {
  const b = await loc.boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const menu = async (at, label) => {
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const item = page.locator('.ctx-menu .item', { hasText: label }).first();
  await item.waitFor({ timeout: 3000 });
  await item.click();
  await page.waitForTimeout(150);
};
const drag = async (from, to) => {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 10, from.y + ((to.y - from.y) * i) / 10);
  }
  await page.mouse.up();
  await page.waitForTimeout(250);
};

const felt = { x: 520, y: 330 };
await menu(felt, 'Add die here');
const die = page.locator('.tdie.cube');
check('table menu adds a die showing 1', (await die.count()) === 1 && (await dice())[0]?.die.value === 1);

let at = await center(die);
await page.mouse.click(at.x, at.y);
await page.waitForTimeout(100);
check('click turns it up to 2', (await dice())[0].die.value === 2);
check('…and it shows two pips', (await die.locator('.pip').count()) === 2);
await page.keyboard.down('Shift');
await page.mouse.click(at.x, at.y);
await page.keyboard.up('Shift');
await page.waitForTimeout(100);
check('shift-click turns it down to 1', (await dice())[0].die.value === 1);
await page.mouse.move(at.x, at.y);
await page.keyboard.type('12', { delay: 60 });
check('hover + typing sets 12', (await dice())[0].die.value === 12, JSON.stringify((await dice())[0].die));
check('…shown as a numeral', (await die.locator('.num').textContent()) === '12');
await page.keyboard.press('+');
check('hover + "+" makes 13', (await dice())[0].die.value === 13);

// A card to sit on, dragged out of the hand to open felt.
await drag(await center(page.locator('.hand-card').first()), { x: 880, y: 470 });
await page.locator('.tcard').first().waitFor();
const card = page.locator('.tcard').first();
const cardAt = await center(card);
await drag(await center(die), cardAt);
const guid = await card.getAttribute('data-guid');
check('a die dropped on a card sits on it', (await dice())[0].die.on === guid, JSON.stringify((await dice())[0].die));
const before = (await dice())[0];
await drag({ x: cardAt.x - 20, y: cardAt.y + 40 }, { x: cardAt.x - 220, y: cardAt.y - 60 });
const after = (await dice())[0];
check('…and rides along when the card is dragged', after.x !== before.x && after.die.on === guid, `${before.x} → ${after.x}`);
check('…without changing its value', after.die.value === 13);

await page.mouse.click(felt.x, felt.y, { button: 'right' });
await page.locator('.ctx-menu .item.has-sub', { hasText: 'Add marker here' }).hover();
await page.locator('.ctx-menu.sub .item', { hasText: 'Goaded' }).click();
await page.waitForTimeout(150);
check('table menu adds a goaded marker', (await page.locator('.tdie.marker svg').count()) === 1);

answer = 'seven';
await menu({ x: 760, y: 330 }, 'Write a ballot here');
const ballot = page.locator('.tdie.ballot');
check('a ballot goes down hidden', (await ballot.count()) === 1 && (await dice()).some((c) => c.die.kind === 'ballot' && c.die.hidden));
if (SHOT) await page.screenshot({ path: SHOT });
await menu(await center(ballot), 'Reveal this ballot');
check('its own menu reveals it', (await page.locator('.tdie.ballot.down').count()) === 0);
check('…and the text shows', (await ballot.locator('.ballot-text').textContent()) === 'seven');

await menu(await center(die), 'Remove');
check('die menu removes the die', (await page.locator('.tdie.cube').count()) === 0);

check('no page errors', errors.length === 0, errors.join(' | '));
await browser.close();
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);
