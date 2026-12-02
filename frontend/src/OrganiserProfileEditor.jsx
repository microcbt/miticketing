import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson, ApiError, getLiveToken, getLiveUserId } from './api';

const EMPTY_FORM = {
  organisation_name: '',
  tagline: '',
  bio: '',
  website_url: '',
  contact_email: '',
  contact_phone: '',
  logo_url: '',
  banner_url: '',
  twitter: '',
  linkedin: '',
  instagram: '',
};

export function OrganiserProfileEditor({ token, userId }) {
  const navigate = useNavigate();
  const [form, setForm] = useState(EMPTY_FORM);
  const [exists, setExists] = useState(false);
  const [isVerified, setIsVerified] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const liveToken = () => getLiveToken() ?? token;
  const resolvedUserId = userId || getLiveUserId();

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    apiJson('profiles/organiser/me', {}, liveToken())
      .then((data) => {
        if (!active) return;
        setExists(true);
        setIsVerified(Boolean(data.is_verified));
        const social = data.social_links || {};
        setForm({
          organisation_name: data.organisation_name || '',
          tagline: data.tagline || '',
          bio: data.bio || '',
          website_url: data.website_url || '',
          contact_email: data.contact_email || '',
          contact_phone: data.contact_phone || '',
          logo_url: data.logo_url || '',
          banner_url: data.banner_url || '',
          twitter: social.twitter || '',
          linkedin: social.linkedin || '',
          instagram: social.instagram || '',
        });
      })
      .catch((cause) => {
        if (!active) return;
        if (cause instanceof ApiError && cause.status === 404) {
          setExists(false);
        } else {
          setError(cause instanceof ApiError ? cause.message : 'Unable to load organiser profile.');
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [token]);

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const social_links = {};
      if (form.twitter.trim()) social_links.twitter = form.twitter.trim();
      if (form.linkedin.trim()) social_links.linkedin = form.linkedin.trim();
      if (form.instagram.trim()) social_links.instagram = form.instagram.trim();

      const saved = await apiJson('profiles/organiser/me', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          organisation_name: form.organisation_name.trim(),
          tagline: form.tagline.trim() || null,
          bio: form.bio.trim() || null,
          website_url: form.website_url.trim() || null,
          contact_email: form.contact_email.trim() || null,
          contact_phone: form.contact_phone.trim() || null,
          logo_url: form.logo_url.trim() || null,
          banner_url: form.banner_url.trim() || null,
          social_links,
        }),
      }, liveToken());
      setExists(true);
      setIsVerified(Boolean(saved.is_verified));
      setMessage('Organiser profile saved.');
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to save organiser profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="management-screen">
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Organiser identity</p>
          <h1>Organiser profile</h1>
          <p>Configure the public organisation profile displayed to attendees on your events.</p>
        </div>
        <div className="page-header-actions">
          {exists && resolvedUserId && (
            <button className="secondary" onClick={() => navigate(`/organisers/${resolvedUserId}`)}>
              View public profile
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <p role="status" className="text-muted">Loading organiser profile…</p>
      ) : (
        <div className="panel">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '.5rem' }}>
            <h2 style={{ fontSize: '1.1rem', margin: 0 }}>
              {exists ? 'Edit organiser profile' : 'Create organiser profile'}
            </h2>
            {exists && (
              <span className={`chip ${isVerified ? 'chip-green' : 'chip-default'}`}>
                {isVerified ? 'Verified organiser' : 'Standard organiser'}
              </span>
            )}
          </div>

          {!exists && (
            <p className="info-msg" style={{ marginBottom: '1rem' }}>
              You have not set up an organiser profile yet. Fill in your organisation details below to publish one.
            </p>
          )}
          {message && <p role="status" className="success-msg" style={{ marginBottom: '1rem' }}>{message}</p>}
          {error && <p role="alert" className="error" style={{ marginBottom: '1rem' }}>{error}</p>}

          <form onSubmit={save}>
            <div className="form-row">
              <label>
                <span className="label-text">Organisation name</span>
                <input
                  required
                  minLength={1}
                  maxLength={160}
                  value={form.organisation_name}
                  onChange={(e) => setForm({ ...form, organisation_name: e.target.value })}
                  placeholder="e.g. Enugu Tech Collective"
                />
              </label>
              <label>
                <span className="label-text">Tagline</span>
                <input
                  maxLength={240}
                  value={form.tagline}
                  onChange={(e) => setForm({ ...form, tagline: e.target.value })}
                  placeholder="Short headline for your events"
                />
              </label>
            </div>

            <label>
              <span className="label-text">About the organisation</span>
              <textarea
                rows={4}
                maxLength={5000}
                value={form.bio}
                onChange={(e) => setForm({ ...form, bio: e.target.value })}
                placeholder="Tell attendees what your organisation runs and stands for…"
              />
            </label>

            <div className="form-row">
              <label>
                <span className="label-text">Website URL</span>
                <input
                  type="url"
                  value={form.website_url}
                  onChange={(e) => setForm({ ...form, website_url: e.target.value })}
                  placeholder="https://example.org"
                />
              </label>
              <label>
                <span className="label-text">Contact email</span>
                <input
                  type="email"
                  value={form.contact_email}
                  onChange={(e) => setForm({ ...form, contact_email: e.target.value })}
                  placeholder="hello@example.org"
                />
              </label>
              <label>
                <span className="label-text">Contact phone</span>
                <input
                  type="tel"
                  maxLength={40}
                  value={form.contact_phone}
                  onChange={(e) => setForm({ ...form, contact_phone: e.target.value })}
                  placeholder="+234 800 000 0000"
                />
              </label>
            </div>

            <div className="form-row">
              <label>
                <span className="label-text">Logo URL</span>
                <input
                  type="url"
                  value={form.logo_url}
                  onChange={(e) => setForm({ ...form, logo_url: e.target.value })}
                  placeholder="https://example.org/logo.png"
                />
              </label>
              <label>
                <span className="label-text">Banner URL</span>
                <input
                  type="url"
                  value={form.banner_url}
                  onChange={(e) => setForm({ ...form, banner_url: e.target.value })}
                  placeholder="https://example.org/banner.jpg"
                />
              </label>
            </div>

            <div className="form-row">
              <label>
                <span className="label-text">X / Twitter</span>
                <input
                  value={form.twitter}
                  onChange={(e) => setForm({ ...form, twitter: e.target.value })}
                  placeholder="https://x.com/yourhandle"
                />
              </label>
              <label>
                <span className="label-text">LinkedIn</span>
                <input
                  value={form.linkedin}
                  onChange={(e) => setForm({ ...form, linkedin: e.target.value })}
                  placeholder="https://linkedin.com/company/..."
                />
              </label>
              <label>
                <span className="label-text">Instagram</span>
                <input
                  value={form.instagram}
                  onChange={(e) => setForm({ ...form, instagram: e.target.value })}
                  placeholder="https://instagram.com/yourhandle"
                />
              </label>
            </div>

            <div className="form-actions">
              <button type="submit" className="accent" disabled={saving}>
                {saving ? 'Saving…' : 'Save organiser profile'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
