import { backlogRow, expect, openTask, test } from './fixtures.js';
import {
  ASSIGNED_SPRINT_SEED,
  CLOSED_SPRINTS_SEED,
  EXPORT_TASK,
  FULL_SPRINT_SEED,
  GITLAB_REVIEWS_SEED,
  ONBOARDING_TASK,
  REPO,
  TIMEOUT_TASK,
} from './seeds.js';

const ref = (issue: number) => `${REPO}#${String(issue)}`;

test.describe('backlog', () => {
  test('filters and sort live in the URL and survive a reload', async ({ page }) => {
    await page.goto('/backlog');
    const rows = page.getByTestId('backlog-row');
    // Backlog order: priority high, normal, low.
    await expect(rows).toHaveCount(3);
    // No sprint is active: nothing to hide, so no sprint tasks choice.
    await expect(page.getByTestId('filter-sprintTasks')).toHaveCount(0);
    await expect(rows.nth(0)).toHaveAttribute('data-ref', ref(EXPORT_TASK));
    await expect(rows.nth(2)).toHaveAttribute('data-ref', ref(ONBOARDING_TASK));

    await page.getByTestId('backlog-sort').selectOption('newest');
    await expect(page).toHaveURL(/[?&]sort=newest(&|$)/);
    await expect(rows.nth(0)).toHaveAttribute('data-ref', ref(ONBOARDING_TASK));
    await expect(rows.nth(2)).toHaveAttribute('data-ref', ref(EXPORT_TASK));

    await page.getByTestId('filter-toggle-type').click();
    await page
      .locator('[data-testid="filter-option-type"][data-value="feature-development"]')
      .check();
    await expect(page).toHaveURL(/[?&]type=feature-development(&|$)/);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-ref', ref(ONBOARDING_TASK));
    await expect(rows.nth(1)).toHaveAttribute('data-ref', ref(EXPORT_TASK));
    await expect(page.getByTestId('backlog-count')).toHaveText('2 tasks');

    await page.reload();
    await expect(page.getByTestId('backlog-sort')).toHaveValue('newest');
    await expect(page.getByTestId('filter-toggle-type')).toContainText('Type: feature-development');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-ref', ref(ONBOARDING_TASK));

    // A URL opened as is applies its filters: Ready only.
    await page.goto('/backlog?ready=true');
    await expect(rows).toHaveCount(2);
    await expect(backlogRow(page, ONBOARDING_TASK)).toHaveCount(0);
    await page.getByTestId('filters-clear').click();
    await expect(page).toHaveURL(/\/backlog$/);
    await expect(rows).toHaveCount(3);
  });
});

