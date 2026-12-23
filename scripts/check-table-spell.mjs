// Run against a fresh local Vite server and local-server, with separate
// browser contexts so the test can't pass through shared local storage.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';

const browser = await chromium.launch();
const trophy = page => page.getByRole('button', { name: 'Achievements' });
async function join(name, code, spectator = false, saved = []) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(process.env.PLAYMAT_URL ?? 'http://localhost:5173/');
  await page.waitForFunction(() => window.__playmat);
  const room = await page.evaluate(async ({ name, code, spectator, saved }) => {
    const { earn } = await import('/src/achievements.ts');
    saved.forEach(earn);
    const { startSession, enterRoom, createRoom } = await import('/src/connection.ts');
    const session = code ? await enterRoom(code, name, spectator) : { ...await createRoom(name), name };
    await startSession(session);
    window.__playmat.useUI.getState().openModal({ kind: 'none' });
    return session.roomCode;
  }, { name, code, spectator, saved });
  assert.equal(await trophy(page).count(), 0);
  await page.evaluate(async () => (await import('/src/realism/sync.ts')).useRealism.setState({ mode: 'on' }));
  await trophy(page).click();
  return { page, room };
}

async function checkTable(page) {
  await page.getByText('Omniscience', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(async () => {
    const { available, earn } = await import('/src/achievements.ts');
    return [available('honors'), available('rack'), earn('pizza')];
  }), [false, true, false]);
}

