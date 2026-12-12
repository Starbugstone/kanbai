// Seed e2e:TRACKED_SPRINT_SEED. Verify the closing snapshot and temporary worked-hours input.
export default async function ({ page, expect, step }) {
  await page.goto('/sprints/close');
  const task = page.getByTestId('closing-task');
  await task.getByTestId('closing-done').fill('2');
  await task.getByTestId('closing-remaining').fill('1');
  const hours = task.getByTestId('closing-hours');
  await expect(hours).toHaveValue('6');
  await hours.fill('-4');
  await expect(hours).toHaveAttribute('aria-invalid', 'true');
  const close = page.getByTestId('confirm-trigger');
  await expect(close).toBeDisabled();
  await step('invalid-hours');
  await hours.fill('4');
  await expect(hours).not.toHaveAttribute('aria-invalid', 'true');
  await expect(close).toBeEnabled();
  await step('revised-hours');
  await close.click();
  await page.getByRole('dialog').getByTestId('confirm-confirm').click();
  await expect(page).toHaveURL(/\/backlog$/);

  await page.goto('/reports/2/report');
  const report = page.getByTestId('report-time');
  await expect(report.getByTestId('report-time-source')).toContainText('when the sprint closed');
  const worked = report.getByTestId('report-time-worked');
  await expect(worked).toHaveValue('');
  await expect(report.getByTestId('report-time-user')).toHaveText(/@alice\s*4h 00m/);
  await worked.fill('3');
  await expect(report.getByTestId('report-time-group')).toHaveText(
    /acme\/api\s*feature-development\s*4h 00m\s*3h 00m/,
  );
  await step('effective-hours');
  await page.reload();
  await expect(worked).toHaveValue('');
  await expect(report.getByTestId('report-time-user')).toContainText('4h 00m');
  await step('reloaded-report');
}
