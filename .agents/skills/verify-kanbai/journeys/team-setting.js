// On basic, set the preference first with vk cli -- team api --json.
export default async function ({ page, expect, step, readConfig }) {
  await page.goto('/repositories');
  await expect(page.getByTestId('team-select')).toHaveValue('api');
  expect(readConfig().team).toBe('api');
  await step('configured-team');
  await page.getByTestId('team-select').selectOption('');
  await expect(page.getByTestId('team-setting')).toHaveCount(0);
  expect(readConfig()).not.toHaveProperty('team');
  await page.reload();
  await expect(page.getByTestId('repo-row').first()).toBeVisible();
  await expect(page.getByTestId('team-setting')).toHaveCount(0);
  await step('cleared-team');
}
