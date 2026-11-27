"""External delivery cannot escape a rolled-back business transaction."""
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from src.database import Base
from src.models import Notification, NotificationPreference, ScheduledNotification
from src.services.notification import notify
from tests.test_database import create_event_context


def test_deferred_channels_rollback_and_commit(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'outbox.db'}")
    Base.metadata.create_all(engine)
    class NeverSend:
        def send(self, *args):
            raise AssertionError('Provider invoked before business commit')
    with Session(engine) as db:
        user, community, _event = create_event_context(db)
        user_id, community_id = user.id, community.id
        db.add(NotificationPreference(user_id=user_id, email_enabled=True, push_enabled=True)); db.commit()
        notify(db, user_id, 'badge_awarded', 'Award', 'Verified', community_id=community_id,
               email_sender=NeverSend(), push_sender=NeverSend(), commit=False)
        db.flush(); db.rollback()
        assert list(db.scalars(select(Notification))) == []
        assert list(db.scalars(select(ScheduledNotification))) == []
        notify(db, user_id, 'badge_awarded', 'Award', 'Verified', community_id=community_id,
               deduplication_key='one-award', email_sender=NeverSend(), push_sender=NeverSend(), commit=False)
        db.commit()
        assert len(list(db.scalars(select(Notification)))) == 1
        assert len(list(db.scalars(select(ScheduledNotification)))) == 2
    engine.dispose()
