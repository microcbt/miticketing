import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiJson, ApiError, getLiveToken } from './api';
import { EmptyState } from './AppShell';

const STATUS_CHIP = {
  confirmed: 'chip-green',
  pending: 'chip-yellow',
  cancelled: 'chip-red',
  refunded: 'chip-default',
  expired: 'chip-default',
};

function formatMoney(amount, currency) {
  const num = Number(amount);
  if (!Number.isFinite(num) || num === 0) return 'Free';
  return `${currency || 'NGN'} ${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function BookingHistory({ token, onOpenTicket }) {
  const navigate = useNavigate();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [appliedSearch, setAppliedSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selectedOrder, setSelectedOrder] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');

  const limit = 20;
  const liveToken = () => getLiveToken() ?? token;

  const loadBookings = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams({
        limit: String(limit),
        offset: String(offset),
      });
      if (status) params.set('status', status);
      if (appliedSearch) params.set('q', appliedSearch);
      const data = await apiJson(`orders/me?${params.toString()}`, {}, liveToken());
      setItems(data.items || []);
      setTotal(Number(data.total || 0));
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Unable to load your bookings.');
    } finally {
      setLoading(false);
    }
  }, [token, status, appliedSearch, offset]);

  useEffect(() => {
    void loadBookings();
  }, [loadBookings]);

  const openOrderDetail = async (orderId) => {
    setDetailLoading(true);
    setDetailError('');
    try {
      const detail = await apiJson(`orders/${encodeURIComponent(orderId)}`, {}, liveToken());
      setSelectedOrder(detail);
    } catch (cause) {
      setDetailError(cause instanceof ApiError ? cause.message : 'Unable to load booking details.');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleOpenTicket = (ticketId) => {
    if (onOpenTicket) {
      onOpenTicket(ticketId);
    } else {
      navigate('/wallet');
    }
  };

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Orders &amp; reservations</p>
          <h1>My bookings</h1>
          <p>Track your ticket reservations, payment confirmations, and order receipts.</p>
        </div>
        <div className="page-header-actions">
          <button className="secondary" onClick={() => navigate('/discover')}>
            Browse events
          </button>
        </div>
      </div>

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
            <span className="label-text">Search event or reference</span>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Event title or order reference…"
              aria-label="Search bookings"
            />
          </label>
          <label>
            <span className="label-text">Booking status</span>
            <select
              value={status}
              onChange={(e) => {
                setOffset(0);
                setStatus(e.target.value);
              }}
              aria-label="Filter by booking status"
            >
              <option value="">All statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="pending">Pending</option>
              <option value="cancelled">Cancelled</option>
              <option value="refunded">Refunded</option>
              <option value="expired">Expired</option>
            </select>
          </label>
        </div>
        <div className="form-actions">
          <button type="submit" className="secondary">Apply filters</button>
          {(appliedSearch || status) && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setSearch('');
                setAppliedSearch('');
                setStatus('');
                setOffset(0);
              }}
            >
              Reset filters
            </button>
          )}
        </div>
      </form>

      {error && (
        <p role="alert" className="error">
          {error}{' '}
          <button className="link" onClick={loadBookings}>Retry</button>
        </p>
      )}
      {detailError && <p role="alert" className="error">{detailError}</p>}
      {detailLoading && <p role="status" className="text-muted">Loading booking details…</p>}

      {selectedOrder && (
        <section className="panel" aria-labelledby="booking-detail-title" style={{ marginBottom: '1.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
            <div>
              <p className="eyebrow">Booking detail</p>
              <h2 id="booking-detail-title" style={{ margin: '0 0 .25rem' }}>{selectedOrder.event?.title}</h2>
              <p className="text-sm text-muted">
                Reference: <code>{selectedOrder.reference}</code> ·{' '}
                <span className={`chip ${STATUS_CHIP[selectedOrder.status] || 'chip-default'}`}>{selectedOrder.status}</span>
              </p>
            </div>
            <button className="secondary sm" onClick={() => setSelectedOrder(null)}>Close detail</button>
          </div>

          <dl className="claim-facts" style={{ marginTop: '1rem' }}>
            <dt>Total</dt>
            <dd>{formatMoney(selectedOrder.total_amount, selectedOrder.currency)}</dd>
            <dt>Booked on</dt>
            <dd>{new Date(selectedOrder.created_at).toLocaleString()}</dd>
            {selectedOrder.event?.starts_at && (
              <>
                <dt>Event starts</dt>
                <dd>{new Date(selectedOrder.event.starts_at).toLocaleString()}</dd>
              </>
            )}
            {selectedOrder.event?.venue?.name && (
              <>
                <dt>Venue</dt>
                <dd>{selectedOrder.event.venue.name}{selectedOrder.event.venue.city ? `, ${selectedOrder.event.venue.city}` : ''}</dd>
              </>
            )}
            {selectedOrder.payment && (
              <>
                <dt>Payment</dt>
                <dd>
                  {selectedOrder.payment.provider} ({selectedOrder.payment.status}) — <code>{selectedOrder.payment.provider_reference}</code>
                </dd>
              </>
            )}
          </dl>

          <h3 style={{ fontSize: '.95rem', marginTop: '1rem' }}>Tickets ({selectedOrder.ticket_count})</h3>
          <div className="stack">
            {(selectedOrder.tickets || []).map((ticket) => (
              <div
                key={ticket.id}
                style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '.75rem', padding: '.65rem .85rem', background: 'var(--tv-surface-sunken)', borderRadius: 'var(--tv-radius-md)', flexWrap: 'wrap' }}
              >
                <div>
                  <strong>{ticket.ticket_type_name}</strong>{' '}
                  <code className="text-sm text-muted">{ticket.public_id}</code>
                </div>
                <div style={{ display: 'flex', gap: '.5rem', alignItems: 'center' }}>
                  <span className={`chip ${ticket.status === 'active' ? 'chip-green' : 'chip-default'}`}>{ticket.status}</span>
                  <button className="secondary sm" onClick={() => handleOpenTicket(ticket.id)}>Open ticket</button>
                </div>
              </div>
            ))}
          </div>
          <div className="form-actions" style={{ marginTop: '1rem' }}>
            <button className="secondary sm" onClick={() => navigate(`/events/${selectedOrder.event?.id}`)}>
              View event page
            </button>
          </div>
        </section>
      )}

      {loading && <p role="status" className="text-muted">Loading bookings…</p>}

      {!loading && !error && !items.length && (
        <EmptyState
          title={appliedSearch || status ? 'No matching bookings' : 'No bookings yet'}
          description={appliedSearch || status ? 'Try adjusting your search or status filter.' : 'Reserve a ticket for an upcoming event to see your bookings here.'}
          action="Discover events"
          onAction={() => navigate('/discover')}
        />
      )}

      <div className="stack">
        {items.map((item) => (
          <article key={item.order_id} className="card" style={{ display: 'grid', gap: '.75rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
              <div>
                <p className="eyebrow" style={{ marginBottom: '.25rem' }}>Ref: {item.reference}</p>
                <h3 style={{ margin: '0 0 .35rem' }}>{item.event?.title || 'Event'}</h3>
                <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <span className={`chip ${STATUS_CHIP[item.status] || 'chip-default'}`}>{item.status}</span>
                  <span className="chip chip-default">{formatMoney(item.total_amount, item.currency)}</span>
                  <span className="chip chip-default">{item.ticket_count} ticket{item.ticket_count === 1 ? '' : 's'}</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                <button className="secondary sm" onClick={() => openOrderDetail(item.order_id)}>
                  View details
                </button>
                {item.event?.id && (
                  <button className="secondary sm" onClick={() => navigate(`/events/${item.event.id}`)}>
                    Event
                  </button>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '1.25rem', fontSize: '.85rem', color: 'var(--tv-muted)', flexWrap: 'wrap' }}>
              <span>Booked: {new Date(item.created_at).toLocaleString()}</span>
              {item.event?.starts_at && <span>Starts: {new Date(item.event.starts_at).toLocaleString()}</span>}
              {item.payment && <span>Payment: {item.payment.provider} ({item.payment.status})</span>}
            </div>
            {item.tickets?.length > 0 && (
              <div style={{ display: 'flex', gap: '.5rem', flexWrap: 'wrap' }}>
                {item.tickets.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    className="secondary sm"
                    onClick={() => handleOpenTicket(t.id)}
                    title={`Open ticket ${t.public_id}`}
                  >
                    {t.ticket_type_name} · {t.public_id}
                  </button>
                ))}
              </div>
            )}
          </article>
        ))}
      </div>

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
