// Seed: basic (default), launched with --poker. Ada (the facilitator) opens the room, Bob joins.
// Ada edits acme/web#4 from the Issue panel and KanbAI shows the edit. Ada edits again while
// someone renames the issue in KanbAI: her save is refused and the rename stays. A 30 second
// timer turns the cards over by itself. Ada removes Bob from the table.
export default async function ({ page, expect, step, note, poker, newPage }) {
  if (poker === null) throw new Error('launch this run with --poker');
  const task = `/tasks/acme/web${encodeURIComponent('#')}4`;

  const ada = await poker.openFacilitator('ada');
  ada.on('dialog', (dialog) => dialog.accept());

  await ada.locator('#room-name').fill('Refinement');
  await ada.locator('#name').fill('Ada');
  await ada.locator('button[data-avatar="fox"]').click();
  await ada.getByRole('button', { name: 'Open the table' }).click();

  const bob = await newPage('bob');
  await poker.invite(ada, bob);
  await bob.locator('#name').fill('Bob');
  await bob.locator('button[data-avatar="panda"]').click();
  await bob.getByRole('button', { name: 'Sit down' }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(2);

  await ada.getByRole('button', { name: 'Backlog' }).click();
  await ada.getByLabel('Select acme/web#4').check();
  await ada.getByRole('button', { name: 'Queue 1 selected' }).click();
  await expect(bob.getByText('Write the contributing guide').first()).toBeVisible();

  // Ada edits the issue from the Issue panel; Bob has no Edit button.
  await ada.getByRole('button', { name: 'Issue', exact: true }).click();
  await bob.getByRole('button', { name: 'Issue', exact: true }).click();
  await expect(bob.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await ada.getByRole('button', { name: 'Edit', exact: true }).click();
  await ada
    .getByRole('textbox', { name: 'Title', exact: true })
    .fill('Write the contributing and release guide');
  await ada.getByRole('combobox', { name: 'Priority', exact: true }).selectOption('high');
  await ada
    .getByRole('textbox', { name: 'Description (Markdown)' })
    .fill('Explain how to cut a release and who approves it.');
  await step('editing', { page: ada });
  await ada.getByRole('button', { name: 'Save to the issue' }).click();
  await expect(ada.getByText('acme/web#4 updated')).toBeVisible();
  await expect(
    bob.getByRole('heading', { name: 'Write the contributing and release guide' }),
  ).toBeVisible();
  await expect(bob.getByText('Explain how to cut a release and who approves it.')).toBeVisible();
  await step('edited', { page: bob });

  await page.goto(task);
  await expect(page.getByTestId('task-title')).toHaveText(
    'Write the contributing and release guide',
  );
  await expect(page.getByTestId('field-priority')).toHaveValue('high');
  await expect(page.getByTestId('task-description')).toContainText(
    'Explain how to cut a release and who approves it.',
  );
  await step('kanbai-edited');

  // Ada starts another edit; meanwhile the issue is renamed in KanbAI. Her save is refused.
  await ada.getByRole('button', { name: 'Edit', exact: true }).click();
  await ada.getByRole('textbox', { name: 'Title', exact: true }).fill('Write the guide');
  await page.getByTestId('title-edit').click();
  await page.getByTestId('title-input').fill('Write CONTRIBUTING.md');
  await page.getByTestId('title-save').click();
  await expect(page.getByTestId('task-title')).toHaveText('Write CONTRIBUTING.md');
  await ada.getByRole('button', { name: 'Save to the issue' }).click();
  const refusal = ada.getByText('changed on the forge since you read it');
  await expect(refusal).toBeVisible();
  note('stale refusal', (await refusal.textContent())?.trim() ?? '');
  await step('stale-refused', { page: ada });
  await ada.getByRole('button', { name: 'Cancel' }).click();
  await expect(ada.getByRole('heading', { name: 'Write CONTRIBUTING.md' })).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('task-title')).toHaveText('Write CONTRIBUTING.md');

  // Bob votes; Ada starts the 30 second timer instead of revealing. The cards stay hidden until
  // the countdown ends, then turn over by themselves.
  await bob.locator('[data-card="3"]').click();
  await ada.getByTitle('Reveal in 30 seconds').click();
  const countdown = bob.getByRole('timer');
  await expect(countdown).toBeVisible();
  await step('timer', { page: bob });
  await bob.waitForTimeout(20_000);
  await expect(countdown).toBeVisible();
  await expect(ada.locator('button[title^="Write "]')).toHaveCount(0);
  await expect(ada.locator('button[title="Write 3 SP to acme/web#4"]')).toBeVisible({
    timeout: 15_000,
  });
  await expect(countdown).toHaveCount(0);
  await step('timer-revealed', { page: ada });

  // Ada removes Bob from the table: he is told, and is back at the join screen.
  await ada.locator('[data-seat]').filter({ hasText: 'Bob' }).click();
  await ada.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(1);
  await expect(bob.getByText('The facilitator removed you from the table.')).toBeVisible();
  await expect(bob.getByRole('button', { name: 'Sit down' })).toBeVisible();
  await step('removed', { page: bob });
  await bob.getByRole('button', { name: 'Sit down' }).click();
  await expect(bob.getByText('Ask the facilitator for the current team link.')).toBeVisible();
  await expect(ada.locator('[data-seat]')).toHaveCount(1);
  await step('expired-invitation', { page: bob });
}
