import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = name => readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
const screens = ['AdminLeaderboards', 'AdminPointRules', 'AdminContributionBands', 'AdminNotificationRules', 'AdminAuditLogs', 'AdminImpactAdjustment', 'AdminAnalytics', 'OrganizerDashboard', 'OrganizerAttendanceOperations', 'OrganizerAttendanceReview', 'OrganizerAttendanceConfig', 'OrganizerMembers', 'OrganizerTaskQueue', 'OrganizerOpportunities'];

for (const screen of screens) {
  test(`${screen}: management overflow boundary and scoped styles`, () => {
    const source = read(`${screen}.jsx`);
    assert.match(source, /import '\.\/management\.css'/);
    assert.match(source, /className="[^"]*management-screen/);
    assert.doesNotMatch(source, /gridTemplateColumns: 'minmax\(0,1fr\) minmax\(0,320px\)'/);
    assert.doesNotMatch(source, /style=\{\{ width: '(16|18)rem' \}\}/);
  });
}

test('check-in uses the shared stacking aside contract', () => {
  assert.match(read('OrganizerAttendanceOperations.jsx'), /className="content-with-aside"/);
});

for (const [screen, labels] of [['OrganizerMembers', ['Member', 'Role', 'Status', 'Joined', 'Actions']], ['OrganizerAttendanceOperations', ['Participant', 'Ticket', 'Attendance', 'Verification']]]) {
  test(`${screen}: table retains labels and mobile card semantics`, () => {
    const source = read(`${screen}.jsx`);
    assert.match(source, /className="[^"]*management-table/);
    assert.match(source, /<caption/);
    for (const label of labels) assert.ok(source.includes(`data-label="${label}"`), `Missing ${label} cell label`);
  });
}

test('responsive management CSS stacks cards without clipping controls', () => {
  const css = read('management.css');
  assert.match(css, /min-width:\s*0/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /@media\s*\(max-width:\s*650px\)/);
  assert.match(css, /content:\s*attr\(data-label\)/);
  assert.match(css, /overflow-x:\s*auto/);
  assert.match(css, /minmax\(min\(100%,\s*12rem\),\s*1fr\)/);
});

test('scanner retains camera, hardware/manual and server validation paths', () => {
  const source = read('OrganizerAttendanceOperations.jsx');
  for (const marker of ['BarcodeDetector', 'getUserMedia', 'detector.detect(video)', 'acceptingScanRef', 'detectingRef', 'activeStream.getTracks()', 'window.clearInterval(timer)', 'qr_token: value', 'await validateToken(qr)', 'void validateToken(scanResult.rawValue)', 'await loadRoster()', 'hardware scanner', 'events/${eventId}/attendance/roster', 'events/${eventId}/tickets/validate']) assert.ok(source.includes(marker), marker);
});

