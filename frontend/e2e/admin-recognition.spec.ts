import { test, expect, type Page } from '@playwright/test';

async function signIn(page: Page, email: string) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign in / Create account', exact: true }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('e2e-password-123');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Select workspace' }).first()).toBeVisible();
}

async function recognition(page: Page) {
  await page.getByRole('button', { name: 'Select workspace' }).first().click();
  await page.getByRole('complementary', { name: 'Workspace navigation' }).getByRole('option', { name: 'E2E Community', exact: true }).click();
  await page.getByRole('button', { name: 'Impact', exact: true }).click();
  await page.getByRole('button', { name: 'Recognition', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Recognition', exact: true })).toBeVisible();
}

test('administrator persists all recognition configuration types and participant is denied', async ({ browser }) => {
  test.setTimeout(60_000); // Four writes, reload verification and a second authenticated account.
  const admin = await browser.newPage();
  await signIn(admin, 'e2e-admin@example.com');
  await recognition(admin);
  const definitions = [
    { section: 'Achievement Rules', name: 'E2E Achievement', slug: 'e2e-achievement' },
    { section: 'Badges', name: 'E2E Badge', slug: 'e2e-badge' },
    { section: 'Milestones', name: 'E2E Milestone', slug: 'e2e-milestone' },
    { section: 'Ranks', name: 'E2E Rank', slug: 'e2e-rank' },
  ];
  for (const definition of definitions) {
    await admin.getByRole('navigation', { name: 'Recognition sections' }).getByRole('button', { name: definition.section, exact: true }).click();
    await admin.getByRole('button', { name: 'Create definition', exact: true }).click();
    const form = admin.getByRole('form', { name: 'Create recognition definition' });
    await form.getByLabel('Name', { exact: true }).fill(definition.name);
    await expect(form.getByLabel('Short identifier')).toHaveValue(definition.slug);
    await form.getByRole('combobox', { name: 'Metric', exact: true }).selectOption('attendance_count');
    await form.getByLabel('Value', { exact: true }).fill('2');
    if (definition.section === 'Ranks') {
      await form.getByLabel('Minimum Impact Points').fill('100');
      await form.getByLabel('Display order').fill('10');
    } else {
      await form.getByLabel('Reward Impact Points').fill('2');
    }
    await form.getByRole('button', { name: 'Save definition', exact: true }).click();
    await expect(admin.getByRole('heading', { name: definition.name, exact: true })).toBeVisible();
  }
  const token = await admin.evaluate(() => JSON.parse(sessionStorage.getItem('tickvendor.session') || '{}').access_token);
  const memberships = await (await admin.request.get('http://127.0.0.1:8000/api/v1/communities/me', { headers: { Authorization: `Bearer ${token}` } })).json();
  const community = memberships.find((item: { community: { name: string } }) => item.community.name === 'E2E Community');
  expect(community).toBeTruthy();
  const communityId = community.id;
  await admin.reload();
  await recognition(admin);
  for (const definition of definitions) {
    await admin.getByRole('navigation', { name: 'Recognition sections' }).getByRole('button', { name: definition.section, exact: true }).click();
    await expect(admin.getByRole('heading', { name: definition.name, exact: true })).toBeVisible();
  }
  const participant = await browser.newPage();
  await signIn(participant, 'e2e-participant@example.com');
  await expect(participant.getByRole('button', { name: 'Recognition', exact: true })).toHaveCount(0);
  const participantToken = await participant.evaluate(() => JSON.parse(sessionStorage.getItem('tickvendor.session') || '{}').access_token);
  const denied = await participant.request.get(`http://127.0.0.1:8000/api/v1/admin/communities/${communityId}/ranks`, { headers: { Authorization: `Bearer ${participantToken}` } });
  expect(denied.status()).toBe(403);
  await admin.close();
  await participant.close();
});