test.describe('task detail', () => {
  test('edits the title, type, story points and assignee, and posts a comment', async ({
    page,
  }) => {
    await openTask(page, ONBOARDING_TASK);

    await page.getByTestId('title-edit').click();
    await page.getByTestId('title-input').fill('Rewrite the welcome emails');
    await page.getByTestId('title-save').click();
    await expect(page.getByTestId('task-title')).toHaveText('Rewrite the welcome emails');

    const panel = page.getByTestId('task-side-panel');
    await panel.getByTestId('field-type').selectOption('bugfix');
    await expect(panel.getByTestId('field-type-status')).toHaveAttribute('data-state', 'saved');

    await panel.getByTestId('field-story-points').fill('8');
    await panel.getByTestId('field-story-points').press('Enter');
    await expect(panel.getByTestId('field-story-points-status')).toHaveAttribute(
      'data-state',
      'saved',
    );

    await panel.getByTestId('assign-me').click();
    await expect(panel.getByTestId('assignee-login')).toHaveText('alice');
    await panel.getByTestId('assign-login').fill('bob');
    await panel.getByRole('button', { name: 'Assign', exact: true }).click();
    await expect(panel.getByTestId('assignee-login')).toHaveText('bob');

    // Comments are posted from the History tab.
    await page.getByTestId('tab-history').click();
    const box = page.getByTestId('comment-box');
    await box.getByTestId('markdown-input').fill('Marketing **approved** the new wording.');
    await box.getByTestId('comment-post').click();
    await expect(box.getByTestId('markdown-input')).toHaveValue('');
    await expect(page.getByTestId('comment')).toHaveCount(1);

    // Everything was written to the forge: a fresh read shows it.
    await page.reload();
    await expect(page.getByTestId('task-title')).toHaveText('Rewrite the welcome emails');
    await expect(panel.getByTestId('field-type')).toHaveValue('bugfix');
    await expect(panel.getByTestId('field-story-points')).toHaveValue('8');
    await expect(panel.getByTestId('assignee-login')).toHaveText('bob');
    await page.getByTestId('tab-history').click();
    const comment = page.getByTestId('comment');
    await expect(comment).toHaveCount(1);
    await expect(comment).toContainText('alice');
    await expect(comment.locator('strong')).toHaveText('approved');

    await page.goto('/backlog');
    const row = backlogRow(page, ONBOARDING_TASK);
    await expect(row.getByTestId('row-title')).toHaveText('Rewrite the welcome emails');
    await expect(row.getByTestId('row-estimate')).toHaveValue('8');
  });

  test('a reference that is not one, or names no followed repository, says so', async ({
    page,
  }) => {
    await page.goto('/tasks/not-a-reference');
    const problem = page.getByTestId('task-problem');
    await expect(problem).toContainText('Not a task reference');
    await expect(problem).toContainText('Expected <repo-path>#<number>');

    await page.goto(`/tasks/acme/unknown${encodeURIComponent('#')}1`);
    await expect(problem).toContainText('Repository not followed');
    await expect(problem).toContainText('acme/unknown is not followed.');
  });
});

test.describe('the same path on two hosts', () => {
  test.use({ followedElsewhere: [{ forge: 'gitlab', host: 'gitlab.example.com', path: REPO }] });

  test('a reference without its host is ambiguous; with it, the task opens', async ({ page }) => {
    await page.goto(`/tasks/${REPO}${encodeURIComponent('#')}${String(EXPORT_TASK)}`);
    const problem = page.getByTestId('task-problem');
    await expect(problem).toContainText('Ambiguous reference');
    await expect(problem).toContainText(
      `github.com/${REPO}, gitlab.example.com/${REPO}. Prefix the reference with its host.`,
    );

    await page.goto(`/tasks/github.com/${REPO}${encodeURIComponent('#')}${String(EXPORT_TASK)}`);
    await expect(page.getByTestId('task-title')).toHaveText('Export invoices as CSV');
    await expect(problem).toHaveCount(0);
  });
});

test('an unknown address shows the not found screen, which leads to the backlog', async ({
  page,
}) => {
  await page.goto('/no/such/screen');
  const notFound = page.getByTestId('not-found-view');
  await expect(notFound).toContainText('Page not found');
  await expect(page).toHaveTitle('Page not found · KanbAI');
  await notFound.getByRole('link', { name: 'Go to the backlog' }).click();
  await expect(page).toHaveURL(/\/backlog$/);
  await expect(page.getByTestId('backlog-row')).toHaveCount(3);
});

test('the header Refresh reads the current screen again from the forge', async ({
  page,
  kanbai,
}) => {
  await page.goto('/backlog');
  const priority = backlogRow(page, ONBOARDING_TASK).getByTestId('row-priority');
  await expect(priority).toHaveValue('low');

  // bob raises the priority on the forge: the screen does not know yet.
  await kanbai.editLabels(ONBOARDING_TASK, 'bob', {
    add: ['priority:high'],
    remove: ['priority:low'],
  });
  await expect(priority).toHaveValue('low');

  await page.getByTestId('refresh-button').click();
  await expect(priority).toHaveValue('high');
  await expect(page.getByTestId('refresh-button')).toHaveText('Refresh');
});

