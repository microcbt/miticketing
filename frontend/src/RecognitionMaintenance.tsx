import { useCallback, useEffect, useState } from 'react';
import { apiJson } from './api';
type Award = { id: string; badge: string; participant: string; revoked_at?: string; reason?: string };
export function RecognitionMaintenance({ token, communityId, kind, items, onChanged }: {
  token: string; communityId: string; kind: string; items: { id: string; name: string }[]; onChanged: () => void;
}) {
  const [selected, setSelected] = useState('');
  const [definition, setDefinition] = useState('');
  const [awards, setAwards] = useState<Award[]>([]);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const root = `admin/communities/${communityId}`;
  const loadAwards = useCallback(() => apiJson<Award[]>(`${root}/badge-awards`, {}, token).then(setAwards), [root, token]);
  useEffect(() => { setSelected(''); setDefinition(''); setError(''); setMessage(''); if (kind === 'badges') loadAwards().catch(cause => setError(cause.message)); }, [kind, communityId, loadAwards]);
  async function select(id: string) {
    setSelected(id); setDefinition(''); setError(''); setBusy(true);
    try { if (id) setDefinition(JSON.stringify(await apiJson(`${root}/definitions/${kind}/${id}`, {}, token), null, 2)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to load definition.'); }
    finally { setBusy(false); }
  }
  async function save() {
    setBusy(true); setError(''); setMessage('');
    try { await apiJson(`${root}/definitions/${kind}/${selected}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(JSON.parse(definition)) }, token); setMessage('Definition updated. Historical awards were not rewritten.'); onChanged(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Invalid definition.'); }
    finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setBusy(true); setError('');
    try { await apiJson(`${root}/badge-awards/${id}/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason }) }, token); await loadAwards(); setReason(''); setMessage('Badge award revoked.'); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to revoke badge.'); }
    finally { setBusy(false); }
  }
  return <details className="panel"><summary>Edit complete definitions and review badge awards</summary>
    <p>Changes affect subsequent evaluations. Existing awards and point history remain intact. Advanced configuration supports all definition fields and compound rules.</p>
    {error && <p role="alert" className="error">{error}</p>}{message && <p role="status">{message}</p>}
    <label>Definition<select value={selected} disabled={busy} onChange={event => select(event.target.value)}><option value="">Choose definition</option>{items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
    {definition && <form onSubmit={event => { event.preventDefault(); save(); }}><label>Complete configuration (JSON)<textarea rows={16} value={definition} onChange={event => setDefinition(event.target.value)} required /></label><button disabled={busy}>Save complete definition</button></form>}
    {kind === 'badges' && <><h3>Recent badge awards</h3><label>Reason for revocation<input minLength={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} /></label>{awards.map(award => <article className="card" key={award.id}><p>{award.participant} · {award.badge}</p>{award.revoked_at ? <p>Revoked: {award.reason}</p> : <button className="danger" disabled={busy || reason.trim().length < 3} onClick={() => revoke(award.id)}>Revoke badge award</button>}</article>)}</>}
  </details>;
}
