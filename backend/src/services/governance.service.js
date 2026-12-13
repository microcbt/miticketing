import crypto from 'node:crypto';
import {
  CommunityLifecycleStatus,
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  isGovernanceOfficer,
  isPrivilegedPlatformAccount,
  requireGovernanceOfficer,
  requireCommunityRole,
} from '../middleware/role.middleware.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { notify } from './notification.service.js';

export const MODERATION_MODELS = Object.freeze({
  user: { table: 'users', kind: 'user', field: 'is_active', hasCommunityId: false },
  community: { table: 'communities', kind: 'community', field: 'is_active', hasCommunityId: false },
  event: { table: 'events', kind: 'event', field: 'is_suspended', hasCommunityId: true, ownerCol: 'organizer_id' },
  opportunity: {
    table: 'activity_opportunities',
    kind: 'opportunity',
    field: 'is_suspended',
    hasCommunityId: true,
    ownerCol: 'created_by_id',
  },
  task: { table: 'tasks', kind: 'task', field: 'is_suspended', hasCommunityId: true, ownerCol: 'created_by_id' },
});

export function requireSuperAdmin(user) {
  if (!user || user.role !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(403, 'Super Admin required');
  }
}

export const PLATFORM_STAFF_ROLES = Object.freeze([
  PlatformRole.PARTICIPANT,
  PlatformRole.OPS_ADMIN,
]);

export async function changePlatformRole(db, targetId, actor, nextRole, reason) {
  requireSuperAdmin(actor);
  const trimmedReason = String(reason || '').trim();
  if (trimmedReason.length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }
  if (!PLATFORM_STAFF_ROLES.includes(nextRole)) {
    throw new HttpError(422, 'Invalid platform role');
  }

  return db.transaction(async (conn) => {
    const target = await conn.queryOne(`SELECT * FROM users WHERE id = ? FOR UPDATE`, [
      targetId,
    ]);
    if (!target) {
      throw new HttpError(404, 'User not found');
    }
    if (!target.is_active) {
      throw new HttpError(404, 'Active user not found');
    }
    if (!target.email_verified_at) {
      throw new HttpError(422, 'Platform staff must have a verified email');
    }
    if (target.role === PlatformRole.SUPER_ADMIN) {
      throw new HttpError(
        403,
        'Super Admin authority requires separate privileged recovery procedures'
      );
    }
    if (target.id === actor.id) {
      throw new HttpError(403, 'Cannot change your own platform role');
    }
    if (target.role === nextRole) {
      return target;
    }

    const now = new Date();
    await conn.execute(`UPDATE users SET role = ?, updated_at = ? WHERE id = ?`, [
      nextRole,
      now,
      target.id,
    ]);

    await audit(conn, {
      actorId: actor.id,
      action:
        nextRole === PlatformRole.OPS_ADMIN
          ? 'platform.role_granted'
          : 'platform.role_revoked',
      targetType: 'user',
      targetId: target.id,
      metadata: {
        reason: trimmedReason,
        previous: { role: target.role },
        result: { role: nextRole },
      },
    });

    return conn.queryOne(`SELECT * FROM users WHERE id = ?`, [target.id]);
  });
}

export async function communityForUpdate(conn, communityId, { active = true } = {}) {
  const community = await conn.queryOne(
    `SELECT * FROM communities WHERE id = ? FOR UPDATE`,
    [communityId]
  );
  if (
    !community ||
    community.deleted_at !== null ||
    (active &&
      (!community.is_active || community.lifecycle_status !== CommunityLifecycleStatus.ACTIVE))
  ) {
    throw new HttpError(404, 'Community not found');
  }
  return community;
}

export async function memberFor(conn, communityId, userId) {
  return conn.queryOne(
    `SELECT * FROM memberships WHERE community_id = ? AND user_id = ?`,
    [communityId, userId]
  );
}

