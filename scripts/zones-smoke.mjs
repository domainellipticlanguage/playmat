#!/usr/bin/env node
/**
 * Two players + a spectator, headless: hand and library are synced zones that
 * anyone can act on, every client converges on the same board, a reload gets
 * it all back from the snapshot, and spectators can look but not touch.
 *
 * Prereq: dev servers running (`npm run dev`).
 * Usage:  node scripts/zones-smoke.mjs
 */
import { chromium } from 'playwright';

const BASE = process.env.PLAYMAT_URL ?? 'http://localhost:5173';
const DECK = `// Commander
1 Atraxa, Praetors' Voice
// Deck
1 Sol Ring
1 Arcane Signet
1 Command Tower
1 Llanowar Elves
1 Lightning Bolt
1 Counterspell
1 Fire // Ice
1 Delver of Secrets
91 Forest`;
// 100 cards: 1 commander, 7 dealt to hand, 92 in the library.
const LIB = 92;

let failures = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? '✓' : '✗'} ${label}${ok ? '' : `  ${detail}`}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({ headless: true });
const errors = [];

async function open(name) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`[${name}] ${e}`));
  page.on('console', (m) => m.type() === 'error' && errors.push(`[${name}] console: ${m.text()}`));
  await page.goto(BASE);
  await page.getByPlaceholder('Your display name').fill(name);
  return page;
}