test.describe('the Kanban of the active sprint', () => {
  test.use({ seed: FULL_SPRINT_SEED });

  test('a card moves to Done, and comes back to To do once reopened', async ({ page }) => {
    await page.goto('/kanban');
    const column = (status: string) =>
      page.locator(`[data-testid="kanban-column"][data-status="${status}"]`);
    const card = (issue: number) =>
      page.locator(`[data-testid="kanban-card"][data-ref="${ref(issue)}"]`);
    await expect(column('todo').getByTestId('kanban-card')).toHaveCount(3);

    // Straight from To do to Done.
    await card(TIMEOUT_TASK).dragTo(column('done'));
    await expect(column('done').locator(`[data-ref="${ref(TIMEOUT_TASK)}"]`)).toHaveCount(1);
    await expect(card(TIMEOUT_TASK)).toHaveAttribute('aria-busy', 'false');
    // A Done card is closed: it cannot be dragged.
    await expect(card(TIMEOUT_TASK)).toHaveAttribute('draggable', 'false');
    await expect(page.getByTestId('kanban-progress')).toHaveAttribute(
      'title',
      '2 / 10 points done',
    );

    // In progress, then back to To do.
    await card(EXPORT_TASK).dragTo(column('in-progress'));
    await expect(column('in-progress').locator(`[data-ref="${ref(EXPORT_TASK)}"]`)).toHaveCount(1);
    await expect(card(EXPORT_TASK)).toHaveAttribute('aria-busy', 'false');
    await card(EXPORT_TASK).dragTo(column('todo'));
    await expect(column('todo').locator(`[data-ref="${ref(EXPORT_TASK)}"]`)).toHaveCount(1);
    await expect(card(EXPORT_TASK)).toHaveAttribute('aria-busy', 'false');

    // The Done task is reopened from its screen: it is back in To do.
    await openTask(page, TIMEOUT_TASK);
    await expect(page.getByTestId('task-status')).toHaveText('Done');
    await page.getByTestId('action-reopen').click();
    await expect(page.getByTestId('task-status')).toHaveText('To do');
    await page.goto('/kanban');
    await expect(column('todo').getByTestId('kanban-card')).toHaveCount(3);
    await expect(column('done').getByTestId('kanban-card')).toHaveCount(0);
  });
});

test.describe('a Kanban card assigned to someone else', () => {
  test.use({ seed: ASSIGNED_SPRINT_SEED });

  test('starting it asks to take it over; cancel leaves it, take over assigns me', async ({
    page,
  }) => {
    await page.goto('/kanban');
    const card = page.locator(`[data-testid="kanban-card"][data-ref="${ref(TIMEOUT_TASK)}"]`);
    const inProgress = page.locator('[data-testid="kanban-column"][data-status="in-progress"]');
    await expect(card.getByTestId('card-assignee')).toHaveAttribute('data-login', 'bob');

    await card.dragTo(inProgress);
    const dialog = page.getByRole('dialog', { name: `Start ${ref(TIMEOUT_TASK)}` });
    await expect(dialog.getByTestId('take-over-message')).toContainText(
      `${ref(TIMEOUT_TASK)} is assigned to bob.`,
    );
    await dialog.getByTestId('take-over-cancel').click();
    await expect(dialog).toBeHidden();
    await expect(inProgress.getByTestId('kanban-card')).toHaveCount(0);
    await expect(card.getByTestId('card-assignee')).toHaveAttribute('data-login', 'bob');

    await card.dragTo(inProgress);
    await dialog.getByTestId('take-over-confirm').click();
    await expect(dialog).toBeHidden();
    await expect(inProgress.locator(`[data-ref="${ref(TIMEOUT_TASK)}"]`)).toHaveCount(1);
    await expect(card).toHaveAttribute('aria-busy', 'false');
    await expect(card.getByTestId('card-assignee')).toHaveAttribute('data-login', 'alice');
  });
});

