import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { addDays, addHours } from '../src/utils/datetime.js';
import { hashPassword } from '../src/utils/crypto.js';
import {
  seedBusinessConfiguration,
  seedCommunityRecognition,
} from '../src/services/recognition.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');

export async function seedDemo(db = null) {
  const defaultDbUrl = `sqlite:///${path.join(repoRoot, '.tmp-demo.db')}`;
  const config = loadEnv({
    DATABASE_URL: process.env.DATABASE_URL || defaultDbUrl,
    ENVIRONMENT: process.env.ENVIRONMENT || 'development',
  });
  const ownDb = !db;
  const activeDb = db || createDatabase(config);

  try {
    await activeDb.applySchema({ seed: false });
    await activeDb.transaction(async (conn) => {
      await seedBusinessConfiguration(conn);

      const password = await hashPassword('demo-password-123');
      const now = new Date();
      const users = {};

      const specs = [
        ['demo-participant@example.com', 'demo-participant', 'participant', 'Demo Participant'],
        ['demo-organizer@example.com', 'demo-organizer', 'participant', 'Demo Organizer'],
        ['demo-admin@example.com', 'demo-admin', 'super_admin', 'Demo Admin'],
      ];

      for (const [email, username, role, displayName] of specs) {
        let user = await conn.queryOne(`SELECT * FROM users WHERE email = ?`, [email]);
        if (!user) {
          const userId = crypto.randomUUID();
          await conn.execute(
            `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
            [userId, email, password, role, now, now, now]
          );
          await conn.execute(
            `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
             VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
            [crypto.randomUUID(), userId, username, displayName, now, now]
          );
          user = { id: userId, email, role };
        }
        users[username] = user;
      }

      let org = await conn.queryOne(`SELECT * FROM organizations WHERE slug = 'demo-organization'`);
      if (!org) {
        const orgId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
           VALUES (?, ?, 'Demo Organization', 'demo-organization', 0, 1, ?, ?)`,
          [orgId, users['demo-organizer'].id, now, now]
        );
        org = { id: orgId };
      }

      let community = await conn.queryOne(
        `SELECT * FROM communities WHERE slug = 'demo-community'`
      );
      if (!community) {
        const communityId = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO communities
             (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
           VALUES (?, ?, 'Demo Community', 'demo-community', 1, 1, 'active', 'invite_only', ?, ?)`,
          [communityId, org.id, now, now]
        );
        community = { id: communityId };
      }

      for (const [user, role] of [
        [users['demo-participant'], 'member'],
        [users['demo-organizer'], 'admin'],
        [users['demo-admin'], 'admin'],
      ]) {
        const membership = await conn.queryOne(
          `SELECT id FROM memberships WHERE community_id = ? AND user_id = ?`,
          [community.id, user.id]
        );
        if (!membership) {
          await conn.execute(
            `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
            [crypto.randomUUID(), community.id, user.id, role, now, now, now]
          );
        }
      }

      let event = await conn.queryOne(
        `SELECT * FROM events WHERE slug = 'demo-community-event'`
      );
      if (!event) {
        const eventId = crypto.randomUUID();
        const startsAt = addDays(now, 2);
        const endsAt = addHours(startsAt, 2);
        await conn.execute(
          `INSERT INTO events
             (id, community_id, organizer_id, title, slug, description, category, tags, starts_at, ends_at,
              timezone, location_type, status, published_at, required_verification_methods, peer_eligibility_statuses,
              created_at, updated_at)
           VALUES (?, ?, ?, 'Demo Community Event', 'demo-community-event',
                   'A complete local MiTicketing journey.', 'community', '[]', ?, ?,
                   'Africa/Lagos', 'online', 'published', ?, '[]', '[]', ?, ?)`,
          [eventId, community.id, users['demo-organizer'].id, startsAt, endsAt, now, now, now]
        );
        await conn.execute(
          `INSERT INTO ticket_types
             (id, event_id, name, description, price, currency, quantity, visibility, max_per_user, max_per_order, created_at, updated_at)
           VALUES (?, ?, 'Demo free ticket', 'Demo admission', 0.00, 'NGN', 100, 'public', 2, 4, ?, ?)`,
          [crypto.randomUUID(), eventId, now, now]
        );
        event = { id: eventId };
      }

      const task = await conn.queryOne(
        `SELECT * FROM tasks WHERE community_id = ? AND title = 'Demo welcome task'`,
        [community.id]
      );
      if (!task) {
        const taskId = crypto.randomUUID();
        const dueAt = addDays(now, 3);
        await conn.execute(
          `INSERT INTO tasks
             (id, community_id, event_id, created_by_id, title, description, due_at, priority,
              impact_point_reward, reward_mode, verification_required, is_active, is_suspended,
              attachments, task_type, task_config, required_evidence_types, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'Demo welcome task', 'Complete the demo welcome task.', ?, 'normal',
                   5, 'legacy_rule', 1, 1, 0, '[]', 'general', '{}', '["text"]', ?, ?)`,
          [taskId, community.id, event.id, users['demo-organizer'].id, dueAt, now, now]
        );
        await conn.execute(
          `INSERT INTO task_assignments
             (id, task_id, assignee_id, assigned_by_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'assigned', ?, ?)`,
          [
            crypto.randomUUID(),
            taskId,
            users['demo-participant'].id,
            users['demo-organizer'].id,
            now,
            now,
          ]
        );
      }

      const activity = await conn.queryOne(
        `SELECT id FROM activities WHERE community_id = ? AND activity_type = 'demo-volunteer'`,
        [community.id]
      );
      if (!activity) {
        await conn.execute(
          `INSERT INTO activities
             (id, community_id, user_id, activity_type, dimension, description, status, occurred_at, created_at, updated_at)
           VALUES (?, ?, ?, 'demo-volunteer', 'service', 'A seeded verified service activity.', 'verified', ?, ?, ?)`,
          [crypto.randomUUID(), community.id, users['demo-participant'].id, now, now, now]
        );
      }

      await seedCommunityRecognition(conn, community.id);
    });
  } finally {
    if (ownDb) {
      await activeDb.close();
    }
  }
}

const isMain =
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());

if (isMain) {
  seedDemo()
    .then(() => {
      console.log('Demo seed completed cleanly.');
    })
    .catch((err) => {
      console.error('Demo seed failed:', err);
      process.exit(1);
    });
}