test('attendance enabled methods remain separate from required methods', () => {
  const source = read('OrganizerAttendanceConfig.jsx');

  for (const marker of ['qr_attendance_enabled', 'geofence_enabled', 'organizer_verification_enabled', 'peer_confirmation_enabled']) {
    assert.ok(source.includes(marker), marker);
  }
  assert.match(source, /required_verification_methods\s*:\s*\[\]/);

  assert.match(source, /disabled=\{!enabled\}/);
  assert.match(source, /toggleRequired\(method\)/);
  assert.match(source, /required_verification_methods\.includes\(method\)/);

  assert.match(source, /!enabled && method[\s\S]{0,120}current\.required_verification_methods\.filter\(item => item !== method\)/);

  assert.match(source, /JSON\.stringify\(\{\s*\.\.\.config\b/);
  assert.match(source, /latitude:\s*config\.latitude === '' \? null : config\.latitude/);
  assert.match(source, /longitude:\s*config\.longitude === '' \? null : config\.longitude/);

  assert.doesNotMatch(source, /description="Require participants to be within/);
});

test('participant self check-in, self checkout and the checkout window are configurable', () => {
  const source = read('OrganizerAttendanceConfig.jsx');

  assert.match(source, /self_check_in_enabled: false/);
  assert.match(source, /self_checkout_enabled: false/);
  assert.match(source, /checkout_opens_at: null/);
  assert.match(source, /checkout_opens_at: toCheckoutInput\(loaded\.checkout_opens_at\)/);

  assert.match(source, /label="Allow participant self check-in"/);
  assert.match(source, /field="self_check_in_enabled"/);
  assert.match(source, /label="Allow participant self checkout"/);
  assert.match(source, /field="self_checkout_enabled"/);
  assert.match(source, /checkout_opens_at: toCheckoutInstant\(config\.checkout_opens_at\)/);

  assert.match(source, /label="Allow participant self checkout"[\s\S]{0,200}disabled=\{!config\.self_check_in_enabled\}/);
  assert.match(source, /config\.self_checkout_enabled && \([\s\S]{0,300}type="datetime-local"/);

  assert.match(source, /label="GPS \/ geofence verification" field="geofence_enabled"/);
});

test('self service toggles and the checkout window follow the rules the API enforces', async () => {
  const { resolveSelfServiceToggle, toCheckoutInput, toCheckoutInstant } = await import('../src/attendanceConfigForm.js');

  const off = { self_check_in_enabled: false, self_checkout_enabled: false, checkout_opens_at: null };
  const on = { self_check_in_enabled: true, self_checkout_enabled: true, checkout_opens_at: '2026-09-18T10:00' };

  assert.deepEqual(resolveSelfServiceToggle(off, 'self_checkout_enabled', true), off);
  assert.deepEqual(resolveSelfServiceToggle(on, 'self_check_in_enabled', false), off);
  assert.deepEqual(resolveSelfServiceToggle(off, 'self_check_in_enabled', true), { ...off, self_check_in_enabled: true });

  assert.deepEqual(resolveSelfServiceToggle(on, 'self_checkout_enabled', false), { ...on, self_checkout_enabled: false, checkout_opens_at: null });
  assert.deepEqual(resolveSelfServiceToggle({ ...on, self_checkout_enabled: false }, 'self_checkout_enabled', true), on);
  assert.deepEqual(resolveSelfServiceToggle(off, 'self_checkout_enabled', false), off);

  assert.equal(toCheckoutInstant(''), null);
  assert.equal(toCheckoutInstant(null), null);
  assert.equal(toCheckoutInstant('not a date'), null);

  const stored = toCheckoutInstant('2026-09-18T10:00');
  assert.equal(new Date(stored).getTime(), new Date('2026-09-18T10:00').getTime());
  assert.equal(toCheckoutInput(stored), '2026-09-18T10:00');
  assert.equal(toCheckoutInput(null), '');
  assert.equal(toCheckoutInput('not a date'), '');
});

test('participant asides stack and wallet keeps a full-width mobile column', () => {
  for (const screen of ['Attendance', 'ProfileEditor', 'Opportunities']) {
    assert.match(read(`${screen}.jsx`), /className="content-with-aside"/);
    assert.doesNotMatch(read(`${screen}.jsx`), /gridTemplateColumns:.*(?:280|300|320)px/);
  }
  assert.match(read('management.css'), /max-width: 1024px.*content-with-aside.*minmax\(0, 1fr\)/);
  assert.match(read('management.css'), /ticket-wallet \{ grid-template-columns: minmax\(0, 1fr\)/);
});

test('recognition uses focused sections and exact condition contracts', () => {
  const source = read('AdminRecognition.jsx');
  for (const marker of ['section-tabs', 'editor &&', 'Advanced configuration', 'serializeRequirements(section, conditions)', 'validateRequirements(section, value)', 'nameRef.current?.focus()', "event.key === 'Escape'"]) assert.ok(source.includes(marker), marker);
  assert.doesNotMatch(source, /communities\/me/);
});

test('recognition serializer and advanced validation match backend contracts', async () => {
  const { serializeRequirements, validateRequirements } = await import('../src/recognitionForm.js');
  const conditions = [{ metric: 'attendance_count', operator: '>=', threshold: 1 }];
  const leaf = { metric: 'attendance_count', operator: '>=', value: 1 };
  for (const section of ['achievement-rules', 'badges']) {
    assert.deepEqual(serializeRequirements(section, conditions), leaf);
    assert.deepEqual(serializeRequirements(section, [...conditions, ...conditions]), { operator: 'AND', conditions: [leaf, leaf] });
    assert.doesNotThrow(() => validateRequirements(section, leaf));
    assert.doesNotThrow(() => validateRequirements(section, { operator: 'OR', conditions: [leaf] }));
    assert.throws(() => validateRequirements(section, conditions[0]));
    assert.throws(() => validateRequirements(section, { ...leaf, metric: 'invented_metric' }));
  }
  assert.deepEqual(serializeRequirements('milestones', conditions), conditions);
  assert.deepEqual(serializeRequirements('ranks', conditions), [{ requirement_type: 'attendance_count', threshold: 1 }]);
  assert.doesNotThrow(() => validateRequirements('ranks', []));
  assert.throws(() => validateRequirements('milestones', []));
  assert.throws(() => validateRequirements('ranks', [{ requirement_type: 'badge', threshold: 1 }]));
  assert.throws(() => validateRequirements('milestones', [{ ...conditions[0], threshold: -1 }]));
});

test('workspace changes remount forms and attendance requires explicit scoped event', () => {
  assert.match(read('main.jsx'), /key=\{`\$\{workspace\}:\$\{selectedCommunityId\}`\}/);
  assert.doesNotMatch(read('main.jsx'), /eventId=\{events\[0\]/);
  assert.match(read('ManagedEventSelector.jsx'), /item.community_id === communityId/);
  assert.match(read('ManagedEventSelector.jsx'), /Select an event/);
});

test('media uses authenticated multipart and rejects browser-incompatible identities', () => {
  for (const marker of ['FormData', 'apiFetchAuth', "method: 'DELETE'"]) assert.ok(read('EventCoverEditor.jsx').includes(marker), marker);
  assert.match(read('EventCover.jsx'), /https\?/);
  assert.match(read('main.jsx'), /<EventCover/);
  assert.match(read('OrganizerEvents.jsx'), /<EventCoverEditor/);
});

test('sponsored slots are absent from critical journeys and empty without campaigns', () => {
  for (const screen of ['Attendance', 'OrganizerAttendanceOperations', 'PaymentReturn', 'PlatformAdmin']) assert.doesNotMatch(read(`${screen}.jsx`), /SponsoredPlacement/);
  for (const screen of ['HomeDashboard', 'Opportunities', 'main']) assert.match(read(`${screen}.jsx`), /SponsoredPlacement/);
  assert.match(read('SponsoredPlacement.jsx'), /return null/);
  assert.match(read('EventSupport.jsx'), /return null/);
});
