import type { BrowserContext, Page } from '@playwright/test';
import { expect, openTask, test as base } from './fixtures.js';
import { POKER_SEED, REPO, TIMEOUT_TASK } from './seeds.js';

const test = base.extend<{ stranger: () => Promise<Page> }>({
  stranger: async ({ browser }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      contexts.push(context);
      return context.newPage();
    });
    await Promise.all(contexts.map((context) => context.close()));
  },
});

test.use({ seed: POKER_SEED, poker: true });

test('a facilitator launched from KanbAI and an invited player estimate a task; KanbAI shows the decision', async ({
  page,
  kanbai,
  stranger,
}) => {
  const ref = `${REPO}#${String(TIMEOUT_TASK)}`;
  const pokerUrl = kanbai.pokerUrl ?? '';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], {
    origin: pokerUrl,
  });

  await page.goto('/backlog');
  const [facilitator] = await Promise.all([
    page.context().waitForEvent('page'),
    page.getByRole('button', { name: 'Scrum poker' }).click(),
  ]);
  await expect(facilitator.getByRole('heading', { name: 'Open the table' })).toBeVisible();
  await expect(facilitator).toHaveURL(`${pokerUrl}/`);

  await facilitator.getByRole('button', { name: 'Copy team link' }).click();
  await expect(facilitator.getByText('Team link copied.')).toBeVisible();
  const teamLink = await facilitator.evaluate(() => navigator.clipboard.readText());
  expect(teamLink.startsWith(`${pokerUrl}/#invite=`)).toBe(true);

  await facilitator.getByLabel('Session').fill('Sprint 3 refinement');
  await facilitator.getByLabel('Your name').fill('Ada');
  await facilitator.getByRole('button', { name: 'Open the table' }).click();
  await expect(facilitator.getByRole('heading', { name: 'Facilitator' })).toBeVisible();

  const visitor = await stranger();
  await visitor.goto(pokerUrl);
  await expect(visitor.getByRole('heading', { name: 'Pull up a chair' })).toBeVisible();
  await expect(
    visitor.getByText('To take a seat, open the team link the facilitator shares.'),
  ).toBeVisible();
  await expect(visitor.getByLabel('Your name')).toHaveCount(0);
  await expect(visitor.getByRole('button', { name: 'Sit down' })).toHaveCount(0);

  const player = await stranger();
  await player.goto(teamLink);
  await expect(player.getByRole('heading', { name: 'Pull up a chair' })).toBeVisible();
  await expect(player).toHaveURL(`${pokerUrl}/`);
  await player.reload();
  await player.getByLabel('Your name').fill('Bob');
  await player.getByRole('button', { name: 'Sit down' }).click();
  await expect(facilitator.getByTitle('Throw something at Bob, or remove them')).toBeVisible();

  await facilitator.getByRole('button', { name: 'Backlog' }).click();
  await facilitator.getByLabel(`Select ${ref}`).check();
  await facilitator.getByRole('button', { name: 'Queue 1 selected' }).click();
  await expect(player.getByText('Fix the session timeout')).toBeVisible();

  await expect(facilitator.getByText('· auto-reveal')).toBeVisible();
  await facilitator.getByRole('checkbox', { name: 'Auto-reveal' }).uncheck();
  await expect(facilitator.getByText('· auto-reveal')).toHaveCount(0);

  await player.getByRole('button', { name: '3', exact: true }).click();
  await facilitator.getByRole('button', { name: '5', exact: true }).click();
  await expect(facilitator.getByText('2 / 2 voted')).toBeVisible();
  await facilitator.getByRole('button', { name: 'Reveal', exact: true }).click();

  const decide = facilitator.getByTitle(`Write ½ SP to ${ref}`);
  await expect(decide).toBeVisible();
  await expect(player.getByText('The facilitator decides')).toBeVisible();
  await expect(player.getByText('Final decision')).toHaveCount(0);
  await decide.click();
  await expect(facilitator.getByText(`½ SP written to ${ref}`)).toBeVisible();

  await openTask(page, TIMEOUT_TASK);
  await expect(page.getByTestId('field-story-points')).toHaveValue('0.5');
});
