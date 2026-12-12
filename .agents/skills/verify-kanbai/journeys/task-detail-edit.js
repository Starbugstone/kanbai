// Seed: basic (default). Edits the title, story points and assignee of acme/api#6, posts a
// comment from the History tab, then reads everything back after a reload and in the backlog.
export default async function ({ page, expect, step, unique }) {
  const title = unique('Paginate the audit log by month');
  await page.goto(`/tasks/acme/api${encodeURIComponent('#')}6`);
  await expect(page.getByTestId('task-title')).toHaveText('Paginate the audit log');
  await step('task-before');

  await page.getByTestId('title-edit').click();
  await page.getByTestId('title-input').fill(title);
  await page.getByTestId('title-save').click();
  await expect(page.getByTestId('task-title')).toHaveText(title);

  const panel = page.getByTestId('task-side-panel');
  await panel.getByTestId('field-story-points').fill('5');
  await panel.getByTestId('field-story-points').press('Enter');
  await expect(panel.getByTestId('field-story-points-status')).toHaveAttribute(
    'data-state',
    'saved',
  );

  await panel.getByTestId('assign-me').click();
  await expect(panel.getByTestId('assignee-login')).toHaveText('alice');

  await page.getByTestId('tab-history').click();
  const box = page.getByTestId('comment-box');
  await box.getByTestId('markdown-input').fill('Agreed with **ops**: one page per month.');
  await box.getByTestId('comment-post').click();
  await expect(box.getByTestId('markdown-input')).toHaveValue('');
  await step('edited');

  await page.reload();
  await expect(page.getByTestId('task-title')).toHaveText(title);
  await expect(panel.getByTestId('field-story-points')).toHaveValue('5');
  await expect(panel.getByTestId('assignee-login')).toHaveText('alice');
  await page.getByTestId('tab-history').click();
  const comment = page.getByTestId('comment').filter({ hasText: 'one page per month' });
  await expect(comment).toHaveCount(1);
  await expect(comment.locator('strong')).toHaveText('ops');
  await step('after-reload');

  await page.goto('/backlog');
  const row = page.locator('[data-testid="backlog-row"][data-ref="acme/api#6"]');
  await expect(row.getByTestId('row-title')).toHaveText(title);
  await expect(row.getByTestId('row-estimate')).toHaveValue('5');
  await step('backlog-row');
}
