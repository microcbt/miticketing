import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import sharp from 'sharp';

import { createApp } from '../src/app.js';
import { createDatabase } from '../src/config/db.js';
import { loadEnv } from '../src/config/env.js';
import { createAccessToken, hashPassword, hashToken } from '../src/utils/crypto.js';
import { addDays, addHours } from '../src/utils/datetime.js';

async function startTestServer(app) {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function seedUser(db, testEnv, { email, username, role = 'participant' }) {
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const now = new Date();
  const hash = await hashPassword('StrongPassword!2026');
  await db.execute(
    `INSERT INTO users (id, email, password_hash, role, is_active, email_verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
    [userId, email, hash, role, now, now, now]
  );
  await db.execute(
    `INSERT INTO profiles (id, user_id, username, display_name, interests, skills, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, '[]', '[]', 'public', ?, ?)`,
    [crypto.randomUUID(), userId, username, username.toUpperCase(), now, now]
  );
  await db.execute(
    `INSERT INTO auth_sessions (id, user_id, token_hash, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [sessionId, userId, hashToken(crypto.randomUUID()), addDays(now, 7), now, now]
  );
  const token = createAccessToken(userId, role, {
    sessionId,
    secretKey: testEnv.secretKey,
    expiresInMinutes: 60,
    environment: 'test',
  });
  return { id: userId, email, username, role, token };
}

async function seedCommunity(db, ownerId, slug = 'task-comm') {
  const orgId = crypto.randomUUID();
  const commId = crypto.randomUUID();
  const now = new Date();
  await db.execute(
    `INSERT INTO organizations (id, owner_id, name, slug, is_verified, is_active, created_at, updated_at)
     VALUES (?, ?, 'Task Org', ?, 1, 1, ?, ?)`,
    [orgId, ownerId, `${slug}-org`, now, now]
  );
  await db.execute(
    `INSERT INTO communities (id, organization_id, name, slug, is_public, is_active, lifecycle_status, membership_access, created_at, updated_at)
     VALUES (?, ?, 'Task Community', ?, 1, 1, 'active', 'open', ?, ?)`,
    [commId, orgId, slug, now, now]
  );
  return commId;
}

async function addMember(db, communityId, userId, role = 'member') {
  const now = new Date();
  await db.execute(
    `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    [crypto.randomUUID(), communityId, userId, role, now, now, now]
  );
}

describe('M2d Tasks & Task Evidence API', () => {
  let db;
  let app;
  let server;
  let baseUrl;
  let testEnv;
  let tmpStorageDir;
  let superAdmin;
  let adminUser;
  let organizerUser;
  let otherOrganizer;
  let member1;
  let member2;
  let outsider;
  let communityId;

  before(async () => {
    tmpStorageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tv-task-storage-'));
    testEnv = loadEnv({
      ENVIRONMENT: 'test',
      DB_CLIENT: 'sqlite',
      DATABASE_URL: 'sqlite:///:memory:',
      SECRET_KEY: 'test-secret-key-for-m2d-tasks-suite-only',
      STORAGE_PROVIDER: 'local',
      STORAGE_LOCAL_ROOT: tmpStorageDir,
      BCRYPT_ROUNDS: '12',
    });
    db = createDatabase({ ...testEnv, sqlitePath: ':memory:' });
    await db.applySchema({ seed: true });
    app = await createApp({ db, env: testEnv });
    const started = await startTestServer(app);
    server = started.server;
    baseUrl = started.baseUrl;

    superAdmin = await seedUser(db, testEnv, {
      email: 'super@tasks.test',
      username: 'super_tasks',
      role: 'super_admin',
    });
    adminUser = await seedUser(db, testEnv, {
      email: 'admin@tasks.test',
      username: 'admin_tasks',
    });
    organizerUser = await seedUser(db, testEnv, {
      email: 'org1@tasks.test',
      username: 'org1_tasks',
    });
    otherOrganizer = await seedUser(db, testEnv, {
      email: 'org2@tasks.test',
      username: 'org2_tasks',
    });
    member1 = await seedUser(db, testEnv, {
      email: 'm1@tasks.test',
      username: 'member1_tasks',
    });
    member2 = await seedUser(db, testEnv, {
      email: 'm2@tasks.test',
      username: 'member2_tasks',
    });
    outsider = await seedUser(db, testEnv, {
      email: 'outsider@tasks.test',
      username: 'outsider_tasks',
    });

    communityId = await seedCommunity(db, adminUser.id);
    await addMember(db, communityId, adminUser.id, 'admin');
    await addMember(db, communityId, organizerUser.id, 'organizer');
    await addMember(db, communityId, otherOrganizer.id, 'organizer');
    await addMember(db, communityId, member1.id, 'member');
    await addMember(db, communityId, member2.id, 'member');

    // Configure platform ceiling for task_completion
    const ceilRes = await fetch(`${baseUrl}/api/v1/point-ceilings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superAdmin.token}`,
      },
      body: JSON.stringify({
        source_type: 'task_completion',
        maximum_points: 50,
        reason: 'Configure task completion ceiling for tests',
      }),
    });
    assert.equal(ceilRes.status, 200);
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.close();
    fs.rmSync(tmpStorageDir, { recursive: true, force: true });
  });

  it('creates all 7 task types, enforces point policy, and redacts answer keys for participants', async () => {
    // Reject exceeding community rule (> 20 global default)
    const badReward = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Too Expensive Task',
        description: 'Should fail validation',
        impact_point_reward: 35,
      }),
    });
    assert.equal(badReward.status, 422);

    // 1. general
    const genRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'General Setup',
        description: 'Prepare materials',
        task_type: 'general',
        impact_point_reward: 15,
      }),
    });
    assert.equal(genRes.status, 201);

    // 2. social_follow
    const socialRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Follow Community',
        description: 'Follow official handle',
        task_type: 'social_follow',
        task_config: {
          platform: 'X',
          handle: '@miticketing',
          profile_url: 'https://x.com/miticketing',
        },
        required_evidence_types: ['url'],
      }),
    });
    assert.equal(socialRes.status, 201);

    // 3. referral
    const refRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Refer Friends',
        description: 'Invite 3 members',
        task_type: 'referral',
        task_config: { referral_target: '2026 Cohort', min_referrals: 3 },
      }),
    });
    assert.equal(refRes.status, 201);

    // 4. survey
    const surveyRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Event Feedback Survey',
        description: 'Share thoughts',
        task_type: 'survey',
        task_config: {
          survey_title: 'Post-event pulse',
          assessment: {
            questions: [
              { id: 'q1', prompt: 'Rate event', kind: 'rating', required: true },
              { id: 'q2', prompt: 'Comments', kind: 'short_text', required: false },
            ],
          },
        },
        required_evidence_types: [],
      }),
    });
    assert.equal(surveyRes.status, 201);

    // 5. video with checkpoints
    const videoRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Onboarding Video',
        description: 'Watch video and enter code',
        task_type: 'video',
        task_config: {
          video_url: 'https://example.com/onboarding',
          platform: 'youtube',
          checkpoints: {
            items: [
              { id: 'cp1', position: '02:15', prompt: 'Secret word?', expected: 'IMPACT' },
            ],
            max_attempts: 2,
          },
        },
        required_evidence_types: [],
        verification_required: false,
        impact_point_reward: 10,
      }),
    });
    assert.equal(videoRes.status, 201);

    // 6. quiz (learning)
    const quizRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Safety Quiz',
        description: 'Pass the safety quiz',
        task_type: 'quiz',
        impact_point_reward: 20,
        verification_required: false,
        required_evidence_types: [],
        task_config: {
          assessment: {
            passing_score: 100,
            max_attempts: 2,
            questions: [
              {
                id: 'q1',
                prompt: 'Which protocol is secure?',
                kind: 'single',
                choices: ['HTTP', 'HTTPS'],
                correct: [1],
              },
            ],
          },
        },
      }),
    });
    assert.equal(quizRes.status, 201);
    const quizTask = await quizRes.json();

    // 7. physical with geofence
    const physRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Setup Venue Chairs',
        description: 'On-site setup',
        task_type: 'physical',
        required_evidence_types: ['text'],
        task_config: {
          location: 'Main Hall',
          geofence: {
            address: 'Ikeja, Lagos',
            latitude: 6.6018,
            longitude: 3.3515,
            radius_meters: 150,
            required: true,
          },
        },
      }),
    });
    assert.equal(physRes.status, 201);

    // Participant view redacts quiz answer key
    const partDetailRes = await fetch(`${baseUrl}/api/v1/tasks/${quizTask.id}`, {
      headers: { Authorization: `Bearer ${member1.token}` },
    });
    assert.equal(partDetailRes.status, 200);
    const partDetail = await partDetailRes.json();
    assert.equal('correct' in partDetail.task_config.assessment.questions[0], false);

    // Other organizer cannot access ?management=true on creator's task
    const forbiddenMgmt = await fetch(
      `${baseUrl}/api/v1/tasks/${quizTask.id}?management=true`,
      { headers: { Authorization: `Bearer ${otherOrganizer.token}` } }
    );
    assert.equal(forbiddenMgmt.status, 403);

    // Creator can access ?management=true and sees answer key
    const mgmtDetailRes = await fetch(
      `${baseUrl}/api/v1/tasks/${quizTask.id}?management=true`,
      { headers: { Authorization: `Bearer ${organizerUser.token}` } }
    );
    assert.equal(mgmtDetailRes.status, 200);
    const mgmtDetail = await mgmtDetailRes.json();
    assert.deepEqual(mgmtDetail.task_config.assessment.questions[0].correct, [1]);

    // Task point policy endpoint
    const policyRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/task-point-policy`,
      { headers: { Authorization: `Bearer ${member1.token}` } }
    );
    assert.equal(policyRes.status, 200);
    const policy = await policyRes.json();
    assert.equal(policy.community_points, 20);
    assert.equal(policy.platform_maximum, 50);
  });

  it('handles quiz grading, attempt limits, auto-verification, points, and task_type lock after submission', async () => {
    const createRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Graded Assessment',
        description: 'Must answer correctly',
        task_type: 'quiz',
        impact_point_reward: 20,
        verification_required: false,
        required_evidence_types: [],
        task_config: {
          assessment: {
            passing_score: 100,
            max_attempts: 2,
            questions: [
              {
                id: 'q1',
                prompt: '2+2=?',
                kind: 'single',
                choices: ['3', '4'],
                correct: [1],
              },
            ],
          },
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const { id: taskId } = await createRes.json();

    const assignRes = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ assignee_id: member1.id }),
    });
    assert.equal(assignRes.status, 201);
    const { id: assignmentId } = await assignRes.json();

    // Accept and start
    const accRes = await fetch(`${baseUrl}/api/v1/task-assignments/${assignmentId}/accept`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member1.token}` },
    });
    assert.equal(accRes.status, 200);
    assert.equal((await accRes.json()).status, 'accepted');

    const startRes = await fetch(`${baseUrl}/api/v1/task-assignments/${assignmentId}/start`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${member1.token}` },
    });
    assert.equal(startRes.status, 200);
    assert.equal((await startRes.json()).status, 'in_progress');

    // First failed attempt -> rejected
    const failSub = await fetch(`${baseUrl}/api/v1/task-assignments/${assignmentId}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member1.token}`,
      },
      body: JSON.stringify({
        answers: { q1: [0] },
        idempotency_key: 'quiz-attempt-1-key-12345',
      }),
    });
    assert.equal(failSub.status, 201);
    const failData = await failSub.json();
    assert.equal(failData.status, 'rejected');
    assert.equal(failData.assessment_result.passed, false);
    assert.equal(failData.assessment_result.attempts_remaining, 1);

    // Idempotency key conflict
    const conflictSub = await fetch(
      `${baseUrl}/api/v1/task-assignments/${assignmentId}/submissions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${member1.token}`,
        },
        body: JSON.stringify({
          answers: { q1: [1] },
          idempotency_key: 'quiz-attempt-1-key-12345',
        }),
      }
    );
    assert.equal(conflictSub.status, 409);

    // Attempting to change task_type after submission -> 409
    const typeChange = await fetch(`${baseUrl}/api/v1/tasks/${taskId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ task_type: 'general' }),
    });
    assert.equal(typeChange.status, 409);

    // Second attempt passes -> auto-verified + awards 20 points
    const passSub = await fetch(`${baseUrl}/api/v1/task-assignments/${assignmentId}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member1.token}`,
      },
      body: JSON.stringify({
        answers: { q1: [1] },
        idempotency_key: 'quiz-attempt-2-key-12345',
      }),
    });
    assert.equal(passSub.status, 201);
    const passData = await passSub.json();
    assert.equal(passData.status, 'verified');
    assert.equal(passData.assessment_result.score, 100);

    const txRow = await db.queryOne(
      `SELECT points FROM impact_transactions WHERE idempotency_key = ?`,
      [`task:${assignmentId}:verified`]
    );
    assert.equal(txRow.points, 20);

    // Attempts endpoint
    const attemptsRes = await fetch(
      `${baseUrl}/api/v1/task-assignments/${assignmentId}/attempts`,
      { headers: { Authorization: `Bearer ${member1.token}` } }
    );
    assert.equal(attemptsRes.status, 200);
    const attempts = await attemptsRes.json();
    assert.equal(attempts.length, 2);
  });

  it('validates attachments, required evidence types, location geofence, verification queue, and bulk assign', async () => {
    // Create physical task with attachment + text required + geofence
    const createRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Physical Checkpoint & Photo',
        description: 'Visit venue and upload proof',
        task_type: 'physical',
        impact_point_reward: 15,
        verification_required: true,
        required_evidence_types: ['text', 'attachment'],
        task_config: {
          location: 'Hub',
          geofence: {
            address: 'Hub',
            latitude: 6.5,
            longitude: 3.3,
            radius_meters: 200,
            required: true,
          },
        },
      }),
    });
    assert.equal(createRes.status, 201);
    const { id: taskId } = await createRes.json();

    // Candidate resolution with emails (existing, unresolved, invalid)
    const candRes = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignment-candidates`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        emails: `${member1.email}, ${outsider.email}, not-an-email`,
      }),
    });
    assert.equal(candRes.status, 200);
    const cand = await candRes.json();
    assert.equal(cand.members.length, 1);
    assert.equal(cand.members[0].user_id, member1.id);
    assert.deepEqual(cand.unresolved, [outsider.email]);
    assert.deepEqual(cand.invalid, ['not-an-email']);

    // Bulk assign all_members requires fresh selection_version
    const allCandRes = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignment-candidates`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ all_members: true }),
    });
    const allCand = await allCandRes.json();

    const staleBulk = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignments/bulk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ all_members: true, selection_version: 'stale-version' }),
    });
    assert.equal(staleBulk.status, 409);

    const bulkRes = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignments/bulk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ all_members: true, selection_version: allCand.selection_version }),
    });
    assert.equal(bulkRes.status, 200);
    const bulkData = await bulkRes.json();
    assert.equal(bulkData.assigned, 5);

    // Get member1 assignment
    const myRes = await fetch(`${baseUrl}/api/v1/task-assignments/me/details`, {
      headers: { Authorization: `Bearer ${member1.token}` },
    });
    const myList = await myRes.json();
    const m1Assign = myList.find((item) => item.task_id === taskId);
    assert.ok(m1Assign);

    // Upload invalid PDF -> 422
    const badForm = new FormData();
    badForm.append('upload', new Blob([Buffer.from('not-a-pdf')], { type: 'application/pdf' }), 'bad.pdf');
    const badUpload = await fetch(
      `${baseUrl}/api/v1/task-assignments/${m1Assign.id}/attachments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${member1.token}` },
        body: badForm,
      }
    );
    assert.equal(badUpload.status, 422);

    // Upload valid PNG
    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    })
      .png()
      .toBuffer();
    const okForm = new FormData();
    okForm.append('upload', new Blob([pngBuf], { type: 'image/png' }), 'proof.png');
    const okUpload = await fetch(
      `${baseUrl}/api/v1/task-assignments/${m1Assign.id}/attachments`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${member1.token}` },
        body: okForm,
      }
    );
    assert.equal(okUpload.status, 201);
    const uploaded = await okUpload.json();

    // Other member cannot read attachment -> 403; owner & creator can, with private no-store
    const otherRead = await fetch(`${baseUrl}/api/v1/task-attachments/${uploaded.id}`, {
      headers: { Authorization: `Bearer ${member2.token}` },
    });
    assert.equal(otherRead.status, 403);

    const orgRead = await fetch(`${baseUrl}/api/v1/task-attachments/${uploaded.id}`, {
      headers: { Authorization: `Bearer ${organizerUser.token}` },
    });
    assert.equal(orgRead.status, 200);
    assert.equal(orgRead.headers.get('cache-control'), 'private, no-store');

    // Submit outside geofence -> 422
    const farSub = await fetch(`${baseUrl}/api/v1/task-assignments/${m1Assign.id}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member1.token}`,
      },
      body: JSON.stringify({
        evidence_text: 'I am here',
        attachment_ids: [uploaded.id],
        location: {
          latitude: 6.6,
          longitude: 3.4,
          accuracy_meters: 10,
          captured_at: new Date().toISOString(),
        },
      }),
    });
    assert.equal(farSub.status, 422);

    // Submit inside geofence -> submitted
    const goodSub = await fetch(`${baseUrl}/api/v1/task-assignments/${m1Assign.id}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member1.token}`,
      },
      body: JSON.stringify({
        evidence_text: 'Set up all 50 chairs',
        attachment_ids: [uploaded.id],
        location: {
          latitude: 6.5002,
          longitude: 3.3002,
          accuracy_meters: 15,
          captured_at: new Date().toISOString(),
        },
      }),
    });
    assert.equal(goodSub.status, 201);
    assert.equal((await goodSub.json()).status, 'submitted');

    // Verification queue includes submission + location verification
    const queueRes = await fetch(
      `${baseUrl}/api/v1/communities/${communityId}/task-verification-queue`,
      { headers: { Authorization: `Bearer ${organizerUser.token}` } }
    );
    assert.equal(queueRes.status, 200);
    const queue = await queueRes.json();
    const queued = queue.find((q) => q.assignment_id === m1Assign.id);
    assert.ok(queued);
    assert.equal(queued.location_verification.required, true);
    assert.equal(queued.location_verification.verified, true);

    // Verify task -> awards 15 points + notifies
    const verRes = await fetch(`${baseUrl}/api/v1/task-assignments/${m1Assign.id}/verify`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ approve: true }),
    });
    assert.equal(verRes.status, 200);
    assert.equal((await verRes.json()).status, 'verified');

    const tx = await db.queryOne(
      `SELECT points FROM impact_transactions WHERE idempotency_key = ?`,
      [`task:${m1Assign.id}:verified`]
    );
    assert.equal(tx.points, 15);
  });

  it('marks overdue submissions as overdue (409)', async () => {
    const pastDue = addHours(new Date(), -2).toISOString();
    const createRes = await fetch(`${baseUrl}/api/v1/communities/${communityId}/tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({
        title: 'Past Due Task',
        description: 'Already expired',
        due_at: pastDue,
      }),
    });
    assert.equal(createRes.status, 201);
    const { id: taskId } = await createRes.json();

    const assignRes = await fetch(`${baseUrl}/api/v1/tasks/${taskId}/assignments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${organizerUser.token}`,
      },
      body: JSON.stringify({ assignee_id: member2.id }),
    });
    const { id: assignmentId } = await assignRes.json();

    const subRes = await fetch(`${baseUrl}/api/v1/task-assignments/${assignmentId}/submissions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${member2.token}`,
      },
      body: JSON.stringify({ evidence_text: 'Late work' }),
    });
    assert.equal(subRes.status, 409);
    const row = await db.queryOne(`SELECT status FROM task_assignments WHERE id = ?`, [assignmentId]);
    assert.equal(row.status, 'overdue');
  });
});
