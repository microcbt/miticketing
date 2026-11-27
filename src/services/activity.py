"""Community activity recording and verification service."""

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.authorization import require_community_role
from src.models import Activity, ActivityStatus, Event, MembershipRole, User
from src.services.impact import award_points
from src.services.notification import audit
from src.services.recognition import evaluate_recognition


def record_activity(db: Session, user: User, **values) -> Activity:
    require_community_role(db, values['community_id'], user, MembershipRole.MEMBER)
    if values.get('submission_key'):
        db.scalar(select(User.id).where(User.id == user.id).with_for_update())
        existing = db.scalar(select(Activity).where(Activity.user_id == user.id,
            Activity.submission_key == values['submission_key']))
        if existing:
            if existing.community_id != values['community_id']:
                raise HTTPException(409, 'Submission key is already used')
            return existing
    if values.get('event_id'):
        event = db.get(Event, values['event_id'])
        if event is None or event.community_id != values['community_id'] or event.deleted_at:
            raise HTTPException(404, 'Event not found in this community')
    activity = Activity(user_id=user.id, status=ActivityStatus.PENDING, **values)
    db.add(activity)
    db.commit()
    return activity


def verify_activity(db: Session, activity: Activity, verifier: User, approve: bool) -> Activity:
    require_community_role(db, activity.community_id, verifier, MembershipRole.ORGANIZER)
    activity = db.scalar(select(Activity).where(Activity.id == activity.id).with_for_update()
        .execution_options(populate_existing=True))
    if activity.user_id == verifier.id:
        raise HTTPException(403, 'A different organizer must verify your activity')
    if activity.status != ActivityStatus.PENDING:
        raise HTTPException(status_code=409, detail="Activity already reviewed")
    activity.status = ActivityStatus.VERIFIED if approve else ActivityStatus.REJECTED
    activity.verified_by_id = verifier.id
    db.flush()
    if approve:
        source_type = f"{activity.dimension.value}_activity"
        award_points(
            db,
            user_id=activity.user_id,
            community_id=activity.community_id,
            source_type=source_type,
            source_id=activity.id,
            idempotency_key=f"activity:{activity.id}:verified",
            reason=f"Verified activity: {activity.activity_type}",
            event_id=activity.event_id,
            commit=False,
        )
        evaluate_recognition(db, activity.user_id, activity.community_id, commit=False)
    audit(db, actor_id=verifier.id, community_id=activity.community_id, action='activity.reviewed',
          target_type='activity', target_id=activity.id, metadata={'approved': approve}, commit=False)
    db.commit()
    return activity
