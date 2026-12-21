export default async function ({ page, expect, step, note, poker, newPage }) {
  if (poker === null) throw new Error('launch this run with --poker');

  const ada = await poker.openFacilitator('ada');
  ada.on('dialog', (dialog) => dialog.accept());
  await ada.locator('#room-name').fill('Refinement');
  await ada.locator('#name').fill('Ada');
  await ada.getByRole('button', { name: 'Open the table' }).click();
  const bob = await newPage('bob');
  await poker.invite(ada, bob);
  await bob.locator('#name').fill('Bob');
  await bob.getByRole('button', { name: 'Sit down' }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(2);

  await ada.getByRole('button', { name: 'Backlog', exact: true }).click();
  await ada.getByLabel('Without an estimate only').uncheck();
  await expect(
    ada.getByRole('button', { name: 'acme/api#5 critical 8 SP Migrate the API to Node 24' }),
  ).toBeVisible();
  await expect(
    ada.getByRole('button', { name: 'acme/web#4 normal Write the contributing guide' }),
  ).toBeVisible();
  await step('backlog-priorities', { page: ada });

  for (const ref of ['acme/web#4', 'acme/api#4', 'acme/api#7']) {
    await ada.getByRole('button', { name: 'Backlog', exact: true }).click();
    await ada.getByLabel(`Select ${ref}`).check();
    await ada.getByRole('button', { name: 'Queue 1 selected' }).click();
    await expect(ada.getByRole('button', { name: /^Queue · \d+$/, pressed: true })).toBeVisible();
  }
  await expect(bob.getByText('Write the contributing guide').first()).toBeVisible();
  await expect(ada.getByRole('button', { name: 'Queue · 2', pressed: true })).toBeVisible();
  const queued = async () =>
    (await ada.getByRole('button', { name: /^acme\/\w+#\d+ / }).allTextContents()).map(
      (text) => text.match(/acme\/\w+#\d+/)?.[0],
    );
  await expect.poll(queued).toEqual(['acme/api#4', 'acme/api#7']);
  await expect(
    ada.getByRole('button', { name: 'acme/api#7 high Something is slow' }),
  ).toBeVisible();
  await step('queue-before-sort', { page: ada });
  await ada.getByRole('button', { name: 'Sort by priority' }).click();
  await expect.poll(queued).toEqual(['acme/api#7', 'acme/api#4']);
  await step('queue-sorted', { page: ada });

  const interactions = ada.getByRole('combobox', { name: 'Emotes and throws' });
  await interactions.selectOption({ label: 'Off for 5 minutes' });
  await expect(interactions).toHaveValue('paused');
  await expect(bob.getByText(/^Emotes and throws are paused until \d/)).toBeVisible();
  await expect(bob.getByRole('group', { name: 'Emotes' })).toHaveCount(0);
  await bob.locator('[data-seat]').filter({ hasText: 'Ada' }).click();
  await expect(bob.locator('[data-seat-menu]')).toHaveCount(0);
  await ada.locator('[data-seat]').filter({ hasText: 'Bob' }).click();
  await expect(ada.locator('[data-seat-menu]')).toBeVisible();
  await expect(ada.locator('[data-seat-menu] [data-throw]')).toHaveCount(0);
  await expect(ada.locator('[data-seat-menu] [data-remove-player]')).toBeVisible();
  await step('paused', { page: bob });
  await step('paused-facilitator', { page: ada });
  const refused = await bob.evaluate(async () => {
    const response = await fetch('/api/emote', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-poker-request': '1' },
      body: JSON.stringify({ emote: 'clap' }),
    });
    return { status: response.status, code: (await response.json()).error.code };
  });
  expect(refused).toEqual({ status: 409, code: 'interactions-off' });
  note('emote-while-paused', refused);
  await interactions.selectOption({ label: 'Off' });
  await expect(bob.getByText('The facilitator turned emotes and throws off.')).toBeVisible();
  await interactions.selectOption({ label: 'On' });
  await expect(bob.getByRole('group', { name: 'Emotes' })).toBeVisible();
  await bob.locator('[data-seat]').filter({ hasText: 'Ada' }).click();
  await bob.locator('[data-throw="tomato"]').click();
  await expect(ada.locator('[data-effect^="throwables/tomato"]')).toHaveCount(1);

  await ada.locator('[data-card="3"]').click();
  await bob.locator('[data-card="3"]').click();
  const decide = ada.locator('button[title="Write 3 SP to acme/web#4"]');
  await expect(decide).toBeVisible({ timeout: 10_000 });
  await decide.click();
  await expect(ada.getByText('3 SP written to acme/web#4')).toBeVisible();

  const planner = ada.getByRole('dialog', { name: 'Sprint 2' });
  const backlog = planner.getByRole('region', { name: 'Backlog' });
  const sprint = planner.getByRole('region', { name: 'Sprint' });
  const rowsOf = (column) =>
    column.locator('[data-plan-row]').evaluateAll((rows) => rows.map((row) => row.dataset.planRow));
  await ada.getByRole('button', { name: 'Plan the sprint' }).click();
  await expect(planner).toBeVisible();
  await expect.poll(() => rowsOf(sprint)).toEqual(['acme/api#5', 'acme/api#3', 'acme/web#3']);
  await expect(planner.locator('[data-sprint-total]')).toHaveText('12');
  await expect(backlog.locator('[data-plan-row="acme/web#4"]')).toContainText('Estimated now');
  await step('planner-open', { page: ada });

  await planner.getByRole('button', { name: 'Add acme/web#4 to the sprint' }).click();
  await backlog.locator('[data-plan-row="acme/api#6"]').dragTo(sprint.getByRole('list'));
  await planner.getByRole('button', { name: 'Take acme/web#3 out of the sprint' }).click();
  await expect
    .poll(() => rowsOf(sprint))
    .toEqual(['acme/api#5', 'acme/api#3', 'acme/api#6', 'acme/web#4']);
  await expect(planner.locator('[data-plan-changes]')).toHaveText('2 to add · 1 to take out');
  await expect(planner.locator('[data-sprint-total]')).toHaveText('17');
  await step('planner-staged', { page: ada });
  await ada.setViewportSize({ width: 390, height: 844 });
  await step('planner-narrow', { page: ada });
  await ada.setViewportSize({ width: 1280, height: 800 });

  await planner.getByRole('button', { name: 'Apply 3 changes' }).click();
  await expect(ada.getByText('Sprint 2: 2 added, 1 taken out.')).toBeVisible();
  await expect(planner).toHaveCount(0);
  await ada.getByRole('button', { name: 'Plan the sprint' }).click();
  await expect
    .poll(async () => (await rowsOf(sprint)).toSorted())
    .toEqual(['acme/api#3', 'acme/api#5', 'acme/api#6', 'acme/web#4']);
  await expect(sprint.locator('[data-plan-row="acme/web#4"]')).toContainText('Not planned');
  await expect(backlog.locator('[data-plan-row="acme/web#3"]')).toBeVisible();
  await step('planner-applied', { page: ada });
  await planner.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/kanban');
  const card = (ref) => page.locator(`[data-testid="kanban-card"][data-ref="${ref}"]`);
  await expect(card('acme/web#4')).toBeVisible();
  await expect(card('acme/api#6')).toBeVisible();
  await expect(card('acme/web#3')).toHaveCount(0);
  await step('kanbai-kanban');
  note('sprint-2', ['acme/api#5', 'acme/api#3', 'acme/api#6', 'acme/web#4']);

  await interactions.selectOption({ label: 'Off' });
  await expect(bob.getByText('The facilitator turned emotes and throws off.')).toBeVisible();
  await ada.getByRole('button', { name: 'End session' }).click();
  await expect(ada.getByText('You ended the session.')).toBeVisible();
  const again = await poker.openFacilitator('ada-again');
  await again.locator('#room-name').fill('Refinement 2');
  await again.locator('#name').fill('Ada');
  await again.getByRole('button', { name: 'Open the table' }).click();
  await expect(again.getByRole('combobox', { name: 'Emotes and throws' })).toHaveValue('on');
  await expect(again.getByRole('group', { name: 'Emotes' })).toBeVisible();
  await step('next-session', { page: again });
}
