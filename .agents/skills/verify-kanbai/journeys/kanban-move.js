// Seed: basic (default), Sprint 2 active. Creates a task from the Kanban (it enters the sprint
// as Not planned), drags it to In progress, and finds it there after a reload and on its screen.
export default async function ({ page, expect, step, unique, note }) {
  const title = unique('Fix the session timeout banner');
  const column = (status) => page.locator(`[data-testid="kanban-column"][data-status="${status}"]`);
  await page.goto('/kanban');
  await expect(page.getByTestId('kanban-sprint')).toContainText('Sprint 2');
  await step('kanban-before');

  await page.getByTestId('kanban-new-task').click();
  const form = page.getByTestId('new-task-form');
  await expect(form.getByTestId('new-task-sprint-note')).toContainText('Sprint 2');
  await form.getByTestId('new-task-repo').selectOption({ label: 'github.com/acme/api' });
  await form.getByTestId('new-task-type').selectOption('bugfix');
  await form.getByTestId('new-task-title').fill(title);
  await form.getByTestId('new-task-story-points').fill('2');
  await form.getByTestId('new-task-submit').click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId('kanban-notice')).toContainText('Task created in Sprint 2');

  const card = page.getByTestId('kanban-card').filter({ hasText: title });
  await expect(column('todo').getByTestId('kanban-card').filter({ hasText: title })).toHaveCount(1);
  await expect(card.getByTestId('card-not-planned')).toBeVisible();
  const ref = await card.getAttribute('data-ref');
  note('created', ref);
  await step('created-in-todo');

  await card.dragTo(column('in-progress'));
  await expect(column('in-progress').locator(`[data-ref="${ref}"]`)).toHaveCount(1);
  await expect(card).toHaveAttribute('aria-busy', 'false');
  await step('moved-to-in-progress');

  await page.reload();
  await expect(column('in-progress').locator(`[data-ref="${ref}"]`)).toHaveCount(1);
  await page.goto(`/tasks/${ref.replace('#', encodeURIComponent('#'))}`);
  await expect(page.getByTestId('task-status')).toHaveText('In progress');
  await step('task-in-progress');
}
