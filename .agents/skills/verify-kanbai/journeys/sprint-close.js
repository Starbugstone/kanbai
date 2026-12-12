// Seed: e2e:ACTIVE_SPRINT_SEED (Sprint 2 active, acme/api#2 planned at 3 SP). Closes the sprint
// from the Kanban with a revised estimate, then reads the closed sprint and its meeting report.
export default async function ({ page, expect, step }) {
  await page.goto('/kanban');
  await page.getByTestId('kanban-close-sprint').click();
  await expect(page).toHaveURL(/\/sprints\/close\?from=kanban$/);
  await expect(page.getByTestId('closing-title')).toContainText('Sprint 2');
  const task = page.getByTestId('closing-task');
  await expect(task).toHaveCount(1);
  await expect(task.getByTestId('closing-estimate')).toHaveText('3');

  await task.getByTestId('closing-done').fill('2');
  await task.getByTestId('closing-remaining').fill('2');
  await expect(task.getByTestId('closing-revised')).toHaveText('4');
  const comment = page.getByTestId('closing-comment');
  await expect(comment).toHaveAttribute('aria-invalid', 'true');
  const close = page.getByTestId('confirm-trigger');
  await expect(close).toBeDisabled();
  await step('comment-required');

  await comment.fill('The CSV encoding needed a fix.');
  await expect(close).toBeEnabled();
  await close.click();
  await step('confirm');
  await page.getByRole('dialog').getByTestId('confirm-confirm').click();
  await expect(page).toHaveURL(/\/backlog$/);
  await expect(page.getByTestId('backlog-notice')).toContainText('Sprint 2');
  await step('backlog-notice');

  await page.goto('/reports/2');
  await expect(page.getByTestId('sprint-state')).toHaveText('Closed');
  const card = page.getByTestId('sprint-task');
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('task-comment')).toContainText('The CSV encoding needed a fix.');
  await step('closed-sprint');

  await page.getByTestId('sprint-report-link').click();
  const reportRow = page.getByTestId('report-row');
  await expect(reportRow).toHaveCount(1);
  await expect(reportRow).toContainText('Export invoices as CSV');
  await expect(reportRow.getByTestId('report-comment')).toContainText(
    'The CSV encoding needed a fix.',
  );
  await step('meeting-report');
}
