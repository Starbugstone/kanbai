// Seed: basic (default). Creates a Ready task from the backlog toolbar, changes its priority
// in place, and reads it back after a reload and on its task screen.
export default async function ({ page, expect, step, note, unique }) {
  const title = unique('Send the monthly report by email');
  await page.goto('/backlog');
  const rows = page.getByTestId('backlog-row');
  await expect(rows.first()).toBeVisible();
  await step('backlog-before');
  await page.getByTestId('backlog-sort').selectOption('newest');
  await page.getByTestId('filter-toggle-type').click();
  await page
    .locator('[data-testid="filter-option-type"][data-value="feature-development"]')
    .check();
  await expect(page).toHaveURL(/[?&]type=feature-development(&|$)/);
  await page.reload();
  await expect(page.getByTestId('backlog-sort')).toHaveValue('newest');
  await expect(rows).toHaveCount(1);
  await expect(rows).toHaveAttribute('data-ref', 'acme/api#6');
  await step('filtered-after-reload');
  await page.getByTestId('filters-clear').click();
  await expect(page).toHaveURL(/\/backlog\?sort=newest$/);
  await expect(rows).toHaveCount(9);
  await step('filters-cleared');

  await page.getByTestId('new-task-open').click();
  const form = page.getByTestId('new-task-form');
  await form.getByTestId('new-task-repo').selectOption({ label: 'github.com/acme/api' });
  await form.getByTestId('new-task-type').selectOption('feature-development');
  await form.getByTestId('new-task-title').fill(title);
  await form.getByTestId('new-task-story-points').fill('3');
  if ((await form.getByTestId('dod-text').count()) === 0) await form.getByTestId('dod-add').click();
  await form.getByTestId('dod-text').first().fill('Every admin receives the report');
  await step('form-filled');
  await form.getByTestId('new-task-submit').click();
  await expect(form).toBeHidden();

  const row = rows.filter({ has: page.getByTestId('row-title').getByText(title, { exact: true }) });
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-state', 'ready');
  await expect(row.getByTestId('row-estimate')).toHaveValue('3');
  note('created', await row.getAttribute('data-ref'));
  await step('created');

  await row.getByTestId('row-priority').selectOption('critical');
  await expect(row.getByTestId('row-priority-status')).toHaveAttribute('data-state', 'saved');

  await page.reload();
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId('row-priority')).toHaveValue('critical');
  await expect(row.getByTestId('row-estimate')).toHaveValue('3');
  await expect(row).toHaveAttribute('data-state', 'ready');
  await step('after-reload');

  await row.getByTestId('row-title').click();
  await expect(page.getByTestId('task-title')).toHaveText(title);
  await expect(page.getByTestId('task-badges').getByTestId('badge-ready')).toBeVisible();
  await step('task-screen');
}
