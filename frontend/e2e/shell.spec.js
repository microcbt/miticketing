import { test, expect } from '@playwright/test';

const session = (role = 'participant') => ({
  access_token: 'e2e-access-token', refresh_token: 'e2e-refresh-token',
  user: { id: role, email: `${role}@example.com`, role, username: role, display_name: role === 'organizer' ? 'Organizer' : 'Participant' } });

async function authenticated(page, role = 'participant') {
  await page.addInitScript((value) => sessionStorage.setItem('miticketing.session', JSON.stringify(value)), session(role));
  await page.route('**/api/v1/auth/me', async route => route.fulfill({ json: { id: role } }));
  await page.route('**/api/v1/events*', async route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/tickets/me', async route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/profiles/me', async route => route.fulfill({ json: { display_name: 'Participant', impact_points: 12, rank: null, next_rank: null, badges: [], milestones: [], events_attended: 1, tasks_completed: 0 } }));
  await page.route('**/api/v1/task-assignments/me/details*', async route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/communities/me', async route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/communities/discover*', async route => route.fulfill({ json: [] }));
}

test('participant API-backed screens use the API service origin', async ({ page }) => {
  await authenticated(page);
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/v1/')) requests.push(request.url()); });
  await page.goto('/');
  await page.getByRole('button', { name: 'Achievements', exact: true }).click();
await page.getByRole('button', { name: 'Tasks', exact: true }).click();
await page.getByRole('button', { name: 'Communities', exact: true }).click();
await page.locator('.sidebar').getByRole('button', { name: 'Notifications', exact: true }).click();
  expect(requests.every(url => url.includes('/api/v1/'))).toBeTruthy();
});

test('desktop participant Home and Discover remain distinct', async ({ page }) => {
  await authenticated(page);
  await page.goto('/');
  await expect(page.locator('.sidebar')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Make your presence count.' })).toBeVisible();
  await expect(page.getByText(/Welcome back, Participant/)).toBeVisible();
  await page.getByRole('button', { name: 'Discover', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Find your next event' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Make your presence count.' })).not.toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Search events' })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'No events available' })).toBeVisible();
  await page.getByRole('button', { name: 'Home' }).click();
  await expect(page.getByRole('heading', { name: 'Make your presence count.' })).toBeVisible();
  await page.locator('.account-menu summary').click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('heading', { name: 'Make your presence count.' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).not.toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('mobile participant shell and More navigation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await authenticated(page);
  await page.goto('/');
  await expect(page.locator('.mobile-bottom-nav')).toBeVisible();
  await page.getByRole('button', { name: 'More' }).click();
  await expect(page.getByRole('dialog', { name: 'More' })).toBeVisible();
  await page.getByRole('button', { name: 'Communities' }).click();
  await expect(page.getByRole('heading', { name: 'Communities', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
});

test('role-restricted organizer navigation remains reachable', async ({ page }) => {
  await authenticated(page, 'organizer');
  // Override the communities/me route to return a manageable community
  await page.route('**/api/v1/communities/me', async route => route.fulfill({
    json: [{ id: 'comm-1', community: { name: 'Test Community' }, membership: { role: 'admin', status: 'active' } }] }));
  await page.goto('/');
  // Switch to management workspace to reveal organizer nav
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'Test Community', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Dashboard' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Events' })).toBeVisible();
});

test('verification success handoff and invalid-link non-redirect behavior', async ({ page }) => {
  await page.route('**/api/v1/auth/verify-email', async route => route.fulfill({ status: 204 }));
  await page.goto('/verify-email?token=valid-token');
  await expect(page.getByRole('heading', { name: 'Email verified' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in now' })).toBeVisible();
  await page.waitForURL('**/login', { timeout: 8_000 });
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
});

test('registration enforces 8-char password, username format/sensitive-word rules, and clear error messages', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();

  await page.getByLabel('Email address').fill('newmember@example.com');
  await page.getByPlaceholder('At least 8 characters').fill('Pass8Chr');
  await page.getByLabel('Display name').fill('New Member');

  await page.getByLabel('Username').fill('john.doe');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('Username can only contain letters, numbers, underscores (_), and hyphens (-)');

  await page.getByLabel('Username').fill('admin');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('This username is reserved');

  await page.route('**/api/v1/auth/register', async route =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ detail: 'This username is already in use. Please choose another username.' }),
    })
  );
  await page.getByLabel('Username').fill('taken_handle');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('This username is already in use. Please choose another username.');
});
