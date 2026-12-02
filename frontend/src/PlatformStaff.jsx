import { useEffect, useState } from 'react';
import { apiJson, getLiveToken } from './api';
import { GovernanceConfirm } from './GovernanceConfirm';

const base = 'admin/platform/governance/user';
const roleLabels = { participant: 'Participant', ops_admin: 'Ops Admin' };

/**
 * Super Admin only: grant or revoke the Ops Admin platform role.
 * Ops Admins can read and act on governance, but cannot grant roles or touch platform configuration.
 */
export function PlatformStaff({ token, userRole }) {
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState([]);
  const [selected, setSelected] = useState(null);
  const [role, setRole] = useState('ops_admin');
  const [pending, setPending] = useState(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  const live = () => getLiveToken() ?? token;

  const search = async (event) => {
    if (event) event.preventDefault();
    setError(''); setMessage(''); setSelected(null);
    if (query.trim().length < 2) { setError('Enter at least two characters to search.'); return; }
    setLoading(true);
    try {
      setUsers(await apiJson(`${base}?q=${encodeURIComponent(query.trim())}`, {}, live()));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'User search failed.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (userRole !== 'super_admin') return;
    void search();
  }, [token, userRole]);

  if (userRole !== 'super_admin') return null;

  const chosen = users.find(item => item.id === selected);

  return (
    <section className="panel">
      <h2>Platform staff</h2>
      <p style={{ color: 'var(--tv-muted)' }}>
        Grant or revoke the Ops Admin role. Ops Admins can read and act on governance screens but cannot
        grant roles or change platform configuration. Every change records a reason in the audit history.
      </p>
      {error && <p role="alert" className="error">{error}</p>}
      {message && <p role="status" className="success-msg">{message}</p>}
      <form onSubmit={search} className="form-row">
        <label>Find user by email, username or name
          <input value={query} onChange={event => setQuery(event.target.value)} />
        </label>
        <button disabled={loading}>{loading ? 'Searching…' : 'Search'}</button>
      </form>
      <label>User
        <select value={selected || ''} onChange={event => { setSelected(event.target.value || null); setMessage(''); }}>
          <option value="">Select a user</option>
          {users.map(item => (
            <option key={item.id} value={item.id}>
              {item.name || item.email} — {item.email} · {roleLabels[item.role] || item.role}
            </option>
          ))}
        </select>
      </label>
      <label>Platform role
        <select value={role} onChange={event => setRole(event.target.value)}>
          <option value="ops_admin">Ops Admin</option>
          <option value="participant">Participant</option>
        </select>
      </label>
      {chosen && (
        <p>Current role: <strong>{roleLabels[chosen.role] || chosen.role}</strong></p>
      )}
      <div className="form-actions">
        <button
          disabled={!chosen || (chosen && chosen.role === role)}
          onClick={() => setPending({
            title: `${role === 'ops_admin' ? 'Grant Ops Admin' : 'Revoke Ops Admin'} — ${chosen?.name || chosen?.email}`,
            consequence: role === 'ops_admin'
              ? 'This grants read and action access to platform governance screens. It does not grant role management or platform configuration access.'
              : 'This removes platform governance access. Community memberships are unchanged.',
          })}
        >
          {role === 'ops_admin' ? 'Grant Ops Admin' : 'Revoke Ops Admin'}
        </button>
      </div>
      {pending && (
        <GovernanceConfirm
          title={pending.title}
          consequence={pending.consequence}
          onClose={() => setPending(null)}
          onConfirm={async reason => {
            await apiJson(`admin/platform/users/${chosen.id}/role`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ role, reason }),
            }, live());
            setMessage(`Platform role updated to ${roleLabels[role]}.`);
            await search();
          }}
        />
      )}
    </section>
  );
}
