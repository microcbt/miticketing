import { test, expect } from '@playwright/test';

test('organizer verifies submitted task evidence through the browser', async ({ browser }) => {
  const participant = await browser.newContext();
  const participantPage = await participant.newPage();
  await participantPage.goto('/');
  await participantPage.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await participantPage.getByLabel('Email').fill('e2e-peer@example.com');
  await participantPage.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await participantPage.getByRole('button', { name: 'Sign in' }).click();
  await participantPage.getByRole('button', { name: 'Tasks', exact: true }).click();
  await participantPage.getByRole('button', { name: 'Submit evidence' }).click();
  await participantPage.getByRole('textbox', { name: /Evidence description/ }).fill('Browser-reviewed evidence.');
  await participantPage.getByRole('button', { name: 'Submit task' }).click();
  await expect(participantPage.getByText('Submitted for verification.')).toBeVisible();

  const organizer = await browser.newContext();
  const organizerPage = await organizer.newPage();
await organizerPage.goto('/');
await organizerPage.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await organizerPage.getByLabel('Email').fill('e2e-organizer@example.com');
await organizerPage.getByLabel('Password', { exact: true }).fill('e2e-password-123');
await organizerPage.getByRole('button', { name: 'Sign in' }).click();

// Switch to management workspace to access organizer navigation
await organizerPage.getByRole('button', { name: 'Select workspace' }).first().click();
await organizerPage.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();

await organizerPage.getByRole('button', { name: 'Tasks' }).click();

await expect(
  organizerPage.getByRole('heading', { name: 'Tasks', exact: true })
).toBeVisible();
await expect(
  organizerPage.getByRole('button', { name: 'Verification queue' })
).toBeVisible();

await organizerPage.getByRole('button', { name: 'View evidence' }).first().click();

await expect(
  organizerPage.getByText('Browser-reviewed evidence.')
).toBeVisible();

await organizerPage.getByRole('button', { name: 'Verify' }).first().click();

await expect(
  organizerPage.getByRole('status').filter({
    hasText: 'Task verified. The participant notification reports the actual award.' })
).toBeVisible();

await expect(
  organizerPage.getByRole('heading', {
    name: 'Queue is clear',
    exact: true })
).toBeVisible();

await participant.close();
await organizer.close();
});