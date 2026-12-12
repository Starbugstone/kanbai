// Seed: e2e:BACKLOG_SEED launched with --follow none. Follows a repository without .kanbai.yaml
// (refused, default file shown), follows acme/api, renames it, unfollows it. Each change is
// checked on screen and in the run's configuration file.
export default async function ({ page, expect, step, readConfig }) {
  await page.goto('/repositories');
  await expect(page.getByTestId('repos-empty')).toBeVisible();
  await step('empty');

  await page.getByTestId('follow-url').fill('https://github.com/acme/no-rules');
  await page.getByTestId('follow-submit').click();
  const dialog = page.getByRole('dialog', { name: 'github.com/acme/no-rules has no .kanbai.yaml' });
  await expect(dialog.getByTestId('default-rules')).toContainText('version: 1');
  await step('missing-rules');
  await dialog.getByTestId('rules-dialog-close').click();
  await expect(page.getByTestId('repos-empty')).toBeVisible();

  await page.getByTestId('follow-url').fill('https://github.com/acme/api');
  await page.getByTestId('follow-submit').click();
  await expect(page.getByTestId('repos-notice')).toContainText('Following github.com/acme/api.');
  const row = page.locator('[data-testid="repo-row"][data-repo="github.com/acme/api"]');
  await expect(row).toHaveAttribute('data-status', 'ok');
  if (readConfig().repos.length !== 1) throw new Error('config.json does not list acme/api');
  await step('followed');

  await row.getByTestId('repo-name').fill('Billing API');
  await row.getByTestId('repo-name').press('Enter');
  await expect(row.getByTestId('repo-name-status')).toHaveAttribute('data-state', 'saved');
  await page.reload();
  await expect(row.getByTestId('repo-name')).toHaveValue('Billing API');
  const named = readConfig().repos[0];
  if (named?.name !== 'Billing API') throw new Error(`config.json name is ${named?.name}`);
  await step('renamed');

  await row.getByRole('button', { name: 'Unfollow' }).click();
  await page
    .getByRole('dialog', { name: /^Unfollow/ })
    .getByTestId('confirm-confirm')
    .click();
  await expect(page.getByTestId('repos-empty')).toBeVisible();
  if (readConfig().repos.length !== 0) throw new Error('config.json still lists a repository');
  await step('unfollowed');
}