export async function activeAdminCount(conn, communityId) {
  const row = await conn.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM memberships
     WHERE community_id = ? AND role = ? AND status = ?`,
    [communityId, MembershipRole.ADMIN, MembershipStatus.ACTIVE]
  );
  return Number(row?.cnt || 0);
}

export async function activeVerifiedAdminCount(conn, communityId) {
  const row = await conn.queryOne(
    `SELECT COUNT(*) AS cnt
     FROM memberships m
     INNER JOIN users u ON u.id = m.user_id
     WHERE m.community_id = ?
       AND m.role = ?
       AND m.status = ?
       AND u.is_active = 1
       AND u.email_verified_at IS NOT NULL`,
    [communityId, MembershipRole.ADMIN, MembershipStatus.ACTIVE]
  );
  return Number(row?.cnt || 0);
}

export function requireVerifiedAdminCandidate(target, { allowSelfSuperAdmin = false } = {}) {
  if (!target || !target.is_active) {
    throw new HttpError(404, 'Active user not found');
  }
  if (!target.email_verified_at) {
    throw new HttpError(422, 'Community administrators must have a verified email');
  }
  if (target.role === PlatformRole.SUPER_ADMIN && !allowSelfSuperAdmin) {
    throw new HttpError(403, 'Super Admin authority must remain separate from community membership');
  }
  return target;
}

export function membershipState(item) {
  return item ? { role: item.role, status: item.status } : null;
}

export async function recordMembership(conn, item, actor, action, previous, reason) {
  await audit(conn, {
    actorId: actor.id,
    communityId: item.community_id,
    action: `membership.${action}`,
    targetType: 'membership',
    targetId: item.id,
    metadata: {
      reason,
      previous,
      result: { role: item.role, status: item.status },
    },
  });
  if (actor.id !== item.user_id) {
    const community = await conn.queryOne(`SELECT id, name FROM communities WHERE id = ?`, [
      item.community_id,
    ]);
    await notify(conn, {
      userId: item.user_id,
      notificationType: `membership_${action}`,
      title: 'Community membership updated',
      message: `${community?.name || 'Community'}: ${action.replace(/_/g, ' ')}. ${reason}`,
      payload: { community_id: String(item.community_id) },
      communityId: item.community_id,
    });
  }
}

export async function participantTransition(db, communityId, user, action) {
  return db.transaction(async (conn) => {
    const activeRequired = !['leave', 'withdraw', 'decline'].includes(action);
    const community = await communityForUpdate(conn, communityId, { active: activeRequired });
    let item = await memberFor(conn, communityId, user.id);
    const before = membershipState(item);
    const now = new Date();
    let effectiveAction = action;

    if (action === 'join') {
      if (!community.is_public && !item) {
        throw new HttpError(404, 'Community not found');
      }
      if (item && (item.status === MembershipStatus.ACTIVE || item.status === MembershipStatus.PENDING)) {
        return item;
      }
      if (community.membership_access === 'invite_only') {
        throw new HttpError(403, 'An invitation is required');
      }
      if (item && item.status !== MembershipStatus.LEFT && item.status !== MembershipStatus.DECLINED) {
        throw new HttpError(409, 'Membership requires administrator action or invitation response');
      }
      const nextStatus =
        community.membership_access === 'open'
          ? MembershipStatus.ACTIVE
          : MembershipStatus.PENDING;
      const joinedAt = nextStatus === MembershipStatus.ACTIVE ? now : null;
      if (!item) {
        const id = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, communityId, user.id, MembershipRole.MEMBER, nextStatus, joinedAt, now, now]
        );
        item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [id]);
      } else {
        await conn.execute(
          `UPDATE memberships SET role = ?, status = ?, joined_at = COALESCE(?, joined_at), updated_at = ? WHERE id = ?`,
          [MembershipRole.MEMBER, nextStatus, joinedAt, now, item.id]
        );
        item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
      }
      effectiveAction = nextStatus === MembershipStatus.ACTIVE ? 'joined' : 'requested';
    } else {
      if (!item) {
        throw new HttpError(404, 'Membership not found');
      }
      const transitions = {
        accept: [MembershipStatus.INVITED, MembershipStatus.ACTIVE],
        decline: [MembershipStatus.INVITED, MembershipStatus.DECLINED],
        withdraw: [MembershipStatus.PENDING, MembershipStatus.LEFT],
        leave: [MembershipStatus.ACTIVE, MembershipStatus.LEFT],
      };
      if (!transitions[action]) {
        throw new HttpError(422, 'Unknown membership action');
      }
      const [source, target] = transitions[action];
      if (item.status === target) {
        return item;
      }
      if (item.status !== source) {
        throw new HttpError(409, 'Invalid membership transition');
      }
      if (action === 'leave' && item.role === MembershipRole.ADMIN) {
        throw new HttpError(409, 'Ask a Super Admin to change your administrator role before leaving');
      }
      const joinedAt = target === MembershipStatus.ACTIVE ? now : item.joined_at;
      await conn.execute(
        `UPDATE memberships SET status = ?, joined_at = ?, updated_at = ? WHERE id = ?`,
        [target, joinedAt, now, item.id]
      );
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
    }

    await recordMembership(conn, item, user, effectiveAction, before, 'Participant initiated');

    if (item.status === MembershipStatus.PENDING) {
      const admins = await conn.query(
        `SELECT user_id FROM memberships WHERE community_id = ? AND role = ? AND status = ?`,
        [communityId, MembershipRole.ADMIN, MembershipStatus.ACTIVE]
      );
      for (const admin of admins) {
        await notify(conn, {
          userId: admin.user_id,
          notificationType: 'membership_requested',
          title: 'Join request',
          message: `A participant requested to join ${community.name}.`,
          payload: { community_id: String(communityId) },
          communityId,
        });
      }
    }

    return item;
  });
}

export async function inviteMember(db, communityId, actor, targetId, role) {
  return db.transaction(async (conn) => {
    await communityForUpdate(conn, communityId);
    await requireCommunityRole(conn, communityId, actor, MembershipRole.ADMIN);

    const target = await conn.queryOne(`SELECT id, is_active FROM users WHERE id = ?`, [targetId]);
    if (!target || !target.is_active) {
      throw new HttpError(404, 'User not found');
    }

    let item = await memberFor(conn, communityId, targetId);
    if (
      actor.id === targetId ||
      (actor.role !== PlatformRole.SUPER_ADMIN &&
        (role === MembershipRole.ADMIN || (item && item.role === MembershipRole.ADMIN)))
    ) {
      throw new HttpError(403, 'Cannot assign or change administrator authority');
    }
    if (item && item.status === MembershipStatus.INVITED && item.role === role) {
      return item;
    }
    if (item && item.status !== MembershipStatus.LEFT && item.status !== MembershipStatus.DECLINED) {
      throw new HttpError(409, 'Membership already exists');
    }

    const before = membershipState(item);
    const now = new Date();
    if (!item) {
      const id = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO memberships (id, community_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, communityId, targetId, role, MembershipStatus.INVITED, now, now]
      );
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [id]);
    } else {
      await conn.execute(
        `UPDATE memberships SET role = ?, status = ?, updated_at = ? WHERE id = ?`,
        [role, MembershipStatus.INVITED, now, item.id]
      );
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
    }

    await recordMembership(conn, item, actor, 'invited', before, 'Community invitation');
    return item;
  });
}

export async function manageMembership(
  db,
  communityId,
  memberId,
  actor,
  action,
  reason,
  role = null
) {
  const trimmedReason = String(reason || '').trim();
  if (trimmedReason.length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }

  return db.transaction(async (conn) => {
    await communityForUpdate(conn, communityId, {
      active: !isGovernanceOfficer(actor),
    });
    if (!isGovernanceOfficer(actor)) {
      await requireCommunityRole(conn, communityId, actor, MembershipRole.ADMIN);
    }

    let item = await conn.queryOne(
      `SELECT * FROM memberships WHERE id = ? AND community_id = ? FOR UPDATE`,
      [memberId, communityId]
    );
    if (!item) {
      throw new HttpError(404, 'Membership not found');
    }
    if (item.user_id === actor.id) {
      throw new HttpError(403, 'Cannot change your own membership authority');
    }
    if (
      actor.role !== PlatformRole.SUPER_ADMIN &&
      (item.role === MembershipRole.ADMIN || role === MembershipRole.ADMIN)
    ) {
      throw new HttpError(403, 'Only Super Admin can manage community administrators');
    }

    const removesActiveAdmin =
      item.role === MembershipRole.ADMIN &&
      item.status === MembershipStatus.ACTIVE &&
      (action === 'deactivated' || (action === 'role_changed' && role !== MembershipRole.ADMIN));

    if (removesActiveAdmin) {
      const target = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [item.user_id]);
      const removesFinalAdmin = (await activeAdminCount(conn, communityId)) <= 1;
      const removesFinalVerifiedAdmin =
        target &&
        Boolean(target.is_active) &&
        Boolean(target.email_verified_at) &&
        (await activeVerifiedAdminCount(conn, communityId)) <= 1;
      if (removesFinalAdmin || removesFinalVerifiedAdmin) {
        throw new HttpError(
          409,
          'Assign another active, verified Community Admin before removing this administrator'
        );
      }
    }

    if (
      (action === 'role_changed' && role === MembershipRole.ADMIN) ||
      (action === 'activated' && item.role === MembershipRole.ADMIN)
    ) {
      const target = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [item.user_id]);
      requireVerifiedAdminCandidate(target);
    }

    const before = membershipState(item);
    const now = new Date();

    if (action === 'role_changed') {
      if (
        item.status !== MembershipStatus.ACTIVE &&
        item.status !== MembershipStatus.SUSPENDED
      ) {
        throw new HttpError(409, 'Only established memberships can change role');
      }
      if (item.role === role) {
        return item;
      }
      await conn.execute(`UPDATE memberships SET role = ?, updated_at = ? WHERE id = ?`, [
        role,
        now,
        item.id,
      ]);
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
    } else {
      const transitions = {
        approved: [[MembershipStatus.PENDING], MembershipStatus.ACTIVE],
        rejected: [[MembershipStatus.PENDING], MembershipStatus.DECLINED],
        deactivated: [[MembershipStatus.ACTIVE], MembershipStatus.SUSPENDED],
        activated: [[MembershipStatus.SUSPENDED], MembershipStatus.ACTIVE],
      };
      if (!transitions[action]) {
        throw new HttpError(422, 'Unknown membership action');
      }
      const [sources, targetStatus] = transitions[action];
      if (item.status === targetStatus) {
        return item;
      }
      if (!sources.includes(item.status)) {
        throw new HttpError(409, 'Invalid membership transition');
      }
      if (action === 'approved') {
        await conn.execute(
          `UPDATE memberships SET status = ?, role = ?, joined_at = ?, updated_at = ? WHERE id = ?`,
          [targetStatus, MembershipRole.MEMBER, now, now, item.id]
        );
      } else {
        await conn.execute(`UPDATE memberships SET status = ?, updated_at = ? WHERE id = ?`, [
          targetStatus,
          now,
          item.id,
        ]);
      }
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
    }

    await recordMembership(conn, item, actor, action, before, trimmedReason);
    return item;
  });
}

export async function assignAdmin(db, communityId, targetId, actor, reason) {
  requireSuperAdmin(actor);
  const trimmedReason = String(reason || '').trim();
  if (trimmedReason.length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }

  return db.transaction(async (conn) => {
    const community = await communityForUpdate(conn, communityId, { active: false });
    if (
      [
        CommunityLifecycleStatus.DRAFT,
        CommunityLifecycleStatus.PENDING_REVIEW,
        CommunityLifecycleStatus.REJECTED,
      ].includes(community.lifecycle_status)
    ) {
      throw new HttpError(409, 'Review the community application before assigning administrators');
    }

    const targetRow = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [targetId]);
    const target = requireVerifiedAdminCandidate(targetRow);
    if (target.id === actor.id) {
      throw new HttpError(403, 'Super Admin does not need to assign themselves community authority');
    }

    let item = await memberFor(conn, communityId, targetId);
    const before = membershipState(item);
    if (item && item.role === MembershipRole.ADMIN && item.status === MembershipStatus.ACTIVE) {
      return item;
    }

    const now = new Date();
    if (!item) {
      const id = crypto.randomUUID();
      await conn.execute(
        `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, communityId, targetId, MembershipRole.ADMIN, MembershipStatus.ACTIVE, now, now, now]
      );
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [id]);
    } else {
      await conn.execute(
        `UPDATE memberships SET role = ?, status = ?, joined_at = ?, updated_at = ? WHERE id = ?`,
        [MembershipRole.ADMIN, MembershipStatus.ACTIVE, now, now, item.id]
      );
      item = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
    }

    await recordMembership(conn, item, actor, 'admin_assigned', before, trimmedReason);
    return item;
  });
}

