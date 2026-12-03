import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import './management.css';
import { apiJson, ApiError, getLiveToken } from './api';
import { EmptyState } from './AppShell';

const STATUS_CHIP = {
  confirmed: 'chip-green',
  pending: 'chip-yellow',
  cancelled: 'chip-red',
  refunded: 'chip-default',
  expired: 'chip-default',
};

export function OrganiserEventBookings({ token, eventId: propEventId }) {
  const params = useParams();
  const navigate = useNavigate();
  const eventId = propEventId || params.eventId;

  const [event, setEvent] = useState(null);
  const [ticketTypes, setTicketTypes] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [summary, setSummary] = useState(null);
  const [total, setTotal] = useState(0);
  const [statusFilter, setStatusFilter] = useState('');
  const [ticketTypeFilter, setTicketTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyOrderId, setBusyOrderId] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const limit = 50;
  const liveToken = () => getLiveToken() ?? token;

  useEffect(() => {
    if (!eventId) return;
    apiJson(`events/${encodeURIComponent(eventId)}`, {}, liveToken())
      .then(setEvent)
      .catch(() => {});
    apiJson(`events/${encodeURIComponent(eventId)}/ticket-types`, {}, liveToken())
      .then(setTicketTypes)
      .catch(() => setTicketTypes([]));
  }, [eventId, token]);

  const loadBookings = useCallback(async () => {
    if (!eventId) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
      });
      if (statusFilter) qs.set('status', statusFilter);
      if (ticketTypeFilter) qs.set('ticket_type_id', ticketTypeFilter);
      if (appliedSearch) qs.set('q', appliedSearch);

      const data = await apiJson(`events/${encodeURIComponent(eventId)}/bookings?${qs.toString()}`, {}, liveToken());
      if (data.event) {
        setEvent((prev) => prev || data.event);
      }
      setBookings(data.items || []);
      setSummary(data.summary || null);
      setTotal(Number(data.total || 0));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to load event bookings.');
    } finally {
      setLoading(false);
    }
  }, [eventId, token, statusFilter, ticketTypeFilter, appliedSearch, offset]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const updateBookingStatus = async (orderId, nextStatus) => {
    setBusyOrderId(orderId);
    setError('');
    setMessage('');
    try {
      const updated = await apiJson(
        `events/${encodeURIComponent(eventId)}/bookings/${encodeURIComponent(orderId)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        },
        liveToken(),
      );
      setMessage(`Booking ${updated.reference} updated to ${updated.status}.`);
      await loadBookings();
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to update booking status.');
    } finally {
      setBusyOrderId('');
    }
  };

  return (
    <div className="management-screen">
      <div className="page-header">
        <div className="page-header-text">
          <button className="link" onClick={() => navigate('/organiser/events')} style={{ marginBottom: '.5rem' }}>
            ← Back to events
          </button>
          <p className="eyebrow">Event bookings</p>
          <h1>{event ? `${event.title} — Bookings` : 'Event bookings'}</h1>
          <p>Review attendee bookings, revenue aggregates, and reservation statuses.</p>
        </div>
      </div>

      {message && <p role="status" className="success-msg" style={{ marginBottom: '1rem' }}>{message}</p>}
      {error && (
        <p role="alert" className="error" style={{ marginBottom: '1rem' }}>
          {error}{' '}
          <button className="link" onClick={loadBookings}>Retry</button>
        </p>
      )}

      {summary && (
        <div className="grid home-metrics" style={{ marginBottom: '1.5rem' }}>
          <article className="card">
            <h3>Total bookings</h3>
            <p className="metric">{summary.total_bookings}</p>
            <small className="text-muted">
              {summary.confirmed_count} confirmed · {summary.pending_count} pending
            </small>
          </article>
          <article className="card">
            <h3>Total revenue</h3>
            <p className="metric" style={{ fontSize: '1.5rem' }}>{summary.total_revenue}</p>
            <small className="text-muted">Confirmed orders sum</small>
          </article>
          <article className="card">
            <h3>Average order</h3>
            <p className="metric" style={{ fontSize: '1.5rem' }}>{summary.average_order_amount}</p>
            <small className="text-muted">Mean across bookings</small>
          </article>
          <article className="card">
            <h3>Order range (Min / Max)</h3>
            <p className="metric" style={{ fontSize: '1.25rem' }}>
              {summary.min_order_amount} – {summary.max_order_amount}
            </p>
            <small className="text-muted">
              {summary.cancelled_count} cancelled · {summary.refunded_count} refunded
            </small>
          </article>
        </div>
      )}

      <form
        className="panel"
        style={{ marginBottom: '1.25rem' }}
        onSubmit={(e) => {
          e.preventDefault();
          setOffset(0);
          setAppliedSearch(search.trim());
        }}
      >
        <div className="form-grid">
          <label>
            <span className="label-text">Search attendee or reference</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Name, email, or order reference…"
              aria-label="Search bookings"
            />
          </label>
          <label>
            <span className="label-text">Status</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                setOffset(0);
                setStatusFilter(e.target.value);
              }}
              aria-label="Filter by status"
            >
              <option value="">All statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="pending">Pending</option>
              <option value="cancelled">Cancelled</option>
              <option value="refunded">Refunded</option>
              <option value="expired">Expired</option>
            </select>
          </label>
          <label>
            <span className="label-text">Ticket type</span>
            <select
              value={ticketTypeFilter}
              onChange={(e) => {
                setOffset(0);
                setTicketTypeFilter(e.target.value);
              }}
              aria-label="Filter by ticket type"
            >
              <option value="">All ticket types</option>
              {ticketTypes.map((tt) => (
                <option key={tt.id} value={tt.id}>{tt.name}</option>
              ))}
            </select>
          </label>
        </div>
        <div className="form-actions">
          <button type="submit" className="secondary">Apply filters</button>
          {(appliedSearch || statusFilter || ticketTypeFilter) && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setSearch('');
                setAppliedSearch('');
                setStatusFilter('');
                setTicketTypeFilter('');
                setOffset(0);
              }}
            >
              Reset filters
            </button>
          )}
        </div>
      </form>

      {loading && <p role="status" className="text-muted">Loading event bookings…</p>}

      {!loading && !error && !bookings.length && (
        <EmptyState
          title="No bookings found"
          description="No orders match the current filters for this event."
        />
      )}

      {bookings.length > 0 && (
        <div className="responsive-table panel">
          <table className="management-table">
            <caption>Attendee bookings for {event?.title || 'event'}</caption>
            <thead>
              <tr>
                <th>Reference</th>
                <th>Attendee</th>
                <th>Tickets</th>
                <th>Amount</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {bookings.map((b) => {
                const isBusy = busyOrderId === b.order_id;
                const canConfirm = b.status === 'pending';
                const canCancel = b.status === 'pending' || (b.status === 'confirmed' && Number(b.total_amount) === 0);
                return (
                  <tr key={b.order_id}>
                    <td data-label="Reference">
                      <code>{b.reference}</code>
                      <div className="text-sm text-muted">{new Date(b.created_at).toLocaleDateString()}</div>
                    </td>
                    <td data-label="Attendee">
                      <strong>{b.buyer?.display_name || b.buyer?.username || 'Attendee'}</strong>
                      <div className="text-sm text-muted">{b.buyer?.email}</div>
                    </td>
                    <td data-label="Tickets">
                      {b.ticket_count} ticket{b.ticket_count === 1 ? '' : 's'}
                      <div className="text-sm text-muted">
                        {(b.tickets || []).map((t) => `${t.ticket_type_name} (${t.public_id})`).join(', ')}
                      </div>
                    </td>
                    <td data-label="Amount">
                      {Number(b.total_amount) === 0 ? 'Free' : `${b.currency} ${b.total_amount}`}
                    </td>
                    <td data-label="Status">
                      <span className={`chip ${STATUS_CHIP[b.status] || 'chip-default'}`}>{b.status}</span>
                    </td>
                    <td data-label="Actions">
                      <div style={{ display: 'flex', gap: '.4rem', flexWrap: 'wrap' }}>
                        {canConfirm && (
                          <button
                            className="accent sm"
                            disabled={isBusy}
                            onClick={() => updateBookingStatus(b.order_id, 'confirmed')}
                          >
                            Confirm
                          </button>
                        )}
                        {canCancel && (
                          <button
                            className="secondary sm"
                            disabled={isBusy}
                            onClick={() => updateBookingStatus(b.order_id, 'cancelled')}
                          >
                            Cancel
                          </button>
                        )}
                        {!canConfirm && !canCancel && (
                          <span className="text-sm text-muted">—</span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {total > limit && (
        <div className="form-actions" style={{ marginTop: '1rem' }}>
          <button className="secondary sm" disabled={offset === 0 || loading} onClick={() => setOffset(Math.max(0, offset - limit))}>
            Previous
          </button>
          <span className="text-sm text-muted">
            Showing {offset + 1}–{Math.min(offset + limit, total)} of {total}
          </span>
          <button className="secondary sm" disabled={offset + limit >= total || loading} onClick={() => setOffset(offset + limit)}>
            Next
          </button>
        </div>
      )}
    </div>
  );
}
