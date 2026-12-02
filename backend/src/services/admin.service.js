import crypto from 'node:crypto';
import { isUniqueConstraintError } from '../config/db.js';
import {
  CommunityLifecycleStatus,
  MembershipRole,
  MembershipStatus,
  PlatformRole,
  requireCommunityRole,
} from '../middleware/role.middleware.js';
import { HttpError } from '../utils/http.js';
import { audit } from './audit.service.js';
import { awardPoints } from './impact.service.js';
import { notify } from './notification.service.js';

export async function adjustPoints(db, communityId, targetUserId, amount, reason, admin) {
  await requireCommunityRole(db, communityId, admin, 'admin');
  const idempotencyKey = `manual:${communityId}:${targetUserId}:${admin.id}:${reason}:${amount}`;
  const transaction = await awardPoints(db, {
    userId: targetUserId,
    communityId,
    sourceType: 'manual_adjustment',
    sourceId: admin.id,
    idempotencyKey,
    reason,
    pointsOverride: amount,
  });
  await audit(db, {
    actorId: admin.id,
    communityId,
    action: 'impact.adjusted',
    targetType: 'user',
    targetId: targetUserId,
    metadata: {
      amount,
      reason,
      transaction_id: String(transaction.id),
    },
  });
  return transaction;
}

export async function manageMembershipRole(db, communityId, membershipId, actor, role, reason) {
  if (!reason || String(reason).trim().length < 3) {
    throw new HttpError(422, 'A meaningful reason is required');
  }

  return db.transaction(async (conn) => {
    const community = await conn.queryOne(
      `SELECT id, name, is_active, lifecycle_status, deleted_at
       FROM communities WHERE id = ? FOR UPDATE`,
      [communityId]
    );
    const activeRequired = actor.role !== PlatformRole.SUPER_ADMIN;
    if (
      !community ||
      community.deleted_at !== null ||
      (activeRequired &&
        (!community.is_active || community.lifecycle_status !== CommunityLifecycleStatus.ACTIVE))
    ) {
      throw new HttpError(404, 'Community not found');
    }

    if (actor.role !== PlatformRole.SUPER_ADMIN) {
      await requireCommunityRole(conn, communityId, actor, MembershipRole.ADMIN);
    }

    const item = await conn.queryOne(
      `SELECT * FROM memberships WHERE id = ? AND community_id = ? FOR UPDATE`,
      [membershipId, communityId]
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
      role !== MembershipRole.ADMIN;

    if (removesActiveAdmin) {
      const target = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [item.user_id]);
      const adminCntRow = await conn.queryOne(
        `SELECT COUNT(*) AS cnt FROM memberships
         WHERE community_id = ? AND role = 'admin' AND status = 'active'`,
        [communityId]
      );
      const verifiedAdminCntRow = await conn.queryOne(
        `SELECT COUNT(*) AS cnt
         FROM memberships m
         INNER JOIN users u ON u.id = m.user_id
         WHERE m.community_id = ?
           AND m.role = 'admin'
           AND m.status = 'active'
           AND u.is_active = 1
           AND u.email_verified_at IS NOT NULL`,
        [communityId]
      );
      const removesFinalAdmin = Number(adminCntRow?.cnt || 0) <= 1;
      const removesFinalVerifiedAdmin =
        target &&
        Boolean(target.is_active) &&
        target.email_verified_at !== null &&
        Number(verifiedAdminCntRow?.cnt || 0) <= 1;
      if (removesFinalAdmin || removesFinalVerifiedAdmin) {
        throw new HttpError(
          409,
          'Assign another active, verified Community Admin before removing this administrator'
        );
      }
    }

    if (role === MembershipRole.ADMIN) {
      const target = await conn.queryOne(`SELECT * FROM users WHERE id = ?`, [item.user_id]);
      if (!target || !target.is_active) {
        throw new HttpError(404, 'Active user not found');
      }
      if (target.email_verified_at === null) {
        throw new HttpError(422, 'Community administrators must have a verified email');
      }
      if (target.role === PlatformRole.SUPER_ADMIN) {
        throw new HttpError(
          403,
          'Super Admin authority must remain separate from community membership'
        );
      }
    }

    if (![MembershipStatus.ACTIVE, MembershipStatus.SUSPENDED].includes(item.status)) {
      throw new HttpError(409, 'Only established memberships can change role');
    }

    if (item.role === role) {
      return item;
    }

    const previous = { role: item.role, status: item.status };
    const now = new Date();
    await conn.execute(`UPDATE memberships SET role = ?, updated_at = ? WHERE id = ?`, [
      role,
      now,
      item.id,
    ]);

    await audit(conn, {
      actorId: actor.id,
      communityId,
      action: 'membership.role_changed',
      targetType: 'membership',
      targetId: item.id,
      metadata: {
        reason,
        previous,
        result: { role, status: item.status },
      },
    });

    if (actor.id !== item.user_id) {
      await notify(conn, {
        userId: item.user_id,
        notificationType: 'membership_role_changed',
        title: 'Community membership updated',
        message: `${community.name}: role changed. ${reason}`,
        payload: { community_id: String(communityId) },
        communityId,
      });
    }

    return conn.queryOne(`SELECT * FROM memberships WHERE id = ?`, [item.id]);
  });
}

export async function insertWithSlugConflict(fn) {
  try {
    return await fn();
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      throw new HttpError(409, 'Configuration slug already exists');
    }
    throw err;
  }
}

export function newUuid() {
  return crypto.randomUUID();
}
