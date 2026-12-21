export default async function ({ page, expect, step, poker, newPage }) {
  if (poker === null) throw new Error('launch this run with --poker');

  const ada = await poker.openFacilitator('ada');
  const confirms = [];
  ada.on('dialog', (dialog) => {
    if (dialog.type() === 'confirm') confirms.push(dialog.message());
    void dialog.accept();
  });
  await ada.locator('#room-name').fill('Planning');
  await ada.locator('#name').fill('Ada');
  await ada.getByRole('button', { name: 'Open the table' }).click();
  const bob = await newPage('bob');
  await poker.invite(ada, bob);
  await bob.locator('#name').fill('Bob');
  await bob.getByRole('button', { name: 'Sit down' }).click();
  await expect(ada.locator('[data-seat]')).toHaveCount(2);

  await ada.getByRole('button', { name: 'Backlog', exact: true }).click();
  await ada.getByLabel('Without an estimate only').uncheck();
  await ada.getByLabel('Select acme/api#3').check();
  await ada.getByRole('button', { name: 'Queue 1 selected' }).click();
  await ada.locator('[data-card="3"]').click();
  await bob.locator('[data-card="3"]').click();
  const decide = ada.locator('button[title="Write 3 SP to acme/api#3"]');
  await expect(decide).toBeVisible({ timeout: 10_000 });
  await decide.click();
  await expect(ada.getByText('3 SP written to acme/api#3')).toBeVisible();

  const planner = ada.getByRole('dialog', { name: 'Plan Sprint 2' });
  const backlog = planner.getByRole('region', { name: 'Backlog' });
  const sprint = planner.getByRole('region', { name: 'Sprint' });
  await ada.getByRole('button', { name: 'Plan the sprint' }).click();
  await expect(planner.getByText('No sprint is running.')).toBeVisible();
  await expect(sprint.locator('[data-plan-row]')).toHaveCount(0);
  await expect(backlog.locator('[data-plan-row="acme/api#4"]')).toContainText(
    'The issue has no Definition of Done section.',
  );
  await expect(
    planner.getByRole('button', { name: 'Add acme/api#4 to the sprint' }),
  ).toBeDisabled();
  await step('planner-empty', { page: ada });

  await planner.getByRole('button', { name: 'Add acme/api#3 to the sprint' }).click();
  await backlog.locator('[data-plan-row="acme/api#2"]').dragTo(sprint.getByRole('list'));
  await expect(sprint.locator('[data-plan-row]')).toHaveCount(2);
  await expect(planner.locator('[data-sprint-total]')).toHaveText('6');
  await expect(
    planner.getByText(/^6 SP planned, 20 % away from the average capacity/),
  ).toBeVisible();
  const start = planner.getByRole('button', { name: 'Start Sprint 2' });
  await expect(start).toBeDisabled();
  await step('planner-warning', { page: ada });
  await planner.getByLabel('Start anyway').check();
  await start.click();
  await expect(ada.getByText('Sprint 2 started: 6 SP.')).toBeVisible();
  await expect(planner).toHaveCount(0);
  expect(confirms).toEqual([]);

  await ada.getByRole('button', { name: 'Plan the sprint' }).click();
  const running = ada.getByRole('dialog', { name: 'Sprint 2' });
  await expect(running.getByText('Move tasks in or out of the running sprint.')).toBeVisible();
  await expect(running.locator('[data-plan-row]').filter({ hasText: 'To do' })).toHaveCount(2);
  await step('started', { page: ada });
  await running.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/kanban');
  await expect(page.getByTestId('kanban-sprint')).toContainText('Sprint 2');
  await expect(page.locator('[data-testid="kanban-card"][data-ref="acme/api#2"]')).toBeVisible();
  await expect(page.locator('[data-testid="kanban-card"][data-ref="acme/api#3"]')).toBeVisible();
  await expect(page.locator('[data-testid="kanban-card"][data-ref="acme/api#4"]')).toHaveCount(0);
  await step('kanban');
}
