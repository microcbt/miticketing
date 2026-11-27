import { useCallback, useEffect, useState } from 'react';
import { apiJson } from './api';

type Refund = { id: string; amount: string; currency: string; status: string; ticket_ids: string[] };

export function TicketRefund({ ticketId, status, token, onChanged }: {
  ticketId: string; status: string; token: string; onChanged: () => void;
}) {
  const [refunds, setRefunds] = useState<Refund[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'refund' | 'cancel' | ''>('');
  const [notice, setNotice] = useState('');
  const load = useCallback(async () => {
    const rows = await apiJson<Refund[]>('payments/refunds/me', {}, token);
    setRefunds(rows.filter(row => row.ticket_ids.includes(ticketId)));
  }, [ticketId, token]);
  useEffect(() => { load().catch(cause => setError(cause.message)); }, [load]);
  async function act(path: string, action: string) {
    setBusy(true); setError(''); setNotice('');
    try {
      await apiJson(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }, token);
      setConfirm(''); setNotice(action); await load(); onChanged();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Request failed. Please try again.'); }
    finally { setBusy(false); }
  }
  return <section className="panel" aria-labelledby="ticket-refund-title">
    <h2 id="ticket-refund-title" className="panel-title">Cancellation and refunds</h2>
    <p className="text-sm text-muted">Cancellation gives up admission without returning money. A refund uses the original purchase amount and returns funds through the original payment provider. Used tickets cannot be refunded automatically.</p>
    {error && <p role="alert" className="error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {refunds.map(row => <div key={row.id}>
      <p>{row.currency} {row.amount} · {row.status.replaceAll('_', ' ')}</p>
      {['pending', 'requesting', 'needs_review'].includes(row.status) && <>
        <p className="text-sm">Admission is unavailable while this refund is unresolved. Checking its status does not submit another refund.</p>
        <button className="secondary" disabled={busy} onClick={() => act(`payments/refunds/${row.id}/reconcile`, 'Refund status refreshed.')}>Check refund status</button>
        {row.status === 'needs_review' && <p className="text-sm">If reconciliation cannot find the refund, contact support with reference <code>{row.id}</code>. Do not submit another payment request.</p>}
      </>}
    </div>)}
    {!confirm && <div className="form-actions">
      {['active', 'cancelled'].includes(status) && refunds.length === 0 && <button className="secondary" disabled={busy} onClick={() => setConfirm('refund')}>Request refund</button>}
      {status === 'active' && <button className="danger" disabled={busy} onClick={() => setConfirm('cancel')}>Cancel ticket without refund</button>}
    </div>}
    {confirm && <div role="group" aria-label="Confirm ticket action">
      <p>{confirm === 'refund' ? 'Request a refund for this ticket? Admission will be blocked while the provider processes it.' : 'Cancel admission without a refund? This cannot be undone from this screen.'}</p>
      <div className="form-actions"><button disabled={busy} onClick={() => act(confirm === 'refund' ? `payments/tickets/${ticketId}/refund` : `tickets/${ticketId}/cancel`, confirm === 'refund' ? 'Refund request recorded. Check its status below.' : 'Ticket cancelled without a refund.')}>{busy ? 'Submitting…' : 'Confirm'}</button>
      <button className="secondary" disabled={busy} onClick={() => setConfirm('')}>Keep ticket</button></div>
    </div>}
  </section>;
}
