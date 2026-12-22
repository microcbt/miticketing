import { StrictMode, Suspense, lazy, useEffect, useState, useCallback } from 'react';
import { createRoot } from 'react-dom/client';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom';
import { fetchWithRetry } from './fetchWithRetry';
import { API_BASE, ApiError, apiJson, addAuthListener, persistSession, endSession, getLiveToken, getLiveUserId } from './api';
import { ANALYTICS_EVENTS, initAnalytics, identifyAnalytics, resetAnalytics, trackAnalyticsEvent, trackAnalyticsPageView } from './analytics';
const Notifications = lazy(() => import('./Notifications').then(m => ({ default: m.Notifications })));
const Communities = lazy(() => import('./Communities').then(m => ({ default: m.Communities })));
const OrganizerDashboard = lazy(() => import('./OrganizerDashboard').then(m => ({ default: m.OrganizerDashboard })));
const OrganizerEvents = lazy(() => import('./OrganizerEvents').then(m => ({ default: m.OrganizerEvents })));
const OrganizerTaskQueue = lazy(() => import('./OrganizerTaskQueue').then(m => ({ default: m.OrganizerTaskQueue })));
const OrganizerOpportunities = lazy(() => import('./OrganizerOpportunities').then(m => ({ default: m.OrganizerOpportunities })));
const OrganizerMembers = lazy(() => import('./OrganizerMembers').then(m => ({ default: m.OrganizerMembers })));
const OrganizerAttendanceReview = lazy(() => import('./OrganizerAttendanceReview').then(m => ({ default: m.OrganizerAttendanceReview })));
const OrganizerAttendanceOperations = lazy(() => import('./OrganizerAttendanceOperations').then(m => ({ default: m.OrganizerAttendanceOperations })));
const AdminPointRules = lazy(() => import('./AdminPointRules').then(m => ({ default: m.AdminPointRules })));
const AdminRecognition = lazy(() => import('./AdminRecognition').then(m => ({ default: m.AdminRecognition })));
const AdminLeaderboards = lazy(() => import('./AdminLeaderboards').then(m => ({ default: m.AdminLeaderboards })));
const AdminContributionBands = lazy(() => import('./AdminContributionBands').then(m => ({ default: m.AdminContributionBands })));
const AdminImpactAdjustment = lazy(() => import('./AdminImpactAdjustment').then(m => ({ default: m.AdminImpactAdjustment })));
const AdminAuditLogs = lazy(() => import('./AdminAuditLogs').then(m => ({ default: m.AdminAuditLogs })));
const AdminNotificationRules = lazy(() => import('./AdminNotificationRules').then(m => ({ default: m.AdminNotificationRules })));
const AdminAnalytics = lazy(() => import('./AdminAnalytics').then(m => ({ default: m.AdminAnalytics })));
const PlatformAdmin = lazy(() => import('./PlatformAdmin').then(m => ({ default: m.PlatformAdmin })));
const Attendance = lazy(() => import('./Attendance').then(m => ({ default: m.Attendance })));
const Tasks = lazy(() => import('./Tasks').then(m => ({ default: m.Tasks })));
const Opportunities = lazy(() => import('./Opportunities').then(m => ({ default: m.Opportunities })));
const Recognition = lazy(() => import('./Recognition').then(m => ({ default: m.Recognition })));
const ProfileEditor = lazy(() => import('./ProfileEditor').then(m => ({ default: m.ProfileEditor })));
const PaymentReturn = lazy(() => import('./PaymentReturn').then(m => ({ default: m.PaymentReturn })));
const TicketDetail = lazy(() => import('./TicketDetail').then(m => ({ default: m.TicketDetail })));
const StaffRedemption = lazy(() => import('./StaffRedemption').then(m => ({ default: m.StaffRedemption })));
const DelegatedEvents = lazy(() => import('./DelegatedEvents').then(m => ({ default: m.DelegatedEvents })));
const Engagement = lazy(() => import('./Engagement').then(m => ({ default: m.Engagement })));
const ClaimTicket = lazy(() => import('./ClaimTicket').then(m => ({ default: m.ClaimTicket })));
const BookingHistory = lazy(() => import('./BookingHistory').then(m => ({ default: m.BookingHistory })));
const OrganiserProfileEditor = lazy(() => import('./OrganiserProfileEditor').then(m => ({ default: m.OrganiserProfileEditor })));
const PublicOrganiserProfile = lazy(() => import('./PublicOrganiserProfile').then(m => ({ default: m.PublicOrganiserProfile })));
const OrganiserEventBookings = lazy(() => import('./OrganiserEventBookings').then(m => ({ default: m.OrganiserEventBookings })));
import { cacheTicketWallet, clearCachedTicketWallet, loadCachedTicketWallet } from './offlineTickets';
import './designTokens.css';
import './styles.css';
import './workspace-selector.css';
import './management.css';
import { AppShell, EmptyState, DOCUMENTATION_URL } from './AppShell';
import { ProtectedRoute } from './ProtectedRoute';
import { isCommunityAdmin, managementNav, permittedManagementView } from './managementNav';
import { HomeDashboard } from './HomeDashboard';
import { EventCover } from './EventCover';
import { SponsoredPlacement } from './SponsoredPlacement';
import { EventSupport } from './EventSupport';
import { ManagedEventSelector } from './ManagedEventSelector';
import { PasswordInput } from './PasswordInput';
const Docs = lazy(() => import('./Docs').then(m => ({ default: m.Docs })));
import { GoogleButton, GoogleReturn, PasswordRecovery } from './AuthRecovery';
import {
  PASSWORD_MIN_LENGTH,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  extractAuthErrorMessage,
  getPasswordValidationError,
  getUsernameValidationError,
} from './authValidation';
import { useRevealFocus } from './RevealFocus';
import { archiveItem, usePersonalArchive } from './PersonalHistory';
import { TICKET_STATE, ticketState } from './tickets';
import { DiscoveryTools, SaveEvent } from './DiscoveryTools';

const API = API_BASE;

const VIEW_TO_PATH = {
  home: '/',
  events: '/discover',
  bookings: '/bookings',
  opportunities: '/opportunities',
  tickets: '/wallet',
  attendance: '/attendance',
  tasks: '/tasks',
  recognition: '/recognition',
  communities: '/communities',
  notifications: '/notifications',
  profile: '/profile',
  'organizer-dashboard': '/organiser/dashboard',
  'organizer-events': '/organiser/events',
  'organizer-opportunities': '/organiser/opportunities',
  'organizer-tasks': '/organiser/tasks',
  'organizer-members': '/organiser/members',
  'organizer-review': '/organiser/review',
  'organizer-attendance': '/organiser/attendance',
  'organizer-redemption': '/organiser/redemption',
  'admin-rules': '/admin/rules',
  'admin-bands': '/admin/bands',
  'admin-leaderboards': '/admin/leaderboards',
  'admin-adjustments': '/admin/adjustments',
  'admin-recognition': '/admin/recognition',
  'admin-notifications': '/admin/notifications',
  'admin-analytics': '/admin/analytics',
  'admin-audit': '/admin/audit',
  'platform-admin': '/admin/platform',
};

const PATH_TO_VIEW = Object.fromEntries(
  Object.entries(VIEW_TO_PATH).map(([k, v]) => [v, k]),
);

function viewFromPathname(pathname) {
  if (pathname.startsWith('/events/')) return 'events';
  if (pathname.startsWith('/organiser/events/') && pathname.endsWith('/bookings')) return 'organizer-events';
  if (pathname === '/organiser/profile') return 'profile';
  return PATH_TO_VIEW[pathname] || 'home';
}

