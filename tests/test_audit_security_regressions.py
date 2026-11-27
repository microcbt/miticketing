"""Regression cases reproduced during the September security audit."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from src.api.auth import create_one_time_token, issue_tokens
from src.config import settings
from src.database import Base, get_db
from src.main import create_app
from src.models import AuthTokenPurpose, EventStatus, Membership, MembershipRole, ProfileVisibility
from src.security_middleware import RateLimiter
from tests.test_database import create_event_context, create_user


@pytest.fixture
def context(monkeypatch):
    engine = create_engine('sqlite://', poolclass=StaticPool, connect_args={'check_same_thread': False})
    Base.metadata.create_all(engine)
    with Session(engine, expire_on_commit=False) as db:
        owner, community, event = create_event_context(db)
        member = create_user(db, 'member@example.com', 'member')
        outsider = create_user(db, 'outsider@example.com', 'outsider')
        owner.profile.visibility = ProfileVisibility.MEMBERS
        event.status = EventStatus.PUBLISHED
        db.add_all([Membership(user_id=owner.id, community_id=community.id, role=MembershipRole.ORGANIZER),
                    Membership(user_id=member.id, community_id=community.id)])
        tokens = {user.id: issue_tokens(db, user) for user in (owner, member, outsider)}
        db.commit()
        app = create_app()
        app.dependency_overrides[get_db] = lambda: db
        monkeypatch.setattr('src.main.rate_limiter', RateLimiter(limit=1000))
        with TestClient(app) as client:
            yield db, client, owner, member, outsider, community, tokens
    engine.dispose()


def headers(token):
    return {'Authorization': 'Bearer ' + token.access_token}


def test_search_and_profiles_share_members_only_policy(context):
    db, client, owner, member, outsider, community, tokens = context
    for viewer, visible in ((member, True), (outsider, False)):
        result = client.get('/api/v1/search?q=owner', headers=headers(tokens[viewer.id]))
        assert result.status_code == 200, result.text
        assert bool(result.json()['organizers']) == visible
        assert bool(result.json()['members']) == visible
        for path in (f'/api/v1/profiles/{owner.id}', f'/api/v1/profiles/organizers/{owner.id}'):
            assert client.get(path, headers=headers(tokens[viewer.id])).status_code == (200 if visible else 404)
    member.is_active = False
    db.commit()
    assert client.get(f'/api/v1/profiles/{owner.id}', headers=headers(tokens[member.id])).status_code == 404
    member.is_active = True
    community.is_active = False
    db.commit()
    assert client.get(f'/api/v1/profiles/{owner.id}', headers=headers(tokens[member.id])).status_code == 404
    assert client.get('/api/v1/search?q=owner', headers=headers(tokens[member.id])).json()['organizers'] == []


def test_private_community_membership_not_disclosed_for_public_organizer(context):
    db, client, owner, member, outsider, community, tokens = context
    owner.profile.visibility = ProfileVisibility.PUBLIC
    community.is_public = False
    db.commit()
    assert client.get('/api/v1/search?q=owner', headers=headers(tokens[outsider.id])).json()['organizers'] == []
    assert client.get('/api/v1/search?q=owner', headers=headers(tokens[member.id])).json()['organizers']


def test_logout_revokes_access_and_refresh_but_not_another_session(context):
    db, client, owner, _, _, _, tokens = context
    second = issue_tokens(db, owner)
    db.commit()
    first = tokens[owner.id]
    assert client.post('/api/v1/auth/logout', json={'refresh_token': first.refresh_token}).status_code == 204
    assert client.get('/api/v1/auth/me', headers=headers(first)).status_code == 401
    assert client.post('/api/v1/auth/refresh', json={'refresh_token': first.refresh_token}).status_code == 401
    assert client.get('/api/v1/auth/me', headers=headers(second)).status_code == 200


def test_password_reset_revokes_all_access_sessions(context, monkeypatch):
    db, client, owner, _, _, _, tokens = context
    monkeypatch.setattr(settings, 'bcrypt_rounds', 4)
    second = issue_tokens(db, owner)
    reset = create_one_time_token(db, owner, AuthTokenPurpose.PASSWORD_RESET, hours=1)
    db.commit()
    response = client.post('/api/v1/auth/password-reset/confirm', json={
        'token': reset, 'new_password': 'replacement-password-123'})
    assert response.status_code == 204, response.text
    for token in (tokens[owner.id], second):
        assert client.get('/api/v1/auth/me', headers=headers(token)).status_code == 401


def test_rate_limit_is_429_with_retry_header(monkeypatch):
    monkeypatch.setattr('src.main.rate_limiter', RateLimiter(limit=2))
    with TestClient(create_app(), raise_server_exceptions=False) as client:
        replies = [client.get('/health/validate?value=1') for _ in range(3)]
    assert [reply.status_code for reply in replies] == [200, 200, 429]
    assert replies[-1].headers['Retry-After'] == '60'
    assert replies[-1].headers['X-Content-Type-Options'] == 'nosniff'
