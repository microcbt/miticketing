import { test, expect } from '@playwright/test';

async function switchToManagement(page) {
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
}

test('organizer can open the real event-management list', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-organizer@example.com');
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await switchToManagement(page);
  await page.getByRole('button', { name: 'Events' }).click();
  await expect(page.getByRole('heading', { name: 'Events' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'E2E Community Meetup' })).toBeVisible();
  await expect(page.getByText('published', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '+ Create event', exact: true }).click();

  await page.getByLabel('Title').fill('Organizer-created event');
  await page.getByLabel('Description').fill('A real event created through the organizer interface.');
  await page.getByLabel('Start').fill('2026-12-10T10:00');
  await page.getByLabel('End').fill('2026-12-10T12:00');
  await page.getByLabel('Venue name').fill('E2E Community Centre');
  await page.getByLabel('Venue address').fill('123 Test Street');
  await page.getByLabel('City').fill('Enugu');
  await page.getByLabel('State / FCT').selectOption('Enugu');
  await page.getByLabel('LGA / Area council').selectOption('Enugu North');

  await page.getByRole('button', { name: 'Create event' }).click();
 await expect(
  page.getByText('Event "Organizer-created event" created.', { exact: true })
).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Organizer-created event' })).toBeVisible();
});

test('organizer can open attendance configuration for an owned event', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click(); await page.getByLabel('Email').fill('e2e-organizer@example.com');
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await switchToManagement(page);
  await page.getByRole('button', { name: 'Events' }).click();
  await page.getByRole('button', { name: 'Configure', exact: true }).first().click();
  await expect(page.getByRole('heading', { name: 'Attendance configuration' })).toBeVisible();
  await page.getByRole('button', { name: 'Save attendance settings' }).click();
  await expect(page.getByText('Attendance configuration saved.')).toBeVisible();

  // Organiser can create a ticket type whose sales closed in the past and extend sales
  await page.getByRole('button', { name: '+ Add ticket type' }).click();
  const createTicketForm = page.locator('form').filter({ hasText: 'Create ticket type' });
  await createTicketForm.getByLabel('Name').fill('VIP Closed Tier');
  await createTicketForm.getByLabel('Price (0 = Free)').fill('5000');
  await createTicketForm.getByLabel('Sales open (optional)').fill('2025-01-01T08:00');
  await createTicketForm.getByLabel('Sales close (optional)').fill('2025-01-02T22:00');
  await createTicketForm.getByRole('button', { name: 'Create ticket type' }).click();
  await expect(page.getByText('Ticket type created.')).toBeVisible();

  const vipRow = page.locator('strong', { hasText: 'VIP Closed Tier' }).locator('..');
  await expect(vipRow.getByText('Sales ended')).toBeVisible();
  await vipRow.getByRole('button', { name: 'Extend sales' }).click();

  const extendForm = page.locator('[data-extend-sales-editor]');
  await extendForm.getByRole('button', { name: '+7 days' }).click();
  await extendForm.getByRole('button', { name: 'Save extended date' }).click();
  await expect(page.getByText(/Sales extended for "VIP Closed Tier"/)).toBeVisible();
  await expect(vipRow.getByText('Sales ended')).not.toBeVisible();
});
