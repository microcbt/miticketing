import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from './api';
import { ANALYTICS_EVENTS, trackAnalyticsEvent } from './analytics';

export function Engagement({ token, communityId, review = false, superAdmin = false }) {
  const [community, setCommunity] = useState(communityId || '');
  const [communities, setCommunities] = useState([]);
  const [communityEvents, setCommunityEvents] = useState([]);
  const [kind, setKind] = useState('contributions');
  const [cycles, setCycles] = useState([]);
  const [rows, setRows] = useState([]);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [submissionKey, setSubmissionKey] = useState(() => crypto.randomUUID());
  const [cycleForm, setCycleForm] = useState({ id: '', name: '', points_cap: '0', is_active: true });
  const root = `communities/${community}/engagement`;
  const generation = useRef(0);
  useEffect(() => { setCommunity(communityId || ''); }, [communityId]);
  useEffect(() => {
    if (communityId) return;
    let active = true;
    apiJson('communities/me', {}, token).then(items => { if (active) setCommunities(items); }).catch(cause => { if (active) setError(cause.message); });
    return () => { active = false; };
  }, [communityId, token]);
  useEffect(() => {
    if (!community || review) { setCommunityEvents([]); return; }
    let active = true;
    apiJson('events?limit=50', {}, token)
      .then(items => {
        if (active) setCommunityEvents((items || []).filter(ev => ev.community_id === community));
      })
      .catch(() => { if (active) setCommunityEvents([]); });
    return () => { active = false; };
  }, [community, review, token]);
  const load = useCallback(async () => {
    if (!community) return;
    const current = generation.current;
    const [records, projects] = await Promise.all([
      apiJson(`${root}/${kind}?review=${review}&offset=${offset}`, {}, token), apiJson(`${root}/cycles`, {}, token),
    ]);
    if (current === generation.current) { setRows(records); setCycles(projects); }
  }, [community, root, kind, review, offset, token]);
  useEffect(() => {
    const current = ++generation.current;
    setRows([]); setCycles([]); setError(''); setMessage('');
    setCycleForm({ id: '', name: '', points_cap: '0', is_active: true });
    load().catch(cause => { if (current === generation.current) setError(cause.message); });
    return () => { generation.current++; };
  }, [load]);
  async function send(path, body, method = 'POST') {
    const current = generation.current;
    setBusy(true); setError(''); setMessage('');
    try { await apiJson(`${root}/${path}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, token); if (current !== generation.current) return false; await load(); if (current !== generation.current) return false; setMessage('Saved. Verification and points follow the configured rules.'); return true; }
    catch (cause) { if (current === generation.current) setError(cause instanceof Error ? cause.message : 'Unable to save.'); return false; }
    finally { setBusy(false); }
  }
  return <details className="panel"><summary>{review ? 'Review contributions and activities' : 'My contributions and activities'}</summary>
    {!communityId && <label>Community<select disabled={busy} value={community} onChange={event => { setCommunity(event.target.value); setOffset(0); setSubmissionKey(crypto.randomUUID()); }}><option value="">Choose community</option>{communities.map(item => <option key={item.id} value={item.id}>{item.community?.name || item.name}</option>)}</select></label>}
    {error && <p className="error" role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {community && <><label>Record type<select disabled={busy} value={kind} onChange={event => { setKind(event.target.value); setOffset(0); setSubmissionKey(crypto.randomUUID()); }}><option value="contributions">Contributions</option><option value="activities">Activities (volunteering, training, leadership)</option></select></label>
      <p className="text-sm">Contribution caps apply per participant, per project/cycle. Only Super Admin may adjust them. Changes affect subsequent awards, not previously awarded points.</p>
      {cycles.map(cycle => <p key={cycle.id}>{cycle.name}: {cycle.points_cap} points maximum per participant {cycle.is_active ? '' : '(closed)'}{superAdmin && <button className="link" onClick={() => setCycleForm({ ...cycle, points_cap: String(cycle.points_cap) })}>Adjust cycle</button>}</p>)}
      {superAdmin && <form onSubmit={async event => { event.preventDefault(); if (await send(`cycles${cycleForm.id ? `/${cycleForm.id}` : ''}`, { name: cycleForm.name, points_cap: Number(cycleForm.points_cap), is_active: cycleForm.is_active }, cycleForm.id ? 'PUT' : 'POST')) setCycleForm({ id: '', name: '', points_cap: '0', is_active: true }); }}>
        <h3>{cycleForm.id ? 'Adjust contribution cycle' : 'Create contribution cycle'}</h3><label>Project/cycle name<input required minLength={2} maxLength={160} value={cycleForm.name} onChange={event => setCycleForm({ ...cycleForm, name: event.target.value })} /></label><label>Points cap per participant<input type="number" min={0} max={1000000} required value={cycleForm.points_cap} onChange={event => setCycleForm({ ...cycleForm, points_cap: event.target.value })} /></label><label><input type="checkbox" checked={cycleForm.is_active} onChange={event => setCycleForm({ ...cycleForm, is_active: event.target.checked })} />Accept new contributions</label><button disabled={busy}>Save cycle</button></form>}
      {!review && <form key={`${kind}-${community}`} onSubmit={async event => {
        event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form); const type = String(fields.get('type')); const date = new Date(String(fields.get('occurred_at'))).toISOString(); const relatedEventId = fields.get('event_id') ? String(fields.get('event_id')) : null;
        const body = kind === 'contributions'
          ? { cycle_id: fields.get('cycle_id'), contribution_type: type, purpose: fields.get('description'), occurred_at: date, event_id: relatedEventId, ...(type === 'monetary' ? { amount: fields.get('amount'), currency: fields.get('currency') } : {}) }
          : { activity_type: type, dimension: fields.get('dimension'), description: fields.get('description'), occurred_at: date, event_id: relatedEventId };
        if (await send(kind, { ...body, submission_key: submissionKey })) {
          if (kind === 'contributions') {
            trackAnalyticsEvent(ANALYTICS_EVENTS.CONTRIBUTION_RECORDED, {
              community_id: community,
              cycle_id: body.cycle_id ?? null,
            });
          }
          form.reset(); setSubmissionKey(crypto.randomUUID());
        }
      }}>
        <h3>Record {kind === 'contributions' ? 'a contribution' : 'an activity (e.g. event volunteering or training)'}</h3>
        {kind === 'contributions' ? (
          <>
            <label>Project/cycle<select name="cycle_id" required><option value="">Choose active cycle</option>{cycles.filter(cycle => cycle.is_active).map(cycle => <option key={cycle.id} value={cycle.id}>{cycle.name}</option>)}</select></label>
            <label>Contribution type<select name="type">{['monetary', 'in_kind', 'resource', 'sponsorship'].map(value => <option key={value} value={value}>{value.replaceAll('_', ' ')}</option>)}</select></label>
            <div className="form-row"><label>Amount (monetary only)<input name="amount" type="number" min="0.01" step="0.01" /></label><label>Currency (monetary only)<input name="currency" defaultValue="NGN" pattern="[A-Z]{3}" maxLength={3} /></label></div>
          </>
        ) : (
          <>
            <label>Activity type<input name="type" list="mit-activity-types" required minLength={2} maxLength={80} placeholder="e.g. event_volunteer, training_completion, mentoring" /></label>
            <datalist id="mit-activity-types">
              <option value="event_volunteer" />
              <option value="training_completion" />
              <option value="workshop_support" />
              <option value="mentoring" />
              <option value="community_service" />
            </datalist>
            <label>Dimension<select name="dimension" defaultValue="service">{['service', 'participation', 'execution', 'leadership', 'contribution'].map(value => <option key={value} value={value}>{value}</option>)}</select></label>
          </>
        )}
        {communityEvents.length > 0 && (
          <label>Related event (optional — e.g. volunteering at an event)<select name="event_id"><option value="">No specific event</option>{communityEvents.map(ev => <option key={ev.id} value={ev.id}>{ev.title}</option>)}</select></label>
        )}
        <label>Description / evidence reference<textarea name="description" required minLength={3} maxLength={5000} /></label><label>Occurred at<input name="occurred_at" type="datetime-local" required /></label><button disabled={busy || (kind === 'contributions' && !cycles.some(cycle => cycle.is_active))}>Submit for verification</button>
      </form>}
      <h3>{review ? 'Review queue and history' : 'My history'}</h3>{!rows.length && <p>No records on this page.</p>}
      {rows.map(row => <article className="card" key={row.id}><strong>{row.participant}</strong><p>{String(row.type || '').replaceAll('_', ' ')}{row.dimension ? ` (${row.dimension})` : ''} · {row.status}</p>{row.event_title && <p className="text-sm text-muted">Event: {row.event_title}</p>}<p>{row.description}</p>{row.amount && <p>{row.currency} {row.amount}</p>}{review && row.status === 'pending' && <div className="form-actions"><button disabled={busy} onClick={() => send(`${kind}/${row.id}/review`, { approve: true })}>Verify</button><button className="danger" disabled={busy} onClick={() => send(`${kind}/${row.id}/review`, { approve: false })}>Reject</button></div>}</article>)}
      <div className="form-actions"><button className="secondary" disabled={busy || !offset} onClick={() => setOffset(Math.max(0, offset - 50))}>Previous page</button><button className="secondary" disabled={busy || rows.length < 50} onClick={() => setOffset(offset + 50)}>Next page</button></div>
    </>}
  </details>;
}
