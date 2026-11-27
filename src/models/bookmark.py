"""Private, per-user event bookmarks; no attendance or financial effect."""
from sqlalchemy import ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from src.database import Base
from src.models.base import GUID, TimestampMixin, UUIDPrimaryKeyMixin


class EventBookmark(UUIDPrimaryKeyMixin, TimestampMixin, Base):
    __tablename__ = 'event_bookmarks'
    __table_args__ = (UniqueConstraint('user_id', 'event_id', name='uq_event_bookmark_user_event'),)
    user_id: Mapped[object] = mapped_column(GUID(), ForeignKey('users.id', ondelete='CASCADE'), nullable=False)
    event_id: Mapped[object] = mapped_column(GUID(), ForeignKey('events.id', ondelete='CASCADE'), nullable=False)
