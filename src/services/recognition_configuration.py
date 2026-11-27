"""Complete definition editing without rewriting historical awards."""
from fastapi import HTTPException
from sqlalchemy import delete, select

from src.authorization import require_community_role
from src.models import (
    AchievementRule,
    Badge,
    MembershipRole,
    Milestone,
    MilestoneRequirement,
    Rank,
    RankRequirement,
)
from src.services.achievement import SCALAR_METRICS, validate_condition, validate_reward
from src.services.notification import audit

MODELS = {'achievement-rules': AchievementRule, 'badges': Badge, 'milestones': Milestone, 'ranks': Rank}


def definition(db, community_id, actor, kind, item_id):
    require_community_role(db, community_id, actor, MembershipRole.ADMIN)
    model = MODELS.get(kind)
    item = db.get(model, item_id) if model else None
    if item is None or item.community_id != community_id:
        raise HTTPException(404, 'Definition not found')
    return item


def definition_payload(db, item, kind):
    fields = {'achievement-rules': ['condition_tree', 'reward_definition'],
              'badges': ['icon_url', 'category', 'requirements', 'reward_points', 'is_visible'],
              'milestones': ['icon_url', 'reward_points'],
              'ranks': ['icon_url', 'minimum_points', 'sort_order']}[kind]
    result = {name: getattr(item, name) for name in ['name', 'slug', 'description', *fields]}
    if kind == 'milestones':
        result['requirements'] = [{'metric': row.metric, 'operator': row.operator, 'threshold': row.threshold}
            for row in db.scalars(select(MilestoneRequirement).where(MilestoneRequirement.milestone_id == item.id))]
    if kind == 'ranks':
        result['requirements'] = [{'requirement_type': row.requirement_type, 'reference_id': str(row.reference_id) if row.reference_id else None, 'threshold': row.threshold}
            for row in db.scalars(select(RankRequirement).where(RankRequirement.rank_id == item.id))]
    return result


def replace_definition(db, community_id, actor, kind, item_id, payload):
    item = definition(db, community_id, actor, kind, item_id)
    values = payload.model_dump()
    if kind == 'badges' and values['slug'] != item.slug:
        referenced = any((rule.reward_definition or {}).get('badge') == item.slug
                         for rule in db.scalars(select(AchievementRule).where(
                             AchievementRule.community_id == community_id)))
        if referenced:
            raise HTTPException(409, 'Update achievement reward references before renaming this badge slug')
    try:
        if kind == 'achievement-rules':
            validate_condition(values['condition_tree']); validate_reward(values['reward_definition'])
            slug = values['reward_definition'].get('badge')
            if slug and not db.scalar(select(Badge.id).where(Badge.community_id == community_id, Badge.slug == slug, Badge.is_active.is_(True))):
                raise ValueError('Reward badge must be active in this community')
        if kind == 'badges' and values['requirements']:
            validate_condition(values['requirements'])
        if kind == 'milestones' and any(row['metric'] not in SCALAR_METRICS for row in values['requirements']):
            raise ValueError('Unsupported milestone metric')
        if kind == 'ranks':
            for row in values['requirements']:
                if row['requirement_type'] in {'badge', 'milestone'}:
                    referenced = db.get(Badge if row['requirement_type'] == 'badge' else Milestone, row['reference_id']) if row['reference_id'] else None
                    if referenced is None or referenced.community_id != community_id:
                        raise ValueError('Rank reference must belong to this community')
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if kind in {'ranks', 'milestones'}:
        model, parent = (RankRequirement, 'rank_id') if kind == 'ranks' else (MilestoneRequirement, 'milestone_id')
        db.execute(delete(model).where(getattr(model, parent) == item.id))
        db.add_all(model(**{parent: item.id}, **row) for row in values.pop('requirements'))
    for field, value in values.items():
        setattr(item, field, value)
    audit(db, actor_id=actor.id, community_id=community_id, action='recognition.definition_updated',
          target_type=kind, target_id=item.id, metadata={'fields': sorted(values)}, commit=False)
    db.commit()
    return definition_payload(db, item, kind)
