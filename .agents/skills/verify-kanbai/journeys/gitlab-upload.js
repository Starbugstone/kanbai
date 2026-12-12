// Seed e2e:GITLAB_REVIEWS_SEED with --follow acme/api. Only the fake forge receives the file.
export default async function ({ page, expect, step }) {
  await page.goto('/tasks/acme/api%232');
  const content = page.getByTestId('task-content');
  await content.getByTestId('content-edit').click();
  await content.getByTestId('markdown-file-input').setInputFiles({
    name: 'export mockup.png',
    mimeType: 'image/png',
    buffer: Buffer.from('fixture'),
  });
  await expect(content.getByTestId('markdown-input')).toHaveValue(
    /!\[export_mockup\]\(\/uploads\/\w+\/export_mockup\.png\)/,
  );
  await step('linked-upload');
  await content.getByTestId('content-save').click();
  const image = content.getByTestId('task-description').getByRole('img', { name: 'export_mockup' });
  await expect(image).toBeAttached();
  await page.reload();
  await expect(image).toHaveAttribute(
    'src',
    /^https:\/\/gitlab\.com\/-\/project\/\d+\/uploads\/\w+\/export_mockup\.png$/,
  );
  await step('saved-upload');
}
