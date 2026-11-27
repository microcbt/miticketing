import { test, expect, type Page } from '@playwright/test';

async function openCommunity(page: Page, email: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
  await page.getByRole('button', { name: 'Dashboard', exact: true }).click();
  await page.getByText('Review contributions and activities', { exact: true }).click();
}

test('only Super Admin can create and adjust a project contribution cap', async ({ page, browser }) => {
  await openCommunity(page, 'e2e-admin@example.com');
  await page.getByLabel('Project/cycle name', { exact: true }).fill('QA contribution project');
  await page.getByLabel('Points cap per participant', { exact: true }).fill('5');
  await page.getByRole('button', { name: 'Save cycle', exact: true }).click();
  await expect(page.getByText('QA contribution project: 5 points maximum per participant', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Adjust cycle', exact: true }).click();
  await page.getByLabel('Points cap per participant', { exact: true }).fill('10');
  await page.getByRole('button', { name: 'Save cycle', exact: true }).click();
  await expect(page.getByText('QA contribution project: 10 points maximum per participant', { exact: false })).toBeVisible();

  const organizer = await browser.newPage();
  await openCommunity(organizer, 'e2e-organizer@example.com');
  await expect(organizer.getByText('QA contribution project: 10 points maximum per participant', { exact: false })).toBeVisible();
  await expect(organizer.getByRole('button', { name: 'Adjust cycle', exact: true })).toHaveCount(0);
  await expect(organizer.getByRole('button', { name: 'Save cycle', exact: true })).toHaveCount(0);
  await organizer.close();
});
