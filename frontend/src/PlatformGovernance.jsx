import { useEffect, useState } from 'react';
import { apiJson, getLiveToken, getLiveUserId } from './api';
import { GovernanceConfirm } from './GovernanceConfirm';
import './management.css';
import { PromotionManager } from './PromotionManager';
import { PlatformPointCeilings } from './PlatformPointCeilings';
import { useRevealFocus } from './RevealFocus';
import { isPlatformOfficerRole } from './managementNav';

const base = 'admin/platform/governance';
const labels = { user: 'Users', community: 'Communities', event: 'Events', opportunity: 'Opportunities', task: 'Tasks' };

export function PlatformGovernance({ token, userRole, categories, staff }) {
  const [section, setSection] = useState('overview');
  const [kind, setKind] = useState('event');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [suspended, setSuspended] = useState('');
  const [after, setAfter] = useState('');
  const [before, setBefore] = useState('');
  const [community, setCommunity] = useState('');
  const [communityQuery, setCommunityQuery] = useState('');
  const [creator, setCreator] = useState('');
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState([]);
  const [communities, setCommunities] = useState([]);
  const [users, setUsers] = useState([]);
  const [userQuery, setUserQuery] = useState('');
  const [assignee, setAssignee] = useState('');
  const [selected, setSelected] = useState(null);
  const [historyTarget, setHistoryTarget] = useState('');
  useRevealFocus(selected, '[data-governance-inspection]');
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [pending, setPending] = useState(null);
  const currentKind = section === 'users' ? 'user' : section === 'communities' ? 'community' : kind;
  const live = () => getLiveToken() ?? token;
  const currentUserId = getLiveUserId();
  const isOfficer = isPlatformOfficerRole(userRole);
  const isSuperAdmin = userRole === 'super_admin';
  const sections = [
    ['overview', 'Overview'],
    ['users', 'Users'],
    ['communities', 'Communities'],
    ['content', 'Content Moderation'],
    ...(isSuperAdmin
      ? [['promotions', 'Promotions'], ['ceilings', 'Point Ceilings'], ['categories', 'Categories'], ['staff', 'Platform Staff']]
      : []),
    ['history', 'Moderation History'],
  ];
  const load = async () => {
    setError(''); setLoading(true);
    try {
      if (section === 'history') setHistory(await apiJson(`${base}/history?offset=${offset}${historyTarget ? `&target_id=${historyTarget}` : ''}`, {}, live()));
      else if (['users', 'communities', 'content'].includes(section)) {
        const query = new URLSearchParams({ q, offset: String(offset) });
        if (suspended) query.set('suspended', suspended);
        if (section === 'content') {
          if (community) query.set('community_id', community);
          if (creator) query.set('creator_id', creator);
          if (status) query.set('status', status);
        }
        if (section === 'communities' && status) query.set('status', status);
        if (after) query.set('after', `${after}T00:00:00Z`);
        if (before) query.set('before', `${before}T23:59:59Z`);
        setItems(await apiJson(`${base}/${currentKind}?${query}`, {}, live()));
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load governance.'); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, [token, section, kind, offset, historyTarget]);
  useEffect(() => {
    if (!isOfficer) return;
    apiJson(`${base}/community`, {}, live()).then(setCommunities).catch(() => setCommunities([]));
  }, [token, userRole]);
  const inspect = async (item, membershipOffset = 0) => {
    setError(''); setAssignee('');
    try { setSelected(await apiJson(`${base}/${currentKind}/${item.id}?membership_offset=${membershipOffset}`, {}, live())); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Inspection failed.'); }
  };
  const searchUsers = async () => {
    setError('');
    try { setUsers(await apiJson(`${base}/user?q=${encodeURIComponent(userQuery)}`, {}, live())); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'User search failed.'); }
  };
  const changeSection = (next) => { setSection(next); setSelected(null); setItems([]); setOffset(0); setQ(''); setError(''); setMessage(''); setStatus(''); setSuspended(''); setHistoryTarget(''); setAfter(''); setBefore(''); setCommunity(''); setCreator(''); };
  if (!isOfficer) return <p role="alert">Platform governance access required.</p>;
  return <section className="management-screen"><div className="page-header"><div><p className="eyebrow">Platform</p><h1>Platform Administration</h1></div></div>
    <nav className="section-tabs" aria-label="Platform administration sections">{sections.map(([id, label]) => <button key={id} aria-pressed={section === id} className="secondary" onClick={() => changeSection(id)}>{label}</button>)}</nav>
    {error && <p className="error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {section === 'overview' && <div className="panel"><h2>Governance and oversight</h2><p>Review community applications, appoint verified administrators, manage membership authority and apply reversible policy suspensions. Every governance change records a reason and history. Financial and participation evidence is retained.</p></div>}
    {isSuperAdmin && section === 'promotions' && <PromotionManager token={token} />}
    {isSuperAdmin && section === 'ceilings' && <PlatformPointCeilings token={token} />}
    {isSuperAdmin && section === 'categories' && categories}
    {isSuperAdmin && section === 'staff' && staff}
    {['users', 'communities', 'content'].includes(section) && <>
      <form className="panel" onSubmit={event => { event.preventDefault(); if (offset) setOffset(0); else void load(); }}>
        {section === 'content' && <div className="form-row"><label>Content type<select value={kind} onChange={event => { setKind(event.target.value); setSelected(null); setStatus(''); setOffset(0); }}><option value="event">Events</option><option value="opportunity">Opportunities</option><option value="task">Tasks</option></select></label><label>Lifecycle status<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All</option>{(kind === 'event' ? ['draft', 'published', 'cancelled', 'completed'] : kind === 'opportunity' ? ['draft', 'published', 'closed', 'cancelled'] : ['active', 'inactive']).map(value => <option key={value}>{value}</option>)}</select></label></div>}
        <div className="form-row"><label>Search {labels[currentKind]}<input value={q} onChange={event => setQ(event.target.value)} placeholder={section === 'users' ? 'Email, username or name' : 'Name or title'} /></label><label>Moderation state<select value={suspended} onChange={event => setSuspended(event.target.value)}><option value="">All</option><option value="false">Not suspended</option><option value="true">Suspended</option></select></label></div>
        {section === 'communities' && <label>Application lifecycle<select value={status} onChange={event => setStatus(event.target.value)}><option value="">All</option>{['draft', 'pending_review', 'active', 'rejected', 'suspended'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select></label>}
        {section === 'content' && <>
          <div className="form-row"><div className="inline-search-field"><label>Find community<input value={communityQuery} onChange={event => setCommunityQuery(event.target.value)} /></label><button type="button" className="secondary" onClick={() => { void apiJson(`${base}/community?q=${encodeURIComponent(communityQuery)}`, {}, live()).then(setCommunities).catch(cause => setError(cause.message)); }}>Find community</button></div><label>Community<select value={community} onChange={event => setCommunity(event.target.value)}><option value="">All communities</option>{communities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>
          <div className="form-row"><div className="inline-search-field"><label>Find creator by email/username<input value={userQuery} onChange={event => setUserQuery(event.target.value)} /></label><button type="button" className="secondary" onClick={() => void searchUsers()}>Find creator</button></div><label>Creator<select value={creator} onChange={event => setCreator(event.target.value)}><option value="">All creators</option>{users.map(item => <option key={item.id} value={item.id}>{item.name} — {item.email}</option>)}</select></label></div>
        </>}
        <div className="form-row"><label>Created after<input type="date" value={after} onChange={event => setAfter(event.target.value)} /></label><label>Created before<input type="date" value={before} onChange={event => setBefore(event.target.value)} /></label></div><div className="form-actions"><button disabled={loading}>Search</button></div>
      </form>
      {loading ? <p role="status">Loading…</p> : <div className="definition-list">{items.map(item => <article key={item.id} className="definition-card"><div><h2>{item.name}</h2><p>{item.email || item.community_name} {item.owner ? `· ${item.owner.name}` : ''}</p>{item.lifecycle_status ? <span className="chip">{item.lifecycle_status.replaceAll('_', ' ')}</span> : <span className="chip">{item.suspended ? 'Suspended' : 'Not suspended'}</span>}{item.status && <span className="chip">{item.status}</span>}</div><button className="secondary" onClick={() => void inspect(item)}>Inspect {item.name}</button></article>)}{!items.length && <p>No matching records.</p>}</div>}
      {selected && <section className="panel" data-governance-inspection><h2>{selected.name}</h2><p>{selected.description}</p>{selected.email && <p>{selected.email} · @{selected.username} · {selected.role} · Email {selected.is_email_verified ? 'verified' : 'unverified'}</p>}
        {currentKind === 'community' && <p>{selected.lifecycle_status?.replaceAll('_', ' ')} · {selected.is_public ? 'Public' : 'Private'} · {selected.membership_access?.replaceAll('_', ' ')} · {selected.member_count} active members{selected.submitted_by ? ` · submitted by ${selected.submitted_by.name}` : ''}</p>}
        {currentKind === 'community' && ['pending_review', 'rejected'].includes(selected.lifecycle_status) && <div className="editor-panel"><h3>Review application</h3><p>Approval activates the community and organization and appoints one verified initial Community Admin.</p>{selected.submitted_by?.id && selected.submitted_by.id === currentUserId && !isSuperAdmin ? <p role="note">You cannot review your own community application.</p> : <><div className="form-row"><div className="inline-search-field"><label>Find an existing verified user<input value={userQuery} onChange={event => setUserQuery(event.target.value)} /></label><button type="button" className="secondary" onClick={() => void searchUsers()}>Search users</button></div><label>Initial Community Admin<select value={assignee || selected.submitted_by?.id || ''} onChange={event => setAssignee(event.target.value)}><option value="">Select a verified user</option>{selected.submitted_by && (selected.submitted_by.id !== currentUserId || isSuperAdmin) && <option value={selected.submitted_by.id}>{selected.submitted_by.name} — applicant</option>}{users.filter(item => !item.suspended && item.is_email_verified && item.role !== 'super_admin' && item.id !== currentUserId && item.id !== selected.submitted_by?.id).map(item => <option key={item.id} value={item.id}>{item.name} — {item.email}</option>)}</select></label></div><div className="form-actions"><button disabled={!(assignee || selected.submitted_by?.id) || (!isSuperAdmin && (assignee || selected.submitted_by?.id) === currentUserId)} onClick={() => setPending({ title: `Approve ${selected.name}`, consequence: 'Activates the community and grants its initial administrator full community governance authority.', path: `${base}/community/${selected.id}/review`, body: { approve: true, initial_admin_user_id: assignee || selected.submitted_by?.id } })}>Approve application</button>{selected.lifecycle_status !== 'rejected' && (isSuperAdmin || selected.submitted_by?.role !== 'super_admin') && <button className="secondary" onClick={() => setPending({ title: `Reject ${selected.name}`, consequence: 'The application remains in governance history and does not become discoverable or operational.', path: `${base}/community/${selected.id}/review`, body: { approve: false } })}>Reject application</button>}</div></>}</div>}
        {!(currentKind === 'user' && (selected.role === 'super_admin' || selected.id === currentUserId || (!isSuperAdmin && selected.role === 'ops_admin'))) && !(currentKind === 'community' && ['draft', 'pending_review', 'rejected'].includes(selected.lifecycle_status || '')) && <button className="secondary" onClick={() => setPending({ title: `${selected.suspended ? 'Restore' : 'Suspend'} ${selected.name}`, consequence: 'Suspension blocks ordinary access or content use. Existing records remain; restoration is reversible.', path: `${base}/${currentKind}/${selected.id}/moderation`, body: { suspended: !selected.suspended } })}>{selected.suspended ? 'Restore' : 'Suspend'}</button>}
        {selected.memberships && <><h3>Memberships and administrators</h3>{currentKind === 'community' && <p>{selected.active_admin_count} active Community Admins. Assign a verified replacement before removing the final Admin.</p>}<div className="definition-list">{selected.memberships.map(member => <article className="definition-card" key={member.membership_id}><div><strong>{currentKind === 'user' ? member.community_name : member.name}</strong><p>{member.role} · {member.status}</p></div>{currentKind === 'community' && ['active', 'suspended'].includes(member.status) && (isSuperAdmin || member.role !== 'admin') && <div className="form-actions">{(isSuperAdmin ? ['member', 'organizer', 'admin'] : ['member', 'organizer']).filter(role => role !== member.role).map(role => <button key={role} className="secondary" onClick={() => setPending({ title: `Change ${member.name} to ${role}`, consequence: 'This changes community authority, not the platform role. The final active Admin cannot be removed.', path: `${base}/community/${selected.id}/memberships/${member.membership_id}`, method: 'PATCH', body: { action: 'role_changed', role } })}>Make {role}</button>)}<button className="secondary" onClick={() => setPending({ title: `Change membership access for ${member.name}`, consequence: 'History remains; suspended memberships cannot use community authority. The final active Admin cannot be deactivated.', path: `${base}/community/${selected.id}/memberships/${member.membership_id}`, method: 'PATCH', body: { action: member.status === 'active' ? 'deactivated' : 'activated' } })}>{member.status === 'active' ? 'Deactivate' : 'Activate'}</button></div>}</article>)}</div><div className="form-actions"><button className="secondary" disabled={!selected.membership_offset} onClick={() => void inspect(selected, Math.max(0, (selected.membership_offset || 0) - 50))}>Previous memberships</button><button className="secondary" disabled={!selected.memberships_has_more} onClick={() => void inspect(selected, (selected.membership_offset || 0) + 50)}>Next memberships</button></div></>}
        {isSuperAdmin && currentKind === 'community' && ['active', 'suspended'].includes(selected.lifecycle_status || '') && <div className="editor-panel"><h3>Assign Community Admin</h3><div className="form-row"><div className="inline-search-field"><label>Find an existing verified user by email/username<input value={userQuery} onChange={event => setUserQuery(event.target.value)} /></label><button type="button" className="secondary" onClick={() => void searchUsers()}>Search users</button></div><label>User<select value={assignee} onChange={event => setAssignee(event.target.value)}><option value="">Select a verified user</option>{users.filter(item => !item.suspended && item.is_email_verified).map(item => <option key={item.id} value={item.id}>{item.name} — {item.email}</option>)}</select></label></div><button disabled={!assignee} onClick={() => setPending({ title: `Assign ${users.find(item => item.id === assignee)?.name} as Admin`, consequence: `Grants active administrator authority in ${selected.name}. The platform role does not change.`, path: `${base}/community/${selected.id}/administrators`, body: { user_id: assignee } })}>Assign Community Admin</button></div>}
        <button className="secondary" onClick={() => { changeSection('history'); setHistoryTarget(selected.id); }}>View moderation and membership history</button><button className="secondary" onClick={() => setSelected(null)}>Close inspection</button>
      </section>}
    </>}
    {section === 'history' && <div className="definition-list">{!loading && !history.length && <p>No governance history on this page.</p>}{history.map(item => <article className="card" key={item.id}><h2>{item.action}</h2><p>{item.actor} · {item.community || 'Platform'} · {item.target_type}: {item.target_name}</p><p>{item.reason || 'Legacy action without reason'}</p><time>{new Date(item.occurred_at).toLocaleString()}</time>{item.result && <p>Result: {Object.entries(item.result).map(([key, value]) => `${key.replaceAll('_', ' ')}: ${String(value)}`).join(', ')}</p>}</article>)}</div>}
    {['users', 'communities', 'content', 'history'].includes(section) && <div className="form-actions"><button className="secondary" disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous</button><button className="secondary" disabled={loading || (section === 'history' ? history : items).length < 50} onClick={() => setOffset(offset + 50)}>Next</button></div>}
    {pending && <GovernanceConfirm title={pending.title} consequence={pending.consequence} onClose={() => setPending(null)} onConfirm={async reason => { await apiJson(pending.path, { method: pending.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...pending.body, reason }) }, live()); setMessage('Governance action recorded.'); await load(); if (selected) await inspect(selected); }} />}
  </section>;
}
