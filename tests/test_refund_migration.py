"""Refund migrations run only against isolated temporary databases."""
from datetime import UTC, datetime
from io import StringIO
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine, inspect
from sqlalchemy.orm import Session

from src.config import settings
from src.models import Activity, EngagementDimension
from tests.test_database import create_event_context


def test_refund_migration_round_trip_and_schema(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'refund-migration.db'}"
    monkeypatch.setattr(settings, 'database_url', url)
    config = Config('alembic.ini')
    command.upgrade(config, 'head')
    command.check(config)
    engine = create_engine(url)
    assert 'payment_refunds' in inspect(engine).get_table_names()
    engine.dispose()
    command.downgrade(config, '0a1b2c3d4e5f')
    command.upgrade(config, 'head')
    command.check(config)


def test_refund_postgres_ddl_compiles_without_connecting(monkeypatch):
    monkeypatch.setattr(settings, 'database_url', 'postgresql+psycopg://unused@localhost/unused')
    output = StringIO()
    config = Config('alembic.ini', output_buffer=output)
    command.upgrade(config, '0a1b2c3d4e5f:head', sql=True)
    assert 'CREATE TABLE payment_refunds' in output.getvalue()
    assert 'uq_payment_refund_scope' in output.getvalue()
    assert 'CREATE TABLE contribution_cycles' in output.getvalue()
    assert 'uq_activity_submission' in output.getvalue()
    assert 'uq_contribution_submission' in output.getvalue()


def test_downgrade_preserves_activity_submission_history(tmp_path, monkeypatch):
    url = f"sqlite:///{tmp_path / 'populated-migration.db'}"
    monkeypatch.setattr(settings, 'database_url', url)
    config = Config('alembic.ini')
    command.upgrade(config, 'head')
    engine = create_engine(url)
    key = uuid4()
    with Session(engine) as db:
        user, community, _event = create_event_context(db)
        activity = Activity(user_id=user.id, community_id=community.id,
                            activity_type='service', dimension=EngagementDimension.SERVICE,
                            occurred_at=datetime.now(UTC), submission_key=key)
        db.add(activity)
        db.commit()
        activity_id = activity.id
    with pytest.raises(RuntimeError, match='idempotency records must be retained'):
        command.downgrade(config, '2c3d4e5f6071')
    with Session(engine) as db:
        assert db.get(Activity, activity_id).submission_key == key
    engine.dispose()
