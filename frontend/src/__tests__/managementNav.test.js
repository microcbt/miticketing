import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  adminOnlyNavIds,
  isCommunityAdmin,
  isPlatformOfficerRole,
  managementNav,
  managementNavItems,
  organizerNavIds,
  permittedManagementView,
} from '../managementNav.js';
import { memberSearchRequest, MIN_SEARCH_LENGTH } from '../memberSearch.js';

const ids = (items) => items.map((item) => item.id);

describe('managementNav — Organizer view', () => {
  it('offers operational destinations and not one governance destination', () => {
    const nav = ids(managementNav('organizer', false));
    assert.ok(nav.includes('organizer-events'));
    assert.ok(nav.includes('organizer-tasks'));
    assert.ok(nav.includes('organizer-members'));
    assert.ok(nav.includes('organizer-review'));
    assert.ok(nav.includes('organizer-attendance'));
    assert.ok(nav.includes('organizer-redemption'));
    for (const governance of adminOnlyNavIds) assert.ok(!nav.includes(governance));
    assert.ok(!nav.includes('organizer-opportunities'));
    assert.ok(!nav.includes('platform-admin'));
    assert.deepEqual([...nav].sort(), [...organizerNavIds].sort());
  });
});

describe('managementNav — community Admin view', () => {
  it('adds community governance on top of the operational destinations', () => {
    const nav = ids(managementNav('admin', false));
    for (const governance of adminOnlyNavIds) assert.ok(nav.includes(governance));
    for (const operational of organizerNavIds) assert.ok(nav.includes(operational));
    assert.equal(nav.length, managementNavItems.length);
    assert.ok(!nav.includes('platform-admin'));
  });

  it('keeps platform administration separate and adds it only for a Super Admin', () => {
    assert.ok(ids(managementNav('admin', true)).includes('platform-admin'));
    assert.ok(ids(managementNav('organizer', true)).includes('platform-admin'));
    assert.ok(!ids(managementNav('organizer', true)).includes('admin-audit'));
  });

  it('treats Ops Admin as a platform officer without granting Super Admin authority', () => {
    assert.equal(isPlatformOfficerRole('ops_admin'), true);
    assert.equal(isPlatformOfficerRole('super_admin'), true);
    assert.equal(isPlatformOfficerRole('participant'), false);
    assert.ok(ids(managementNav('member', true)).includes('platform-admin'));
    assert.deepEqual(managementNav('member', false), []);
  });
});

describe('managementNav — the selected community membership role decides', () => {
  it('gives a plain member no management destinations at all', () => {
    assert.deepEqual(managementNav('member', false), []);
    assert.deepEqual(managementNav(undefined, false), []);
    assert.equal(isCommunityAdmin(undefined), false);
  });

  it('partitions the catalogue: no destination is both governance and operational', () => {
    const overlap = organizerNavIds.filter((id) => adminOnlyNavIds.includes(id));
    assert.deepEqual(overlap, []);
    assert.equal(organizerNavIds.length + adminOnlyNavIds.length, managementNavItems.length);
  });
});

describe('member lookup — constrained search, never the directory', () => {
  it('refuses a query shorter than two characters, like the backend does', () => {
    const short = memberSearchRequest('community-1', ' a ');
    assert.equal(short.ok, false);
    assert.deepEqual(memberSearchRequest('community-1', ''), {
      ok: false,
      reason: `Enter at least ${MIN_SEARCH_LENGTH} characters to search.`,
    });
  });

  it('requires a community and always targets the query-bound search route', () => {
    assert.equal(memberSearchRequest(undefined, 'ada@example.com').ok, false);
    const request = memberSearchRequest('community-1', '  ada@example.com  ');
    assert.deepEqual(request, { ok: true, path: 'communities/community-1/members/search?q=ada%40example.com' });
    if (!request.ok) throw new Error('expected a search request');
    assert.equal(request.path.startsWith('communities/community-1/members/search?q='), true);
    assert.notEqual(request.path, 'communities/community-1/members');
    const wildcard = memberSearchRequest('community-1', '%%');
    assert.equal(wildcard.ok && wildcard.path, 'communities/community-1/members/search?q=%25%25');
  });
});

describe('permittedManagementView — a stale or hand-set view resolves to a permitted one', () => {
  it('leaves a destination the current role is offered untouched', () => {
    const organizer = managementNav('organizer', false);
    assert.equal(permittedManagementView('organizer-tasks', organizer), 'organizer-tasks');
    const admin = managementNav('admin', false);
    assert.equal(permittedManagementView('admin-audit', admin), 'admin-audit');
  });

  it('refuses every governance destination to an Organizer and falls back to the first item', () => {
    const organizer = managementNav('organizer', false);
    for (const governance of adminOnlyNavIds) {
      const resolved = permittedManagementView(governance, organizer);
      assert.equal(resolved, 'organizer-dashboard');
      assert.ok(!adminOnlyNavIds.includes(resolved));
    }
    assert.equal(permittedManagementView('organizer-opportunities', organizer), 'organizer-dashboard');
    assert.equal(permittedManagementView('platform-admin', organizer), 'organizer-dashboard');
  });

  it('drops a Super Admin back to the Organizer view of a community they only organize', () => {
    const superAdminOrganizer = managementNav('organizer', true);
    assert.ok(superAdminOrganizer.map((item) => item.id).includes('platform-admin'));
    assert.equal(permittedManagementView('admin-rules', superAdminOrganizer), 'organizer-dashboard');
    assert.equal(permittedManagementView('platform-admin', superAdminOrganizer), 'platform-admin');
  });

  it('lets a demoted Admin keep working on the Organizer surface instead of a blank page', () => {
    const afterDemotion = managementNav('organizer', false);
    assert.equal(permittedManagementView('admin-analytics', afterDemotion), 'organizer-dashboard');
  });

  it('has nowhere to send a role with no management destinations', () => {
    assert.equal(permittedManagementView('admin-audit', managementNav('member', false)), undefined);
    assert.equal(permittedManagementView('admin-audit', managementNav(undefined, false)), undefined);
  });
});
