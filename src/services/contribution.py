"""Contribution verification and configurable reward service."""

from datetime import UTC, datetime

from fastapi import HTTPException
from sqlalchemy import case, func, select
from sqlalchemy.orm import Session

from src.authorization import require_community_role
from src.models import (
    ActivityStatus,
    Contribution,
    ContributionBand,
    ContributionCycle,
    Event,
    ImpactTransaction,
    ImpactTransactionStatus,
    MembershipRole,
    PlatformRole,
    User,
)
from src.services.impact import award_points
from src.services.notification import audit
from src.services.point_policy import applicable_rule
from src.services.recognition import evaluate_recognition


def record_contribution(db: Session, contributor: User, **values) -> Contribution:
    require_community_role(db, values['community_id'], contributor, MembershipRole.MEMBER)
    if values.get('submission_key'):
        db.scalar(select(User.id).where(User.id == contributor.id).with_for_update())
        existing = db.scalar(select(Contribution).where(Contribution.contributor_id == contributor.id,
            Contribution.submission_key == values['submission_key']))
        if existing:
            if existing.community_id != values['community_id']:
                raise HTTPException(409, 'Submission key is already used')
            return existing
    if values.get('cycle_id'):
        cycle = db.get(ContributionCycle, values['cycle_id'])
        if cycle is None or cycle.community_id != values['community_id'] or not cycle.is_active:
            raise HTTPException(404, 'Active contribution cycle not found')
    if values.get('event_id'):
        event = db.get(Event, values['event_id'])
        if event is None or event.community_id != values['community_id'] or event.deleted_at:
            raise HTTPException(404, 'Event not found in this community')
    contribution = Contribution(contributor_id=contributor.id, status=ActivityStatus.PENDING, **values)
    db.add(contribution); db.commit(); return contribution


def configure_cycle(db, actor, community_id, values, cycle_id=None):
    if actor.role != PlatformRole.SUPER_ADMIN:
        raise HTTPException(403, 'Only Super Admin can configure contribution cycles and caps')
    require_community_role(db, community_id, actor, MembershipRole.ADMIN)
    cycle = db.scalar(select(ContributionCycle).where(ContributionCycle.id == cycle_id)
        .with_for_update().execution_options(populate_existing=True)) if cycle_id else ContributionCycle(community_id=community_id)
    if cycle is None or cycle.community_id != community_id:
        raise HTTPException(404, 'Contribution cycle not found')
    previous = cycle.points_cap
    for field, value in values.items():
        setattr(cycle, field, value)
    db.add(cycle); db.flush()
    audit(db, actor_id=actor.id, community_id=community_id, action='contribution_cycle.configured',
          target_type='contribution_cycle', target_id=cycle.id,
          metadata={'previous_cap': previous, 'points_cap': cycle.points_cap}, commit=False)
    db.commit()
    return cycle


def verify_contribution(db: Session, contribution: Contribution, verifier: User, approve: bool):
    require_community_role(db, contribution.community_id, verifier, MembershipRole.ORGANIZER)
    # A cycle lock serializes cap updates and all awards within the project.
    cycle = db.scalar(select(ContributionCycle).where(ContributionCycle.id == contribution.cycle_id)
        .with_for_update().execution_options(populate_existing=True)) if contribution.cycle_id else None
    contribution = db.scalar(select(Contribution).where(Contribution.id == contribution.id)
        .with_for_update().execution_options(populate_existing=True))
    if contribution.contributor_id == verifier.id:
        raise HTTPException(403, 'A different organizer must verify your contribution')
    if contribution.status != ActivityStatus.PENDING:
        raise HTTPException(status_code=409, detail="Contribution already reviewed")
    contribution.status = ActivityStatus.VERIFIED if approve else ActivityStatus.REJECTED
    contribution.verified_by_id = verifier.id
    db.flush()
    audit(db, actor_id=verifier.id, community_id=contribution.community_id,
          action="contribution.verified" if approve else "contribution.rejected",
          target_type="contribution", target_id=contribution.id,
          metadata={"contributor_id": str(contribution.contributor_id)}, commit=False)
    points = 0
    if approve and contribution.amount is not None:
        band = db.scalar(select(ContributionBand).where(
            ContributionBand.currency == contribution.currency,
            ContributionBand.is_active.is_(True),
            ContributionBand.minimum_amount <= contribution.amount,
            (ContributionBand.maximum_amount.is_(None)) | (ContributionBand.maximum_amount >= contribution.amount),
            (ContributionBand.community_id == contribution.community_id) | ContributionBand.community_id.is_(None),
        ).order_by(case((ContributionBand.community_id == contribution.community_id, 0), else_=1), ContributionBand.minimum_amount.desc()))
        if band:
            points = band.points
            if cycle is None and band.per_user_period_cap is not None:
                awarded = db.scalar(select(func.coalesce(func.sum(ImpactTransaction.points), 0)).where(
                    ImpactTransaction.user_id == contribution.contributor_id,
                    ImpactTransaction.community_id == contribution.community_id,
                    ImpactTransaction.source_type == "contribution",
                    ImpactTransaction.status == ImpactTransactionStatus.POSTED,
                ))
                points = max(0, min(points, band.per_user_period_cap - awarded))
    elif approve:
        rule = applicable_rule(db, contribution.community_id, 'contribution')
        points = rule.points if rule else 0
    if approve and cycle:
        awarded = db.scalar(select(func.coalesce(func.sum(ImpactTransaction.points), 0)).where(
            ImpactTransaction.user_id == contribution.contributor_id,
            ImpactTransaction.community_id == contribution.community_id,
            ImpactTransaction.source_type == 'contribution',
            ImpactTransaction.status == ImpactTransactionStatus.POSTED,
            ImpactTransaction.source_id.in_(select(Contribution.id).where(Contribution.cycle_id == cycle.id))))
        points = max(0, min(points, cycle.points_cap - awarded))
    if approve and points > 0:
        award_points(db, user_id=contribution.contributor_id, community_id=contribution.community_id,
            source_type='contribution', source_id=contribution.id,
            idempotency_key=f'contribution:{contribution.id}:verified',
            reason=f'Verified contribution on {datetime.now(UTC).date()}', points_override=points, commit=False)
    if approve:
        evaluate_recognition(db, contribution.contributor_id, contribution.community_id, commit=False)
    db.commit()
    return contribution
