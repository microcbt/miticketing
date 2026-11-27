import { useEffect, useState } from 'react';
import { apiJson, getLiveToken } from './api';
import { currentPosition } from './geolocation';

type Item = { id: string; title?: string; name?: string; display_name?: string; username?: string; distance_km?: number };
type Profile = { name?: string; display_name?: string; username: string; description?: string; bio?: string; verification_status?: string; upcoming_events?: Item[]; past_events?: Item[] };
export function DiscoveryTools({ onOpen, onNavigate }: { onOpen: (id: string) => void; onNavigate: (kind: string, id: string) => void }) {
  const token = getLiveToken();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Record<string, Item[]>>({});
  const [profile, setProfile] = useState<Profile | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  async function search(kind: 'global' | 'nearby' | 'saved') {
    setBusy(true); setError(''); setResults({}); setProfile(null); setSearched(false);
    try {
      if (kind === 'global') setResults(await apiJson(`search?q=${encodeURIComponent(query)}`, {}, token ?? undefined));
      else {
        let path = 'events/bookmarks/mine';
        if (kind === 'nearby') { const point = await currentPosition({ timeout: 15000 }); path = `events/nearby?latitude=${point.latitude}&longitude=${point.longitude}&radius_km=25`; }
        setResults({ events: await apiJson<Item[]>(path, {}, token ?? undefined) });
      }
      setSearched(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Search could not be completed.'); }
    finally { setBusy(false); }
  }
  async function open(kind: string, item: Item) {
    if (kind === 'events') { onOpen(item.id); return; }
    if (kind === 'members' || kind === 'organizers') {
      setError('');
      try { setProfile(await apiJson<Profile>(`profiles/${kind === 'organizers' ? 'organizers/' : ''}${item.id}`, {}, token ?? undefined)); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Profile unavailable.'); }
    } else onNavigate(kind, item.id);
  }
  return <details className="panel"><summary>Explore nearby, saved events and community search</summary>
    <p className="text-sm">Nearby search uses your location only when you request it, within 25 km. Results still follow community privacy settings.</p>
    <div className="form-actions"><button className="secondary" disabled={busy} onClick={() => search('nearby')}>Find nearby events</button>{token && <button className="secondary" disabled={busy} onClick={() => search('saved')}>Saved events</button>}</div>
    {token && <form onSubmit={event => { event.preventDefault(); search('global'); }}><label>Search events, communities, people and tasks<input minLength={2} maxLength={100} required value={query} onChange={event => setQuery(event.target.value)} /></label><button disabled={busy}>Search community content</button></form>}
    {busy && <p role="status">Searching…</p>}{error && <p role="alert" className="error">{error}</p>}
    {searched && !Object.values(results).some(rows => rows.length) && <p>No matching content is available to you.</p>}
    {Object.entries(results).filter(([, rows]) => rows.length).map(([kind, rows]) => <section key={kind}><h3>{kind}</h3><ul>{rows.map((item, index) => <li key={`${item.id}-${index}`}><button className="link" onClick={() => open(kind, item)}>{item.title || item.name || item.display_name || item.username}</button>{item.distance_km != null && ` · ${item.distance_km} km`}</li>)}</ul></section>)}
    {profile && <section aria-label="Public profile"><h3>{profile.name || profile.display_name}</h3><p>@{profile.username}</p><p>{profile.description || profile.bio}</p>{profile.verification_status && <p>Email status: {profile.verification_status}</p>}{(['upcoming_events', 'past_events'] as const).map(key => profile[key] && <section key={key}><h4>{key === 'upcoming_events' ? 'Upcoming events' : 'Past events'}</h4>{profile[key]!.map(event => <p key={event.id}><button className="link" onClick={() => onOpen(event.id)}>{event.title}</button></p>)}</section>)}</section>}
  </details>;
}

export function SaveEvent({ eventId }: { eventId: string }) {
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const token = getLiveToken();
  useEffect(() => { let active = true; setSaved(false); setError('');
    if (token) apiJson<{ saved: boolean }>(`events/${eventId}/bookmark`, {}, token).then(result => { if (active) setSaved(result.saved); }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [eventId, token]);
  if (!token) return null;
  async function toggle() {
    setBusy(true); setError('');
    try { await apiJson(`events/${eventId}/bookmark`, { method: saved ? 'DELETE' : 'PUT' }, token!); setSaved(!saved); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to save event.'); }
    finally { setBusy(false); }
  }
  return <div><button className="secondary" aria-pressed={saved} disabled={busy} onClick={toggle}>{saved ? 'Remove saved event' : 'Save event'}</button>{error && <p role="alert">{error}</p>}</div>;
}
