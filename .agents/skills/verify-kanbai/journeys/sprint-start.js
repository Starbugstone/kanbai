// Seed: e2e:BACKLOG_SEED (no active sprint). Plans a sprint from the backlog with one Ready
// task, confirms the capacity warning, and lands on the Kanban of the started sprint.
export default async function ({ page, expect, step }) {
  const row = (issue) => page.locator(`[data-testid="backlog-row"][data-ref="acme/api#${issue}"]`);
  await page.goto('/kanban');
  await expect(page.getByTestId('kanban-start-sprint')).toHaveAttribute('href', '/backlog?plan=1');
  await step('kanban-no-sprint');

  await page.goto('/backlog');
  await page.getByTestId('plan-sprint').click();
  await expect(page).toHaveURL(/\/backlog\?plan=1$/);
  await expect(row(4).getByTestId('row-select')).toBeDisabled();
  await row(2).getByTestId('row-menu').click();
  await expect(page.getByTestId('sprint-menu')).toContainText('Add to the next sprint');
  await step('planning-menu');
  await page.keyboard.press('Escape');
  await row(2).getByTestId('row-select').check();
  const panel = page.getByTestId('selection-panel');
  await expect(panel.getByTestId('selected-task')).toHaveCount(1);
  await expect(panel.getByTestId('planned-input')).toHaveValue('3');
  await expect(panel.getByTestId('capacity-warning')).toBeVisible();
  await step('planning');

  await panel.getByTestId('start-sprint').click();
  await expect(page.getByTestId('confirm-warnings').getByTestId('confirm-warning')).toHaveCount(1);
  await step('confirm');
  await page.getByTestId('confirm-start').click();

  await expect(page).toHaveURL(/\/kanban$/);
  await expect(page.getByTestId('kanban-sprint')).toContainText('Sprint 2');
  const cards = page.getByTestId('kanban-card');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute('data-ref', 'acme/api#2');
  await step('kanban-started');

  await page.goto('/reports');
  await expect(page.getByTestId('sprint-row-2').getByTestId('sprint-state')).toHaveText('Active');
  await step('reports');
}