/* ── Auth screen ─────────────────────────────────────────── */
function Auth({ initialMode = 'login', onLogin }) {
  const navigate = useNavigate();
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useRevealFocus(error || message, '#auth-result');

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  const switchMode = (next) => { setMode(next); setPassword(''); setError(''); setMessage(''); };

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setMessage('');
    if (mode === 'register') {
      const passwordErr = getPasswordValidationError(password);
      if (passwordErr) { setError(passwordErr); return; }
      const usernameErr = getUsernameValidationError(username);
      if (usernameErr) { setError(usernameErr); return; }
      if (!name.trim()) { setError('Display name is required.'); return; }
    }
    setBusy(true);
    try {
      const endpoint = mode === 'login' ? '/auth/login' : mode === 'register' ? '/auth/register' : '/auth/verification/resend';
      const body = mode === 'login'
        ? { email, password }
        : mode === 'register'
          ? { email, password, username: username.trim(), display_name: name.trim() }
          : { email };
      const response = await fetch(`${API}${endpoint}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(extractAuthErrorMessage(response.status, data, 'Unable to complete request.'));
      }
      const data = await response.json();
      if (mode === 'login') onLogin(data);
      else if (mode === 'register') { switchMode('login'); setMessage('Account created! Check your email to verify, then sign in.'); }
      else setMessage('If the account needs verification, a new email was sent.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network error. Please try again.');
    } finally { setBusy(false); }
  };

  const titles = {
    login: 'Welcome back',
    register: 'Create your account',
    resend: 'Resend verification',
  };
  const subtitles = {
    login: 'Sign in to discover events and track your impact.',
    register: 'Join your community and start earning Impact Points.',
    resend: 'Enter your email to receive a new verification link.',
  };

  return (
    <main className="auth">
      <section className="panel" aria-labelledby="auth-title">
        <div className="auth-brand">
          <img className="auth-brand-logo" src="/miticketing-icon-v1-192.png" alt="" width="32" height="32" />
          <span className="auth-brand-name">MiTicketing</span>
        </div>
        <h1 id="auth-title">{titles[mode]}</h1>
        <p>{subtitles[mode]}</p>

        {message && <p id="auth-result" role="status" className="success-msg">{message}</p>}
        {error && <p id="auth-result" role="alert" className="error">{error}</p>}

        <form onSubmit={submit}>
          <label>
            <span className="label-text">Email address</span>
            <input required type="email" autoComplete="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="you@example.com" />
          </label>
          {mode !== 'resend' && (
            <PasswordInput key={mode} required minLength={mode === 'login' ? 1 : PASSWORD_MIN_LENGTH} maxLength={72} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={e => setPassword(e.target.value)} aria-describedby={error ? 'auth-result' : undefined} placeholder={mode === 'login' ? 'Your password' : `At least ${PASSWORD_MIN_LENGTH} characters`} />
          )}
          {mode === 'register' && (
            <div className="form-row">
              <label>
                <span className="label-text">Username</span>
                <input required minLength={USERNAME_MIN_LENGTH} maxLength={USERNAME_MAX_LENGTH} autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} aria-describedby={error ? 'auth-result username-format-hint' : 'username-format-hint'} placeholder="yourhandle" />
                <small id="username-format-hint">Letters, numbers, underscores (_), or hyphens (-), min. 3 characters.</small>
              </label>
              <label>
                <span className="label-text">Display name</span>
                <input required maxLength={120} autoComplete="name" value={name} onChange={e => setName(e.target.value)} placeholder="Your Name" />
              </label>
            </div>
          )}
          <div className="form-actions">
            <button type="submit" className="primary" disabled={busy} style={{ width: '100%' }}>
              {busy ? 'Working…' : mode === 'login' ? 'Sign in' : mode === 'register' ? 'Create account' : 'Send verification email'}
            </button>
          </div>
        </form>

        {mode !== 'resend' && <GoogleButton />}

        <div className="auth-footer">
          {mode === 'login' && (
            <>
              <button className="link" onClick={() => switchMode('register')}>Don't have an account? Create one</button>
              <a href="/forgot-password" onClick={(e) => { e.preventDefault(); navigate('/forgot-password'); }}>Forgot password?</a>
            </>
          )}
          {mode === 'register' && (
            <button className="link" onClick={() => switchMode('login')}>Already have an account? Sign in</button>
          )}
          {mode === 'resend' && (
            <button className="link" onClick={() => switchMode('login')}>Back to sign in</button>
          )}
        </div>
      </section>
    </main>
  );
}

/* ── Email verification screen ───────────────────────────── */
function Verification() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';
  const [state, setState] = useState(token ? 'checking' : 'error');
  const [seconds, setSeconds] = useState(4);
  const goToSignIn = () => navigate('/login');

  useEffect(() => {
    if (!token) {
      setState('error');
      return;
    }
    let timer;
    fetch(`${API}/auth/verify-email`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
      .then(response => {
        if (!response.ok) throw Error('invalid');
        setState('success');
        timer = window.setInterval(() => setSeconds(current => {
          if (current <= 1) { window.clearInterval(timer); navigate('/login'); return 0; }
          return current - 1;
        }), 1000);
      })
      .catch(() => setState('error'));
    return () => { if (timer) window.clearInterval(timer); };
  }, [token]);

  return (
    <main className="auth">
      <section className="panel" aria-labelledby="verify-title">
        <div className="auth-brand">
          <img className="auth-brand-logo" src="/miticketing-icon-v1-192.png" alt="" width="32" height="32" />
          <span className="auth-brand-name">MiTicketing</span>
        </div>
        {state === 'checking' && <p role="status">Verifying your email address…</p>}
        {state === 'success' && (
          <>
            <h1 id="verify-title">Email verified ✓</h1>
            <p className="success-msg">Your email address has been verified. You can now sign in.</p>
            <p role="status" aria-live="polite" className="text-muted text-sm">Redirecting to sign in in {seconds} seconds…</p>
            <div className="form-actions" style={{ marginTop: '1rem' }}>
              <button className="primary" onClick={goToSignIn}>Sign in now</button>
            </div>
          </>
        )}
        {state === 'error' && (
          <>
            <h1 id="verify-title">Verification unavailable</h1>
            <p className="error">This link is invalid, expired, or has already been used.</p>
            <div className="form-actions" style={{ marginTop: '1rem' }}>
              <button className="secondary" onClick={goToSignIn}>Back to sign in</button>
            </div>
          </>
        )}
      </section>
    </main>
  );
}

/* ── Ticket QR card ──────────────────────────────────────── */
function TicketQr({ ticket }) {
  const [src, setSrc] = useState('');
  const [qrError, setQrError] = useState(false);

  useEffect(() => {
    let active = true;
    import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(ticket.qr_token, { width: 240, margin: 2, color: { dark: '#172554', light: '#ffffff' } }))
      .then(data => { if (active) setSrc(data); })
      .catch(() => { if (active) setQrError(true); });
    return () => { active = false; };
  }, [ticket.qr_token]);

  const statusColor = ticket.status === 'active' ? 'chip-green' : ticket.status === 'used' ? 'chip-default' : 'chip-yellow';

  return (
    <article className="ticket-card" aria-label={`Ticket for ${ticket.event_title || ticket.public_id}`}>
      <div className="ticket-card-header">
        <h3>{ticket.event_title || `Ticket ${ticket.public_id}`}</h3>
        {ticket.ticket_type_name && <p>{ticket.ticket_type_name}</p>}
      </div>
      <div className="ticket-card-body">
        {src && !qrError ? (
          <img src={src} alt={`QR code for ticket ${ticket.public_id}`} />
        ) : qrError ? (
          <p className="text-muted text-sm">QR code unavailable</p>
        ) : (
          <p role="status" className="text-muted text-sm">Generating QR code…</p>
        )}
        {ticket.event_starts_at && (
          <time dateTime={ticket.event_starts_at} style={{ display: 'block', fontSize: '.85rem', color: 'var(--tv-muted)', marginTop: '.5rem' }}>
            {new Date(ticket.event_starts_at).toLocaleString()}
          </time>
        )}
        {ticket.venue_name && <p style={{ fontSize: '.85rem', color: 'var(--tv-muted)', margin: '.25rem 0 0' }}>{ticket.venue_name}</p>}
      </div>
      <div className="ticket-card-footer">
        <code style={{ fontSize: '.75rem', color: 'var(--tv-muted)' }}>{ticket.public_id}</code>
        <span className={`chip ${statusColor}`}>{ticket.status}</span>
      </div>
    </article>
  );
}

/* ── One purchasable ticket type ─────────────────────────── */
const isFreeType = (type) => Number(type.price) === 0;

function perOrderCeiling(type) {
  const configured = type.max_per_order ?? 1;
  return Math.max(1, Math.min(isFreeType(type) ? 1 : configured, type.availability));
}

function TicketTypeOption({ type, disabled, busy, onAcquire, onRelease }) {
  const nowMs = Date.now();
  const soldOut = type.availability <= 0;
  const salesEnded = Boolean(type.sales_end) && new Date(type.sales_end).getTime() < nowMs;
  const salesNotStarted = !salesEnded && Boolean(type.sales_start) && new Date(type.sales_start).getTime() > nowMs;
  const unavailable = soldOut || salesEnded || salesNotStarted;
  const ceiling = perOrderCeiling(type);
  const [quantity, setQuantity] = useState(1);
  const [problem, setProblem] = useState('');
  const [releasing, setReleasing] = useState(false);
  const reservation = type.pending_reservation;

  const chosen = Math.min(quantity, ceiling);

  const submit = () => {
    if (salesEnded) { setProblem('Ticket sales have ended for this ticket type.'); return; }
    if (salesNotStarted) { setProblem('Ticket sales have not started yet for this ticket type.'); return; }
    if (!Number.isInteger(chosen) || chosen < 1) { setProblem('Choose at least one ticket.'); return; }
    if (chosen > type.availability) { setProblem(`Only ${type.availability} left for this ticket type.`); return; }
    if (chosen > ceiling) { setProblem(`This ticket type allows at most ${ceiling} per order.`); return; }
    setProblem('');
    onAcquire(type, chosen);
  };

  const total = Number(type.price) * chosen;
  const statusChipClass = soldOut || salesEnded ? 'chip-red' : salesNotStarted ? 'chip-yellow' : 'chip-green';
  const statusChipLabel = soldOut
    ? 'Sold out'
    : salesEnded
      ? 'Sales ended'
      : salesNotStarted
        ? 'Not on sale yet'
        : `${type.availability} available`;

  return (
    <div style={{ padding: '1rem', border: '1.5px solid var(--tv-border)', borderRadius: 'var(--tv-radius-md)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '.5rem', marginBottom: '.5rem' }}>
        <strong style={{ fontSize: '.95rem' }}>{type.name}</strong>
        <span style={{ fontWeight: 800, color: 'var(--tv-ink)', whiteSpace: 'nowrap' }}>
          {Number(type.price) === 0 ? 'Free' : `${type.currency} ${Number(type.price).toLocaleString()}`}
        </span>
      </div>
      {type.description && <p style={{ fontSize: '.85rem', color: 'var(--tv-muted)', margin: '0 0 .75rem' }}>{type.description}</p>}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '.5rem', flexWrap: 'wrap' }}>
        <span className={`chip ${statusChipClass}`}>
          {statusChipLabel}
        </span>
        {!unavailable && (
          <label className="quantity-field">
            <span className="label-text">Quantity</span>
            <input
              type="number"
              min={1}
              max={ceiling}
              value={chosen}
              disabled={disabled || busy || ceiling === 1}
              onChange={event => { setQuantity(Number(event.target.value)); setProblem(''); }}
              aria-label={`Quantity for ${type.name}`}
            />
          </label>
        )}
      </div>
      <p className="text-sm text-muted" style={{ margin: '.5rem 0 0' }}>
        {soldOut
          ? 'This ticket type has no tickets left.'
          : salesEnded
            ? `Ticket sales for this tier ended on ${new Date(type.sales_end).toLocaleString()}.`
            : salesNotStarted
              ? `Ticket sales open on ${new Date(type.sales_start).toLocaleString()}.`
              : isFreeType(type)
                ? 'Free tickets are one per order, so the quantity is fixed at 1.'
                : `Maximum ${ceiling} per order${ceiling < (type.max_per_order ?? 1) ? ' (limited by what is left)' : ''}.`}
      </p>
      {!unavailable && type.sales_end && (
        <p className="text-xs text-muted" style={{ margin: '.25rem 0 0' }}>
          Sales close {new Date(type.sales_end).toLocaleString()}
        </p>
      )}
      {!unavailable && Number(type.price) > 0 && chosen > 1 && (
        <p className="text-sm" style={{ margin: '.25rem 0 0' }}>Total: {type.currency} {total.toLocaleString()}</p>
      )}
      {problem && <p role="alert" className="error" style={{ margin: '.5rem 0 0' }}>{problem}</p>}
      {reservation && (
        <div className="text-sm" style={{ marginTop: '.75rem', padding: '.6rem .75rem', border: '1.5px solid var(--tv-border)', borderRadius: 'var(--tv-radius-md)' }}>
          <p style={{ margin: 0 }}>
            You have a pending purchase of {reservation.quantity} ticket{reservation.quantity === 1 ? '' : 's'} for this
            ticket type{reservation.expires_at ? `, held until ${new Date(reservation.expires_at).toLocaleTimeString()}` : ''}.
            Those tickets stay off sale until it is paid for or released.
          </p>
          <div className="form-actions" style={{ marginTop: '.5rem' }}>
            <button
              className="secondary sm"
              disabled={releasing}
              onClick={async () => {
                setReleasing(true);
                try { await onRelease(reservation.order_id); } finally { setReleasing(false); }
              }}
            >
              {releasing ? 'Cancelling…' : 'Cancel pending purchase'}
            </button>
          </div>
        </div>
      )}
      <div className="form-actions" style={{ marginTop: '.75rem' }}>
        <button
          className="accent sm"
          disabled={unavailable || disabled || busy}
          onClick={submit}
        >
          {busy
            ? 'Starting checkout…'
            : soldOut
              ? 'Sold out'
              : salesEnded
                ? 'Sales ended'
                : salesNotStarted
                  ? 'Not on sale yet'
                  : Number(type.price) === 0
                    ? 'Get ticket'
                    : 'Buy tickets'}
        </button>
      </div>
    </div>
  );
}

/* ── Events discovery view ───────────────────────────────── */
function EventsView({
  events, loading, error, query, setQuery, selected, setSelected,
  types, typesLoading, typesError, purchase, purchaseError, purchasingTypeId, acquire, onRetry, offset, setOffset,
  issued, onOpenTicket, canBuy, onSignIn, onReleaseReservation, releaseStatus,
  filters, setFilters, onOpenEvent, onNavigate, onOpenOrganiser,
}) {
  if (selected) {
    return (
      <div>
        <EventCover url={selected.cover_image_url} title={selected.title} category={selected.category} />
        <div className="page-header">
          <div className="page-header-text">
            <button className="link" onClick={() => setSelected(null)} style={{ marginBottom: '.75rem', display: 'inline-flex', alignItems: 'center', gap: '.35rem' }}>
              ← Back to events
            </button>
            <p className="eyebrow">{selected.category}</p>
            <h1>{selected.title}</h1>
          </div>
        </div>

        <div className="content-with-aside">
          <div>
            <div className="panel" style={{ marginBottom: '1rem' }}>
              <h2 style={{ fontSize: '1.1rem', marginBottom: '.75rem' }}>About this event</h2>
              <p className="event-story">{selected.description}</p>
              {selected.organizer_id && onOpenOrganiser && (
                <div className="form-actions" style={{ marginBottom: '.75rem' }}>
                  <button type="button" className="secondary sm" onClick={() => onOpenOrganiser(selected.organizer_id)}>
                    View organiser profile
                  </button>
                </div>
              )}
              <EventSupport />
              <SaveEvent eventId={selected.id} />
              <SponsoredPlacement surface="event-detail" />
            </div>
            <div className="panel">
              <h2 style={{ fontSize: '1.1rem', marginBottom: '.75rem' }}>Date &amp; location</h2>
              <p>
                <strong>Starts:</strong>{' '}
                <time dateTime={selected.starts_at}>{new Date(selected.starts_at).toLocaleString()}</time>
              </p>
              {selected.ends_at && (
                <p>
                  <strong>Ends:</strong>{' '}
                  <time dateTime={selected.ends_at}>{new Date(selected.ends_at).toLocaleString()}</time>
                </p>
              )}
              <p>
                <strong>Location:</strong>{' '}
                {selected.venue?.name || 'Online event'}
                {selected.venue?.city ? `, ${selected.venue.city}` : ''}
              </p>
            </div>
          </div>

          <div>
            <div className="panel">
              <h2 style={{ fontSize: '1.1rem', marginBottom: '1rem' }}>Get tickets</h2>
              {typesError && <p role="alert" className="error">{typesError}</p>}
              {typesLoading && !typesError && <p role="status" className="text-muted text-sm">Loading ticket options…</p>}
              {!typesLoading && !typesError && !types.length && <p className="text-muted text-sm">No ticket options are available for this event yet.</p>}
              {purchase && <p role="status" className="success-msg" style={{ marginBottom: '1rem' }}>{purchase}</p>}
              {releaseStatus && <p role="status" className="success-msg" style={{ marginBottom: '1rem' }}>{releaseStatus}</p>}
              {purchaseError && <p role="alert" className="error" style={{ marginBottom: '1rem' }}>{purchaseError}</p>}

              {Boolean(issued.length) && (
                <div className="issued-tickets" style={{ marginBottom: '1rem' }}>
                  <h3 style={{ fontSize: '.95rem', margin: '0 0 .5rem' }}>Your tickets for this event</h3>
                  <ul className="benefit-list">
                    {issued.map(ticket => (
                      <li key={ticket.public_id} className="benefit">
                        <div className="benefit-head">
                          <strong>{ticket.public_id}</strong>
                          <span className={`chip ${TICKET_STATE[ticketState(ticket)].chip}`}>
                            <span aria-hidden="true">{TICKET_STATE[ticketState(ticket)].glyph}</span>{' '}
                            {TICKET_STATE[ticketState(ticket)].label}
                          </span>
                        </div>
                        <p className="text-sm text-muted">
                          {ticket.ticket_type_name || 'Ticket'} · {TICKET_STATE[ticketState(ticket)].help}
                        </p>
                        {ticket.id && (
                          <div className="form-actions">
                            <button className="secondary sm" onClick={() => onOpenTicket(ticket.id)}>Open ticket</button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="stack">
                {types.map(type => (
                  <TicketTypeOption
                    key={type.id}
                    type={type}
                    disabled={!canBuy || Boolean(purchasingTypeId) || Boolean(purchase)}
                    busy={purchasingTypeId === type.id}
                    onAcquire={acquire}
                    onRelease={onReleaseReservation}
                  />
                ))}
              </div>
              {!canBuy && Boolean(types.length) && (
                <div className="form-actions" style={{ marginTop: '1rem' }}>
                  <button className="accent" onClick={onSignIn}>Sign in to get tickets</button>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">Discover</p>
          <h1>Find your next event</h1>
          <p>Explore opportunities to participate, connect, and make an impact.</p>
        </div>
        <div className="page-header-actions">
          <div className="search-input">
            <span className="search-icon" aria-hidden="true">⌕</span>
            <input
              type="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Search events…"
              aria-label="Search events"
              style={{ width: 'min(100%, 22rem)' }}
            />
          </div>
        </div>
      </div>

      <form className="panel" onSubmit={event => { event.preventDefault(); const values = new FormData(event.currentTarget); const params = new URLSearchParams(); for (const [key, value] of values) if (value) params.set(key, String(value)); setFilters(params.toString()); }}>
        <div className="form-grid"><label>City<input name="city" maxLength={120} /></label><label>Category<input name="category" maxLength={80} placeholder="e.g. technology" /></label>
          <label>Price<select name="price"><option value="">All prices</option><option value="free">Free</option><option value="paid">Paid</option></select></label>
          <label>Sort<select name="sort"><option value="soonest">Soonest first</option><option value="latest">Latest first</option></select></label></div>
        <div className="form-actions"><button className="secondary">Apply filters</button><button type="reset" className="secondary" onClick={() => setFilters('')} disabled={!filters}>Reset filters</button></div>
      </form>
      <DiscoveryTools onOpen={onOpenEvent} onNavigate={onNavigate} />
      {loading && <p role="status" className="text-muted">Loading events…</p>}
      {error && (
        <p role="alert" className="error">
          {error}{' '}
          <button className="link" onClick={onRetry}>Retry</button>
        </p>
      )}
      {!loading && !error && !events.length && (
        <EmptyState
          title={query ? 'No events match your search' : 'No events available'}
          description={query ? 'Try a different search term or clear your search to see all events.' : 'No published upcoming or ongoing events match this page. Past, cancelled and suspended events are excluded.'}
          action={query ? 'Clear search' : undefined}
          onAction={query ? () => setQuery('') : undefined}
        />
      )}
      <div className="form-actions"><button disabled={!offset || loading} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous events</button><button disabled={events.length < 20 || loading} onClick={() => setOffset(offset + 20)}>Next events</button></div>
      <SponsoredPlacement surface="discover" />
      <div className="grid">
        {events.map(event => (
          <article className="card event-card" key={event.id} style={{ display: 'flex', flexDirection: 'column', gap: '.5rem' }}>
            <EventCover url={event.cover_image_url} title={event.title} category={event.category} />
            <p className="eyebrow" style={{ marginBottom: 0 }}>{event.category}</p>
            <h3 style={{ margin: 0 }}>{event.title}</h3>
            <p style={{ color: 'var(--tv-muted)', fontSize: '.875rem', flex: 1, margin: 0 }}>
              {event.description.length > 120 ? event.description.slice(0, 120) + '…' : event.description}
            </p>
            <time style={{ fontSize: '.8rem', color: 'var(--tv-muted-light)', display: 'block' }}>
              {new Date(event.starts_at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
            </time>
            {event.venue?.name && (
              <p style={{ fontSize: '.8rem', color: 'var(--tv-muted-light)', margin: 0 }}>
                📍 {event.venue.name}{event.venue.city ? `, ${event.venue.city}` : ''}
              </p>
            )}
            <button className="secondary sm" onClick={() => setSelected(event)} style={{ marginTop: '.25rem', alignSelf: 'flex-start' }}>
              View event
            </button>
          </article>
        ))}
      </div>
    </div>
  );
}

/* ── Tickets view ────────────────────────────────────────── */
function TicketsView({ tickets, token, onWalletChanged, openTicketId, onOpenTicket }) {
  const [view, setView] = useState('active');
  const [archiveError, setArchiveError] = useState('');
  const [busy, setBusy] = useState(false);
  const archive = usePersonalArchive(token, 'ticket');
  const historical = (ticket) => ['used', 'cancelled', 'refunded', 'expired'].includes(ticket.status) || Boolean(ticket.event_ends_at && new Date(ticket.event_ends_at).getTime() < Date.now());
  const visible = tickets.filter(ticket => view === 'archived' ? archive.ids.has(ticket.id || '') : !archive.ids.has(ticket.id || '') && (view === 'history' ? historical(ticket) : !historical(ticket)));

  if (openTicketId) {
    return (
      <Suspense fallback={<PageLoader label="Loading your ticket…" />}>
        <TicketDetail
          ticketId={openTicketId}
          token={token}
          onBack={() => onOpenTicket('')}
          onWalletChanged={onWalletChanged}
        />
      </Suspense>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div className="page-header-text">
          <p className="eyebrow">My tickets</p>
          <h1>Ticket wallet</h1>
          <p>Your event tickets, who holds them, and what each one includes.</p>
        </div>
      </div>
      <nav className="section-tabs" aria-label="Ticket wallet filters">{['active', 'history', 'archived'].map(value => <button key={value} className="secondary" aria-pressed={view === value} onClick={() => setView(value)}>{value === 'active' ? 'Active / Upcoming' : value === 'history' ? 'History' : 'Archived'}</button>)}</nav>
      {(archive.error || archiveError) && <p className="error" role="alert">{archive.error || archiveError}</p>}
      {!visible.length ? (
        <EmptyState
          title={tickets.length ? 'No tickets in this view' : 'No tickets yet'}
          description={tickets.length ? 'Check Active / Upcoming, History or Archived for your other tickets.' : 'Acquire a ticket from an event to see it here. Your tickets are stored securely on this device.'}
        />
      ) : (
        <div className="ticket-wallet">
          {visible.map(ticket => {
            const state = ticketState(ticket);
            const info = TICKET_STATE[state];
            const holdsTicket = ['claimed', 'checked_in', 'checked_out', 'used'].includes(state);
            return (
              <div key={ticket.public_id}>
                {holdsTicket ? (
                  <TicketQr ticket={ticket} />
                ) : (
                  <article className="ticket-card" aria-label={`Ticket ${ticket.public_id}`}>
                    <div className="ticket-card-header">
                      <h3>{ticket.event_title || `Ticket ${ticket.public_id}`}</h3>
                      {ticket.ticket_type_name && <p>{ticket.ticket_type_name}</p>}
                    </div>
                    <div className="ticket-card-body">
                      <p className="text-muted text-sm">{info.help}</p>
                    </div>
                    <div className="ticket-card-footer">
                      <code style={{ fontSize: '.75rem', color: 'var(--tv-muted)' }}>{ticket.public_id}</code>
                    </div>
                  </article>
                )}
                <p className="ticket-state-line">
                  <span className={`chip ${info.chip}`}><span aria-hidden="true">{info.glyph}</span> {info.label}</span>
                  {ticket.checked_out_at && ticket.duration_seconds != null && (
                    <span className="text-sm text-muted">Attended for {Math.floor(ticket.duration_seconds / 60)} minutes</span>
                  )}
                </p>
                <p className="text-sm text-muted">
                  {ticket.purchaser_id && ticket.attendee_id === ticket.purchaser_id
                    ? 'You purchased this ticket.'
                    : 'This ticket was shared with you — you are the attendee for attendance and benefits.'}
                </p>
                <div className="form-actions">
                  {ticket.id && (
                    <button className="accent sm" onClick={() => onOpenTicket(ticket.id)}>Open ticket</button>
                  )}
                  {(historical(ticket) || archive.ids.has(ticket.id || '')) && (
                    <button className="secondary sm" disabled={busy || !ticket.id} onClick={async () => { setBusy(true); setArchiveError(''); try { await archiveItem(token, 'ticket', ticket.id, !archive.ids.has(ticket.id || '')); } catch (cause) { setArchiveError(cause instanceof Error ? cause.message : 'Archive action failed.'); } finally { setBusy(false); } }}>
                      {archive.ids.has(ticket.id || '') ? 'Restore to wallet' : 'Archive ticket'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ── Page loading fallback ───────────────────────────────── */
function PageLoader({ label = 'Loading…' }) {
  return (
    <div style={{ padding: '3rem 1rem', textAlign: 'center' }}>
      <p role="status" className="text-muted">{label}</p>
    </div>
  );
}

/* ── Public shell for signed-out visitors ────────────────── */
const RIPPLES = [
  ['Attend an event', 'Earns participation records.'],
  ['Volunteer', 'Records the hours you contribute.'],
  ['Complete a training programme', 'Records your achievements.'],
  ['Organise an event', 'Records leadership contributions.'],
  ['Mentor someone', 'Records knowledge-sharing contributions.'],
  ['Join community projects', 'Records your impact.'],
];

function PublicShell({ children, onSignIn, minimal = false }) {
  const navigate = useNavigate();
  const [navOpen, setNavOpen] = useState(false);
  const closeNav = () => setNavOpen(false);
  const discover = () => {
    closeNav();
    const el = document.getElementById('public-discovery');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
    else navigate('/discover');
  };
  const goDocs = (event) => {
    event.preventDefault();
    closeNav();
    navigate('/docs');
  };
  const signIn = () => {
    closeNav();
    onSignIn();
  };
  const register = () => {
    closeNav();
    navigate('/register');
  };

  return (
    <div className="public-shell">
      <header className="public-header">
        <div className="public-header-inner">
          <div className="public-brand" aria-label="MiTicketing — Every Ripple Counts." style={{ cursor: 'pointer' }} onClick={() => { closeNav(); navigate('/'); }}>
            <img className="public-brand-mark" src="/miticketing-icon-v1-192.png" alt="" width="40" height="40" />
            <span className="public-brand-copy">
              <span className="public-brand-name"><span>Mi</span>Ticketing</span>
              <span className="public-brand-tagline">Every Ripple Counts.</span>
            </span>
          </div>
          <button
            type="button"
            className="public-nav-toggle"
            aria-expanded={navOpen}
            aria-controls="public-nav"
            aria-label={navOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setNavOpen((open) => !open)}
          >
            <span aria-hidden="true">{navOpen ? '✕' : '☰'}</span>
          </button>
          <nav id="public-nav" className={navOpen ? 'public-nav is-open' : 'public-nav'} aria-label="Public navigation">
            <button type="button" className="public-discover-link" onClick={discover}>Discover</button>
            <a className="public-docs-link" href={DOCUMENTATION_URL} onClick={goDocs}>Docs</a>
            <button type="button" className="public-sign-in" onClick={signIn}>Sign in</button>
            <button type="button" className="public-create-account" onClick={register}>Create account</button>
          </nav>
        </div>
      </header>
      <main id="main" className="public-main">
        {minimal ? children : (
          <>
        <section className="public-hero" aria-labelledby="public-hero-title">
          <div className="public-hero-copy">
            <p className="public-kicker"><span aria-hidden="true" />Micro Impacts Ticketing</p>
            <h1 id="public-hero-title">Every ripple<br /><em>counts.</em></h1>
            <p>Every member, every event, every contribution creates impacts that matters. Micro Impact Ticketing records, measures and recognizes your participation, turning individual actions into measurable collective impact for the growth of your organization.</p>
            <button className="public-hero-action" onClick={discover}>Explore events <span aria-hidden="true">→</span></button>
          </div>
          <div className="public-pass-stage" aria-hidden="true">
            <div className="public-pass-rings" />
            <div className="public-pass">
              <span className="public-pass-number">MIT / 001</span>
              <span className="public-pass-label">Your participation pass</span>
              <strong><span>◎</span> Show up.<br />Make it count.</strong>
              <span className="public-pass-divider" />
              <span className="public-pass-steps">Discover&nbsp;&nbsp;&nbsp; Attend&nbsp;&nbsp;&nbsp; Participate&nbsp;&nbsp;&nbsp; Achieve</span>
            </div>
          </div>
        </section>
        <section className="public-ripples" aria-labelledby="public-ripples-title">
          <h2 id="public-ripples-title">Every action creates a measurable ripple</h2>
          <ul className="public-ripple-list">
            {RIPPLES.map(([title, detail]) => (
              <li key={title}><strong>{title}</strong><span>{detail}</span></li>
            ))}
          </ul>
        </section>
        <section id="public-discovery" className="public-discovery">{children}</section>
          </>
        )}
      </main>
    </div>
  );
}

/* ── Route adapters ──────────────────────────────────────── */
function ClaimTicketRoute({ session, onLogin, loadWallet }) {
  const { token: rawToken } = useParams();
  const navigate = useNavigate();
  const claimToken = rawToken ? decodeURIComponent(rawToken) : '';
  return (
    <Suspense fallback={<PageLoader label="Opening your ticket…" />}>
      <ClaimTicket
        claimToken={claimToken}
        token={session?.access_token}
        authenticated={Boolean(session)}
        auth={<Auth onLogin={onLogin} />}
        onClaimed={() => { if (session) loadWallet().catch(() => {}); }}
        onGoToTickets={() => navigate('/wallet')}
      />
    </Suspense>
  );
}

function EventDetailRoute({ selectedEvent, setSelectedEvent, sessionToken, renderEvents }) {
  const { eventId } = useParams();
  const navigate = useNavigate();

  useEffect(() => {
    if (!eventId) return;
    if (selectedEvent?.id === eventId) return;
    apiJson(`events/${encodeURIComponent(eventId)}`, {}, sessionToken)
      .then(setSelectedEvent)
      .catch(() => {});
  }, [eventId, sessionToken, selectedEvent?.id]);

  return renderEvents(selectedEvent, (next) => {
    setSelectedEvent(next);
    if (!next) navigate('/discover');
  });
}

/* ── Main App ────────────────────────────────────────────── */
function AppRoutes() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState(() => {
    try { return JSON.parse(sessionStorage.getItem('miticketing.session') || 'null'); } catch { return null; }
  });

  useEffect(() => {
    if (session?.user) identifyAnalytics(session.user);
    else resetAnalytics();
  }, [session?.user?.id]);

  useEffect(() => { trackAnalyticsPageView(location.pathname); }, [location.pathname]);

  useEffect(() => {
    return addAuthListener(updated => {
      setSession(updated);
      if (!updated) {
        setTickets([]); setIssued([]); setOpenTicketId(''); setSelectedEvent(null);
        void clearCachedTicketWallet().catch(() => {});
      }
    });
  }, []);

  const searchParams = new URLSearchParams(location.search);
  const paymentReturn = {
    paymentId: searchParams.get('payment_id'),
    providerReference: searchParams.get('reference') || searchParams.get('trxref'),
  };

  const [events, setEvents] = useState([]);
  const [tickets, setTickets] = useState([]);
  const [query, setQuery] = useState('');
  const [eventOffset, setEventOffset] = useState(0);
  const [eventFilters, setEventFilters] = useState('');
  const [eventsError, setEventsError] = useState('');
  const [eventsLoading, setEventsLoading] = useState(false);
  const [promotedTaskId, setPromotedTaskId] = useState();
  const [promotedOpportunityId, setPromotedOpportunityId] = useState();
  const [selectedEvent, setSelectedEvent] = useState(null);
  const [types, setTypes] = useState([]);
  const [typesLoading, setTypesLoading] = useState(false);
  const [typesError, setTypesError] = useState('');
  const [purchase, setPurchase] = useState('');
  const [purchaseError, setPurchaseError] = useState('');
  const [purchasingTypeId, setPurchasingTypeId] = useState('');
  const [releaseStatus, setReleaseStatus] = useState('');
  const [issued, setIssued] = useState([]);
  const [openTicketId, setOpenTicketId] = useState('');
  const [installPrompt, setInstallPrompt] = useState(null);
  const [workspace, setWorkspace] = useState('participant');

  const view = viewFromPathname(location.pathname);

  useEffect(() => {
    const open = (event) => {
      const item = event.detail;
      if (!['community', 'event', 'opportunity', 'task'].includes(item?.content_type)) return;
      setWorkspace('participant');
      if (item.content_type === 'event') {
        navigate('/discover');
        if (item.content_id) {
          apiJson(`events/${item.content_id}`).then(ev => {
            setSelectedEvent(ev);
            navigate(`/events/${ev.id}`);
          }).catch(e => setEventsError(e.message));
        }
      } else if (item.content_type === 'task') {
        setPromotedTaskId(item.content_id);
        navigate('/tasks');
      } else if (item.content_type === 'opportunity') {
        setPromotedOpportunityId(item.content_id);
        navigate('/opportunities');
      } else {
        navigate('/communities');
      }
    };
    window.addEventListener('miticketing-open-content', open);
    return () => window.removeEventListener('miticketing-open-content', open);
  }, [navigate]);

  const [managedCommunities, setManagedCommunities] = useState([]);
  const [selectedCommunityId, setSelectedCommunityId] = useState('');
  const [membershipRevision, setMembershipRevision] = useState(0);
  useEffect(() => {
    const changed = () => setMembershipRevision(value => value + 1);
    window.addEventListener('miticketing-memberships-changed', changed);
    return () => window.removeEventListener('miticketing-memberships-changed', changed);
  }, []);

  const isSuperAdmin = session?.user?.role === 'super_admin';
  const isPlatformOfficer =
    isSuperAdmin || session?.user?.role === 'ops_admin';
  const selectedCommunity = managedCommunities.find(item => item.id === selectedCommunityId);
  const communityRole = selectedCommunity?.role;
  const communityAdmin = workspace === 'management' && isCommunityAdmin(communityRole);
  const activeAdminRole = communityAdmin ? 'admin' : undefined;

  const roleItems = managementNav(communityRole, isPlatformOfficer);
  const permittedView = permittedManagementView(view, roleItems);
  useEffect(() => {
    if (workspace === 'management' && permittedView && permittedView !== view && !location.pathname.startsWith('/organiser/events/') && location.pathname !== '/organiser/profile') {
      navigate(VIEW_TO_PATH[permittedView] || '/organiser/dashboard', { replace: true });
    }
  }, [workspace, view, permittedView, location.pathname, navigate]);
  useEffect(() => {
    if (location.pathname === '/admin/platform' && isPlatformOfficer && workspace !== 'platform') {
      setWorkspace('platform');
    }
  }, [location.pathname, isPlatformOfficer, workspace]);

  // Service worker + install prompt (disable SW in Vite dev server so HMR & dep optimization never cache-collide)
  useEffect(() => {
    const handler = (event) => { event.preventDefault(); setInstallPrompt(event); };
    window.addEventListener('beforeinstallprompt', handler);
    if ('serviceWorker' in navigator) {
      if (import.meta.env.DEV) {
        navigator.serviceWorker.getRegistrations()
          .then(regs => Promise.all(regs.map(r => r.unregister())))
          .catch(() => {});
      } else {
        navigator.serviceWorker.register('/sw.js').catch(() => {});
      }
    }
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  // Validate session and sync user profile/role on mount or token change
  useEffect(() => {
    if (!session) return;
    const token = getLiveToken() ?? session.access_token;
    void apiJson('auth/me', {}, token)
      .then((me) => {
        if (!me?.id) return;
        const raw = sessionStorage.getItem('miticketing.session');
        if (!raw) return;
        const current = JSON.parse(raw);
        if (current?.user?.id === me.id) {
          const changed =
            current.user.role !== me.role ||
            current.user.is_email_verified !== me.is_email_verified ||
            current.user.display_name !== me.display_name ||
            current.user.username !== me.username;
          if (changed) {
            persistSession({ ...current, user: { ...current.user, ...me } });
          }
        }
      })
      .catch(() => {});
  }, [session?.access_token]);

  // Load managed communities
  useEffect(() => {
    if (!session) return;
    apiJson('communities/me', {}, getLiveToken() ?? session.access_token)
      .then(items => {
        const manageable = items
          .filter(item => item.membership?.status === 'active' && item.community?.is_active !== false &&
            (item.membership?.role === 'admin' || item.membership?.role === 'organizer'))
          .map(item => ({ id: item.id, name: item.community?.name ?? item.name, role: item.membership.role, status: item.membership.status }));
        setManagedCommunities(manageable);
        if (selectedCommunityId && !manageable.some(item => item.id === selectedCommunityId)) {
          setSelectedCommunityId(''); setWorkspace('participant'); navigate('/');
        }
      })
      .catch(() => setManagedCommunities([]));
  }, [session?.access_token, membershipRevision]);

  const loadEvents = useCallback(() => {
    setEventsLoading(true); setEventsError('');
    const token = getLiveToken() ?? session?.access_token;
    fetchWithRetry(
      `${API}/events?search=${encodeURIComponent(query)}&limit=20&offset=${eventOffset}&${eventFilters}`,
      token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    )
      .then(r => { if (!r.ok) throw Error('Unable to load events'); return r.json(); })
      .then(setEvents)
      .catch((e) => setEventsError(e.message))
      .finally(() => setEventsLoading(false));
  }, [session?.access_token, query, eventOffset, eventFilters]);

  useEffect(() => { loadEvents(); }, [loadEvents]);

  const loadWallet = useCallback(async () => {
    const userId = session?.user.id;
    if (!userId) return [];
    const data = await apiJson('tickets/me', {}, getLiveToken() ?? session?.access_token);
    if (getLiveUserId() !== userId) return [];
    setTickets(data);
    await cacheTicketWallet(userId, data);
    return data;
  }, [session?.access_token]);

  useEffect(() => {
    if (!session) return;
    const userId = session.user.id;
    let current = true;
    loadWallet().catch(async cause => {
      if (!(cause instanceof ApiError) || cause.kind !== 'network') return;
      const cached = await loadCachedTicketWallet(userId);
      if (current && getLiveUserId() === userId) setTickets(cached);
    });
    return () => { current = false; };
  }, [session?.access_token]);

  useEffect(() => {
    if (!selectedEvent) return;
    setTypes([]); setTypesLoading(true); setTypesError(''); setIssued([]); setReleaseStatus('');
    apiJson(`events/${selectedEvent.id}/ticket-types`, {}, getLiveToken() ?? session?.access_token)
      .then(setTypes)
      .catch((e) => setTypesError(e.message))
      .finally(() => setTypesLoading(false));
  }, [selectedEvent?.id, session?.access_token]);

  const signIn = (data) => {
    persistSession(data);
    setSession(data);
    if (location.pathname === '/login' || location.pathname === '/register') {
      const dest = location.state?.from?.pathname
        ? `${location.state.from.pathname}${location.state.from.search || ''}`
        : '/';
      navigate(dest, { replace: true });
    }
  };

  const logout = async () => {
    const revocation = endSession();
    setOpenTicketId('');
    setIssued([]);
    setSelectedEvent(null);
    setWorkspace('participant');
    navigate('/');
    try { await revocation; }
    catch { setEventsError('Signed out on this device, but server sign-out could not be confirmed. Please reconnect and sign in, then sign out again.'); }
  };

  const install = async () => { if (installPrompt) { await installPrompt.prompt(); await installPrompt.userChoice; setInstallPrompt(null); } };

  const acquire = async (type, quantity) => {
    if (!session) return;
    setPurchase('');
    setPurchaseError('');
    setReleaseStatus('');
    setIssued([]);
    setPurchasingTypeId(type.id);
    try {
      const liveToken = getLiveToken() ?? session.access_token;
      const order = await apiJson(
        `events/${selectedEvent?.id}/orders`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ticket_type_id: type.id, quantity, idempotency_key: `web-order-${crypto.randomUUID()}` }),
        },
        liveToken,
      );
      if (Number(type.price) === 0) {
        const wallet = await loadWallet();
        const mine = wallet.filter(ticket => ticket.order_id === order.id);
        setIssued(mine.length ? mine : wallet.filter(ticket => ticket.ticket_type_id === type.id));
        trackAnalyticsEvent(ANALYTICS_EVENTS.TICKET_PURCHASED, {
          event_id: selectedEvent?.id ?? null,
          ticket_type_id: type.id,
          quantity,
          amount: 0,
          currency: 'NGN',
          kind: 'free',
        });
        setPurchase(mine.length > 1
          ? `${mine.length} tickets confirmed. Each one is listed below and in My Tickets.`
          : 'Ticket confirmed! Open My Tickets to view your QR code.');
        return;
      }
      const payment = await apiJson(
        'payments/initialize',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: order.id, idempotency_key: `web-payment-${order.id}` }),
        },
        getLiveToken() ?? liveToken,
      );
      window.location.assign(payment.checkout_url);
    } catch (err) {
      const message = err instanceof ApiError
        ? err.message
        : 'Ticket checkout could not be started. Please try again.';
      setPurchaseError(message);
      if (selectedEvent) {
        apiJson(`events/${selectedEvent.id}/ticket-types`, {}, getLiveToken() ?? session.access_token)
          .then(setTypes)
          .catch(() => {});
      }
    } finally {
      setPurchasingTypeId('');
    }
  };

  const releaseReservation = async (orderId) => {
    if (!session || !selectedEvent) return;
    setPurchaseError('');
    setReleaseStatus('');
    try {
      const result = await apiJson(
        'payments/cancel',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ order_id: orderId }),
        },
        getLiveToken() ?? session.access_token,
      );
      setReleaseStatus(result.released
        ? 'Pending purchase cancelled. Those tickets are back on sale.'
        : 'That reservation is no longer pending, so nothing needed releasing.');
      if (result.released) {
        trackAnalyticsEvent(ANALYTICS_EVENTS.TICKET_CANCELLED, {
          event_id: selectedEvent.id,
          order_id: orderId,
          reason: 'pending_reservation_released',
        });
      }
    } catch (err) {
      setPurchaseError(err instanceof ApiError
        ? err.message
        : 'The pending purchase could not be cancelled. It is released automatically if it expires.');
    }
    apiJson(`events/${selectedEvent.id}/ticket-types`, {}, getLiveToken() ?? session.access_token)
      .then(setTypes)
      .catch(() => {});
  };

  const navigateTo = (next) => {
    if (next !== 'events') setSelectedEvent(null);
    if (next !== 'tickets') setOpenTicketId('');
    navigate(VIEW_TO_PATH[next] || '/');
  };

  const renderEventsView = (overrideSelected = selectedEvent, onSetSelected = null) => {
    const activeSetSelected = onSetSelected || ((ev) => {
      setSelectedEvent(ev);
      if (ev) navigate(`/events/${ev.id}`);
    });
    return (
      <EventsView
        events={events} loading={eventsLoading} error={eventsError}
        filters={eventFilters} setFilters={value => { setEventFilters(value); setEventOffset(0); }}
        onOpenEvent={id => apiJson(`events/${id}`, {}, session?.access_token).then(activeSetSelected).catch(cause => setEventsError(cause.message))}
        onNavigate={(kind, id) => {
          if (!session) { navigate('/login'); return; }
          if (kind === 'tasks') { setPromotedTaskId(id); navigate('/tasks'); }
          else navigate('/communities');
        }}
        query={query} setQuery={value => { setQuery(value); setEventOffset(0); }} offset={eventOffset} setOffset={setEventOffset}
        selected={overrideSelected} setSelected={activeSetSelected}
        types={types} typesLoading={typesLoading} typesError={typesError}
        purchase={session ? purchase : ''} purchaseError={session ? purchaseError : ''}
        purchasingTypeId={session ? purchasingTypeId : ''} acquire={session ? acquire : () => {}}
        onRetry={loadEvents}
        issued={session ? issued : []}
        onOpenTicket={ticketId => { setOpenTicketId(ticketId); navigate('/wallet'); }}
        canBuy={Boolean(session)}
        onSignIn={() => navigate('/login')}
        onReleaseReservation={session ? releaseReservation : () => {}}
        releaseStatus={session ? releaseStatus : ''}
        onOpenOrganiser={userId => navigate(`/organisers/${userId}`)}
      />
    );
  };

  const wrapAppShell = (content) => (
    <AppShell
      user={session.user}
      view={view}
      setView={navigateTo}
      installPrompt={installPrompt}
      onInstall={install}
      onSignOut={logout}
      onProfile={() => navigateTo('profile')}
      roleItems={roleItems}
      workspace={workspace}
      isPlatformOfficer={isPlatformOfficer}
      selectedCommunity={selectedCommunity}
      managedCommunities={managedCommunities}
      onWorkspaceChange={(next, communityId) => {
        if (next === 'management' && !managedCommunities.some(item => item.id === communityId)) return;
        if (next === 'platform' && !isPlatformOfficer) return;
        setWorkspace(next);
        if (next === 'participant') { navigateTo('home'); }
        else if (next === 'platform' && isPlatformOfficer) { navigateTo('platform-admin'); }
        else { setSelectedCommunityId(communityId); navigateTo('organizer-dashboard'); }
      }}
    >
      <Suspense key={`${workspace}:${selectedCommunityId}`} fallback={<PageLoader />}>
        <main id="main">{content}</main>
      </Suspense>
    </AppShell>
  );

  // Payment return query on `/` when authenticated
  if (session && (paymentReturn.paymentId || paymentReturn.providerReference)) {
    return (
      <Suspense fallback={<PageLoader label="Loading payment status…" />}>
        <PaymentReturn
          token={session.access_token}
          paymentId={paymentReturn.paymentId}
          providerReference={paymentReturn.providerReference}
        />
      </Suspense>
    );
  }

  return (
    <Routes>
      {/* Recovery, Google OIDC, Verification, Anonymous Claim — precede session gate */}
      <Route path="/forgot-password" element={<PasswordRecovery />} />
      <Route path="/reset-password" element={<PasswordRecovery reset />} />
      <Route path="/auth/google/return" element={<GoogleReturn onLogin={data => { persistSession(data); setSession(data); navigate('/', { replace: true }); }} />} />
      <Route path="/verify-email" element={<Verification />} />
      <Route path="/claim/:token" element={<ClaimTicketRoute session={session} onLogin={signIn} loadWallet={loadWallet} />} />

      {/* Auth routes */}
      <Route path="/login" element={session ? <Navigate to="/" replace /> : <Auth initialMode="login" onLogin={signIn} />} />
      <Route path="/register" element={session ? <Navigate to="/" replace /> : <Auth initialMode="register" onLogin={signIn} />} />

      {/* Documentation */}
      <Route
        path="/docs"
        element={
          session ? (
            wrapAppShell(<Docs />)
          ) : (
            <PublicShell minimal onSignIn={() => navigate('/login')}>
              <Suspense fallback={<PageLoader label="Loading documentation…" />}>
                <Docs />
              </Suspense>
            </PublicShell>
          )
        }
      />

      {/* Payment return route */}
      <Route
        path="/payment/return"
        element={
          <ProtectedRoute session={session}>
            <Suspense fallback={<PageLoader label="Loading payment status…" />}>
              <PaymentReturn
                token={session?.access_token}
                paymentId={paymentReturn.paymentId}
                providerReference={paymentReturn.providerReference}
              />
            </Suspense>
          </ProtectedRoute>
        }
      />

      {/* Public / guest-accessible discovery & organiser profile routes */}
      <Route
        path="/"
        element={
          session
            ? wrapAppShell(
                <>
                  <HomeDashboard
                    token={session.access_token}
                    onDiscover={() => navigateTo('events')}
                    onTasks={() => navigateTo('tasks')}
                    onTickets={() => navigateTo('tickets')}
                  />
                  <DelegatedEvents token={session.access_token} />
                  <Engagement token={session.access_token} />
                </>,
              )
            : (
              <PublicShell onSignIn={() => navigate('/login')}>
                {renderEventsView()}
              </PublicShell>
            )
        }
      />
      <Route
        path="/discover"
        element={
          session
            ? wrapAppShell(renderEventsView())
            : <PublicShell onSignIn={() => navigate('/login')}>{renderEventsView()}</PublicShell>
        }
      />
      <Route
        path="/events/:eventId"
        element={
          session
            ? wrapAppShell(<EventDetailRoute selectedEvent={selectedEvent} setSelectedEvent={setSelectedEvent} sessionToken={session.access_token} renderEvents={renderEventsView} />)
            : <PublicShell onSignIn={() => navigate('/login')}><EventDetailRoute selectedEvent={selectedEvent} setSelectedEvent={setSelectedEvent} sessionToken={undefined} renderEvents={renderEventsView} /></PublicShell>
        }
      />
      <Route
        path="/organisers/:userId"
        element={
          session
            ? wrapAppShell(<PublicOrganiserProfile token={session.access_token} />)
            : (
              <PublicShell onSignIn={() => navigate('/login')}>
                <Suspense fallback={<PageLoader label="Loading organiser profile…" />}>
                  <PublicOrganiserProfile />
                </Suspense>
              </PublicShell>
            )
        }
      />

      {/* Authenticated Participant Routes */}
      <Route
        path="/bookings"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(
              <BookingHistory
                token={session.access_token}
                onOpenTicket={(ticketId) => { setOpenTicketId(ticketId); navigate('/wallet'); }}
              />,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/wallet"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(
              <TicketsView
                tickets={tickets}
                token={session.access_token}
                onWalletChanged={() => { loadWallet().catch(() => {}); }}
                openTicketId={openTicketId}
                onOpenTicket={setOpenTicketId}
              />,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/opportunities"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Opportunities initialId={promotedOpportunityId} token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/attendance"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Attendance token={session.access_token} tickets={tickets} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/tasks"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Tasks initialTaskId={promotedTaskId} token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/recognition"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Recognition token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/communities"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Communities isSuperAdmin={isSuperAdmin} isEmailVerified={session.user.is_email_verified} token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/notifications"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<Notifications token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/profile"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<ProfileEditor token={session.access_token} />)}
          </ProtectedRoute>
        }
      />

      {/* Organiser & Community Admin Routes */}
      <Route
        path="/organiser/profile"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<OrganiserProfileEditor token={session.access_token} userId={session.user.id} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/dashboard"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(
              <>
                <OrganizerDashboard token={session.access_token} />
                <Engagement token={session.access_token} communityId={selectedCommunityId} review superAdmin={isSuperAdmin} />
              </>,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/events"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<OrganizerEvents token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/events/:eventId/bookings"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<OrganiserEventBookings token={session.access_token} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/opportunities"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<OrganizerOpportunities token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/tasks"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<OrganizerTaskQueue token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/members"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<OrganizerMembers token={session.access_token} communityId={selectedCommunityId} role={communityRole} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/review"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(
              <ManagedEventSelector token={session.access_token} communityId={selectedCommunityId}>
                {eventId => <OrganizerAttendanceReview token={session.access_token} eventId={eventId} />}
              </ManagedEventSelector>,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/attendance"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(
              <ManagedEventSelector token={session.access_token} communityId={selectedCommunityId}>
                {eventId => <OrganizerAttendanceOperations token={session.access_token} eventId={eventId} />}
              </ManagedEventSelector>,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/organiser/redemption"
        element={
          <ProtectedRoute session={session}>
            {session && wrapAppShell(<StaffRedemption token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/rules"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminPointRules token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/bands"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(
              <>
                <AdminContributionBands token={session.access_token} communityId={selectedCommunityId} />
                <Engagement token={session.access_token} communityId={selectedCommunityId} review superAdmin={isSuperAdmin} />
              </>,
            )}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/leaderboards"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminLeaderboards token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/adjustments"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminImpactAdjustment token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/recognition"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminRecognition token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/notifications"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminNotificationRules token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/analytics"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminAnalytics token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/audit"
        element={
          <ProtectedRoute session={session} allowedCommunityRoles={['admin']} communityRole={activeAdminRole}>
            {session && wrapAppShell(<AdminAuditLogs token={session.access_token} communityId={selectedCommunityId} />)}
          </ProtectedRoute>
        }
      />
      <Route
        path="/admin/platform"
        element={
          <ProtectedRoute session={session} requiredPlatformRoles={['super_admin', 'ops_admin']}>
            {session && wrapAppShell(<PlatformAdmin token={session.access_token} userRole={session.user.role} />)}
          </ProtectedRoute>
        }
      />

      {/* Fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

initAnalytics();

createRoot(document.getElementById('root')).render(<StrictMode><App /></StrictMode>);
