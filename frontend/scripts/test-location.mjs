import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { locationErrorMessage } from '../src/location.js';

assert.match(locationErrorMessage({ code: 1 }), /permission.*denied/i);
assert.match(locationErrorMessage({ code: 2 }), /unavailable/i);
assert.match(locationErrorMessage({ code: 3 }), /timed out/i);
assert.match(locationErrorMessage({ code: 99 }), /could not be verified/i);

const app = await readFile(new URL('../src/Attendance.jsx', import.meta.url), 'utf8');
assert.match(app, /Location is requested only for GPS-verified events/);
assert.match(app, /currentPosition\(/);
assert.match(app, /targetAccuracy: settings.geofence_max_accuracy_meters/);

const config = await readFile(new URL('../src/OrganizerAttendanceConfig.jsx', import.meta.url), 'utf8');
const picker = await readFile(new URL('../src/MapboxVenuePicker.jsx', import.meta.url), 'utf8');
const ticket = await readFile(new URL('../src/TicketDetail.jsx', import.meta.url), 'utf8');
const operations = await readFile(new URL('../src/OrganizerAttendanceOperations.jsx', import.meta.url), 'utf8');
const api = await readFile(new URL('../src/api.js', import.meta.url), 'utf8');
assert.match(config, /Allowed distance from venue/);
assert.match(config, /Maximum device accuracy for automatic verification/);
assert.match(config, /MapboxVenuePicker/);
assert.match(picker, /VITE_MAPBOX_ACCESS_TOKEN/);
assert.match(picker, /draggable: true/);
assert.match(picker, /instance\.on\('click'/);
assert.match(ticket, /My Space → Attendance/);
assert.match(ticket, /pending_review/);
assert.match(operations, /organizer-review/);
assert.match(operations, /item\.attendance_status === 'rejected' \? 'Reconsider and verify' : 'Verify'/);
assert.match(operations, />Reject</);
assert.match(api, /body\?\.error\?\.message/);

console.log('Location permission and fallback handling passed');