test.describe('closed sprints', () => {
  test.use({ seed: CLOSED_SPRINTS_SEED });

  test('the sprint list shows the totals, Not planned work apart', async ({ page }) => {
    await page.goto('/reports');
    const sprint2 = page.getByTestId('sprint-row-2');
    await expect(sprint2.getByTestId('sprint-state')).toHaveText('Closed');
    await expect(sprint2.getByTestId('sprint-planned-sp')).toHaveText('3');
    await expect(sprint2.getByTestId('sprint-done-sp')).toContainText('5');
    await expect(sprint2.getByTestId('sprint-not-planned-sp')).toHaveText('incl. 2 Not planned');

    const sprint1 = page.getByTestId('sprint-row-1');
    await expect(sprint1.getByTestId('sprint-planned-sp')).toHaveText('5');
    await expect(sprint1.getByTestId('sprint-done-sp')).toHaveText('5');
    await expect(sprint1.getByTestId('sprint-not-planned-sp')).toHaveCount(0);
  });

  test('the meeting report sorts by a column, and copies for Confluence in that order', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/reports/2/report');
    const rows = page.getByTestId('report-row');
    await expect(rows).toHaveCount(2);
    await expect(page.getByTestId('report-totals')).toHaveText('2 tasks');

    const title = page.locator('[data-testid="report-sort"][data-column="Title"]');
    const header = page.getByTestId('report-column').filter({ has: title });
    await title.click();
    await expect(header).toHaveAttribute('aria-sort', 'ascending');
    await expect(rows.nth(0)).toContainText('Export invoices as CSV');
    await expect(rows.nth(1)).toContainText('Fix the session timeout');
    await title.click();
    await expect(header).toHaveAttribute('aria-sort', 'descending');
    await expect(rows.nth(0)).toContainText('Fix the session timeout');
    await expect(rows.nth(1)).toContainText('Export invoices as CSV');

    await page.getByTestId('confluence-copy').click();
    await expect(page.getByTestId('confluence-status')).toHaveText(
      'Copied: paste it in a Confluence page.',
    );
    const clipboard = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      if (item === undefined) return null;
      const read = async (type: string) => (await item.getType(type)).text();
      return { html: await read('text/html'), text: await read('text/plain') };
    });
    expect(clipboard).not.toBeNull();
    const html = clipboard?.html ?? '';
    expect(html).toContain('<table');
    // Same order as the screen: #3 first.
    expect(html.indexOf('Fix the session timeout')).toBeLessThan(
      html.indexOf('Export invoices as CSV'),
    );
    const lines = (clipboard?.text ?? '').split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain('Fix the session timeout');
    expect(lines[2]).toContain('Export invoices as CSV');
  });

  test('the sprint list copies the meeting report of a row for Confluence', async ({
    page,
    context,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.goto('/reports');
    const sprint2 = page.getByTestId('sprint-row-2');
    await sprint2.getByTestId('confluence-copy').click();
    await expect(sprint2.getByTestId('confluence-status')).toHaveText(
      'Copied: paste it in a Confluence page.',
    );
    await expect(page.getByTestId('sprint-row-1').getByTestId('confluence-status')).toHaveText('');
    const html = await page.evaluate(async () => {
      const [item] = await navigator.clipboard.read();
      return item === undefined ? '' : (await item.getType('text/html')).text();
    });
    expect(html).toContain('<table');
    expect(html).toContain('Fix the session timeout');
    expect(html).toContain('Export invoices as CSV');
  });
});

test.describe('reviews on GitLab', () => {
  test.use({ seed: GITLAB_REVIEWS_SEED, forge: 'gitlab' });

  test('lists the merge requests waiting for my approval, with their GitLab links', async ({
    page,
  }) => {
    await page.goto('/reviews');
    const rows = page.getByTestId('review-row');
    await expect(rows).toHaveCount(1);
    const row = rows.first();
    await expect(row).toHaveAttribute('data-ref', `${REPO}!20`);
    await expect(row.getByTestId('review-title')).toHaveText('Paginate the invoice list');
    await expect(row.getByTestId('review-number')).toHaveText('!20');
    await expect(row.getByTestId('review-author')).toHaveText('@bob');
    await expect(row.getByTestId('review-approvals')).toHaveText('1 approval');
    await expect(row.getByTestId('review-link')).toHaveAttribute(
      'href',
      `https://gitlab.com/${REPO}/-/merge_requests/20`,
    );
  });
});