export async function reviewCommunityApplication(
  db,
  communityId,
  actor,
  { approve, reason, initialAdminUserId = null }
) {
  requireGovernanceOfficer(actor);
  const trimmedReason = String(reason || '').trim();
  if (trimmedReason.length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }

  return db.transaction(async (conn) => {
    const community = await communityForUpdate(conn, communityId, { active: false });
    const desired = approve
      ? CommunityLifecycleStatus.ACTIVE
      : CommunityLifecycleStatus.REJECTED;
    if (community.lifecycle_status === desired) {
      return community;
    }
    if (
      community.lifecycle_status !== CommunityLifecycleStatus.PENDING_REVIEW &&
      community.lifecycle_status !== CommunityLifecycleStatus.REJECTED
    ) {
      throw new HttpError(409, 'Only pending or rejected community applications can be reviewed');
    }

    const applicantId = community.submitted_by_id;
    const isSuperAdmin = actor.role === PlatformRole.SUPER_ADMIN;
    if (applicantId && applicantId === actor.id && !isSuperAdmin) {
      throw new HttpError(403, 'Cannot review your own community application');
    }
    if (!approve && !isSuperAdmin && applicantId) {
      const applicantRow = await conn.queryOne(`SELECT role FROM users WHERE id = ?`, [applicantId]);
      if (applicantRow?.role === PlatformRole.SUPER_ADMIN) {
        throw new HttpError(403, 'Ops Admin cannot deny a Super Admin community application');
      }
    }
    const applicantMembership = applicantId
      ? await memberFor(conn, communityId, applicantId)
      : null;
    const previous = {
      lifecycle_status: community.lifecycle_status,
      is_active: Boolean(community.is_active),
    };
    const now = new Date();
    let action;

    if (approve) {
      const administratorId = initialAdminUserId || applicantId;
      if (!administratorId) {
        throw new HttpError(422, 'An initial Community Admin is required');
      }
      if (administratorId === actor.id && !isSuperAdmin) {
        throw new HttpError(403, 'Cannot assign yourself as initial Community Admin');
      }
      const candidateRow = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [
        administratorId,
      ]);
      const target = requireVerifiedAdminCandidate(candidateRow, {
        allowSelfSuperAdmin: isSuperAdmin && applicantId === actor.id && administratorId === actor.id,
      });

      let adminMembership = await memberFor(conn, communityId, target.id);
      const before = membershipState(adminMembership);
      if (!adminMembership) {
        const id = crypto.randomUUID();
        await conn.execute(
          `INSERT INTO memberships (id, community_id, user_id, role, status, joined_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, communityId, target.id, MembershipRole.ADMIN, MembershipStatus.ACTIVE, now, now, now]
        );
        adminMembership = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [id]);
      } else {
        await conn.execute(
          `UPDATE memberships SET role = ?, status = ?, joined_at = ?, updated_at = ? WHERE id = ?`,
          [MembershipRole.ADMIN, MembershipStatus.ACTIVE, now, now, adminMembership.id]
        );
        adminMembership = await conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [
          adminMembership.id,
        ]);
      }
      await recordMembership(
        conn,
        adminMembership,
        actor,
        'admin_assigned',
        before,
        trimmedReason
      );

      if (applicantMembership && applicantMembership.user_id !== target.id) {
        await conn.execute(
          `UPDATE memberships SET role = ?, status = ?, joined_at = ?, updated_at = ? WHERE id = ?`,
          [MembershipRole.ORGANIZER, MembershipStatus.ACTIVE, now, now, applicantMembership.id]
        );
      }

      await conn.execute(
        `UPDATE communities
         SET lifecycle_status = ?, is_active = 1, reviewed_by_id = ?, reviewed_at = ?, review_reason = ?, updated_at = ?
         WHERE id = ?`,
        [CommunityLifecycleStatus.ACTIVE, actor.id, now, trimmedReason, now, communityId]
      );
      await conn.execute(
        `UPDATE organizations SET is_active = 1, is_verified = 1, updated_at = ? WHERE id = ?`,
        [now, community.organization_id]
      );
      action = 'approved';
    } else {
      await conn.execute(
        `UPDATE communities
         SET lifecycle_status = ?, is_active = 0, reviewed_by_id = ?, reviewed_at = ?, review_reason = ?, updated_at = ?
         WHERE id = ?`,
        [CommunityLifecycleStatus.REJECTED, actor.id, now, trimmedReason, now, communityId]
      );
      if (applicantMembership) {
        await conn.execute(
          `UPDATE memberships SET status = ?, updated_at = ? WHERE id = ?`,
          [MembershipStatus.DECLINED, now, applicantMembership.id]
        );
      }
      await conn.execute(
        `UPDATE organizations SET is_active = 0, updated_at = ? WHERE id = ?`,
        [now, community.organization_id]
      );
      action = 'rejected';
    }

    const updated = await conn.queryOne(`SELECT * FROM communities WHERE id = ?`, [communityId]);

    await audit(conn, {
      actorId: actor.id,
      communityId: updated.id,
      action: `community.${action}`,
      targetType: 'community',
      targetId: updated.id,
      metadata: {
        reason: trimmedReason,
        previous,
        result: {
          lifecycle_status: updated.lifecycle_status,
          is_active: Boolean(updated.is_active),
        },
        initial_admin_user_id: approve ? String(initialAdminUserId || applicantId) : null,
      },
    });

    if (applicantId && applicantId !== actor.id) {
      await notify(conn, {
        userId: applicantId,
        notificationType: `community_${action}`,
        title: `Community application ${action}`,
        message: `${updated.name}: ${trimmedReason}`,
        payload: { community_id: String(updated.id) },
        communityId: updated.id,
      });
    }

    return updated;
  });
}

export async function moderate(db, actor, kind, targetId, suspend, reason) {
  requireGovernanceOfficer(actor);
  const trimmedReason = String(reason || '').trim();
  if (trimmedReason.length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }
  const spec = MODERATION_MODELS[kind];
  if (!spec) {
    throw new HttpError(422, 'Invalid moderation target kind');
  }

  return db.transaction(async (conn) => {
    const item = await conn.queryOne(
      `SELECT * FROM ${spec.table} WHERE id = ? FOR UPDATE`,
      [targetId]
    );
    if (!item) {
      throw new HttpError(404, 'Moderation target not found');
    }
    if (
      kind === 'user' &&
      (item.id === actor.id ||
        item.role === PlatformRole.SUPER_ADMIN ||
        (isPrivilegedPlatformAccount(item) && actor.role !== PlatformRole.SUPER_ADMIN))
    ) {
      throw new HttpError(
        403,
        'Privileged platform accounts require separate privileged recovery procedures'
      );
    }

    if (kind === 'user' && suspend) {
      const administered = await conn.query(
        `SELECT community_id
         FROM memberships
         WHERE user_id = ? AND role = ? AND status = ?`,
        [item.id, MembershipRole.ADMIN, MembershipStatus.ACTIVE]
      );
      for (const m of administered) {
        const community = await communityForUpdate(conn, m.community_id, { active: false });
        if (community && community.lifecycle_status === CommunityLifecycleStatus.ACTIVE) {
          const removesFinalAdmin = (await activeAdminCount(conn, community.id)) <= 1;
          const removesFinalVerifiedAdmin =
            Boolean(item.email_verified_at) &&
            (await activeVerifiedAdminCount(conn, community.id)) <= 1;
          if (removesFinalAdmin || removesFinalVerifiedAdmin) {
            throw new HttpError(
              409,
              `Assign another active, verified administrator for ${community.name} before suspending this user`
            );
          }
        }
      }
    }

    if (kind === 'community') {
      if (
        [
          CommunityLifecycleStatus.DRAFT,
          CommunityLifecycleStatus.PENDING_REVIEW,
          CommunityLifecycleStatus.REJECTED,
        ].includes(item.lifecycle_status)
      ) {
        throw new HttpError(409, 'Pending or rejected applications must use the review workflow');
      }
      if (!suspend && (await activeVerifiedAdminCount(conn, item.id)) < 1) {
        throw new HttpError(
          409,
          'Assign an active, verified Community Admin before restoring this community'
        );
      }
    }

    const before = Boolean(item[spec.field]);
    const after = spec.field === 'is_active' ? !suspend : Boolean(suspend);
    if (before === after) {
      return item;
    }

    const now = new Date();
    if (kind === 'community') {
      const nextLifecycle = suspend
        ? CommunityLifecycleStatus.SUSPENDED
        : CommunityLifecycleStatus.ACTIVE;
      await conn.execute(
        `UPDATE communities SET is_active = ?, lifecycle_status = ?, updated_at = ? WHERE id = ?`,
        [after, nextLifecycle, now, item.id]
      );
    } else {
      await conn.execute(
        `UPDATE ${spec.table} SET ${spec.field} = ?, updated_at = ? WHERE id = ?`,
        [after, now, item.id]
      );
    }

    if (kind === 'user' && suspend) {
      await conn.execute(
        `UPDATE auth_sessions SET revoked_at = ?, updated_at = ? WHERE user_id = ? AND revoked_at IS NULL`,
        [now, now, item.id]
      );
    }

    const updated = await conn.queryOne(`SELECT * FROM ${spec.table} WHERE id = ?`, [item.id]);
    const communityId = kind === 'community' ? item.id : item.community_id || null;
    const action = suspend ? 'suspended' : 'restored';

    await audit(conn, {
      actorId: actor.id,
      communityId,
      targetType: kind,
      targetId: item.id,
      action: `moderation.${action}`,
      metadata: {
        reason: trimmedReason,
        previous: { [spec.field]: before },
        result: { [spec.field]: after },
      },
    });

    const recipients = new Set();
    if (kind === 'user') {
      recipients.add(item.id);
    } else if (kind === 'event' || kind === 'opportunity' || kind === 'task') {
      recipients.add(item[spec.ownerCol]);
    }
    if (communityId) {
      const admins = await conn.query(
        `SELECT user_id FROM memberships WHERE community_id = ? AND role = ? AND status = ?`,
        [communityId, MembershipRole.ADMIN, MembershipStatus.ACTIVE]
      );
      for (const a of admins) {
        recipients.add(a.user_id);
      }
    }

    const titleKind = kind.charAt(0).toUpperCase() + kind.slice(1);
    for (const recipientId of recipients) {
      await notify(conn, {
        userId: recipientId,
        notificationType: 'platform_moderation',
        title: 'Platform moderation update',
        message: `${titleKind} ${action}: ${trimmedReason}`,
        payload: { target_type: kind, target_id: String(item.id) },
        communityId,
      });
    }

    return updated;
  });
}
