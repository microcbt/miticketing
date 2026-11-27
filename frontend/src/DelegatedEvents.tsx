import { lazy, Suspense, useEffect, useState } from 'react';
import { apiJson } from './api';
const Operations = lazy(() => import('./OrganizerAttendanceOperations').then(module => ({ default: module.OrganizerAttendanceOperations })));
const Review = lazy(() => import('./OrganizerAttendanceReview').then(module => ({ default: module.OrganizerAttendanceReview })));
const Benefits = lazy(() => import('./StaffRedemption').then(module => ({ default: module.Validator })));
type Event = { id: string; title: string; role: string };
export function DelegatedEvents({ token }: { token: string }) {
  const [events, setEvents] = useState<Event[]>([]);
  const [selected, setSelected] = useState('');
  const [tool, setTool] = useState('check-in');
  const [error, setError] = useState('');
  useEffect(() => { let active = true; apiJson<Event[]>('events/staff/mine', {}, token).then(rows => { if (active) setEvents(rows); }).catch(cause => { if (active) setError(cause.message); }); return () => { active = false; }; }, [token]);
  const event = events.find(item => item.id === selected);
  if (error) return <p role="alert">Unable to load event staff assignments: {error}</p>;
  if (!events.length) return null;
  return <section className="panel"><h2>Your event staff assignments</h2>
    <label>Assigned event<select value={selected} onChange={change => { setSelected(change.target.value); setTool('check-in'); }}><option value="">Choose event</option>{events.map(item => <option key={item.id} value={item.id}>{item.title} · {item.role.replaceAll('_', ' ')}</option>)}</select></label>
    {event && <><div className="form-actions"><button className="secondary" onClick={() => setTool('check-in')}>Ticket check-in</button><button className="secondary" onClick={() => setTool('benefits')}>Benefit validation</button>{['manager', 'attendance_verifier'].includes(event.role) && <button className="secondary" onClick={() => setTool('review')}>Attendance review</button>}</div>
      <Suspense fallback={<p role="status">Loading event tools…</p>}>{tool === 'review' ? <Review key={selected} token={token} eventId={selected} /> : tool === 'benefits' ? <Benefits key={selected} token={token} eventId={selected} /> : <Operations key={selected} token={token} eventId={selected} />}</Suspense></>}
  </section>;
}
