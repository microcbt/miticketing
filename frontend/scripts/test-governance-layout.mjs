import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
test('community lifecycle exposes join/request/invitation/withdraw/leave without admin escalation', () => {
  const source = read('CommunityLifecycle.jsx');
  for (const text of ['Join Community', 'Request to Join', 'Accept invitation', 'Decline invitation', 'Withdraw request', 'Leave Community', 'Invitations', 'Pending Requests', 'Past Memberships', 'miticketing-memberships-changed']) assert.ok(source.includes(text), text);
  assert.doesNotMatch(source, /role: ['"]admin['"]/);
  assert.match(source, /membership_access === 'open'/);
  assert.match(source, /membership\/\$\{action\}/);
});
test('ordinary member management never offers Admin role or admin-row mutations', () => {
  const source = read('OrganizerMembers.jsx');
  assert.doesNotMatch(source, /<option value="admin"/);
  assert.match(source, /member.role !== 'admin'/);
  assert.match(source, /member.user_id !== viewerId/);
  for (const text of ['Approve request', 'Reject request', 'GovernanceConfirm', 'reason', 'suspended', 'CommunityAccessEditor']) assert.ok(source.includes(text), text);
  assert.doesNotMatch(source, /updateStatus\(member, 'inactive'\)/);
});
test('platform workflow includes inspection, administrator assignment and moderation with reasons', () => {
  const source = read('PlatformGovernance.jsx');
  for (const text of ['Assign Community Admin', 'Content Moderation', 'Moderation History', 'Platform governance access required', 'role_changed', 'administrators', 'moderation', 'reason', 'GovernanceConfirm', 'Find creator', 'Created after', 'Created before', 'Platform Staff']) assert.ok(source.includes(text), text);
  assert.match(source, /isPlatformOfficerRole\(userRole\)/);
  assert.match(source, /isSuperAdmin && section === 'categories'/);
  assert.match(source, /view|section/);
  assert.match(source, /className="inline-search-field"/);
  assert.match(source, /<option key=\{value\} value=\{value\}>\{value\.replaceAll\('_', ' '\)\}<\/option>/);
  assert.match(source, /<div className="form-actions"><button disabled=\{loading\}>Search<\/button><\/div>/);
  assert.match(read('management.css'), /\.inline-search-field/);
  const promo = read('PromotionManager.jsx');
  assert.match(promo, /className="inline-search-field"/);
  assert.match(promo, /Starts at \(local time\)/);
  assert.match(promo, /Ends at \(local time\)/);
  const ceilings = read('PlatformPointCeilings.jsx');
  assert.match(ceilings, /className="definition-list"/);
  assert.match(ceilings, /className="form-actions"/);
  const staff = read('PlatformStaff.jsx');
  assert.match(staff, /className="inline-search-field"/);
  assert.match(staff, /className="form-row"/);
  assert.match(source, /selected\.submitted_by\.id === currentUserId && !isSuperAdmin/);
  assert.match(source, /isSuperAdmin \|\| selected\.submitted_by\?\.role !== 'super_admin'/);
  assert.doesNotMatch(source, /window.confirm|alert\(/);
});
test('community creation separates reviewed applications from organization-scoped expansion', () => {
  const lifecycle = read('CommunityLifecycle.jsx');
  const creation = read('CreateCommunity.jsx');
  const platform = read('PlatformGovernance.jsx');
  for (const text of ['Create or apply for community', 'Save server draft', 'Submit for Platform review', 'pending_review', 'organization_id', 'Platform review']) assert.ok(`${lifecycle}${creation}`.includes(text), text);
  for (const text of ['Review application', 'Approve application', 'Reject application', 'initial_admin_user_id', 'verified initial Community Admin']) assert.ok(platform.includes(text), text);
  assert.match(platform, /\['pending_review',\s*'rejected'\]\.includes\(selected\.lifecycle_status\)/);
});
test('confirmation uses native modal focus, Escape, reason validation and restoration', () => {
  const source = read('GovernanceConfirm.jsx');
  for (const text of ['showModal()', 'previous?.focus()', 'onCancel', 'aria-labelledby', 'minLength={3}', 'reason.trim().length < 3', 'onConfirm']) assert.ok(source.includes(text), text);
  assert.match(read('management.css'), /governance-dialog.*max-height: calc\(100dvh/);
});
test('archives are server-backed, typed and separated from QR/domain state', () => {
  const source = read('PersonalHistory.jsx');
  for (const text of ['me/archive', 'me/personal-items', 'Restore to My Space', 'Archive changes only your personal view', 'item_type', 'History', 'Archived', 'My Registrations']) assert.ok(source.includes(text), text);
  assert.match(read('main.jsx'), /archiveItem\(token, 'ticket'/);
  assert.match(read('main.jsx'), /<TicketQr ticket=\{ticket\}/);
  assert.match(read('Tasks.jsx'), /archive.ids.has\(assignment.id\)/);
  assert.match(read('Notifications.jsx'), /!archive.ids.has\(item.id\)/);
  assert.match(read('Opportunities.jsx'), /kind="opportunity"/);
  assert.doesNotMatch(source, /method: 'DELETE'.*(payments|attendance|tickets)/);
});
test('access policy and public discoverability are independent controls', () => {
  const source = read('CommunityAccessEditor.jsx');
  for (const text of ['value="open"', 'value="approval_required"', 'value="invite_only"', 'Publicly discoverable', 'membership_access: access', 'is_public: visible']) assert.ok(source.includes(text), text);
});