async function seat(name, roomCode) {
  const page = await open(name);
  if (roomCode) {
    await page.getByPlaceholder('Code or link').fill(roomCode);
    await page.getByRole('button', { name: 'Join', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Create a room' }).click();
  }
  await page.getByRole('heading', { name: 'Choose a deck' }).waitFor({ timeout: 10_000 });
  await page.locator('textarea').fill(DECK);
  await page.getByRole('button', { name: 'Resolve decklist' }).click();
  const chooseBtn = page.getByRole('button', { name: /Choose this deck/ });
  await chooseBtn.waitFor({ timeout: 60_000 });
  await chooseBtn.click();
  await page.getByRole('button', { name: /^Keep/ }).click({ timeout: 15_000 });
  await page.waitForFunction(() => !!window.__playmat);
  return page;
}

/** The whole synced board as this page sees it, in a comparable form. */
const board = (page) =>
  page.evaluate(() => {
    const s = window.__playmat.useGame.getState();
    return JSON.stringify(
      Object.values(s.cards)
        .map((c) => [c.guid, c.zone, c.order, c.ownerId])
        .sort()
    );
  });
const zone = (page, zoneName, who) =>
  page.evaluate(
    ([zoneName, who]) => {
      const s = window.__playmat.useGame.getState();
      const owner = who ?? s.session.playerId;
      return Object.values(s.cards)
        .filter((c) => c.zone === zoneName && c.ownerId === owner)
        .sort((a, b) => b.order - a.order || (a.guid < b.guid ? -1 : 1))
        .map((c) => c.guid);
    },
    [zoneName, who]
  );
const me = (page) => page.evaluate(() => window.__playmat.useGame.getState().session.playerId);
const act = (page, fn, arg) => page.evaluate(fn, arg);
async function converged(label, ...pages) {
  let boards = [];
  for (let i = 0; i < 40; i++) {
    boards = await Promise.all(pages.map(board));
    if (boards.every((b) => b === boards[0])) break;
    await sleep(100);
  }
  check(label, boards.every((b) => b === boards[0]), `${boards.map((b) => b.length).join(' vs ')}`);
}

const alice = await seat('Alice');
const roomCode = await alice.evaluate(() => window.__playmat.useGame.getState().session.roomCode);
const bob = await seat('Bob', roomCode);
const aliceId = await me(alice);
const bobId = await me(bob);

await converged('both clients hold the same board after the deals', alice, bob);
check('each dealt deck is fully on the wire (100 cards each)', JSON.parse(await board(bob)).length === 200);
check("Bob sees Alice's 7-card hand and 92-card library", (await zone(bob, 'hand', aliceId)).length === 7 && (await zone(bob, 'library', aliceId)).length === LIB);
check("Alice's commander is in her command zone", (await zone(bob, 'command', aliceId)).length === 1);
check("Bob's tray shows Alice's counts", (await bob.locator('.hud').filter({ hasText: 'Alice' }).locator('.pile-count').allTextContents()).join(',').startsWith(`${LIB},`));

// Draw: one card moves, everywhere.
await act(alice, () => window.__playmat.actions.drawCards(2));
await converged('a draw converges', alice, bob);
check('Alice has 9 in hand on Bob\'s screen', (await zone(bob, 'hand', aliceId)).length === 9);

// Search-to-top through the real modal: mark a card, close, it is on top.
await alice.locator('.pile[data-drop^="library"]').first().click({ button: 'right' });
await alice.getByText('Search library', { exact: true }).click();
await alice.getByRole('heading', { name: /Search your library/ }).waitFor();
const firstCard = alice.locator('.modal .gcard').first();
await firstCard.hover();
await firstCard.getByRole('button', { name: /top \(& shuffle\)/ }).click();
const picked = await alice.evaluate(() => {
  // The grid is alphabetical; find which guid got marked via its label.
  const s = window.__playmat.useGame.getState();
  const mine = Object.values(s.cards).filter((c) => c.zone === 'library' && c.ownerId === s.session.playerId);
  const names = mine.map((c) => [s.pool[c.guid].sf.name, c.guid]).sort((a, b) => a[0].localeCompare(b[0]));
  return names[0][1];
});
const before = await zone(alice, 'library');
await alice.getByRole('button', { name: /Close & shuffle/ }).click();
await sleep(300);
const after = await zone(alice, 'library');
check('search-to-top: the marked card is on top after the shuffle', (await alice.evaluate((g) => window.__playmat.useGame.getState().pool[g].sf.name, after[0])) === (await alice.evaluate((g) => window.__playmat.useGame.getState().pool[g].sf.name, picked)), `top=${after[0]} picked=${picked}`);
check('search-to-top: same cards, new order', [...after].sort().join() === [...before].sort().join() && after.join() !== before.join());
await converged('the shuffle converges', alice, bob);
check("Bob sees the same top card of Alice's library", (await zone(bob, 'library', aliceId))[0] === after[0]);
await act(alice, () => window.__playmat.actions.drawCards(1));
await sleep(200);
check('the next draw is that card', (await zone(alice, 'hand'))[0] === after[0]);

// Anyone can act on anyone's zones — no help needed from the owner's client.
await act(bob, (id) => window.__playmat.actions.millCards(2, id), aliceId);
await converged("Bob milling Alice's library converges", alice, bob);
check('Alice lost two from her library to her graveyard', (await zone(alice, 'graveyard')).length === 2 && (await zone(alice, 'library')).length === LIB - 5);
await act(bob, (id) => window.__playmat.actions.shuffleLibrary({ ownerId: id }), aliceId);
await converged("Bob shuffling Alice's library converges", alice, bob);
const aliceHandBefore = await zone(alice, 'hand');
await act(bob, ([id, guid]) => window.__playmat.actions.moveCard(guid, { zone: 'graveyard' }), [aliceId, aliceHandBefore[0]]);
await converged('Bob discarding from Alice\'s hand converges', alice, bob);
check("the discard left Alice's hand", !(await zone(alice, 'hand')).includes(aliceHandBefore[0]));

// Reload: everything comes back from the server snapshot, nothing from localStorage.
const preReload = await board(alice);
await alice.evaluate(() => {
  const p = JSON.parse(localStorage.getItem('playmat') || '{}');
  delete p.hidden;
  localStorage.setItem('playmat', JSON.stringify(p));
});
await alice.reload();
await alice.waitForFunction(() => window.__playmat?.useGame.getState().synced);
await sleep(400);
check('a reload restores hand, library and board from the snapshot', (await board(alice)) === preReload);
check('the reload did not re-deal (no opening-hand modal)', !(await alice.getByRole('heading', { name: /opening hand/i }).isVisible().catch(() => false)));


// Spectator: sees everything, changes nothing.
const eve = await open('Eve');
await eve.getByPlaceholder('Code or link').fill(roomCode);
await eve.getByRole('button', { name: 'Spectate' }).click();
await eve.waitForFunction(() => window.__playmat?.useGame.getState().synced);
await sleep(300);
check('spectator took no seat', (await eve.evaluate(() => window.__playmat.useGame.getState().session.seat)) === null);
await converged('spectator sees the same board', alice, bob, eve);
const eveBefore = await board(eve);
await act(eve, (id) => {
  const a = window.__playmat.actions;
  a.drawCards(3, id);
  a.millCards(3, id);
  a.shuffleLibrary({ ownerId: id });
  a.setLife(id, 1);
}, aliceId);
await sleep(300);
check("a spectator's actions change nothing, even on their own screen", (await board(eve)) === eveBefore);
check('nor on the table', (await board(alice)) === eveBefore);
await eve.locator('.pile[data-drop^="graveyard"]').first().click();
await eve.locator('.modal .gcard').first().waitFor();
await eve.locator('.modal .gcard').first().hover();
check('spectator zone viewer has no action buttons', !(await eve.locator('.modal .gactions').first().isVisible()));
await eve.keyboard.press('Escape');
check('spectator has no hand strip', (await eve.locator('.hand-strip').count()) === 0);

// Mulligan and a new game: everyone re-deals themselves.
await act(bob, () => window.__playmat.actions.mulligan());
await converged('a mulligan converges', alice, bob, eve);
check('Bob still has 7 in hand, 92 in library', (await zone(alice, 'hand', bobId)).length === 7 && (await zone(alice, 'library', bobId)).length === LIB);
await act(alice, () => window.__playmat.actions.resetGame());
await sleep(1500);
await converged('a new game converges', alice, bob, eve);
for (const [name, id] of [['Alice', aliceId], ['Bob', bobId]]) {
  check(`${name} was re-dealt 7 / 92 / commander`, (await zone(eve, 'hand', id)).length === 7 && (await zone(eve, 'library', id)).length === LIB && (await zone(eve, 'command', id)).length === 1 && (await zone(eve, 'graveyard', id)).length === 0);
}
const log = await alice.evaluate(() => window.__playmat.useGame.getState().log.map((l) => l.text).join('\n'));
check('the log never names a card that moved between hand and library', !/moved .* to (hand|library)/.test(log), log.split('\n').filter((l) => /to (hand|library)/.test(l)).join(' | '));

check('no page errors', errors.length === 0, errors.slice(0, 5).join(' || '));
await browser.close();
console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nALL ZONE SMOKE CHECKS PASSED');
process.exit(failures ? 1 : 0);
