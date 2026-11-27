import { useCallback, useEffect, useState } from 'react';
import { apiJson } from './api';

type Person = { user_id: string; display_name: string; username?: string };
type Staff = Person & { id: string; role: string; is_active: boolean };
export function EventStaffEditor({ eventId, communityId, token }: { eventId: string; communityId: string; token: string }) {
  const [rows, setRows] = useState<Staff[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [query, setQuery] = useState('');
  const [person, setPerson] = useState('');
  const [role, setRole] = useState('check_in');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => apiJson<Staff[]>(`events/${eventId}/staff`, {}, token).then(setRows), [eventId, token]);
  useEffect(() => { load().catch(cause => setError(cause.message)); }, [load]);
  async function search() {
    setBusy(true); setError(''); setPerson(''); setPeople([]);
    try { const result = await apiJson<{ members: Person[] }>(`communities/${communityId}/members/search?q=${encodeURIComponent(query)}`, {}, token); setPeople(result.members); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Search failed.'); }
    finally { setBusy(false); }
  }
  async function change(id?: string) {
    setBusy(true); setError('');
    try {
      await apiJson(`events/${eventId}/staff${id ? `/${id}` : ''}`, { method: id ? 'DELETE' : 'POST', headers: { 'Content-Type': 'application/json' }, ...(!id ? { body: JSON.stringify({ user_id: person, role }) } : {}) }, token);
      await load(); setPerson('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Staff assignment failed.'); }
    finally { setBusy(false); }
  }
  return <section aria-label="Event staff" className="panel">
    <h3>Event staff</h3><p className="text-sm">Delegate a specific job for this event. Only its owner or a community administrator may appoint or remove staff.</p>
    {error && <p className="error" role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); search(); }}><label>Find an active member<input value={query} minLength={2} maxLength={100} required onChange={event => setQuery(event.target.value)} /></label><button className="secondary" disabled={busy}>Find member</button></form>
    {people.length > 0 && <><label>Member<select value={person} onChange={event => setPerson(event.target.value)}><option value="">Choose member</option>{people.map(item => <option key={item.user_id} value={item.user_id}>{item.display_name}{item.username ? ` (@${item.username})` : ''}</option>)}</select></label>
      <label>Event role<select value={role} onChange={event => setRole(event.target.value)}>{['check_in', 'ticket_validator', 'attendance_verifier', 'manager'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select></label><button disabled={!person || busy} onClick={() => change()}>Assign event staff</button></>}
    <ul className="benefit-list">{rows.filter(row => row.is_active).map(row => <li key={row.id}>{row.display_name} · {row.role.replaceAll('_', ' ')} <button className="secondary sm" disabled={busy} onClick={() => change(row.id)}>Remove assignment</button></li>)}</ul>
  </section>;
}
