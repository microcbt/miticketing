import { useState } from 'react';
import { Tasks } from './Tasks';
import { Opportunities } from './Opportunities';
export function CommunityMember({ token, community, onClose }) {
  const [view, setView] = useState('overview');
  const sections = [['overview', 'Overview'], ['tasks', 'Tasks'], ['opportunities', 'Opportunities']];
  return <section className="management-screen">
    <div className="form-actions"><button className="secondary" onClick={onClose}>Back to Communities</button></div>
    <h1>{community.name}</h1>
    <p>Member space — this does not grant administrative access.</p>
    <nav className="section-tabs" aria-label="Member community sections">{sections.map(([id, label]) => <button key={id} className="secondary" aria-pressed={view === id} onClick={() => setView(id)}>{label}</button>)}</nav>
    {view === 'overview' && <article className="card"><p>{community.description}</p><p>Your community tasks and eligible opportunities are available here. Tickets and attendance remain in your personal workspace.</p>
      {/* Event discovery is platform-wide; there is no community-scoped events list yet, so say so rather than imply one. */}
      <button onClick={() => window.dispatchEvent(new CustomEvent('miticketing-open-content', { detail: { content_type: 'event' } }))}>Browse all events</button></article>}
    {view === 'tasks' && <Tasks token={token} communityId={community.id} />}
    {view === 'opportunities' && <Opportunities token={token} communityId={community.id} />}
  </section>;
}
