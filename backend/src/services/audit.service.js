import crypto from 'node:crypto';
import { toIsoUtc } from '../utils/datetime.js';

export async function audit(
  db,
  {
    actorId = null,
    action,
    targetType,
    targetId = null,
    communityId = null,
    metadata = {},
  }
) {
  const id = crypto.randomUUID();
  const occurredAt = new Date();
  const payload = metadata ?? {};

  await db.execute(
    `INSERT INTO audit_logs
       (id, actor_id, community_id, action, target_type, target_id, metadata_json, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, actorId, communityId, action, targetType, targetId, JSON.stringify(payload), occurredAt]
  );

  return {
    id,
    actor_id: actorId,
    community_id: communityId,
    action,
    target_type: targetType,
    target_id: targetId,
    metadata_json: payload,
    occurred_at: toIsoUtc(occurredAt),
  };
}
