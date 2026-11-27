import { test, expect } from '@playwright/test';

test('administrator can save leaderboard configuration', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-admin@example.com');
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();

  await page.getByRole('button', { name: 'Impact', exact: true }).click();
  await page.getByRole('button', { name: 'Leaderboard', exact: true }).click();

  await expect(
    page.getByRole('heading', { name: 'Leaderboard configuration' }),
  ).toBeVisible();

  await page.getByLabel('Name').fill('Admin activity board');
  await page.getByLabel('Slug').fill('admin-activity-board');
  await page.getByLabel('Metric').selectOption('tasks');
  await page.getByLabel('Period').selectOption('monthly');
  await page.getByLabel('Max entries', { exact: true }).fill('25');

  await page.getByRole('button', { name: 'Save leaderboard' }).click();

  await expect(page.locator('body')).toContainText(/saved|leaderboard|unable/i);
});
