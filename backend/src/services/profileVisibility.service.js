export async function activeViewerCommunityIds(db, viewer) {
  if (!viewer || !viewer.is_active) {
    return [];
  }
  const rows = await db.query(
    `SELECT m.community_id
     FROM memberships m
     INNER JOIN communities c ON c.id = m.community_id
     WHERE m.user_id = ?
       AND m.status = 'active'
       AND c.is_active = 1
       AND c.deleted_at IS NULL`,
    [viewer.id]
  );
  return rows.map((row) => row.community_id);
}

export function visibleProfileWhereClause(viewer, profileAlias = 'p') {
  if (!viewer || !viewer.is_active) {
    return {
      sql: `(
        ${profileAlias}.user_id IN (SELECT id FROM users WHERE is_active = 1)
        AND ${profileAlias}.visibility = 'public'
      )`,
      params: [],
    };
  }
  return {
    sql: `(
      ${profileAlias}.user_id IN (SELECT id FROM users WHERE is_active = 1)
      AND (
        ${profileAlias}.visibility = 'public'
        OR (
          ${profileAlias}.visibility = 'members'
          AND EXISTS (
            SELECT 1
            FROM memberships m_target
            INNER JOIN memberships m_viewer ON m_viewer.community_id = m_target.community_id
            INNER JOIN communities c_shared ON c_shared.id = m_target.community_id
            WHERE m_target.user_id = ${profileAlias}.user_id
              AND m_target.status = 'active'
              AND m_viewer.user_id = ?
              AND m_viewer.status = 'active'
              AND c_shared.is_active = 1
              AND c_shared.deleted_at IS NULL
          )
        )
      )
    )`,
    params: [viewer.id],
  };
}

export async function canViewProfile(db, userId, viewer) {
  const filter = visibleProfileWhereClause(viewer, 'p');
  const row = await db.queryOne(
    `SELECT p.user_id
     FROM profiles p
     WHERE p.user_id = ? AND ${filter.sql}`,
    [userId, ...filter.params]
  );
  return Boolean(row);
}
