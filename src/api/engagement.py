"""Member evidence submission and separately authorized organizer review."""
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.api.auth import get_current_user
from src.authorization import require_community_role
from src.database import get_db
from src.models import (
    Activity,
    Contribution,
    ContributionCycle,
    ContributionType,
    EngagementDimension,
    MembershipRole,
    Profile,
    User,
)
from src.services.activity import record_activity, verify_activity
from src.services.contribution import configure_cycle, record_contribution, verify_contribution

router = APIRouter(prefix='/communities/{community_id}/engagement', tags=['engagement'])
DB = Annotated[Session, Depends(get_db)]
Actor = Annotated[User, Depends(get_current_user)]


class CycleInput(BaseModel):
    name: str = Field(min_length=2, max_length=160)
    points_cap: int = Field(ge=0, le=1000000)
    is_active: bool = True


class ContributionInput(BaseModel):
    submission_key: UUID
    cycle_id: UUID
    contribution_type: ContributionType
    amount: Decimal | None = Field(default=None, gt=0, max_digits=14, decimal_places=2)
    currency: str | None = Field(default=None, pattern=r'^[A-Z]{3}$')
    purpose: str = Field(min_length=3, max_length=5000)
    reference: str | None = Field(default=None, max_length=128)
    occurred_at: AwareDatetime
    event_id: UUID | None = None

    @model_validator(mode='after')
    def money(self):
        if self.contribution_type == ContributionType.MONETARY:
            if self.amount is None or self.currency is None:
                raise ValueError('Monetary contributions require amount and currency')
        elif self.amount is not None or self.currency is not None:
            raise ValueError('Non-monetary contributions must not claim a monetary amount')
        return self


class ActivityInput(BaseModel):
    submission_key: UUID
    activity_type: str = Field(min_length=2, max_length=80)
    dimension: EngagementDimension
    description: str = Field(min_length=3, max_length=5000)
    occurred_at: AwareDatetime
    event_id: UUID | None = None


class ReviewInput(BaseModel):
    approve: bool


def cycle_payload(item):
    return {'id': str(item.id), 'name': item.name, 'points_cap': item.points_cap, 'is_active': item.is_active}


@router.get('/cycles')
def cycles(community_id: UUID, db: DB, user: Actor):
    require_community_role(db, community_id, user, MembershipRole.MEMBER)
    return [cycle_payload(item) for item in db.scalars(select(ContributionCycle).where(
        ContributionCycle.community_id == community_id).order_by(ContributionCycle.created_at.desc()).limit(100))]


@router.post('/cycles', status_code=201)
def create_cycle(community_id: UUID, payload: CycleInput, db: DB, user: Actor):
    return cycle_payload(configure_cycle(db, user, community_id, payload.model_dump()))


@router.put('/cycles/{cycle_id}')
def update_cycle(community_id: UUID, cycle_id: UUID, payload: CycleInput, db: DB, user: Actor):
    return cycle_payload(configure_cycle(db, user, community_id, payload.model_dump(), cycle_id))


@router.post('/contributions', status_code=201)
def submit_contribution(community_id: UUID, payload: ContributionInput, db: DB, user: Actor):
    item = record_contribution(db, user, community_id=community_id, **payload.model_dump())
    return {'id': str(item.id), 'status': item.status.value}


@router.post('/activities', status_code=201)
def submit_activity(community_id: UUID, payload: ActivityInput, db: DB, user: Actor):
    item = record_activity(db, user, community_id=community_id, **payload.model_dump())
    return {'id': str(item.id), 'status': item.status.value}


@router.get('/{kind}')
def records(community_id: UUID, kind: Literal['activities', 'contributions'], db: DB, user: Actor,
            review: bool = False, offset: int = Query(0, ge=0)):
    require_community_role(db, community_id, user, MembershipRole.ORGANIZER if review else MembershipRole.MEMBER)
    model = Contribution if kind == 'contributions' else Activity
    owner = model.contributor_id if kind == 'contributions' else model.user_id
    query = select(model, Profile.display_name).outerjoin(Profile, Profile.user_id == owner).where(model.community_id == community_id)
    if not review:
        query = query.where(owner == user.id)
    return [{'id': str(item.id), 'participant': name or 'Member', 'status': item.status.value,
             'description': item.purpose if kind == 'contributions' else item.description,
             'occurred_at': item.occurred_at,
             **({'cycle_id': str(item.cycle_id) if item.cycle_id else None, 'amount': str(item.amount) if item.amount is not None else None,
                 'currency': item.currency, 'type': item.contribution_type.value} if kind == 'contributions' else {'type': item.activity_type})}
            for item, name in db.execute(query.order_by(model.created_at.desc(), model.id).offset(offset).limit(50))]


@router.post('/{kind}/{item_id}/review')
def review_record(community_id: UUID, kind: Literal['activities', 'contributions'], item_id: UUID,
                  payload: ReviewInput, db: DB, user: Actor):
    require_community_role(db, community_id, user, MembershipRole.ORGANIZER)
    model = Contribution if kind == 'contributions' else Activity
    item = db.get(model, item_id)
    if item is None or item.community_id != community_id:
        raise HTTPException(404, 'Record not found')
    (verify_contribution if kind == 'contributions' else verify_activity)(db, item, user, payload.approve)
    return {'id': str(item.id), 'status': item.status.value}
