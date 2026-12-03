import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { apiJson, ApiError, getLiveToken } from './api';
import { EmptyState } from './AppShell';

function safeHttpUrl(value) {
  if (!value || typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function PublicOrganiserProfile({ token }) {
  const { userId } = useParams();
  const navigate = useNavigate();
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setLoading(true);
    setError('');
    apiJson(`profiles/organizers/${encodeURIComponent(userId)}`, {}, getLiveToken() ?? token)
      .then((data) => {
        if (active) setProfile(data);
      })
      .catch((cause) => {
        if (active) setError(cause instanceof ApiError ? cause.message : 'Organiser profile not found.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [userId, token]);

  if (loading) return <p role="status" className="text-muted">Loading organiser profile…</p>;

  if (error || !profile) {
    return (
      <div>
        <button className="link" onClick={() => navigate('/discover')}>← Back to events</button>
        <EmptyState
          title="Organiser profile unavailable"
          description={error || 'This organiser profile could not be found.'}
          action="Browse events"
          onAction={() => navigate('/discover')}
        />
      </div>
    );
  }

  const org = profile.organiser_profile;
  const title = org?.organisation_name || profile.name;
  const bio = org?.bio || profile.description;
  const logo = safeHttpUrl(org?.logo_url) || safeHttpUrl(profile.photo_url);
  const bannerUrl = safeHttpUrl(org?.banner_url);
  const websiteUrl = safeHttpUrl(org?.website_url);
  const upcoming = profile.upcoming_events || [];
  const past = profile.past_events || [];
  const socialLinks = org?.social_links
    ? Object.entries(org.social_links)
        .map(([network, rawUrl]) => [network, safeHttpUrl(rawUrl)])
        .filter(([, url]) => Boolean(url))
    : [];

  return (
    <div>
      <button className="link" onClick={() => navigate('/discover')} style={{ marginBottom: '.75rem' }}>
        ← Back to events
      </button>

      {bannerUrl && (
        <div style={{ marginBottom: '1rem', borderRadius: 'var(--tv-radius-lg)', overflow: 'hidden', maxHeight: '220px' }}>
          <img src={bannerUrl} alt={`${title} banner`} style={{ width: '100%', height: '220px', objectFit: 'cover', display: 'block' }} />
        </div>
      )}

      <div className="panel" style={{ marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', gap: '1.25rem', alignItems: 'center', flexWrap: 'wrap' }}>
          {logo ? (
            <img
              src={logo}
              alt={title}
              style={{ width: '4.5rem', height: '4.5rem', borderRadius: '50%', objectFit: 'cover', border: '2px solid var(--tv-border)' }}
            />
          ) : (
            <div style={{ width: '4.5rem', height: '4.5rem', borderRadius: '50%', background: 'linear-gradient(135deg, var(--tv-accent-light), #a7f3d0)', display: 'grid', placeItems: 'center', color: 'var(--tv-accent)', fontWeight: 900, fontSize: '1.75rem' }}>
              {(title || 'O').slice(0, 1).toUpperCase()}
            </div>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
              <h1 style={{ margin: 0 }}>{title}</h1>
              {(org?.is_verified || profile.verification_status === 'verified') && (
                <span className="chip chip-green">Verified organiser</span>
              )}
            </div>
            {org?.tagline && <p style={{ margin: '.25rem 0 0', fontWeight: 600 }}>{org.tagline}</p>}
            {profile.username && <p className="text-sm text-muted" style={{ margin: '.25rem 0 0' }}>@{profile.username}</p>}
          </div>
        </div>

        {bio && <p style={{ marginTop: '1rem', whiteSpace: 'pre-line' }}>{bio}</p>}

        {(websiteUrl || org?.contact_email || org?.contact_phone || socialLinks.length > 0) && (
          <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', marginTop: '1rem', fontSize: '.875rem' }}>
            {websiteUrl && (
              <a href={websiteUrl} target="_blank" rel="noopener noreferrer">Website</a>
            )}
            {org?.contact_email && (
              <a href={`mailto:${org.contact_email}`}>{org.contact_email}</a>
            )}
            {org?.contact_phone && <span>{org.contact_phone}</span>}
            {socialLinks.map(([network, url]) => (
              <a key={network} href={url} target="_blank" rel="noopener noreferrer" style={{ textTransform: 'capitalize' }}>
                {network}
              </a>
            ))}
          </div>
        )}
      </div>

      <div className="content-with-aside">
        <section className="panel">
          <h2 style={{ fontSize: '1.1rem', marginBottom: '.75rem' }}>Upcoming events ({upcoming.length})</h2>
          {!upcoming.length ? (
            <p className="text-muted text-sm">No upcoming public events listed.</p>
          ) : (
            <div className="stack">
              {upcoming.map((event) => (
                <article key={event.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: '0 0 .25rem' }}>{event.title}</h3>
                    <time className="text-sm text-muted" dateTime={event.starts_at}>
                      {new Date(event.starts_at).toLocaleString()}
                    </time>
                  </div>
                  <button className="secondary sm" onClick={() => navigate(`/events/${event.id}`)}>
                    View event
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="panel">
          <h2 style={{ fontSize: '1.1rem', marginBottom: '.75rem' }}>Past events ({past.length})</h2>
          {!past.length ? (
            <p className="text-muted text-sm">No past events listed.</p>
          ) : (
            <div className="stack">
              {past.map((event) => (
                <article key={event.id} className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                  <div>
                    <h3 style={{ margin: '0 0 .25rem' }}>{event.title}</h3>
                    <time className="text-sm text-muted" dateTime={event.starts_at}>
                      {new Date(event.starts_at).toLocaleString()}
                    </time>
                  </div>
                  <button className="secondary sm" onClick={() => navigate(`/events/${event.id}`)}>
                    View event
                  </button>
                </article>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
