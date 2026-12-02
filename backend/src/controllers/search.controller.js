import { getDb } from '../config/db.js';
import { visibleContentSql } from '../services/availability.service.js';
import {
  activeViewerCommunityIds,
  visibleProfileWhereClause,
} from '../services/profileVisibility.service.js';
import { escapeLike } from '../utils/slug.js';

export async function globalSearch(req, res) {
  const db = req.app?.locals?.db || getDb();
  const user = req.user;
  const q = req.validatedQuery.q;
  const pattern = `%${escapeLike(q.toLowerCase())}%`;

  const viewerCommIds = await activeViewerCommunityIds(db, user);
  let eventAudienceSql = `c.is_public = 1`;
  const eventParams = [];
  if (viewerCommIds.length > 0) {
    const placeholders = viewerCommIds.map(() => '?').join(', ');
    eventAudienceSql = `(c.is_public = 1 OR e.community_id IN (${placeholders}))`;
    eventParams.push(...viewerCommIds);
  }
  eventParams.push(pattern);

  const events = await db.query(
    `SELECT e.id, e.title
     FROM events e
     INNER JOIN communities c ON c.id = e.community_id
     WHERE ${visibleContentSql('e')}
       AND e.status = 'published'
       AND e.deleted_at IS NULL
       AND ${eventAudienceSql}
       AND LOWER(e.title) LIKE ? ESCAPE '!'
     LIMIT 20`,
    eventParams
  );

  const communities = await db.query(
    `SELECT id, name
     FROM communities
     WHERE is_active = 1
       AND deleted_at IS NULL
       AND is_public = 1
       AND LOWER(name) LIKE ? ESCAPE '!'
     LIMIT 20`,
    [pattern]
  );

  const profileFilter = visibleProfileWhereClause(user, 'p');
  const members = await db.query(
    `SELECT p.user_id, p.username, p.display_name
     FROM profiles p
     WHERE ${profileFilter.sql}
       AND (LOWER(p.username) LIKE ? ESCAPE '!' OR LOWER(p.display_name) LIKE ? ESCAPE '!')
     LIMIT 20`,
    [...profileFilter.params, pattern, pattern]
  );

  let orgCommunityFilter = `c.is_public = 1`;
  const orgParams = [...profileFilter.params];
  if (viewerCommIds.length > 0) {
    const placeholders = viewerCommIds.map(() => '?').join(', ');
    orgCommunityFilter = `(c.is_public = 1 OR c.id IN (${placeholders}))`;
    orgParams.push(...viewerCommIds);
  }
  orgParams.push(pattern, pattern);

  const organizers = await db.query(
    `SELECT p.user_id, p.username, p.display_name, m.community_id
     FROM profiles p
     INNER JOIN memberships m ON m.user_id = p.user_id
     INNER JOIN communities c ON c.id = m.community_id
     WHERE m.role IN ('organizer', 'admin')
       AND m.status = 'active'
       AND ${profileFilter.sql}
       AND c.is_active = 1
       AND c.deleted_at IS NULL
       AND ${orgCommunityFilter}
       AND (LOWER(p.username) LIKE ? ESCAPE '!' OR LOWER(p.display_name) LIKE ? ESCAPE '!')
     LIMIT 20`,
    orgParams
  );

  let tasks = [];
  if (viewerCommIds.length > 0) {
    const placeholders = viewerCommIds.map(() => '?').join(', ');
    tasks = await db.query(
      `SELECT t.id, t.title, t.community_id
       FROM tasks t
       INNER JOIN memberships m ON m.community_id = t.community_id
       WHERE m.user_id = ?
         AND m.status = 'active'
         AND t.community_id IN (${placeholders})
         AND t.is_active = 1
         AND ${visibleContentSql('t')}
         AND LOWER(t.title) LIKE ? ESCAPE '!'
       LIMIT 20`,
      [user.id, ...viewerCommIds, pattern]
    );
  }

  return res.status(200).json({
    events: events.map((item) => ({ id: String(item.id), title: item.title })),
    communities: communities.map((item) => ({ id: String(item.id), name: item.name })),
    members: members.map((item) => ({
      id: String(item.user_id),
      username: item.username,
      display_name: item.display_name,
    })),
    organizers: organizers.map((item) => ({
      id: String(item.user_id),
      username: item.username,
      display_name: item.display_name,
      community_id: String(item.community_id),
    })),
    tasks: tasks.map((item) => ({
      id: String(item.id),
      title: item.title,
      community_id: String(item.community_id),
    })),
  });
}
