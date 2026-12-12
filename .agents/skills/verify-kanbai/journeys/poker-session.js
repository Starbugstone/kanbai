// Seed: basic (default), launched with --poker. Bob waits in the lobby, Ada (the facilitator)
// opens the room and Chloé joins. Ada queues acme/web#1 from KanbAI's backlog; everyone votes,
// the cards turn over, Bob throws a tomato and Ada writes 5 SP. KanbAI shows the estimate on the
// task and in the backlog. Ada ends the session and Bob is back in the lobby.
export default async function ({ page, expect, step, note, poker, newPage }) {
  if (poker === null) throw new Error('launch this run with --poker');

  const ada = await poker.openFacilitator('ada');
  ada.on('dialog', (dialog) => dialog.accept());

  // Bob arrives before the room is open: he keeps a seat in the lobby.
  const bob = await newPage('bob');
  await poker.invite(ada, bob);
  await expect(bob.getByRole('heading', { name: 'The table is not open yet' })).toBeVisible();
  await bob.locator('#name').fill('Bob');
  await bob.locator('button[data-avatar="panda"]').click();
  await bob.getByRole('button', { name: 'Save my seat' }).click();
  await expect(bob.getByRole('button', { name: /Waiting/ })).toBeVisible();
  await step('lobby', { page: bob });

  // Ada opens the room from KanbAI; Bob sits down by himself.
  await ada.locator('#room-name').fill('Sprint 3 refinement');
  await ada.locator('#name').fill('Ada');
  await ada.locator('button[data-avatar="fox"]').click();
  await ada.getByRole('button', { name: 'Open the table' }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(2);
  await expect(bob.locator('[data-seat]')).toHaveCount(2);

  const chloe = await newPage('chloe');
  await poker.invite(ada, chloe);
  await chloe.locator('#name').fill('Chloé');
  await chloe.getByRole('button', { name: 'Show all portraits' }).click();
  await chloe.locator('button[data-avatar="unicorn"]').click();
  await chloe.getByRole('button', { name: 'Sit down' }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(3);

  // Ada queues acme/web#1 from KanbAI's backlog: with an empty table it goes straight on it.
  await ada.getByRole('button', { name: 'Backlog' }).click();
  await ada.getByLabel('Select acme/web#1').check();
  await ada.getByPlaceholder('Filter').fill('acme/api');
  await expect(ada.getByLabel('Select acme/web#1')).toHaveCount(0);
  await step('hidden-selection', { page: ada });
  await ada.getByRole('button', { name: 'Queue 1 selected' }).click();
  await expect(bob.getByText('Dark mode toggle').first()).toBeVisible();
  await expect(bob.getByText('Facilitator', { exact: true })).toHaveCount(0);
  await expect(ada.getByRole('button', { name: 'Queue · 0' })).toBeVisible();
  const lobby = await newPage('visitor');
  await lobby.goto('/');
  await expect(lobby.getByRole('heading', { name: 'Pull up a chair' })).toBeVisible();
  const publicState = await lobby.evaluate(async () => (await fetch('/api/state')).json());
  expect(publicState).toEqual({ open: true, name: 'Sprint 3 refinement', playerCount: 3 });
  await step('public-lobby', { page: lobby });
  await step('task-on-table', { page: ada });

  // Bob throws a tomato at Ada: the sprite flies on every screen, then goes away.
  await bob.locator('[data-seat]').filter({ hasText: 'Ada' }).click();
  await bob.locator('[data-throw="tomato"]').click();
  await expect(ada.locator('[data-effect^="throwables/tomato"]')).toHaveCount(1);
  await expect(ada.locator('[data-effect]')).toHaveCount(0, { timeout: 5000 });

  // Everyone votes; the last vote turns the cards over and the facilitator decides.
  await bob.locator('[data-card="5"]').click();
  await chloe.locator('[data-card="8"]').click();
  await ada.locator('[data-card="5"]').click();
  const decide = ada.locator('button[title="Write 5 SP to acme/web#1"]');
  await expect(decide).toBeVisible({ timeout: 10_000 });
  await expect(bob.locator('button[title^="Write "]')).toHaveCount(0);
  await expect(bob.getByText('The facilitator decides')).toBeVisible();
  await step('revealed', { page: ada });
  await step('revealed', { page: bob });
  await decide.click();
  await expect(ada.getByText('5 SP written to acme/web#1')).toBeVisible();
  await ada.getByRole('button', { name: /^Done · / }).click();
  await expect(ada.getByText('acme/web#1').first()).toBeVisible();
  await step('decided', { page: ada });

  // KanbAI shows the estimate: on the task screen and in the backlog.
  await page.goto('/tasks/acme/web%231');
  await expect(page.getByTestId('field-story-points')).toHaveValue('5');
  await step('kanbai-task');
  await page.goto('/backlog');
  await expect(
    page.locator('[data-testid="backlog-row"][data-ref="acme/web#1"] [data-testid="row-estimate"]'),
  ).toHaveValue('5');
  note('estimate', 'acme/web#1 = 5 SP');

  // Ada ends the session: everyone goes back to the lobby.
  await ada.getByRole('button', { name: 'End session' }).click();
  await expect(bob.getByRole('heading', { name: 'The table is not open yet' })).toBeVisible();
  await expect(ada.getByRole('heading', { name: 'The table is not open yet' })).toBeVisible();
  await step('ended', { page: bob });
}
