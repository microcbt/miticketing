"""Bookmark authorization and idempotent persistence."""
from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError

from src.models import Event, EventBookmark
from src.services.event import event_discovery_filters


def save_event(db, user, event_id, saved):
    if not saved:
        db.execute(delete(EventBookmark).where(EventBookmark.user_id == user.id, EventBookmark.event_id == event_id))
        db.commit()
        return
    if not db.scalar(select(Event.id).where(Event.id == event_id, *event_discovery_filters(user))):
        raise HTTPException(404, 'Event not found')
    if db.scalar(select(EventBookmark.id).where(EventBookmark.user_id == user.id, EventBookmark.event_id == event_id)):
        return
    try:
        db.add(EventBookmark(user_id=user.id, event_id=event_id))
        db.commit()
    except IntegrityError:
        db.rollback()
        if not db.scalar(select(EventBookmark.id).where(EventBookmark.user_id == user.id, EventBookmark.event_id == event_id)):
            raise
