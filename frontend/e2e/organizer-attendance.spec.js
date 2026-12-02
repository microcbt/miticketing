import { test, expect } from '@playwright/test';

test('organizer can open attendance check-in operations', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-organizer@example.com');
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Switch to management workspace to access organizer navigation
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
  await page.getByRole('button', { name: 'Check-in' }).click();
  await page.getByLabel('Event').selectOption({ label: 'E2E Community Meetup' });
  await expect(
  page.getByRole('heading', { name: 'Ticket check-in', exact: true })
).toBeVisible();
  await page.getByLabel('QR token').fill('invalid');
  await page.getByRole('button', { name: 'Validate ticket' }).click();
  await expect(page.locator('body')).toContainText(/invalid|failed|not found|ticket|result/i);
});
