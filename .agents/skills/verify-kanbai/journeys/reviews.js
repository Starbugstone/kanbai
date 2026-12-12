// Seed: e2e:REVIEWS_SEED. Lists the pull requests waiting for alice's approval and hides those
// with enough approvals; the filter survives a reload.
export default async function ({ page, expect, step }) {
  await page.goto('/backlog');
  await page.getByTestId('nav-reviews').click();
  await expect(page.getByTestId('screen-title')).toHaveText('Reviews');
  const rows = page.getByTestId('review-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('data-ref', 'acme/api#11');
  await expect(rows.nth(0).getByTestId('review-approvals')).toHaveText('Enough approvals');
  await expect(rows.nth(1).getByTestId('review-link')).toHaveAttribute(
    'href',
    'https://github.com/acme/api/pull/10',
  );
  await step('reviews');

  await page.getByTestId('reviews-hide-approved').check();
  await expect(page).toHaveURL(/\/reviews\?hideApproved=true$/);
  await expect(rows).toHaveCount(1);
  await page.reload();
  await expect(page.getByTestId('reviews-hide-approved')).toBeChecked();
  await expect(rows).toHaveCount(1);
  await expect(rows.nth(0)).toHaveAttribute('data-ref', 'acme/api#10');
  await step('hide-approved');
}
