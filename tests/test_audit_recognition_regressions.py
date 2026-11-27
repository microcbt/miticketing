"""Typed rule validation and all-or-nothing organizer decisions."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from src.database import Base
from src.models import (
    Attendance,
    AttendanceStatus,
    AttendanceVerification,
    ImpactTransaction,
    Membership,
    MembershipRole,
    PointRule,
    VerificationMethod,
)
from src.services.achievement import validate_condition
from src.services.attendance import organizer_verify
from tests.test_database import create_event_context, create_user


@pytest.mark.parametrize('condition', [
    {'operator':'Count','metric':'attendance_count','value':1},
    {'operator':'>=','metric':'nonexistent_metric','value':1},
    {'operator':'OR','conditions':[{'operator':'>=','metric':'attendance_count','value':0}, {'operator':'EXEC'}]},
    {'operator':'>=','metric':[],'value':1},
    {'operator':'Sum','metric':'attendance_events','value':1},
    {'operator':'>=','metric':'attendance_count','value':float('inf')},
])
def test_unusable_rules_rejected_even_in_unvisited_branches(condition):
    with pytest.raises(ValueError):
        validate_condition(condition)


def test_organizer_failure_rolls_back_decision_and_points(tmp_path, monkeypatch):
    engine = create_engine(f"sqlite:///{tmp_path / 'atomic.db'}")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        organizer, community, event = create_event_context(db)
        attendee = create_user(db, 'attendee@example.com', 'attendee')
        db.add(Membership(user_id=organizer.id, community_id=community.id, role=MembershipRole.ORGANIZER))
        attendance = Attendance(event_id=event.id, user_id=attendee.id, status=AttendanceStatus.CHECKED_IN,
                                checked_in_at=datetime.now(UTC))
        db.add_all([attendance, PointRule(source_type='attendance',points=10)])
        db.commit()
        attendance_id = attendance.id
        def fail(*args, **kwargs):
            raise RuntimeError('simulated delivery failure')
        monkeypatch.setattr('src.services.attendance.notify', fail)
        with pytest.raises(RuntimeError):
            organizer_verify(db, attendance, organizer, True, 'Seen at venue')
        db.rollback()
    with Session(engine) as db:
        assert db.get(Attendance, attendance_id).status == AttendanceStatus.CHECKED_IN
        assert db.scalar(select(AttendanceVerification)) is None
        assert db.scalar(select(ImpactTransaction)) is None
    engine.dispose()


def test_replayed_rejection_repairs_historical_uncompensated_points(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'repair.db'}")
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        organizer, community, event = create_event_context(db)
        attendee = create_user(db, 'attendee@example.com', 'attendee')
        db.add(Membership(user_id=organizer.id, community_id=community.id, role=MembershipRole.ORGANIZER))
        attendance = Attendance(event_id=event.id,user_id=attendee.id,status=AttendanceStatus.CHECKED_IN)
        db.add_all([attendance,PointRule(source_type='attendance',points=10)])
        db.commit()
        organizer_verify(db,attendance,organizer,True,'Accepted')
        signal = db.scalar(select(AttendanceVerification).where(AttendanceVerification.method == VerificationMethod.ORGANIZER))
        signal.is_valid = False
        signal.reason = 'Rejected'
        attendance.status = AttendanceStatus.REJECTED
        db.commit()
        for _ in range(2):
            organizer_verify(db,attendance,organizer,False,'Rejected')
        points = list(db.scalars(select(ImpactTransaction)))
        assert len(points) == 2
        assert sum(item.points for item in points) == 0
    engine.dispose()
