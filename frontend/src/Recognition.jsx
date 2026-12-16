import { useEffect, useState } from 'react';
import { apiJson, ApiError } from './api';
import { EmptyState } from './AppShell';

const HISTORY_KIND_LABELS = {
  event_attendance: { label: 'Verified event participation', chip: 'chip-green' },
  task_completion: { label: 'Completed assignment', chip: 'chip-blue' },
  activity: { label: 'Verified activity', chip: 'chip-teal' },
  contribution: { label: 'Verified contribution', chip: 'chip-yellow' },
};

export function Recognition({ token, communityId }) {
  const [communities, setCommunities] = useState([]);
  const [selectedCommunityId, setSelectedCommunityId] = useState(communityId || '');
  const [data, setData] = useState(null);
  const [leaderboard, setLeaderboard] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState('overview');

  useEffect(() => {
    if (communityId) {
      setSelectedCommunityId(communityId);
      return;
    }
    let active = true;
    apiJson('communities/me', {}, token)
      .then(items => {
        if (!active) return;
        const list = (items || []).filter(
          item => item.membership?.status === 'active' && item.community?.is_active !== false
        );
        setCommunities(list);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [token, communityId]);

  const activeCommunity = communityId || selectedCommunityId;

  useEffect(() => {
    setLoading(true);
    setError('');
    const profilePath = activeCommunity
      ? `profiles/me?community_id=${encodeURIComponent(activeCommunity)}`
      : 'profiles/me';
    const promises = [
      apiJson(profilePath, {}, token).then(setData),
    ];
    if (activeCommunity) {
      promises.push(
        apiJson(`leaderboards/${activeCommunity}`, {}, token)
          .then(setLeaderboard)
          .catch(() => setLeaderboard(null))
      );
    } else {
      setLeaderboard(null);
    }
    Promise.all(promises)
      .catch(e => setError(e instanceof ApiError ? e.message : 'Unable to load achievements'))
      .finally(() => setLoading(false));
  }, [token, activeCommunity]);

  if (loading) {
    return (
      <div>
        <div className="page-header">
          <div className="page-header-text">
            <p className="eyebrow">Recognition</p>
            <h1>Achievements &amp; contribution history</h1>
          </div>
        </div>
        <p role="status" className="text-muted">Loading your achievements…</p>
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <div className="page-header">
          <div className="page-header-text">
            <p className="eyebrow">Recognition</p>
            <h1>Achievements &amp; contribution history</h1>
          </div>
        </div>
        <p role="alert" className="error">{error}</p>
      </div>
    );
  }

  if (!data) return null;

  const nextRankPct = data.next_rank
    ? Math.max(0, Math.min(100, 100 - Math.round((data.next_rank.points_remaining / ((data.impact_points ?? 0) + data.next_rank.points_remaining)) * 100)))
    : 100;

  const history = data.contribution_history || [];
  const dimensions = data.engagement_dimensions || {
    participation: data.events_attended ?? 0,
    execution: data.tasks_completed ?? 0,
    service: data.service_activities ?? 0,
    leadership: data.leadership_activities ?? 0,
    contribution: data.contributions ?? 0,
  };

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'history', label: `Contribution history (${history.length})` },
    { id: 'badges', label: `Badges (${data.badges?.length ?? 0})` },
    { id: 'milestones', label: `Milestones (${data.milestones?.length ?? 0})` },
    ...(activeCommunity ? [{ id: 'leaderboard', label: 'Leaderboard' }] : []),
  ];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Recognition</p>
          <h1>Achievements &amp; contribution history</h1>
          <p>Your verified event participation, completed assignments, volunteering, badges, milestones, and rank progression.</p>
        </div>
        {!communityId && communities.length > 0 && (
          <div className="page-header-actions">
            <label style={{ margin: 0, minWidth: '13rem' }}>
              <span className="label-text">Community scope</span>
              <select
                value={selectedCommunityId}
                onChange={e => setSelectedCommunityId(e.target.value)}
              >
                <option value="">All communities</option>
                {communities.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.community?.name || item.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>

      {/* Impact Points hero */}
      <div className="panel" style={{ background: 'linear-gradient(135deg, var(--tv-ink) 0%, var(--tv-ink-secondary) 100%)', color: '#fff', marginBottom: '1.5rem', borderRadius: 'var(--tv-radius-xl)' }}>
        <p style={{ color: 'rgba(255,255,255,.7)', fontSize: '.85rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.1em', margin: '0 0 .5rem' }}>Total Impact Points</p>
        <p style={{ fontSize: 'clamp(2.5rem,6vw,4rem)', fontWeight: 900, letterSpacing: '-.04em', margin: '0 0 .5rem', color: '#fff' }}>
          {(data.impact_points ?? 0).toLocaleString()}
        </p>
        {data.rank && (
          <span style={{ display: 'inline-block', background: 'rgba(255,255,255,.15)', color: '#fff', padding: '.25rem .75rem', borderRadius: 'var(--tv-radius-full)', fontSize: '.85rem', fontWeight: 700 }}>
            {data.rank.name}
          </span>
        )}
        {data.next_rank && (
          <div style={{ marginTop: '1rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '.8rem', color: 'rgba(255,255,255,.7)', marginBottom: '.35rem' }}>
              <span>Progress to {data.next_rank.name}</span>
              <span>{data.next_rank.points_remaining.toLocaleString()} pts remaining</span>
            </div>
            <div style={{ height: '.4rem', background: 'rgba(255,255,255,.2)', borderRadius: 'var(--tv-radius-full)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${nextRankPct}%`, background: 'var(--tv-accent-mid)', borderRadius: 'var(--tv-radius-full)', transition: 'width .5s ease' }} />
            </div>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: '.5rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
        {tabs.map(tab => (
          <button
            key={tab.id}
            className={activeTab === tab.id ? 'accent sm' : 'secondary sm'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Overview tab */}
      {activeTab === 'overview' && (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          <div className="grid-2">
            <div className="card">
              <h3 style={{ fontSize: '.85rem', color: 'var(--tv-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: '.5rem' }}>Current rank</h3>
              {data.rank ? (
                <p style={{ fontSize: '1.5rem', fontWeight: 800, margin: 0 }}>{data.rank.name}</p>
              ) : (
                <p className="text-muted">
                  {activeCommunity ? 'No rank yet — keep participating!' : 'Select a community above to view rank progression.'}
                </p>
              )}
              {data.next_rank && <p className="text-muted text-sm" style={{ marginTop: '.25rem' }}>Next: {data.next_rank.name}</p>}
            </div>
            <div className="card">
              <h3 style={{ fontSize: '.85rem', color: 'var(--tv-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: '.5rem' }}>Verified participation</h3>
              <p style={{ fontSize: '1.5rem', fontWeight: 800, margin: 0 }}>{dimensions.participation ?? 0}</p>
              <p className="text-muted text-sm" style={{ marginTop: '.25rem' }}>
                events attended · {dimensions.execution ?? 0} assignments · {dimensions.service ?? 0} volunteer/service · {dimensions.leadership ?? 0} leadership · {dimensions.contribution ?? 0} contributions
              </p>
            </div>
          </div>

          {/* Rank history */}
          <div className="panel">
            <h2 style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>Rank progression</h2>
            {!data.rank_history?.length ? (
              <EmptyState
                title="No rank history yet"
                description={activeCommunity ? 'Earn Impact Points to progress through ranks. Your journey will be recorded here.' : 'Choose a community scope above to inspect your rank progression in that community.'}
              />
            ) : (
              <div className="stack">
                {data.rank_history.map((item, i) => (
                  <div key={`${item.name}-${item.achieved_at}`} style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '.65rem .85rem', background: i === 0 ? 'var(--tv-accent-light)' : 'var(--tv-surface-sunken)', borderRadius: 'var(--tv-radius-md)' }}>
                    <span style={{ fontSize: '1.25rem' }}>{i === 0 ? '🏆' : '⬆️'}</span>
                    <div>
                      <strong style={{ fontSize: '.9rem' }}>{item.name}</strong>
                      <p className="text-muted text-xs" style={{ margin: 0 }}>{new Date(item.achieved_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Contribution history tab */}
      {activeTab === 'history' && (
        <div>
          {!history.length ? (
            <EmptyState
              title="No verified contribution history yet"
              description="Register for a workshop or training event, validate your QR code at the venue, complete assignments, and volunteer at events to build your verified contribution history."
            />
          ) : (
            <div className="stack">
              {history.map(entry => {
                const meta = HISTORY_KIND_LABELS[entry.kind] || { label: entry.kind, chip: 'chip-default' };
                const typeBadge = entry.kind === 'activity' && entry.dimension === 'service'
                  ? 'Volunteer & service'
                  : meta.label;
                return (
                  <article
                    key={entry.id}
                    className="card"
                    style={{ display: 'grid', gap: '.4rem' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '.5rem', flexWrap: 'wrap' }}>
                      <div>
                        <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap', marginBottom: '.35rem' }}>
                          <span className={`chip ${meta.chip}`}>{typeBadge}</span>
                          {entry.category && (
                            <span className="chip chip-default">{String(entry.category).replace(/_/g, ' ')}</span>
                          )}
                          {entry.verification_methods?.length > 0 && (
                            <span className="chip chip-default">
                              Verified via {entry.verification_methods.join(', ').toUpperCase()}
                            </span>
                          )}
                        </div>
                        <strong style={{ fontSize: '.95rem', display: 'block' }}>{entry.title}</strong>
                        {entry.description && (
                          <p className="text-muted text-sm" style={{ margin: '.25rem 0 0' }}>{entry.description}</p>
                        )}
                      </div>
                      {entry.points_awarded > 0 && (
                        <span className="chip chip-teal">+{entry.points_awarded} pts</span>
                      )}
                    </div>
                    <div className="text-muted text-xs" style={{ display: 'flex', gap: '.75rem', flexWrap: 'wrap' }}>
                      {entry.occurred_at && (
                        <time dateTime={entry.occurred_at}>
                          {new Date(entry.occurred_at).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}
                        </time>
                      )}
                      {entry.community_name && <span>Community: {entry.community_name}</span>}
                      {entry.ticket_public_id && <span>Ticket: <code>{entry.ticket_public_id}</code></span>}
                      {entry.event_title && entry.kind !== 'event_attendance' && (
                        <span>Event: {entry.event_title}</span>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Badges tab */}
      {activeTab === 'badges' && (
        <div>
          {!data.badges?.length ? (
            <EmptyState
              title="No badges yet"
              description="Complete activities and reach milestones to earn badges. They'll appear here."
            />
          ) : (
            <div className="badge-grid">
              {data.badges.map((badge, idx) => (
                <div key={badge.id || `${badge.name}-${idx}`} className="badge-item">
                  <div className="badge-icon" aria-hidden="true">🏅</div>
                  <strong style={{ fontSize: '.85rem' }}>{badge.name}</strong>
                  {badge.category && <span className="chip chip-teal" style={{ fontSize: '.7rem' }}>{badge.category}</span>}
                  {badge.awarded_at && (
                    <span className="text-xs text-muted">{new Date(badge.awarded_at).toLocaleDateString()}</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Milestones tab */}
      {activeTab === 'milestones' && (
        <div>
          {!data.milestones?.length ? (
            <EmptyState
              title="No milestones yet"
              description="Milestones are awarded for significant participation achievements. Keep going!"
            />
          ) : (
            <div className="stack">
              {data.milestones.map((milestone, idx) => (
                <div key={milestone.id || `${milestone.name}-${idx}`} style={{ display: 'flex', alignItems: 'center', gap: '1rem', padding: '.85rem 1rem', background: 'var(--tv-surface)', border: '1px solid var(--tv-border)', borderRadius: 'var(--tv-radius-md)' }}>
                  <span style={{ fontSize: '1.5rem' }}>🎯</span>
                  <div style={{ flex: 1 }}>
                    <strong>{milestone.name}</strong>
                    {milestone.awarded_at && (
                      <p className="text-muted text-sm" style={{ margin: 0 }}>
                        Achieved {new Date(milestone.awarded_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                      </p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Leaderboard tab */}
      {activeTab === 'leaderboard' && activeCommunity && (
        <div>
          {!leaderboard?.entries?.length ? (
            <EmptyState
              title="Leaderboard not available"
              description="The community leaderboard will appear here once it has been configured and participants have earned points."
            />
          ) : (
            <div className="leaderboard-list">
              {leaderboard.entries.map((entry, i) => (
                <div key={entry.user_id} className="leaderboard-entry">
                  <span className={`leaderboard-rank ${i === 0 ? 'gold' : i === 1 ? 'silver' : i === 2 ? 'bronze' : ''}`}>
                    {i + 1}
                  </span>
                  <span className="leaderboard-name">{entry.display_name || entry.username || 'Anonymous'}</span>
                  <span className="leaderboard-score">{entry.score.toLocaleString()} pts</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
