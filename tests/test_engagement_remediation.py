"""Tenant boundaries, project caps and replay protection for contributions."""
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import select

from src.models import Contribution, Event, EventStatus, ImpactTransaction, PlatformRole, PointRule
from tests.test_audit_security_regressions import (
    context as context,  # noqa: PLC0414 -- pytest fixture re-export
)
from tests.test_audit_security_regressions import headers


def test_staff_assignments_hide_inactive_communities_and_other_users(context):
    from src.models import CommunityLifecycleStatus, EventStaff, EventStaffRole

    db, client, _owner, member, outsider, community, tokens = context
    event = db.scalar(select(Event))
    db.add(EventStaff(event_id=event.id, user_id=member.id, role=EventStaffRole.CHECK_IN))
    community.lifecycle_status = CommunityLifecycleStatus.ACTIVE
    db.commit()
    path = '/api/v1/events/staff/mine'
    result = client.get(path, headers=headers(tokens[member.id]))
    assert result.status_code == 200
    assert [row['id'] for row in result.json()] == [str(event.id)]
    assert client.get(path, headers=headers(tokens[outsider.id])).json() == []
    community.lifecycle_status = CommunityLifecycleStatus.SUSPENDED
    db.commit()
    assert client.get(path, headers=headers(tokens[member.id])).json() == []


def test_project_caps_are_super_admin_only_and_project_scoped(context):
    db, client, organizer, member, outsider, community, tokens = context
    root = f'/api/v1/communities/{community.id}/engagement'
    admin_headers = headers(tokens[organizer.id])
    member_headers = headers(tokens[member.id])
    cycle = {'name': 'Project one', 'points_cap': 5}
    assert client.post(root + '/cycles', json=cycle, headers=admin_headers).status_code == 403
    organizer.role = PlatformRole.SUPER_ADMIN
    db.add(PointRule(community_id=community.id, source_type='contribution', points=4)); db.commit()
    created = client.post(root + '/cycles', json=cycle, headers=admin_headers)
    assert created.status_code == 201, created.text
    cycle_id = created.json()['id']
    second = client.post(root + '/cycles', json={'name': 'Project two', 'points_cap': 5}, headers=admin_headers).json()['id']
    def submit(project):
        payload = {'cycle_id': project, 'submission_key': str(uuid4()), 'contribution_type': 'services',
                   'purpose': 'Mentoring evidence', 'occurred_at': datetime.now(UTC).isoformat()}
        created = client.post(root + '/contributions', json=payload, headers=member_headers)
        assert created.status_code == 201, created.text
        replay = client.post(root + '/contributions', json=payload, headers=member_headers)
        assert replay.json()['id'] == created.json()['id']
        review = client.post(root + f"/contributions/{created.json()['id']}/review", json={'approve': True}, headers=admin_headers)
        assert review.status_code == 200, review.text
        assert client.post(root + f"/contributions/{created.json()['id']}/review", json={'approve': True}, headers=admin_headers).status_code == 409
    submit(cycle_id); submit(cycle_id); submit(second)
    points = list(db.scalars(select(ImpactTransaction.points).order_by(ImpactTransaction.created_at)))
    assert points == [4, 1, 4]
    assert len(list(db.scalars(select(Contribution)))) == 3
    assert client.get(root + '/contributions?review=true', headers=member_headers).status_code == 403
    assert client.get(root + '/contributions', headers=headers(tokens[outsider.id])).status_code == 403
    assert client.put(root + f'/cycles/{cycle_id}', json={'name': 'Project one', 'points_cap': 10}, headers=member_headers).status_code == 403
    assert client.put(root + f'/cycles/{cycle_id}', json={'name': 'Project one', 'points_cap': 10}, headers=admin_headers).status_code == 200
    submit(cycle_id)
    assert sum(db.scalars(select(ImpactTransaction.points))) == 13


def test_bookmarks_do_not_expose_private_events_or_other_users(context):
    db, client, organizer, member, outsider, community, tokens = context
    event = db.scalar(select(Event))
    event.status = EventStatus.PUBLISHED; community.is_public = False; db.commit()
    url = f'/api/v1/events/{event.id}/bookmark'
    assert client.put(url, headers=headers(tokens[outsider.id])).status_code == 404
    for _ in range(2):
        assert client.put(url, headers=headers(tokens[member.id])).status_code == 204
    mine = client.get('/api/v1/events/bookmarks/mine', headers=headers(tokens[member.id])).json()
    assert len(mine) == 1
    assert client.get('/api/v1/events/bookmarks/mine', headers=headers(tokens[organizer.id])).json() == []
    assert client.get(url, headers=headers(tokens[member.id])).json() == {'saved': True}
    assert client.delete(url, headers=headers(tokens[member.id])).status_code == 204
    assert client.get(url, headers=headers(tokens[member.id])).json() == {'saved': False}


def test_invalid_or_foreign_cycle_does_not_create_evidence(context):
    db, client, _organizer, member, _outsider, community, tokens = context
    result = client.post(f'/api/v1/communities/{community.id}/engagement/contributions',
        headers=headers(tokens[member.id]), json={'cycle_id': str(uuid4()), 'submission_key': str(uuid4()),
            'contribution_type': 'monetary', 'amount': '20.01', 'currency': 'NGN',
            'purpose': 'Evidence reference', 'occurred_at': datetime.now(UTC).isoformat()})
    assert result.status_code == 404
    assert list(db.scalars(select(Contribution))) == []
