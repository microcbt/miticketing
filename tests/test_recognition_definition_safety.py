"""Definition maintenance keeps reward references intact and tenant scoped."""
from sqlalchemy import select

from src.models import AchievementRule, Badge, Membership, MembershipRole
from tests.test_audit_security_regressions import (
    context as context,  # noqa: PLC0414 -- pytest fixture re-export
)
from tests.test_audit_security_regressions import headers


def test_badge_reference_cannot_be_broken_and_definition_is_admin_only(context):
    db, client, owner, member, outsider, community, tokens = context
    membership = db.scalar(select(Membership).where(
        Membership.user_id == owner.id, Membership.community_id == community.id))
    membership.role = MembershipRole.ADMIN
    badge = Badge(community_id=community.id, name='Contributor', slug='contributor',
                  category='contribution', requirements={}, reward_points=0)
    rule = AchievementRule(community_id=community.id, name='Contribution reward', slug='contribution-reward',
                           condition_tree={'operator': '>=', 'metric': 'contribution_count', 'value': 1},
                           reward_definition={'badge': 'contributor'})
    db.add_all([badge, rule])
    db.commit()
    path = f'/api/v1/admin/communities/{community.id}/definitions/badges/{badge.id}'
    for user in (member, outsider):
        assert client.get(path, headers=headers(tokens[user.id])).status_code == 403
    response = client.get(path, headers=headers(tokens[owner.id]))
    assert response.status_code == 200, response.text
    payload = response.json()
    payload['slug'] = 'renamed'
    response = client.put(path, json=payload, headers=headers(tokens[owner.id]))
    assert response.status_code == 409, response.text
    db.refresh(badge)
    assert badge.slug == 'contributor'
    payload['slug'] = 'contributor'
    payload['name'] = 'Community contributor'
    response = client.put(path, json=payload, headers=headers(tokens[owner.id]))
    assert response.status_code == 200, response.text
    db.refresh(badge)
    assert badge.name == 'Community contributor'
    assert rule.reward_definition == {'badge': 'contributor'}
