import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson, ApiError } from './api';

const HISTORY_KIND_LABELS = {
  event_attendance: { label: 'Verified event participation', chip: 'chip-green' },
  task_completion: { label: 'Completed assignment', chip: 'chip-blue' },
  activity: { label: 'Verified activity', chip: 'chip-teal' },
  contribution: { label: 'Verified contribution', chip: 'chip-yellow' },
};

export function ProfileEditor({ token }) {
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [communities, setCommunities] = useState([]);
  const [selectedCommunity, setSelectedCommunity] = useState('');
  const [scopedData, setScopedData] = useState(null);
  const [form, setForm] = useState({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [interests, setInterests] = useState('');
  const [skills, setSkills] = useState('');

  useEffect(() => {
    Promise.all([
      apiJson('profiles/me', {}, token),
      apiJson('communities/me', {}, token).catch(() => []),
    ])
      .then(([data, memberships]) => {
        setProfile(data);
        const activeComms = (memberships || []).filter(
          item => item.membership?.status === 'active' && item.community?.is_active !== false
        );
        setCommunities(activeComms);
        setInterests((data.interests || []).join(', '));
        setSkills((data.skills || []).join(', '));
        setForm({
          display_name: data.display_name,
          bio: data.bio || '',
          location: data.location || '',
          photo_url: data.photo_url || '',
          visibility: data.visibility,
        });
      })
      .catch(e => setError(e instanceof ApiError ? e.message : 'Unable to load profile'))
      .finally(() => setLoading(false));
  }, [token]);

  useEffect(() => {
    if (!selectedCommunity) {
      setScopedData(null);
      return;
    }
    let current = true;
    apiJson(`profiles/me?community_id=${encodeURIComponent(selectedCommunity)}`, {}, token)
      .then(data => { if (current) setScopedData(data); })
      .catch(() => { if (current) setScopedData(null); });
    return () => { current = false; };
  }, [selectedCommunity, token]);

  const save = async (e) => {
    e.preventDefault();
    setBusy(true); setMessage(''); setError('');
    try {
      const data = await apiJson('profiles/me', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...form,
          interests: interests.split(',').map(value => value.trim()).filter(Boolean),
          skills: skills.split(',').map(value => value.trim()).filter(Boolean),
        }),
      }, token);
      setProfile(prev => (prev ? { ...prev, ...data } : data));
      setMessage('Profile saved successfully.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Unable to save profile');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <div>
        <div className="page-header">
          <div className="page-header-text">
            <p className="eyebrow">Account</p>
            <h1>Member profile &amp; settings</h1>
          </div>
        </div>
        <p role="status" className="text-muted">Loading profile…</p>
      </div>
    );
  }

  if (error && !profile) {
    return (
      <div>
        <div className="page-header">
          <div className="page-header-text">
            <p className="eyebrow">Account</p>
            <h1>Member profile &amp; settings</h1>
          </div>
        </div>
        <p role="alert" className="error">{error}</p>
      </div>
    );
  }

  if (!profile) return null;

  const activeStats = scopedData || profile;
  const dimensions = activeStats.engagement_dimensions || {
    participation: activeStats.events_attended ?? 0,
    execution: activeStats.tasks_completed ?? 0,
    service: activeStats.service_activities ?? 0,
    leadership: activeStats.leadership_activities ?? 0,
    contribution: activeStats.contributions ?? 0,
  };
  const history = activeStats.contribution_history || [];

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Account</p>
          <h1>Member profile &amp; settings</h1>
          <p>Manage your member profile and inspect your verified event participation and contribution history.</p>
        </div>
        <div className="page-header-actions">
          <button className="secondary" onClick={() => navigate('/organiser/profile')}>
            Organiser profile
          </button>
        </div>
      </div>

      <div className="content-with-aside">
        <div style={{ display: 'grid', gap: '1.25rem', alignContent: 'start' }}>
          {/* Profile form */}
          <div className="panel">
            <h2 style={{ fontSize: '1.1rem', marginBottom: '1.25rem' }}>Profile information</h2>

            {message && <p role="status" className="success-msg" style={{ marginBottom: '1rem' }}>{message}</p>}
            {error && <p role="alert" className="error" style={{ marginBottom: '1rem' }}>{error}</p>}

            <form onSubmit={save}>
              <label>
                <span className="label-text">Display name</span>
                <input
                  required
                  value={form.display_name || ''}
                  onChange={e => setForm({ ...form, display_name: e.target.value })}
                  placeholder="Your public name"
                  autoComplete="name"
                />
              </label>
              <label>
                <span className="label-text">Bio</span>
                <textarea
                  value={form.bio || ''}
                  onChange={e => setForm({ ...form, bio: e.target.value })}
                  placeholder="Tell your community about yourself…"
                  rows={4}
                  maxLength={500}
                />
                <span style={{ fontSize: '.75rem', color: 'var(--tv-muted)' }}>{(form.bio || '').length}/500</span>
              </label>
              <label>
                <span className="label-text">Location</span>
                <input
                  value={form.location || ''}
                  onChange={e => setForm({ ...form, location: e.target.value })}
                  placeholder="City, Country"
                  autoComplete="address-level2"
                />
              </label>
              <label>
                <span className="label-text">Profile photo URL</span>
                <input
                  type="url"
                  value={form.photo_url || ''}
                  onChange={e => setForm({ ...form, photo_url: e.target.value })}
                  placeholder="https://example.com/photo.jpg"
                />
              </label>
              <label>
                <span className="label-text">Profile visibility</span>
                <select
                  value={form.visibility}
                  onChange={e => setForm({ ...form, visibility: e.target.value })}
                >
                  <option value="public">Public — visible to everyone</option>
                  <option value="members">Members — visible to community members</option>
                  <option value="private">Private — visible only to you</option>
                </select>
              </label>
              <label>
                <span className="label-text">Interests</span>
                <input value={interests} maxLength={1600} onChange={event => setInterests(event.target.value)} aria-describedby="profile-interests-help" />
                <small id="profile-interests-help">Separate up to 20 interests with commas, for example volunteering, technology.</small>
              </label>
              <label>
                <span className="label-text">Skills</span>
                <input value={skills} maxLength={1600} onChange={event => setSkills(event.target.value)} aria-describedby="profile-skills-help" />
                <small id="profile-skills-help">Separate up to 20 skills with commas, for example mentoring, event planning.</small>
              </label>
              <div className="form-actions">
                <button type="submit" className="accent" disabled={busy}>
                  {busy ? 'Saving…' : 'Save profile'}
                </button>
              </div>
            </form>
          </div>

          {/* Verified Contribution History */}
          <section className="panel" aria-labelledby="profile-contribution-history-heading">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
              <div>
                <h2 id="profile-contribution-history-heading" style={{ fontSize: '1.1rem', margin: '0 0 .25rem' }}>
                  Verified contribution history
                </h2>
                <p className="text-muted text-sm" style={{ margin: 0 }}>
                  Verified workshop and training attendance, completed assignments, event volunteering, and community contributions linked to your member profile.
                </p>
              </div>
              {communities.length > 0 && (
                <label style={{ margin: 0, minWidth: '13rem' }}>
                  <span className="label-text">Scope</span>
                  <select
                    value={selectedCommunity}
                    onChange={e => setSelectedCommunity(e.target.value)}
                  >
                    <option value="">All communities</option>
                    {communities.map(item => (
                      <option key={item.id} value={item.id}>
                        {item.community?.name || item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            {!history.length ? (
              <p className="text-muted text-sm" style={{ margin: 0 }}>
                No verified participation records yet. Register for a workshop or training event, have your ticket QR validated at the venue, complete assignments, or volunteer at an event to build your contribution history.
              </p>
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
                      style={{
                        padding: '.85rem 1rem',
                        border: '1px solid var(--tv-border)',
                        borderRadius: 'var(--tv-radius-md)',
                        background: 'var(--tv-surface-sunken)',
                      }}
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
                          <strong style={{ display: 'block', fontSize: '.95rem' }}>{entry.title}</strong>
                          {entry.description && (
                            <p className="text-muted text-sm" style={{ margin: '.25rem 0 0' }}>{entry.description}</p>
                          )}
                        </div>
                        {entry.points_awarded > 0 && (
                          <span className="chip chip-teal">+{entry.points_awarded} pts</span>
                        )}
                      </div>
                      <div className="text-muted text-xs" style={{ marginTop: '.45rem', display: 'flex', gap: '.75rem', flexWrap: 'wrap' }}>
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
          </section>
        </div>

        {/* Stats sidebar */}
        <div style={{ display: 'grid', gap: '1rem', alignContent: 'start' }}>
          {/* Avatar */}
          <div className="panel" style={{ textAlign: 'center' }}>
            {profile.photo_url ? (
              <img
                src={profile.photo_url}
                alt={profile.display_name}
                style={{ width: '5rem', height: '5rem', borderRadius: '50%', objectFit: 'cover', margin: '0 auto .75rem', display: 'block', border: '3px solid var(--tv-border)' }}
              />
            ) : (
              <div style={{ width: '5rem', height: '5rem', borderRadius: '50%', background: 'linear-gradient(135deg, var(--tv-accent-light), #a7f3d0)', display: 'grid', placeItems: 'center', margin: '0 auto .75rem', color: 'var(--tv-accent)', fontWeight: 900, fontSize: '2rem' }}>
                {profile.display_name.slice(0, 1).toUpperCase()}
              </div>
            )}
            <strong style={{ display: 'block' }}>{profile.display_name}</strong>
            <span className="text-muted text-sm" style={{ display: 'block' }}>@{profile.username}</span>
            {activeStats.rank && <span className="chip chip-teal" style={{ marginTop: '.35rem' }}>{activeStats.rank.name}</span>}
            {activeStats.next_rank && (
              <p className="text-muted text-xs" style={{ margin: '.4rem 0 0' }}>
                {activeStats.next_rank.points_remaining.toLocaleString()} pts to {activeStats.next_rank.name}
              </p>
            )}
          </div>

          {/* Impact stats */}
          <div className="card">
            <h3 style={{ fontSize: '.85rem', color: 'var(--tv-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: '.5rem' }}>Impact Points</h3>
            <p className="metric" style={{ fontSize: '2rem' }}>{(activeStats.impact_points ?? 0).toLocaleString()}</p>
          </div>

          {/* Multi-dimension engagement */}
          <div className="card">
            <h3 style={{ fontSize: '.85rem', color: 'var(--tv-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: '.75rem' }}>
              Participation dimensions
            </h3>
            <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '1fr auto', gap: '.45rem .75rem', fontSize: '.875rem' }}>
              <dt className="text-muted">Events &amp; workshops attended</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{dimensions.participation ?? 0}</dd>
              <dt className="text-muted">Assignments completed</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{dimensions.execution ?? 0}</dd>
              <dt className="text-muted">Volunteering &amp; service</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{dimensions.service ?? 0}</dd>
              <dt className="text-muted">Leadership activities</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{dimensions.leadership ?? 0}</dd>
              <dt className="text-muted">Community contributions</dt>
              <dd style={{ margin: 0, fontWeight: 700 }}>{dimensions.contribution ?? 0}</dd>
            </dl>
          </div>

          {activeStats.badges && activeStats.badges.length > 0 && (
            <div className="card">
              <h3 style={{ fontSize: '.85rem', color: 'var(--tv-muted)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: '.75rem' }}>Recent badges</h3>
              <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                {activeStats.badges.slice(0, 6).map((badge, idx) => (
                  <span key={badge.id || `${badge.name}-${idx}`} className="chip chip-teal" title={badge.name}>🏅 {badge.name}</span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
