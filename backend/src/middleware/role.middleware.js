import { HttpError } from '../utils/http.js';

export const PlatformRole = Object.freeze({
  PARTICIPANT: 'participant',
  OPS_ADMIN: 'ops_admin',
  SUPER_ADMIN: 'super_admin',
});

export const GOVERNANCE_ROLES = Object.freeze([
  PlatformRole.SUPER_ADMIN,
  PlatformRole.OPS_ADMIN,
]);

export const MembershipRole = Object.freeze({
  MEMBER: 'member',
  ORGANIZER: 'organizer',
  ADMIN: 'admin',
});

export const MembershipStatus = Object.freeze({
  INVITED: 'invited',
  PENDING: 'pending',
  DECLINED: 'declined',
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  LEFT: 'left',
});

export const CommunityLifecycleStatus = Object.freeze({
  DRAFT: 'draft',
  PENDING_REVIEW: 'pending_review',
  ACTIVE: 'active',
  REJECTED: 'rejected',
  SUSPENDED: 'suspended',
});

export const EventStaffRole = Object.freeze({
  MANAGER: 'manager',
  CHECK_IN: 'check_in',
  TICKET_VALIDATOR: 'ticket_validator',
  ATTENDANCE_VERIFIER: 'attendance_verifier',
});

export const ROLE_RANK = Object.freeze({
  [MembershipRole.MEMBER]: 1,
  [MembershipRole.ORGANIZER]: 2,
  [MembershipRole.ADMIN]: 3,
});

export const EVENT_MANAGEMENT_STAFF_ROLES = Object.freeze([EventStaffRole.MANAGER]);

export const EVENT_ADMISSION_STAFF_ROLES = Object.freeze([
  EventStaffRole.MANAGER,
  EventStaffRole.CHECK_IN,
  EventStaffRole.TICKET_VALIDATOR,
  EventStaffRole.ATTENDANCE_VERIFIER,
]);

export const EVENT_ATTENDANCE_STAFF_ROLES = Object.freeze([
  EventStaffRole.MANAGER,
  EventStaffRole.ATTENDANCE_VERIFIER,
]);

function actingAdminMembership(communityId, user) {
  return {
    id: null,
    community_id: communityId,
    user_id: user.id,
    role: MembershipRole.ADMIN,
    status: MembershipStatus.ACTIVE,
  };
}

export function requirePlatformRoles(...allowedRoles) {
  return function platformRoleGuard(req, _res, next) {
    if (!req.user) {
      return next(new HttpError(401, 'Not authenticated'));
    }
    if (!allowedRoles.includes(req.user.role)) {
      return next(new HttpError(403, 'Insufficient platform role'));
    }
    return next();
  };
}

export function isGovernanceOfficer(user) {
  return Boolean(user) && GOVERNANCE_ROLES.includes(user.role);
}

export function requireGovernanceOfficer(user) {
  if (!isGovernanceOfficer(user)) {
    throw new HttpError(403, 'Platform governance access required');
  }
}

export function isPrivilegedPlatformAccount(user) {
  return Boolean(user) && GOVERNANCE_ROLES.includes(user.role);
}

export async function requireCommunityRole(
  db,
  communityId,
  currentUser,
  minimumRole = MembershipRole.MEMBER
) {
  const community = await db.queryOne(
    `SELECT id, is_active, lifecycle_status, deleted_at
     FROM communities
     WHERE id = ?`,
    [communityId]
  );
  if (!community || community.deleted_at !== null) {
    throw new HttpError(404, 'Community not found');
  }
  if (currentUser.role === PlatformRole.SUPER_ADMIN) {
    return actingAdminMembership(communityId, currentUser);
  }
  if (!community.is_active || community.lifecycle_status !== CommunityLifecycleStatus.ACTIVE) {
    throw new HttpError(403, 'Community is not active');
  }
  const membership = await db.queryOne(
    `SELECT id, community_id, user_id, role, status, joined_at
     FROM memberships
     WHERE community_id = ? AND user_id = ? AND status = ?`,
    [communityId, currentUser.id, MembershipStatus.ACTIVE]
  );
  if (!membership || (ROLE_RANK[membership.role] || 0) < (ROLE_RANK[minimumRole] || 0)) {
    throw new HttpError(403, 'Insufficient community role');
  }
  return membership;
}

async function hasActiveEventStaff(db, eventId, userId, staffRoles) {
  if (Array.isArray(staffRoles) && staffRoles.length > 0) {
    const placeholders = staffRoles.map(() => '?').join(', ');
    const row = await db.queryOne(
      `SELECT id FROM event_staff
       WHERE event_id = ? AND user_id = ? AND is_active = 1 AND role IN (${placeholders})`,
      [eventId, userId, ...staffRoles]
    );
    return Boolean(row);
  }
  const row = await db.queryOne(
    `SELECT id FROM event_staff
     WHERE event_id = ? AND user_id = ? AND is_active = 1`,
    [eventId, userId]
  );
  return Boolean(row);
}

export async function requireEventOwnershipAuthority(db, event, user) {
  if (user.role === PlatformRole.SUPER_ADMIN) {
    return actingAdminMembership(event.community_id, user);
  }
  const membership = await requireCommunityRole(
    db,
    event.community_id,
    user,
    MembershipRole.MEMBER
  );
  if (membership.role === MembershipRole.ADMIN || event.organizer_id === user.id) {
    return membership;
  }
  throw new HttpError(403, 'Event ownership required');
}

export async function requireEventStaffAuthority(db, event, user, { staffRoles = null } = {}) {
  if (user.role === PlatformRole.SUPER_ADMIN) {
    return actingAdminMembership(event.community_id, user);
  }
  const membership = await requireCommunityRole(
    db,
    event.community_id,
    user,
    MembershipRole.MEMBER
  );
  if (membership.role === MembershipRole.ADMIN || event.organizer_id === user.id) {
    return membership;
  }
  if (await hasActiveEventStaff(db, event.id, user.id, staffRoles)) {
    return membership;
  }
  throw new HttpError(403, 'Event staff authority required');
}

export async function requireTaskManagementAuthority(db, task, user, { action = 'manage' } = {}) {
  if (user.role === PlatformRole.SUPER_ADMIN) {
    return actingAdminMembership(task.community_id, user);
  }
  const membership = await requireCommunityRole(
    db,
    task.community_id,
    user,
    MembershipRole.ORGANIZER
  );
  if (membership.role === MembershipRole.ADMIN || task.created_by_id === user.id) {
    return membership;
  }
  throw new HttpError(403, `Task ownership required to ${action} this task`);
}

export function requireResourceOwnerOrSuperAdmin(ownerId, currentUser) {
  if (currentUser.id !== ownerId && currentUser.role !== PlatformRole.SUPER_ADMIN) {
    throw new HttpError(403, 'Resource ownership required');
  }
}
