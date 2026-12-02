import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { hashPassword } from '../src/utils/crypto.js';
import { addDays, addHours } from '../src/utils/datetime.js';
import {
  seedBusinessConfiguration,
  seedCommunityRecognition,
} from '../src/services/recognition.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

export async function seedE2e() {
  const expectedDbPath = path.resolve(repoRoot, '.tmp-e2e.db');
  const dbUrl = process.env.E2E_DATABASE_URL || `sqlite:///${expectedDbPath}`;
  if (!dbUrl.startsWith('sqlite:///')) {
    throw new Error('Browser seeding is restricted to the isolated repository .tmp-e2e.db');
  }
  const resolvedDbPath = path.resolve(dbUrl.slice('sqlite:///'.length));
  if (resolvedDbPath !== expectedDbPath) {
    throw new Error('Browser seeding is restricted to the isolated repository .tmp-e2e.db');
  }

  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${resolvedDbPath}${suffix}`, { force: true });
  }

  const config = loadEnv({
    DATABASE_URL: dbUrl,
    DB_CLIENT: 'sqlite',
    ENVIRONMENT: 'test',
    PAYMENT_PROVIDER: 'test',
    EMAIL_PROVIDER: 'memory',
  });
  const db = createDatabase(config);

  try {
    await db.applySchema({ seed: false });
    await db.transaction(async (conn) => {
      await seedBusinessConfiguration(conn);

      const now = new Date();
      const passwordHash = await hashPassword('e2e-password-123', 12);

      const users = {};
      const userSpecs = [
        ['e2e-participant@example.com', 'e2e-participant', 'participant', 'E2E Participant'],
        ['e2e-organizer@example.com', 'e2e-organizer', 'participant', 'E2E Organizer'],
        ['e2e-peer@example.com', 'e2e-peer', 'participant', 'E2E Peer'],
        ['e2e-admin@example.com', 'e2e-admin', 'super_admin', 'E2E Admin'],
      ];

      for (const [email, username, role, displayName] of userSpecs) {
        const userId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
          [userId, email, passwordHash, role, now, now, now]
        );
        await conn.execute(
          `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
           VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
          [crypto.randomUUID(), userId, username, displayName, now, now]
        );
        users[username] = { id: userId, email, role, username, displayName };
      }

      const existingCat = await conn.queryOne(`SELECT id FROM event_categories WHERE slug = 'community'`);
      if (!existingCat) {
        await conn.execute(
          `INSERT INTO event_categories (id, slug, name, description, is_active, created_at, updated_at)
           VALUES (?, 'community', 'Community', NULL, 1, ?, ?)`,
          [crypto.randomUUID(), now, now]
        );
      }

      const orgId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
         VALUES (?, ?, 'E2E Organization', 'e2e-organization', 0, 1, ?, ?)`,
        [orgId, users['e2e-organizer'].id, now, now]
      );

      const communityId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO communities
           (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
         VALUES (?, ?, 'E2E Community', 'e2e-community', 1, 1, 'active', 'invite_only', ?, ?)`,
        [communityId, orgId, now, now]
      );

      for (const [user, role] of [
        [users['e2e-participant'], 'member'],
        [users['e2e-organizer'], 'admin'],
        [users['e2e-peer'], 'member'],
        [users['e2e-admin'], 'admin'],
      ]) {
        await conn.execute(
          `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
          [crypto.randomUUID(), communityId, user.id, role, now, now, now]
        );
      }

      const eventId = crypto.randomUUID();
      const startsAt = addHours(now, 1);
      const endsAt = addHours(now, 3);
      await conn.execute(
        `INSERT INTO events
           (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at,
            timezone, location_type, status, published_at, peer_confirmation_enabled, confirmations_required,
            organizer_verification_enabled, qr_attendance_enabled, peer_selection_limit,
            required_verification_methods, peer_eligibility_statuses, created_at, updated_at)
         VALUES (?, ?, ?, 'E2E Community Meetup', 'e2e-community-meetup', 'A deterministic participant event.',
                 'community', '[]', ?, ?, 'Africa/Lagos', 'online', 'published', ?, 1, 1, 1, 1, 5,
                 '["peer"]', '[]', ?, ?)`,
        [eventId, communityId, users['e2e-organizer'].id, startsAt, endsAt, now, now, now]
      );

      const freeTicketTypeId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO ticket_types
           (id, event_id, name, description, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
         VALUES (?, ?, 'Free admission', 'No-cost entry', 0.00, 'NGN', 10, 'public', 1, 1, ?, ?)`,
        [freeTicketTypeId, eventId, now, now]
      );

      const paidTicketTypeId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO ticket_types
           (id, event_id, name, description, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
         VALUES (?, ?, 'Supporter admission', 'Paid entry', 100.00, 'NGN', 10, 'public', 1, 4, ?, ?)`,
        [paidTicketTypeId, eventId, now, now]
      );

      const peerTicketId = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO tickets
           (id, public_id, qr_token, event_id, ticket_type_id, attendee_id, assignment_state, status, created_at, updated_at)
         VALUES (?, 'E2EPEER0000000000000001', 'e2e-peer-qr-token-000000000000000000000000000000000000000000',
                 ?, ?, ?, 'claimed', 'active', ?, ?)`,
        [peerTicketId, eventId, freeTicketTypeId, users['e2e-peer'].id, now, now]
      );

      await conn.execute(
        `INSERT INTO attendances
           (id, event_id, user_id, ticket_id, status, checked_in_at, confidence_score, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'checked_in', ?, 0.00, ?, ?)`,
        [crypto.randomUUID(), eventId, users['e2e-peer'].id, peerTicketId, now, now, now]
      );

      const taskId = crypto.randomUUID();
      const dueAt = addDays(now, 1);
      await conn.execute(
        `INSERT INTO tasks
           (id, community_id, event_id, created_by_id, title, description, due_at, priority,
            impact_point_reward, reward_mode, verification_required, is_active, is_suspended,
            attachments, task_type, task_config, required_evidence_types, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'Welcome task', 'Complete the welcome check-in task.', ?, 'normal',
                 5, 'legacy_rule', 1, 1, 0, '[]', 'general', '{}', '["text"]', ?, ?)`,
        [taskId, communityId, eventId, users['e2e-organizer'].id, dueAt, now, now]
      );

      for (const assignee of [users['e2e-participant'], users['e2e-peer']]) {
        await conn.execute(
          `INSERT INTO task_assignments
             (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'assigned', ?, ?)`,
          [crypto.randomUUID(), taskId, assignee.id, users['e2e-organizer'].id, now, now]
        );
      }

      await conn.execute(
        `INSERT INTO point_rules (id, community_id, source_type, points, max_awards_per_user, is_active, created_at, updated_at)
         VALUES (?, ?, 'task_completion', 5, NULL, 1, ?, ?)`,
        [crypto.randomUUID(), communityId, now, now]
      );

      for (const sourceType of ['task_completion', 'volunteer_activity']) {
        const existingCeiling = await conn.queryOne(
          `SELECT id FROM point_ceilings WHERE source_type = ?`,
          [sourceType]
        );
        if (existingCeiling) {
          await conn.execute(
            `UPDATE point_ceilings SET maximum_points = 100, updated_at = ? WHERE id = ?`,
            [now, existingCeiling.id]
          );
        } else {
          await conn.execute(
            `INSERT INTO point_ceilings (id, source_type, maximum_points, created_at, updated_at)
             VALUES (?, ?, 100, ?, ?)`,
            [crypto.randomUUID(), sourceType, now, now]
          );
        }
      }

      await conn.execute(
        `INSERT INTO achievement_rules
           (id, community_id, name, slug, condition_tree, reward_definition, version, is_active, created_at, updated_at)
         VALUES (?, ?, 'Verified task achievement', 'verified-task-achievement',
                 '{"operator":">=","metric":"task_count","value":1}',
                 '{"impact_points":11}', '1', 1, ?, ?)`,
        [crypto.randomUUID(), communityId, now, now]
      );

      const oppStart = addDays(now, 2);
      const oppEnd = addHours(oppStart, 2);
      await conn.execute(
        `INSERT INTO activity_opportunities
           (id, community_id, created_by_id, title, description, activity_type, dimension,
            starts_at, ends_at, location, capacity, members_only, status, is_suspended, created_at, updated_at)
         VALUES (?, ?, ?, 'E2E Park Cleanup', 'Join the community for a verified park cleanup.',
                 'volunteer_work', 'service', ?, ?, 'E2E Community Park', 20, 1, 'published', 0, ?, ?)`,
        [crypto.randomUUID(), communityId, users['e2e-organizer'].id, oppStart, oppEnd, now, now]
      );

      await seedCommunityRecognition(conn, communityId);
    });
  } finally {
    await db.close();
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  seedE2e()
    .then(() => {
      console.log('E2E seed completed cleanly.');
    })
    .catch((err) => {
      console.error('E2E seed failed:', err);
      process.exit(1);
    });
}
