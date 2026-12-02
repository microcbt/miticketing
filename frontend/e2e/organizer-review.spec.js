import { test, expect } from '@playwright/test';

test('organizer can open attendance review queue', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-organizer@example.com');
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Switch to management workspace to access organizer navigation
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
  await page.getByRole('button', { name: 'Attendance review' }).click();
  await page.getByLabel('Event').selectOption({ label: 'E2E Community Meetup' });
  await expect(page.getByRole('heading', { name: 'Attendance review' })).toBeVisible();
 await expect(
  page.getByRole('heading', { name: 'No flagged attendance', exact: true })
).toBeVisible();
});
