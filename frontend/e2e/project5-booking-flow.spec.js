import { test, expect } from '@playwright/test';

async function signIn(page, email) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in' }).click();
}

async function switchToManagement(page) {
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
}

test('Project 5 organiser profile, ticket type deletion (409 vs 204), booking history, and event bookings management', async ({ page }) => {
  // 1. Organiser sets up Organiser Profile & views Public Organiser Profile
  await signIn(page, 'e2e-organizer@example.com');
  await page.locator('.sidebar').getByRole('button', { name: 'Profile', exact: true }).click();
  await page.getByRole('button', { name: 'Organiser profile' }).click();
  await expect(page.getByRole('heading', { name: 'Organiser profile', exact: true })).toBeVisible();

  await page.getByLabel('Organisation name').fill('E2E Impact Organisers');
  await page.getByLabel('Tagline').fill('Verified local gatherings');
  await page.getByLabel('Contact email').fill('organiser@example.org');
  await page.getByRole('button', { name: 'Save organiser profile' }).click();
  await expect(page.getByText('Organiser profile saved.')).toBeVisible();

  await page.getByRole('button', { name: 'View public profile' }).click();
  await expect(page.getByRole('heading', { name: 'E2E Impact Organisers' })).toBeVisible();
  await expect(page.getByText('Verified local gatherings')).toBeVisible();
  await expect(page.getByText('E2E Community Meetup')).toBeVisible();

  // 2. Organiser creates an unused ticket type, deletes it (204), and sees 409 on a ticket type with tickets
  await switchToManagement(page);
  await page.getByRole('button', { name: 'Events', exact: true }).click();
  const meetupCard = page.locator('article.card').filter({ hasText: 'E2E Community Meetup' });
  await meetupCard.getByRole('button', { name: 'Configure', exact: true }).click();

  await page.getByRole('button', { name: '+ Add ticket type' }).click();
  const createTicketForm = page.locator('form').filter({ hasText: 'Create ticket type' });
  await createTicketForm.getByLabel('Name').fill('Early Bird Temp');
  await createTicketForm.getByLabel('Price (0 = Free)').fill('0');
  await createTicketForm.getByRole('button', { name: 'Create ticket type' }).click();
  await expect(page.getByText('Ticket type created.')).toBeVisible();
  await expect(page.getByText('Early Bird Temp')).toBeVisible();

  page.once('dialog', (dialog) => dialog.accept());
  const tempRow = page.locator('strong', { hasText: 'Early Bird Temp' }).locator('..');
  await tempRow.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('Ticket type "Early Bird Temp" deleted.')).toBeVisible();

  // Free admission already has a seeded peer ticket -> 409 Conflict
  page.once('dialog', (dialog) => dialog.accept());
  const freeRow = page.locator('strong', { hasText: 'Free admission' }).locator('..');
  await freeRow.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByText('Free admission')).toBeVisible();

  // Sign out organiser
  await page.locator('.account-menu summary').click();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 3. Participant reserves a free ticket and views /bookings history + order detail
  await signIn(page, 'e2e-participant@example.com');
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await page.getByRole('button', { name: 'View event' }).click();
  await page.getByRole('button', { name: 'Get ticket', exact: true }).first().click();
  await expect(page.getByText(/Ticket confirmed!/)).toBeVisible();

  await page.locator('.sidebar').getByRole('button', { name: 'My bookings', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My bookings' })).toBeVisible();
  await expect(page.getByText('E2E Community Meetup').first()).toBeVisible();
  await page.getByRole('button', { name: 'View details' }).first().click();
  await expect(page.getByRole('heading', { name: 'E2E Community Meetup' }).first()).toBeVisible();

  // Sign out participant
  await page.locator('.account-menu summary').click();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // 4. Organiser views /organiser/events/:eventId/bookings SQL aggregates and cancels free confirmed booking
  await signIn(page, 'e2e-organizer@example.com');
  await switchToManagement(page);
  await page.getByRole('button', { name: 'Events', exact: true }).click();
  await meetupCard.getByRole('button', { name: 'Bookings' }).click();
  await expect(page.getByRole('heading', { name: /Bookings/ })).toBeVisible();
  await expect(page.getByText('Total bookings')).toBeVisible();
  await expect(page.getByText('Total revenue')).toBeVisible();
  await expect(page.getByText('Average order')).toBeVisible();
  await expect(page.getByText('Order range (Min / Max)')).toBeVisible();
  await expect(page.getByText('e2e-participant@example.com').first()).toBeVisible();

  await page.getByRole('button', { name: 'Cancel' }).first().click();
  await expect(page.getByText(/updated to cancelled/)).toBeVisible();
});
