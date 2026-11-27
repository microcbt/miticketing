"""Run the scheduled notification worker against the configured database."""
import os
import time

from src.database import SessionLocal
from src.services.notification_worker import process_scheduled_notifications
from src.services.ticket import expire_pending_orders


class ConfiguredSender:
    def send(self, user_id, notification_type, title, message, payload):
        # Scheduled work currently targets in-app delivery. Channel adapters are
        # invoked by immediate notification dispatch according to preferences/rules.
        from src.services.notification import notify
        with SessionLocal() as db:
            community_id = payload.get("community_id") if isinstance(payload, dict) else None
            channel = payload.get('_external_channel') if isinstance(payload, dict) else None
            if channel:
                from src.models import NotificationPreference, NotificationRule, User
                from src.notifications.email import get_email_sender
                from src.notifications.push import get_push_sender
                user = db.get(User, user_id)
                preference = db.query(NotificationPreference).filter_by(user_id=user_id).one_or_none()
                rule = db.query(NotificationRule).filter_by(community_id=community_id,
                    notification_type=notification_type, is_active=True).one_or_none() if community_id else None
                if user is None or not user.is_active or preference is None or notification_type in preference.muted_types:
                    return
                if channel == 'email' and preference.email_enabled and (rule is None or rule.email_enabled):
                    get_email_sender().send(user.email, title, message)
                elif channel == 'push' and preference.push_enabled and (rule is None or rule.push_enabled):
                    get_push_sender().send(user_id, title, message, payload.get('content', {}))
                return
            notify(db, user_id, notification_type, title, message, payload,
                   community_id=community_id)


def run_once() -> int:
    with SessionLocal() as db:
        expire_pending_orders(db)
        return process_scheduled_notifications(
            db, ConfiguredSender(), batch_size=int(os.getenv("NOTIFICATION_WORKER_BATCH_SIZE", "100"))
        )


def main() -> None:
    while True:
        run_once()
        time.sleep(60)


if __name__ == "__main__":
    main()
