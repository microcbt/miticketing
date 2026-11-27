"""One visibility policy for profiles and all profile discovery surfaces."""

from sqlalchemy import and_, or_, select
from sqlalchemy.orm import Session, aliased

from src.models import Community, Membership, MembershipStatus, Profile, ProfileVisibility, User


def active_viewer_communities(viewer: User | None):
    membership = aliased(Membership)
    return select(membership.community_id).join(Community).where(
        membership.user_id == viewer.id if viewer is not None and viewer.is_active else False,
        membership.status == MembershipStatus.ACTIVE,
        Community.is_active.is_(True), Community.deleted_at.is_(None),
    )


def visible_profile_filter(viewer: User | None):
    membership = aliased(Membership)
    shared = select(membership.id).where(
        membership.user_id == Profile.user_id,
        membership.status == MembershipStatus.ACTIVE,
        membership.community_id.in_(active_viewer_communities(viewer)),
    ).exists()
    return and_(
        Profile.user_id.in_(select(User.id).where(User.is_active.is_(True))),
        or_(Profile.visibility == ProfileVisibility.PUBLIC,
            and_(Profile.visibility == ProfileVisibility.MEMBERS, shared)),
    )


def can_view_profile(db: Session, user_id, viewer: User | None) -> bool:
    return db.scalar(select(Profile.user_id).where(
        Profile.user_id == user_id, visible_profile_filter(viewer),
    )) is not None