try {
  const { page: alice, room } = await join('Alice', null, false, ['cheese']);
  const { page: bob } = await join('Bob', room, false, ['pretzel']);
  const saved = page => page.evaluate(() => JSON.parse(localStorage.getItem('playmat.achievements.v1') ?? '[]').sort());
  const perform = (page, id) => page.evaluate(async id => (await import('/src/actions.ts')).unlock(id), id);
  for (const page of [alice, bob]) {
    await page.getByText('Shared 1', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const { available } = await import('/src/achievements.ts');
      return [available('pizza'), available('water')];
    }), [true, true]);
  }
  assert.deepEqual(await saved(alice), ['cheese']);
  assert.deepEqual(await saved(bob), ['pretzel']);
  const flood = page => page.locator('article').filter({ hasText: 'Flooded Strand' });
  await flood(alice).getByText('Pin for table').click();
  await flood(alice).getByText('Hint', { exact: true }).click();
  await flood(bob).getByText('Unpin').waitFor();
  await flood(bob).getByText('An Island is just a spill away.').waitFor();
  await perform(bob, 'spill');
  await alice.getByText('Earned 2').waitFor();
  assert.deepEqual(await saved(alice), ['cheese', 'spill']);
  assert.equal(await alice.locator('.feat-focus').count(), 0);
  await perform(alice, 'cheese');
  await bob.getByText('Earned 3').waitFor();
  assert.deepEqual(await saved(bob), ['cheese', 'pretzel', 'spill']);
  await bob.getByText('Cast a spell').click();
  await bob.getByLabel('Secret phrase').fill('Omniscience');
  await bob.getByRole('button', { name: 'Cast', exact: true }).click();
  for (const page of [alice, bob]) await checkTable(page);
  const { page: guest } = await join('Observer', room, true);
  await checkTable(guest);
  assert.equal(await guest.getByText('End for everyone').count(), 0);
  await bob.getByLabel('Secret phrase').fill('Dear old Maine');
  await bob.getByRole('button', { name: 'Cast', exact: true }).click();
  for (const page of [alice, bob, guest]) {
    await page.waitForFunction(async () => (await import('/src/achievements.ts')).available('honors'));
  }
  assert.deepEqual(await saved(bob), ['cheese', 'pretzel', 'spill']);
  await alice.getByText('End for everyone').click();
  for (const page of [alice, bob, guest]) {
    await page.getByText('Omniscience', { exact: true }).waitFor({ state: 'detached' });
    assert.equal(await page.getByText('Cast a spell').count(), page === guest ? 0 : 1);
    assert.equal(await page.evaluate(async () => (await import('/src/achievements.ts')).available('honors')), true);
  }
  await perform(alice, 'chip');
  await guest.getByText('Shared 4').waitFor();
  assert.deepEqual(await saved(guest), []);
  await bob.getByText('Earned 4').waitFor();
  await alice.getByText('Shared 1', { exact: true }).waitFor();
  assert.deepEqual(await saved(alice), ['cheese', 'chip', 'spill']);
  // A reset is for the whole room, and leaves everybody's saves alone.
  await alice.getByText('Reset for this room', { exact: true }).click();
  await alice.getByRole('button', { name: 'Reset for everyone' }).click();
  for (const page of [alice, bob, guest]) await page.getByText('Table · 0/').waitFor();
  assert.deepEqual(await saved(alice), ['cheese', 'chip', 'spill']);
  assert.deepEqual(await saved(bob), ['cheese', 'chip', 'pretzel', 'spill']);
  for (const page of [alice, bob]) {
    assert.equal(await page.evaluate(async () => (await import('/src/achievements.ts')).available('honors')), false);
  }
  await perform(bob, 'pretzel');
  for (const page of [alice, bob]) await page.getByText('Earned 1', { exact: true }).waitFor();
  assert.deepEqual(await saved(alice), ['cheese', 'chip', 'pretzel', 'spill']);
  // A veteran arriving later doesn't open it all up again.
  const { page: carol } = await join('Carol', room, false, ['pizza', 'sip']);
  await carol.getByText('Table · 1/').waitFor();
  await carol.waitForTimeout(1500);
  for (const page of [alice, bob, carol]) {
    await page.getByText('Table · 1/').waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const { available } = await import('/src/achievements.ts');
      return [available('pizza'), available('wine'), available('cola')];
    }), [true, false, false]);
  }
  assert.deepEqual(await saved(carol), ['pizza', 'sip']);
  // Basics skips the room ahead, and there's still more to earn.
  if (!await alice.getByLabel('Secret phrase').isVisible()) await alice.getByText('Cast a spell').click();
  await alice.getByLabel('Secret phrase').fill('Basics');
  await alice.getByRole('button', { name: 'Cast', exact: true }).click();
  await alice.getByText('Skipped ahead 32 achievements').waitFor();
  for (const page of [alice, bob, carol, guest]) {
    await page.getByText('Table · 33/').waitFor();
    assert.deepEqual(await page.evaluate(async () => {
      const { available } = await import('/src/achievements.ts');
      return [available('rack'), available('knife'), available('wine'), available('queso')];
    }), [true, true, false, false]);
  }
  assert.deepEqual(await saved(carol), ['pizza', 'sip']);
  await perform(alice, 'pizza');
  for (const page of [alice, bob, carol, guest]) await page.getByText('Table · 34/').waitFor();
  assert.deepEqual(await saved(bob), ['cheese', 'chip', 'pizza', 'pretzel', 'spill']);
  // Nor does a refresh with nobody else around.
  for (const page of [bob, carol, guest]) await page.close();
  await alice.reload();
  await alice.waitForFunction(() => window.__playmat?.useGame.getState().synced);
  await alice.waitForTimeout(2000); // for the room's own copy to be restored
  await alice.evaluate(async () => (await import('/src/realism/sync.ts')).useRealism.setState({ mode: 'on' }));
  assert.ok((await trophy(alice).innerText()).includes('34/'));
  // For good, from the preferences.
  await alice.keyboard.press('Escape'); // the deck picker
  await alice.locator('.modal-backdrop').waitFor({ state: 'detached' });
  await alice.getByTitle('Preferences').click();
  if (process.env.FEAT_SCREENSHOT) await alice.screenshot({ path: process.env.FEAT_SCREENSHOT });
  await alice.getByRole('button', { name: 'Erase…' }).click();
  await alice.getByRole('button', { name: 'Yes, do it' }).click();
  assert.deepEqual(await saved(alice), []);
  await alice.reload();
  await alice.waitForFunction(() => window.__playmat);
  assert.deepEqual(await saved(alice), []);
  console.log('Table union, hint, pin, replay, reset, permanent credit, spectator and spells passed.');
} finally {
  await browser.close();
}
