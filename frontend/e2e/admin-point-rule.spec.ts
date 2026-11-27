import { test, expect } from '@playwright/test';

test('administrator can persist a point rule mutation', async ({ page }) => { await page.goto('/'); await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-admin@example.com'); await page.getByLabel('Password', { exact: true }).fill('e2e-password-123'); await page.getByRole('button', { name: 'Sign in' }).click(); await page.getByRole('button', { name: 'Select workspace' }).first().click(); await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
await page.getByRole('button', { name: 'Settings', exact: true }).click();
await page.getByRole('button', { name: 'Point rules', exact: true }).click();
 await expect(page.getByRole('heading', { name: 'Point rules' })).toBeVisible();
 await page.getByLabel('Source type').selectOption('volunteer_activity');
 await page.getByLabel('Community award points').fill('17'); await page.getByRole('button', { name: 'Save point rule' }).click(); await expect(page.getByRole('status')).toContainText(/saved/i); await expect(page.locator('.card').filter({ hasText: 'volunteer activity — Community rule' })).toContainText('17 points'); });
